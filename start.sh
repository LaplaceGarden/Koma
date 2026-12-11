#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if [ ! -x ".venv/bin/python" ]; then
  echo "[1/3] Creating Python virtual environment (.venv)..."
  python3 -m venv .venv
fi

if ! .venv/bin/python -c "import fastapi, uvicorn, PIL, httpx, websockets" >/dev/null 2>&1; then
  echo "[2/3] Installing minimal backend dependencies..."
  .venv/bin/pip install -r backend/requirements.txt
fi

if [ ! -f "frontend/dist/index.html" ]; then
  echo "[2.5/3] Building frontend bundle..."
  (cd frontend && { [ -d node_modules ] || npm install; } && npm run build)
fi

echo "[3/3] Starting Koma Workbench on http://127.0.0.1:7890 ..."
exec .venv/bin/python backend/server.py --host 127.0.0.1 --port 7890 --open
