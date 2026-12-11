from __future__ import annotations

import argparse
import os
import socket
import sys
import threading
import time
import webbrowser
from pathlib import Path

# Ensure backend dir is on sys.path regardless of cwd
BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

DEFAULT_PORT = 17890
FALLBACK_PORTS = tuple(range(17891, 17900))


def is_port_available(host: str, port: int) -> bool:
    """
    Check whether a local TCP port is safe to bind without colliding with an existing listener.
    1) Probe with connect_ex first so wildcard listeners (0.0.0.0 / [::] dual-stack, e.g. Clash
       with Allow LAN enabled) are detected on Windows where a more-specific 127.0.0.1 bind
       would otherwise succeed and hijack local traffic.
    2) Probe with bind (+ SO_EXCLUSIVEADDRUSE on Windows) to catch excluded port ranges and
       other OS-level bind restrictions.
    """
    probe_host = "127.0.0.1" if host in ("", "0.0.0.0") else host
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as conn:
            conn.settimeout(0.2)
            if conn.connect_ex((probe_host, port)) == 0:
                return False
    except OSError:
        pass

    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            sock.bind((host, port))
        return True
    except OSError:
        return False


def find_available_port(
    host: str = "127.0.0.1",
    preferred: int = DEFAULT_PORT,
    fallbacks: tuple[int, ...] = FALLBACK_PORTS,
) -> int | None:
    seen: set[int] = set()
    for port in (preferred, *fallbacks):
        if port in seen:
            continue
        seen.add(port)
        if is_port_available(host, port):
            return port
    return None


def _open_browser_later(url: str) -> None:
    time.sleep(1.2)
    try:
        webbrowser.open(url)
    except Exception:
        pass


def main() -> None:
    parser = argparse.ArgumentParser(description="Koma — Lightweight Local AI Image Workbench")
    parser.add_argument("--host", default=os.environ.get("KOMA_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("KOMA_PORT", str(DEFAULT_PORT))))
    parser.add_argument("--reload", action="store_true", help="Enable auto-reload for development")
    parser.add_argument("--open", dest="open_browser", action="store_true", help="Open browser automatically")
    parser.add_argument(
        "--find-port",
        action="store_true",
        help="Print the first available port (preferred then fallback range) and exit",
    )
    args = parser.parse_args()

    if args.find_port:
        chosen = find_available_port(args.host, preferred=args.port)
        if chosen is None:
            sys.exit(1)
        print(chosen)
        return

    import uvicorn  # noqa: E402

    # Sync CLI --host / --port to env BEFORE importing app.main so CORS & local origin guard match!
    os.environ["KOMA_HOST"] = str(args.host)
    os.environ["KOMA_PORT"] = str(args.port)
    if args.reload:
        os.environ["KOMA_DEV"] = "1"

    browse_host = "127.0.0.1" if args.host in ("", "0.0.0.0", "::") else args.host
    url = f"http://{browse_host}:{args.port}"
    print(f"\n  Koma Workbench running at {url}")
    print("  Zero VRAM overhead | Zero-copy disk indexing | Press Ctrl+C to stop.\n")

    if args.open_browser:
        threading.Thread(target=_open_browser_later, args=(url,), daemon=True).start()

    uvicorn.run(
        "app.main:app",
        host=args.host,
        port=args.port,
        reload=args.reload,
        log_level="info",
    )


if __name__ == "__main__":
    main()
