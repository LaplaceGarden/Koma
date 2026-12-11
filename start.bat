@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion

cd /d "%~dp0"

set "CONSOLE_MODE=0"
if /i "%~1"=="--console" set "CONSOLE_MODE=1"

where python >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Python not found in PATH. Please install Python 3.9+ first.
    pause
    exit /b 1
)

if not exist ".venv\Scripts\python.exe" (
    echo [1/3] Creating lightweight Python virtual environment ^(.venv^)...
    python -m venv .venv
    if errorlevel 1 (
        echo [ERROR] Failed to create .venv.
        pause
        exit /b 1
    )
)

.venv\Scripts\python.exe -c "import fastapi, uvicorn, PIL, httpx, websockets, pystray" >nul 2>nul
if errorlevel 1 (
    echo [2/3] Installing minimal backend dependencies...
    .venv\Scripts\pip.exe install -r backend\requirements.txt
    if errorlevel 1 (
        echo [ERROR] Failed to install backend requirements.
        pause
        exit /b 1
    )
)

if not exist "frontend\dist\index.html" (
    echo [Notice] frontend\dist not found. Building frontend with Node.js...
    where npm >nul 2>nul
    if errorlevel 1 (
        echo [ERROR] Node.js / npm not found and frontend\dist is missing.
        pause
        exit /b 1
    )
    pushd frontend
    if not exist "node_modules" (
        call npm install
        if errorlevel 1 (
            popd
            echo [ERROR] npm install failed.
            pause
            exit /b 1
        )
    )
    call npm run build
    if errorlevel 1 (
        popd
        echo [ERROR] Frontend build failed.
        pause
        exit /b 1
    )
    popd
)

:: Default: launch silently into Windows system tray (no lingering cmd window)
if "%CONSOLE_MODE%"=="0" (
    if exist ".venv\Scripts\pythonw.exe" (
        start "" ".venv\Scripts\pythonw.exe" backend\tray.py --host 127.0.0.1 --open
        exit /b 0
    )
)

:: Console mode (or fallback when pythonw.exe is unavailable)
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

echo [Koma] Starting in console mode on http://127.0.0.1:!KOMA_PORT! ...
.venv\Scripts\python.exe backend\server.py --host 127.0.0.1 --port !KOMA_PORT! --open
set "KOMA_EXIT_CODE=!errorlevel!"
pause
exit /b !KOMA_EXIT_CODE!
