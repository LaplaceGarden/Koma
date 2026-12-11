@echo off
chcp 65001 >nul
cd /d "%~dp0"

if not exist ".venv\Scripts\python.exe" (
    echo [Setup] Creating Python virtual environment ^(.venv^)...
    python -m venv .venv
    if errorlevel 1 (
        echo [ERROR] Failed to create .venv. Please ensure Python 3.9+ is installed.
        pause
        exit /b 1
    )
)

.venv\Scripts\python.exe -c "import fastapi, uvicorn, PIL, httpx, websockets" >nul 2>nul
if errorlevel 1 (
    echo [Setup] Installing backend dependencies...
    .venv\Scripts\pip.exe install -r backend\requirements.txt
    if errorlevel 1 (
        echo [ERROR] Failed to install backend dependencies.
        pause
        exit /b 1
    )
)

echo Starting Koma in DEV mode (Backend :7890 + Vite HMR :5173)...
start "Koma Backend" cmd /k ".venv\Scripts\python.exe backend\server.py --host 127.0.0.1 --port 7890 --reload"
cd frontend
if not exist "node_modules" call npm install
call npm run dev
