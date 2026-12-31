@echo off
chcp 866 >nul
cd /d "%~dp0"
docker info >nul 2>&1
if not errorlevel 1 goto ready
echo Запускаю Docker Desktop...
start "" "%ProgramFiles%\Docker\Docker\Docker Desktop.exe"
set TRIES=0
:wait
ping -n 6 127.0.0.1 >nul
docker info >nul 2>&1
if not errorlevel 1 goto ready
set /a TRIES+=1
if %TRIES% lss 36 goto wait
goto fail

:ready
docker compose --profile testnet up -d api-live dashboard-live api-testnet
if errorlevel 1 goto fail
set "APP_DIR=%~dp0"
if exist "%APP_DIR%update_agent.py" powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath 'python' -ArgumentList 'update_agent.py' -WorkingDirectory $env:APP_DIR -WindowStyle Hidden" >nul 2>&1
echo Жду загрузки дашборда...
set TRIES=0
:page
curl -s -o nul http://localhost:5276
if not errorlevel 1 goto open
ping -n 3 127.0.0.1 >nul
set /a TRIES+=1
if %TRIES% lss 60 goto page
goto fail

:open
start "" http://localhost:5276
exit /b

:fail
echo Не удалось запустить программу. Проверьте Docker Desktop.
pause
exit /b 1
