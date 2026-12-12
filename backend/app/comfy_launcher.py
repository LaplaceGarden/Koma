from __future__ import annotations

import ctypes
import ipaddress
import json
import os
import shlex
import subprocess
import threading
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import httpx

from .config import DATA_DIR, ensure_dirs
from .db import get_settings

_lock = threading.RLock()
_managed_proc: subprocess.Popen[Any] | None = None
_started_at: float | None = None
_last_error: str = ""
_log_file_handle: Any = None

COMFY_LOG_PATH = DATA_DIR / "comfyui-bg.log"
COMFY_STATE_PATH = DATA_DIR / "comfyui-managed.json"


def _get_process_create_time(pid: int) -> float | None:
    """Return a stable process start timestamp for PID-reuse verification, or None if not running."""
    if pid <= 0:
        return None
    if os.name == "nt":
        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        STILL_ACTIVE = 259
        kernel32 = ctypes.windll.kernel32
        handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
        if not handle:
            return None
        try:
            exit_code = ctypes.c_ulong(0)
            if not kernel32.GetExitCodeProcess(handle, ctypes.byref(exit_code)) or exit_code.value != STILL_ACTIVE:
                return None

            class FILETIME(ctypes.Structure):
                _fields_ = [("dwLowDateTime", ctypes.c_uint32), ("dwHighDateTime", ctypes.c_uint32)]

            creation = FILETIME()
            exit_t = FILETIME()
            kernel_t = FILETIME()
            user_t = FILETIME()
            if not kernel32.GetProcessTimes(
                handle,
                ctypes.byref(creation),
                ctypes.byref(exit_t),
                ctypes.byref(kernel_t),
                ctypes.byref(user_t),
            ):
                return None
            ft = (creation.dwHighDateTime << 32) | creation.dwLowDateTime
            return float(ft)
        finally:
            kernel32.CloseHandle(handle)
    else:
        try:
            os.kill(pid, 0)
        except OSError:
            return None
        stat_path = Path(f"/proc/{pid}/stat")
        if stat_path.is_file():
            try:
                raw = stat_path.read_text(encoding="utf-8", errors="ignore")
                after_comm = raw.rsplit(")", 1)[-1].split()
                if len(after_comm) > 19:
                    return float(after_comm[19])
            except Exception:
                pass
        return 1.0


