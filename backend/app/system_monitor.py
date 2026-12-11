from __future__ import annotations

import os
import platform
import subprocess
from typing import Any


def _get_system_memory() -> dict[str, Any]:
    """Query host RAM usage with zero heavy dependencies (works on Windows, macOS, Linux)."""
    sys_name = platform.system()
    try:
        if sys_name == "Windows":
            import ctypes

            class MEMORYSTATUSEX(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("sullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]

            stat = MEMORYSTATUSEX()
            stat.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
            ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat))
            total = int(stat.ullTotalPhys)
            avail = int(stat.ullAvailPhys)
            used = max(0, total - avail)
            return {
                "total_bytes": total,
                "used_bytes": used,
                "available_bytes": avail,
                "percent": round((used / total) * 100, 1) if total else 0.0,
            }

        if sys_name == "Darwin":
            total_out = subprocess.check_output(["sysctl", "-n", "hw.memsize"], text=True, timeout=2).strip()
            total = int(total_out)
            vm_out = subprocess.check_output(["vm_stat"], text=True, timeout=2)
            page_size = 4096
            for line in vm_out.splitlines():
                if "page size of" in line:
                    try:
                        page_size = int(line.split("page size of")[1].split("bytes")[0].strip())
                    except ValueError:
                        pass
            stats: dict[str, int] = {}
            for line in vm_out.splitlines():
                if ":" in line:
                    k, v = line.split(":", 1)
                    v_clean = v.strip().rstrip(".")
                    if v_clean.isdigit():
                        stats[k.strip()] = int(v_clean)
            free_pages = stats.get("Pages free", 0) + stats.get("Pages speculative", 0) + stats.get("Pages inactive", 0)
            avail = min(total, free_pages * page_size)
            used = max(0, total - avail)
            return {
                "total_bytes": total,
                "used_bytes": used,
                "available_bytes": avail,
                "percent": round((used / total) * 100, 1) if total else 0.0,
            }

        # Linux /proc/meminfo
        if os.path.exists("/proc/meminfo"):
            info: dict[str, int] = {}
            with open("/proc/meminfo", "r", encoding="utf-8") as f:
                for line in f:
                    parts = line.split()
                    if len(parts) >= 2 and parts[1].isdigit():
                        info[parts[0].rstrip(":")] = int(parts[1]) * 1024
            total = info.get("MemTotal", 0)
            avail = info.get("MemAvailable", info.get("MemFree", 0))
            used = max(0, total - avail)
            return {
                "total_bytes": total,
                "used_bytes": used,
                "available_bytes": avail,
                "percent": round((used / total) * 100, 1) if total else 0.0,
            }
    except Exception:
        pass
    return {"total_bytes": 0, "used_bytes": 0, "available_bytes": 0, "percent": 0.0}


def _get_nvidia_gpu_stats() -> list[dict[str, Any]]:
    """Query NVIDIA GPU VRAM without loading CUDA/PyTorch (0 MB VRAM overhead)."""
    try:
        cmd = [
            "nvidia-smi",
            "--query-gpu=name,memory.used,memory.total,utilization.gpu,temperature.gpu",
            "--format=csv,noheader,nounits",
        ]
        creationflags = 0x08000000 if platform.system() == "Windows" else 0  # CREATE_NO_WINDOW
        out = subprocess.check_output(cmd, text=True, timeout=2, stderr=subprocess.DEVNULL, creationflags=creationflags)
        gpus: list[dict[str, Any]] = []
        for line in out.strip().splitlines():
            parts = [p.strip() for p in line.split(",")]
            if len(parts) >= 5:
                used_mb = float(parts[1])
                total_mb = float(parts[2])
                gpus.append({
                    "name": parts[0],
                    "vram_used_bytes": int(used_mb * 1024 * 1024),
                    "vram_total_bytes": int(total_mb * 1024 * 1024),
                    "vram_percent": round((used_mb / total_mb) * 100, 1) if total_mb > 0 else 0.0,
                    "gpu_util_percent": float(parts[3]) if parts[3].replace(".", "", 1).isdigit() else 0.0,
                    "temperature_c": float(parts[4]) if parts[4].replace(".", "", 1).isdigit() else None,
                })
        return gpus
    except Exception:
        return []


def get_process_rss_bytes() -> int:
    """Return this workbench server's own RAM footprint to prove ultra-low overhead."""
    try:
        sys_name = platform.system()
        if sys_name == "Windows":
            import ctypes

            class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
                _fields_ = [
                    ("cb", ctypes.c_ulong),
                    ("PageFaultCount", ctypes.c_ulong),
                    ("PeakWorkingSetSize", ctypes.c_size_t),
                    ("WorkingSetSize", ctypes.c_size_t),
                    ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                    ("PagefileUsage", ctypes.c_size_t),
                    ("PeakPagefileUsage", ctypes.c_size_t),
                ]

            counters = PROCESS_MEMORY_COUNTERS()
            counters.cb = ctypes.sizeof(PROCESS_MEMORY_COUNTERS)
            kernel32 = ctypes.windll.kernel32
            kernel32.GetCurrentProcess.restype = ctypes.c_void_p
            psapi = ctypes.windll.psapi
            psapi.GetProcessMemoryInfo.argtypes = [
                ctypes.c_void_p,
                ctypes.POINTER(PROCESS_MEMORY_COUNTERS),
                ctypes.c_ulong,
            ]
            handle = kernel32.GetCurrentProcess()
            psapi.GetProcessMemoryInfo(handle, ctypes.byref(counters), counters.cb)
            return int(counters.WorkingSetSize)
        if sys_name == "Linux" and os.path.exists("/proc/self/statm"):
            with open("/proc/self/statm", "r", encoding="utf-8") as f:
                parts = f.read().split()
                if len(parts) >= 2 and parts[1].isdigit():
                    return int(parts[1]) * os.sysconf("SC_PAGE_SIZE")
        import resource

        usage = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        # macOS reports bytes; Linux reports KiB (fallback)
        return int(usage if sys_name == "Darwin" else usage * 1024)
    except Exception:
        return 0


def get_system_telemetry(comfy_system_stats: dict[str, Any] | None = None) -> dict[str, Any]:
    gpus = _get_nvidia_gpu_stats()

    # If nvidia-smi isn't available locally (e.g. remote ComfyUI), fall back to ComfyUI /system_stats
    if not gpus and isinstance(comfy_system_stats, dict):
        for dev in comfy_system_stats.get("devices", []) or []:
            vram_total = int(dev.get("vram_total", 0))
            vram_free = int(dev.get("vram_free", 0))
            vram_used = max(0, vram_total - vram_free)
            if vram_total > 0:
                gpus.append({
                    "name": str(dev.get("name", "ComfyUI GPU")),
                    "vram_used_bytes": vram_used,
                    "vram_total_bytes": vram_total,
                    "vram_percent": round((vram_used / vram_total) * 100, 1),
                    "gpu_util_percent": None,
                    "temperature_c": None,
                })

    return {
        "platform": platform.system(),
        "python_version": platform.python_version(),
        "server_rss_bytes": get_process_rss_bytes(),
        "ram": _get_system_memory(),
        "gpus": gpus,
    }
