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

if [ -z "${KOMA_PORT:-}" ]; then
  if KOMA_PORT="$(.venv/bin/python backend/server.py --host 127.0.0.1 --find-port)"; then
    if [ "$KOMA_PORT" != "7890" ]; then
      echo "[Notice] Port 7890 is unavailable. Using port ${KOMA_PORT}..."
    fi
  else
    echo "[ERROR] No available local port found (tried 7890 and 17890-17899)."
    echo "        Please set KOMA_PORT manually, e.g.: KOMA_PORT=18080 ./start.sh"
    exit 1
  fi
fi
export KOMA_PORT

echo "[3/3] Starting Koma Workbench on http://127.0.0.1:${KOMA_PORT} ..."
exec .venv/bin/python backend/server.py --host 127.0.0.1 --open
