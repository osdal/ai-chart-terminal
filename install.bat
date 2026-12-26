@echo off
chcp 866 >nul
cd /d "%~dp0"
set RESTART=

git --version >nul 2>&1
if errorlevel 1 call :offer "Git for Windows" Git.Git
python -c "" >nul 2>&1
if errorlevel 1 call :offer "Python" Python.Python.3.12
docker --version >nul 2>&1
if errorlevel 1 call :offer "Docker Desktop" Docker.DockerDesktop

if defined RESTART goto restart

docker info >nul 2>&1
if errorlevel 1 goto nodocker

set "BASH=%ProgramFiles%\Git\bin\bash.exe"
if not exist "%BASH%" set "BASH=%LocalAppData%\Programs\Git\bin\bash.exe"
"%BASH%" -c "sed -i 's/\r$//' install.sh && bash install.sh"
pause
exit /b

:offer
echo.
echo Не установлена программа: %~1
set ANS=
set /p ANS=Установить сейчас? [y/n]: 
set RESTART=1
if /i not "%ANS%"=="y" goto :eof
winget install -e --id %2
if errorlevel 1 echo Не получилось. Установите %~1 вручную.
goto :eof

:restart
echo.
echo После установки программ перезагрузите компьютер и запустите install.bat снова.
pause
exit /b 1

:nodocker
echo Запустите Docker Desktop, дождитесь загрузки и запустите install.bat снова.
pause
exit /b 1
