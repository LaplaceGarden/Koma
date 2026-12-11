from __future__ import annotations

import argparse
import os
import sys
import threading
import time
import webbrowser
from pathlib import Path

# Ensure backend dir is on sys.path regardless of cwd
BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import uvicorn  # noqa: E402


def _open_browser_later(url: str) -> None:
    time.sleep(1.2)
    try:
        webbrowser.open(url)
    except Exception:
        pass


def main() -> None:
    parser = argparse.ArgumentParser(description="Koma — Lightweight Local AI Image Workbench")
    parser.add_argument("--host", default=os.environ.get("KOMA_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("KOMA_PORT", "7890")))
    parser.add_argument("--reload", action="store_true", help="Enable auto-reload for development")
    parser.add_argument("--open", dest="open_browser", action="store_true", help="Open browser automatically")
    args = parser.parse_args()

    # Sync CLI --host / --port to env BEFORE importing app.main so CORS & local origin guard match!
    os.environ["KOMA_HOST"] = str(args.host)
    os.environ["KOMA_PORT"] = str(args.port)

    url = f"http://{args.host}:{args.port}"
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