def _save_managed_state(pid: int, create_time: float | None, root: str) -> None:
    try:
        ensure_dirs()
        COMFY_STATE_PATH.write_text(
            json.dumps(
                {
                    "pid": int(pid),
                    "create_time": create_time,
                    "started_at": time.time(),
                    "root": root,
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
    except OSError:
        pass


def _clear_managed_state() -> None:
    try:
        if COMFY_STATE_PATH.exists():
            COMFY_STATE_PATH.unlink()
    except OSError:
        pass


def _load_alive_persisted_pid() -> int | None:
    """If Koma restarted while a previously managed ComfyUI process is still alive, recover its verified PID."""
    if not COMFY_STATE_PATH.is_file():
        return None
    try:
        data = json.loads(COMFY_STATE_PATH.read_text(encoding="utf-8"))
        pid = int(data.get("pid") or 0)
        saved_ct = data.get("create_time")
    except Exception:
        _clear_managed_state()
        return None
    if pid <= 0:
        _clear_managed_state()
        return None
    live_ct = _get_process_create_time(pid)
    if live_ct is None:
        _clear_managed_state()
        return None
    if saved_ct is not None and abs(float(live_ct) - float(saved_ct)) > 1e-3:
        # PID was recycled by the OS for a different process
        _clear_managed_state()
        return None
    return pid


def is_local_comfyui_url(raw_url: str) -> bool:
    """Return True only if comfyui_url targets this local machine (loopback / localhost)."""
    parsed = urlparse((raw_url or "http://127.0.0.1:8188").strip())
    host = (parsed.hostname or "").strip().lower().strip("[]")
    if host in ("", "localhost", "127.0.0.1", "::1", "0.0.0.0"):
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def probe_comfyui_reachable(raw_url: str, timeout: float = 1.0) -> bool:
    """Synchronous lightweight health probe for ComfyUI (used by tray / sync callers)."""
    base = (raw_url or "http://127.0.0.1:8188").strip().rstrip("/")
    try:
        r = httpx.get(f"{base}/system_stats", trust_env=False, timeout=timeout)
        return r.status_code == 200
    except Exception:
        return False


def _is_portable_root(root: Path) -> bool:
    return (root / "python_embeded" / "python.exe").is_file() and (root / "ComfyUI" / "main.py").is_file()


def _find_venv_python(root: Path) -> Path | None:
    for rel in (
        Path(".venv") / "Scripts" / "python.exe",
        Path("venv") / "Scripts" / "python.exe",
        Path(".venv") / "bin" / "python",
        Path("venv") / "bin" / "python",
    ):
        cand = root / rel
        if cand.is_file():
            return cand
    return None


def _is_standard_root(root: Path) -> bool:
    return (root / "main.py").is_file() and (
        _find_venv_python(root) is not None or (root.parent / "python_embeded" / "python.exe").is_file()
    )


def resolve_comfyui_root(settings: dict[str, str] | None = None) -> Path | None:
    """Resolve ComfyUI portable or standard root directory from explicit setting or inferred paths."""
    cfg = settings if settings is not None else get_settings()
    candidates: list[Path] = []

    explicit = (cfg.get("comfyui_root_dir") or "").strip()
    if explicit:
        candidates.append(Path(explicit).expanduser())

    # Infer from comfyui_output_dir or shared_models_root (e.g. .../ComfyUI_windows_portable/ComfyUI/output)
    for key in ("comfyui_output_dir", "shared_models_root"):
        raw = (cfg.get(key) or "").strip()
        if not raw:
            continue
        p = Path(raw).expanduser()
        for ancestor in (p, p.parent, p.parent.parent, p.parent.parent.parent):
            if ancestor and ancestor not in candidates:
                candidates.append(ancestor)

    for cand in candidates:
        try:
            if not cand.exists() or not cand.is_dir():
                continue
            if _is_portable_root(cand):
                return cand.resolve()
            if _is_standard_root(cand):
                # If user pointed at .../ComfyUI_windows_portable/ComfyUI, normalize to portable root
                if _is_portable_root(cand.parent):
                    return cand.parent.resolve()
                return cand.resolve()
        except OSError:
            continue
    return None


def _build_launch_command(root: Path, settings: dict[str, str]) -> tuple[list[str], Path]:
    """Return (argv, cwd) for launching ComfyUI headless in the background."""
    extra_raw = (settings.get("comfyui_launch_args") or "").strip()
    extra_args: list[str] = []
    if extra_raw:
        try:
            extra_args = shlex.split(extra_raw, posix=(os.name != "nt"))
        except ValueError:
            extra_args = extra_raw.split()

    if _is_portable_root(root):
        python_exe = root / "python_embeded" / "python.exe"
        main_py = root / "ComfyUI" / "main.py"
        argv = [str(python_exe), "-s", str(main_py)]
        cwd = root
    else:
        venv_py = _find_venv_python(root)
        if venv_py is None:
            raise RuntimeError(f"未在 {root} 找到可用的 Python 环境（python_embeded 或 .venv/venv）")
        main_py = root / "main.py"
        if not main_py.is_file():
            raise RuntimeError(f"未在 {root} 找到 ComfyUI 入口文件 main.py")
        argv = [str(venv_py), str(main_py)]
        cwd = root

    argv.extend(extra_args)

    # Prevent ComfyUI from popping up a browser tab automatically unless user explicitly asked for --auto-launch
    if "--auto-launch" not in argv and "--disable-auto-launch" not in argv:
        argv.append("--disable-auto-launch")

    # Sync --port with configured comfyui_url if user didn't explicitly specify --port
    if "--port" not in argv:
        parsed = urlparse((settings.get("comfyui_url") or "http://127.0.0.1:8188").strip())
        if parsed.port and parsed.port != 8188:
            argv.extend(["--port", str(parsed.port)])

    return argv, cwd


def _cleanup_finished_proc_locked() -> None:
    global _managed_proc, _last_error, _log_file_handle
    if _managed_proc is None:
        return
    ret = _managed_proc.poll()
    if ret is not None:
        if ret != 0:
            _last_error = f"ComfyUI 进程异常退出（退出码 {ret}），请查看后台日志。"
        _managed_proc = None
        _clear_managed_state()
        if _log_file_handle is not None:
            try:
                _log_file_handle.close()
            except Exception:
                pass
            _log_file_handle = None


def _get_active_managed_pid_locked() -> int | None:
    _cleanup_finished_proc_locked()
    if _managed_proc is not None and _managed_proc.poll() is None:
        return int(_managed_proc.pid)
    return _load_alive_persisted_pid()


def get_launcher_status(connected: bool, settings: dict[str, str] | None = None) -> dict[str, Any]:
    cfg = settings if settings is not None else get_settings()
    comfy_url = (cfg.get("comfyui_url") or "http://127.0.0.1:8188").strip()
    local_target = is_local_comfyui_url(comfy_url)
    root = resolve_comfyui_root(cfg) if local_target else None
    with _lock:
        pid = _get_active_managed_pid_locked()
        alive = pid is not None
        # Only report starting when target URL is local (remote URLs would otherwise stay stuck in starting)
        starting = alive and local_target and not connected
        return {
            "configured": (root is not None) and local_target,
            "resolved_root": str(root) if root is not None else "",
            "managed": alive,
            "pid": pid,
            "starting": starting,
            "log_path": str(COMFY_LOG_PATH),
            "last_error": "" if connected else _last_error,
        }


def start_comfyui_background(already_connected: bool | None = None) -> dict[str, Any]:
    global _managed_proc, _started_at, _last_error, _log_file_handle
    settings = get_settings()
    comfy_url = (settings.get("comfyui_url") or "http://127.0.0.1:8188").strip()

    if not is_local_comfyui_url(comfy_url):
        raise RuntimeError(
            f"当前 ComfyUI 地址（{comfy_url}）指向远端主机，无法在本机后台启动；如需本地启动请先在「引擎与存储」将地址改为 http://127.0.0.1:8188。"
        )

    if already_connected is None:
        already_connected = probe_comfyui_reachable(comfy_url, timeout=1.0)

    root = resolve_comfyui_root(settings)

    with _lock:
        existing_pid = _get_active_managed_pid_locked()
        if already_connected:
            _last_error = ""
            return {
                "ok": True,
                "already_running": True,
                "starting": False,
                "managed": existing_pid is not None,
                "pid": existing_pid,
                "resolved_root": str(root) if root else "",
                "log_path": str(COMFY_LOG_PATH),
                "message": "ComfyUI 已经在运行中",
            }

        if existing_pid is not None:
            return {
                "ok": True,
                "already_running": False,
                "starting": True,
                "managed": True,
                "pid": existing_pid,
                "resolved_root": str(root) if root else "",
                "log_path": str(COMFY_LOG_PATH),
                "message": "ComfyUI 后台正在启动中，请稍候…",
            }

        if root is None:
            raise RuntimeError(
                "未自动检测到 ComfyUI 安装目录，请前往「引擎与存储」填写 ComfyUI 安装根目录（例如 C:\\AI\\...\\ComfyUI_windows_portable）。"
            )

        argv, cwd = _build_launch_command(root, settings)
        ensure_dirs()
        if _log_file_handle is not None:
            try:
                _log_file_handle.close()
            except Exception:
                pass
            _log_file_handle = None

        log_f = COMFY_LOG_PATH.open("w", encoding="utf-8", errors="replace", buffering=1)
        log_f.write(f"[Koma Launcher] Starting ComfyUI at {time.strftime('%Y-%m-%d %H:%M:%S')}\n")
        log_f.write(f"[Koma Launcher] CWD: {cwd}\n")
        log_f.write(f"[Koma Launcher] CMD: {' '.join(argv)}\n\n")
        log_f.flush()

        popen_kwargs: dict[str, Any] = {
            "cwd": str(cwd),
            "stdout": log_f,
            "stderr": subprocess.STDOUT,
            "stdin": subprocess.DEVNULL,
            "close_fds": True,
        }
        if os.name == "nt":
            creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000) | getattr(
                subprocess, "CREATE_NEW_PROCESS_GROUP", 0x00000200
            )
            popen_kwargs["creationflags"] = creationflags
        else:
            popen_kwargs["start_new_session"] = True

        try:
            proc = subprocess.Popen(argv, **popen_kwargs)
        except Exception as exc:
            log_f.close()
            _last_error = f"启动失败: {exc}"
            raise RuntimeError(_last_error) from exc

        _managed_proc = proc
        _started_at = time.time()
        _last_error = ""
        _log_file_handle = log_f
        _save_managed_state(int(proc.pid), _get_process_create_time(int(proc.pid)), str(root))

        return {
            "ok": True,
            "already_running": False,
            "starting": True,
            "managed": True,
            "pid": int(proc.pid),
            "resolved_root": str(root),
            "log_path": str(COMFY_LOG_PATH),
            "message": "已在后台静默启动 ComfyUI，通常需要 10~30 秒完成初始化",
        }


def stop_comfyui_background() -> dict[str, Any]:
    global _managed_proc, _last_error, _log_file_handle
    with _lock:
        pid = _get_active_managed_pid_locked()
        if pid is None:
            _clear_managed_state()
            return {
                "ok": True,
                "stopped": False,
                "message": "当前没有由 Koma 启动的 ComfyUI 后台进程",
            }
        try:
            if os.name == "nt":
                subprocess.run(
                    ["taskkill", "/PID", str(pid), "/T", "/F"],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000),
                    timeout=10,
                    check=False,
                )
            else:
                if _managed_proc is not None and int(_managed_proc.pid) == pid:
                    _managed_proc.terminate()
                    try:
                        _managed_proc.wait(timeout=6)
                    except subprocess.TimeoutExpired:
                        _managed_proc.kill()
                else:
                    import signal

                    try:
                        os.killpg(pid, signal.SIGTERM)
                    except OSError:
                        try:
                            os.kill(pid, signal.SIGTERM)
                        except OSError:
                            pass
        except Exception as exc:
            raise RuntimeError(f"停止 ComfyUI 后台进程失败: {exc}") from exc
        finally:
            _managed_proc = None
            _last_error = ""
            _clear_managed_state()
            if _log_file_handle is not None:
                try:
                    _log_file_handle.close()
                except Exception:
                    pass
                _log_file_handle = None

        return {
            "ok": True,
            "stopped": True,
            "pid": pid,
            "message": f"已停止 ComfyUI 后台进程 (PID {pid})",
        }


def read_comfyui_log(tail_lines: int = 80) -> dict[str, Any]:
    if not COMFY_LOG_PATH.exists():
        return {"exists": False, "path": str(COMFY_LOG_PATH), "content": ""}
    try:
        lines = COMFY_LOG_PATH.read_text(encoding="utf-8", errors="replace").splitlines()
        tail = "\n".join(lines[-max(10, min(tail_lines, 400)):])
        return {"exists": True, "path": str(COMFY_LOG_PATH), "content": tail}
    except OSError as exc:
        return {"exists": False, "path": str(COMFY_LOG_PATH), "content": f"读取日志失败: {exc}"}
