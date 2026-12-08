@echo off
chcp 65001 >nul
cd /d "%~dp0"

if not exist ".env" (
  copy ".env.example" ".env" >nul
  echo [NovelLens MySQL] Da tao file .env tu .env.example.
  echo Hay mo file server\.env de dien mat khau MySQL Workbench cua ban roi chay lai file nay!
  pause
  exit /b 0
)

if not exist "node_modules" (
  echo [NovelLens MySQL] Dang cai dat thu vien mysql2...
  call npm install
)

echo [NovelLens MySQL] Dang khoi dong Local DB Server...
call npm start
pause
