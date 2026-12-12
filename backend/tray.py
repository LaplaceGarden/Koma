from __future__ import annotations

import argparse
import os
import sys
import threading
import time
import webbrowser
from pathlib import Path
from typing import Any

# Ensure backend dir is on sys.path regardless of cwd
BACKEND_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = BACKEND_DIR.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from server import DEFAULT_PORT, FALLBACK_PORTS, find_available_port  # noqa: E402


def _setup_headless_logging() -> Path:
    """When launched via pythonw.exe, sys.stdout/stderr are None; redirect cleanly to data/koma-tray.log."""
    data_dir = Path(os.environ.get("KOMA_DATA_DIR", str(PROJECT_ROOT / "data"))).resolve()
    data_dir.mkdir(parents=True, exist_ok=True)
    log_path = data_dir / "koma-tray.log"
    if sys.stdout is None or sys.stderr is None:
        log_file = log_path.open("a", encoding="utf-8", buffering=1)
        if sys.stdout is None:
            sys.stdout = log_file  # type: ignore[assignment]
        if sys.stderr is None:
            sys.stderr = log_file  # type: ignore[assignment]
    return log_path


def _find_existing_koma_url(host: str, ports: tuple[int, ...]) -> str | None:
    """If Koma is already running locally, return its URL so we open it instead of spawning a duplicate."""
    import httpx

    probe_host = "127.0.0.1" if host in ("", "0.0.0.0") else host
    for port in ports:
        url = f"http://{probe_host}:{port}"
        try:
            r = httpx.get(f"{url}/api/health", trust_env=False, timeout=0.6)
            if r.status_code == 200 and r.json().get("app") == "koma":
                return url
        except Exception:
            continue
    return None


def _build_tray_icon() -> Any:
    """Load the anime Frieren tray icon asset (with fallback to drawn KM badge)."""
    from PIL import Image, ImageDraw, ImageFont

    asset_path = BACKEND_DIR / "app" / "assets" / "tray_icon.png"
    if asset_path.is_file():
        try:
            with Image.open(asset_path) as raw:
                return raw.convert("RGBA").resize((64, 64), Image.Resampling.LANCZOS)
        except Exception:
            pass

    size = 64
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    # Rounded square in Koma pink (#f92672) with subtle dark border
    draw.rounded_rectangle([2, 2, size - 3, size - 3], radius=14, fill=(249, 38, 114, 255), outline=(35, 36, 30, 255), width=2)
    font = None
    for candidate in ("C:/Windows/Fonts/segoeuib.ttf", "C:/Windows/Fonts/arialbd.ttf"):
        if Path(candidate).exists():
            try:
                font = ImageFont.truetype(candidate, 28)
                break
            except Exception:
                pass
    if font is None:
        font = ImageFont.load_default()
    text = "KM"
    bbox = draw.textbbox((0, 0), text, font=font)
    tw = bbox[2] - bbox[0]
    th = bbox[3] - bbox[1]
    tx = (size - tw) // 2 - bbox[0]
    ty = (size - th) // 2 - bbox[1]
    draw.text((tx, ty), text, fill=(255, 255, 255, 255), font=font)
    return img


def _wait_ready_and_open(url: str) -> None:
    import httpx

    for _ in range(40):
        try:
            r = httpx.get(f"{url}/api/health", trust_env=False, timeout=0.5)
            if r.status_code == 200 and r.json().get("app") == "koma":
                break
        except Exception:
            pass
        time.sleep(0.25)
    try:
        webbrowser.open(url)
    except Exception:
        pass


