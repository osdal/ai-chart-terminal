@echo off
cd /d "%~dp0"
set "BASH=%ProgramFiles%\Git\bin\bash.exe"
if not exist "%BASH%" set "BASH=%LocalAppData%\Programs\Git\bin\bash.exe"
if not exist "%BASH%" (
  echo Git for Windows not found: https://git-scm.com/download/win
  pause
  exit /b 1
)
"%BASH%" -c "sed -i 's/\r$//' install.sh && bash install.sh"
pause
