@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo Starting Koma in DEV mode (Backend :7890 + Vite HMR :5173)...
start "Koma Backend" cmd /k ".venv\Scripts\python.exe backend\server.py --host 127.0.0.1 --port 7890 --reload"
cd frontend
if not exist "node_modules" call npm install
call npm run dev