def main() -> None:
    log_path = _setup_headless_logging()

    parser = argparse.ArgumentParser(description="Koma System Tray Launcher")
    parser.add_argument("--host", default=os.environ.get("KOMA_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("KOMA_PORT", str(DEFAULT_PORT))))
    parser.add_argument("--open", dest="open_browser", action="store_true", help="Open browser once ready")
    args = parser.parse_args()

    # Single-instance check: if Koma is already running, just open its tab and exit
    existing_url = _find_existing_koma_url(args.host, (args.port, *FALLBACK_PORTS))
    if existing_url:
        try:
            webbrowser.open(existing_url)
        except Exception:
            pass
        return

    port = find_available_port(args.host, preferred=args.port)
    if port is None:
        print("[Koma Tray] No available local port found (17890-17899).")
        sys.exit(1)

    os.environ["KOMA_HOST"] = str(args.host)
    os.environ["KOMA_PORT"] = str(port)
    browse_host = "127.0.0.1" if args.host in ("", "0.0.0.0", "::") else args.host
    url = f"http://{browse_host}:{port}"

    import pystray
    import uvicorn

    # Disable uvicorn's default TTY color formatter when running headless under pythonw.exe
    config = uvicorn.Config(
        "app.main:app",
        host=args.host,
        port=port,
        log_level="warning",
        use_colors=False,
    )
    server = uvicorn.Server(config)
    # Prevent uvicorn from trying to register signal handlers on a non-main thread
    server.install_signal_handlers = lambda: None  # type: ignore[method-assign]

    server_thread = threading.Thread(target=server.run, name="koma-uvicorn", daemon=True)
    server_thread.start()

    if args.open_browser:
        threading.Thread(target=_wait_ready_and_open, args=(url,), daemon=True).start()

    data_dir = Path(os.environ.get("KOMA_DATA_DIR", str(PROJECT_ROOT / "data"))).resolve()

    def on_open_koma(_icon: Any, _item: Any) -> None:
        webbrowser.open(url)

    def on_open_comfy(_icon: Any, _item: Any) -> None:
        try:
            from app.db import get_settings

            comfy_url = get_settings().get("comfyui_url", "http://127.0.0.1:8188")
        except Exception:
            comfy_url = "http://127.0.0.1:8188"
        webbrowser.open(comfy_url)

    def on_open_data_dir(_icon: Any, _item: Any) -> None:
        try:
            os.startfile(str(data_dir))
        except Exception:
            pass

    def on_open_log(_icon: Any, _item: Any) -> None:
        try:
            if not log_path.exists():
                log_path.touch()
            os.startfile(str(log_path))
        except Exception:
            pass

    def on_start_comfy_bg(_icon: Any, _item: Any) -> None:
        def _worker() -> None:
            try:
                from app.comfy_launcher import start_comfyui_background

                start_comfyui_background()
            except Exception as exc:
                print(f"[Koma Tray] Start ComfyUI failed: {exc}")

        threading.Thread(target=_worker, name="koma-start-comfy", daemon=True).start()

    def on_stop_comfy_bg(_icon: Any, _item: Any) -> None:
        try:
            from app.comfy_launcher import stop_comfyui_background

            stop_comfyui_background()
        except Exception as exc:
            print(f"[Koma Tray] Stop ComfyUI failed: {exc}")

    def on_quit(icon: Any, _item: Any) -> None:
        try:
            from app.comfy_launcher import stop_comfyui_background

            stop_comfyui_background()
        except Exception as exc:
            print(f"[Koma Tray] Stop ComfyUI on quit failed: {exc}")
        server.should_exit = True
        icon.stop()

    menu = pystray.Menu(
        pystray.MenuItem(f"打开 Koma 工作台 (:{port})", on_open_koma, default=True),
        pystray.MenuItem("打开 ComfyUI 页面", on_open_comfy),
        pystray.MenuItem("启动 ComfyUI 后台", on_start_comfy_bg),
        pystray.MenuItem("停止 ComfyUI 后台", on_stop_comfy_bg),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem("打开数据目录 (data/)", on_open_data_dir),
        pystray.MenuItem("查看运行日志", on_open_log),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem("退出 Koma", on_quit),
    )

    def _on_tray_ready(ic: Any) -> None:
        ic.visible = True

    icon = pystray.Icon(
        name="koma_workbench",
        icon=_build_tray_icon(),
        title=f"Koma 工作台 ({url})",
        menu=menu,
    )
    icon.run(setup=_on_tray_ready)

    # Wait briefly for uvicorn graceful shutdown
    server_thread.join(timeout=3.0)


if __name__ == "__main__":
    main()
