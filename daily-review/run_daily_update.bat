@echo off
setlocal
cd /d "%~dp0.."
py -3.12 -B daily-review\run_daily_update.py %*
exit /b %errorlevel%
