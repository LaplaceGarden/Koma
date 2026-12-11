@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion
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

if not defined KOMA_PORT (
    for /f "usebackq delims=" %%P in (`".venv\Scripts\python.exe" backend\server.py --host 127.0.0.1 --find-port`) do set "KOMA_PORT=%%P"
    if not defined KOMA_PORT (
        echo [ERROR] No available local port found ^(tried 17890-17899^).
        echo         Please set KOMA_PORT manually, e.g.: set KOMA_PORT=18080
        pause
        exit /b 1
    )
    if not "!KOMA_PORT!"=="17890" (
        echo [Notice] Port 17890 is unavailable. Using port !KOMA_PORT!...
    )
)

echo Starting Koma in DEV mode (Backend :%KOMA_PORT% + Vite HMR :5173)...
start "Koma Backend" cmd /k ".venv\Scripts\python.exe backend\server.py --host 127.0.0.1 --port %KOMA_PORT% --reload"
cd frontend
if not exist "node_modules" call npm install
call npm run dev
