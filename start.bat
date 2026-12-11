@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion

cd /d "%~dp0"

echo.
echo ========================================================
echo   Koma — Local AI Image Workbench (Windows Launcher)
echo   Zero VRAM overhead ^| Zero-copy disk indexing
echo ========================================================
echo.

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

echo [2/3] Checking minimal backend dependencies...
.venv\Scripts\python.exe -c "import fastapi, uvicorn, PIL, httpx, websockets" >nul 2>nul
if errorlevel 1 (
    echo Installing Python dependencies ^(~25MB, no PyTorch/CUDA^)...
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
    if not exist "node_modules" call npm install
    call npm run build
    popd
)

if not defined KOMA_PORT (
    for /f "usebackq delims=" %%P in (`".venv\Scripts\python.exe" backend\server.py --host 127.0.0.1 --find-port`) do set "KOMA_PORT=%%P"
    if not defined KOMA_PORT (
        echo [ERROR] No available local port found ^(tried 7890 and 17890-17899^).
        echo         Please set KOMA_PORT manually, e.g.: set KOMA_PORT=18080
        pause
        exit /b 1
    )
    if not "!KOMA_PORT!"=="7890" (
        echo [Notice] Port 7890 is unavailable. Using port !KOMA_PORT!...
    )
)

echo [3/3] Starting Koma Workbench on http://127.0.0.1:%KOMA_PORT% ...
echo       Tip: Keep this window open while using Koma. Press Ctrl+C to stop.
echo.
.venv\Scripts\python.exe backend\server.py --host 127.0.0.1 --open
set "KOMA_EXIT_CODE=%errorlevel%"
pause
exit /b %KOMA_EXIT_CODE%
