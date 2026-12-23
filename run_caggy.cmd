@echo off
setlocal
set "ROOT=%~dp0"
if not exist "%ROOT%.venv\Scripts\python.exe" (
  echo Missing .venv. Install Python and run: .venv\Scripts\python.exe -m pip install -r requirements.txt
  exit /b 1
)
"%ROOT%.venv\Scripts\python.exe" "%ROOT%scripts\play_caggy.py" %*
exit /b %errorlevel%
