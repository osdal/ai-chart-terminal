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
if not errorlevel 1 goto ready

set "DD=%ProgramFiles%\Docker\Docker\Docker Desktop.exe"
if not exist "%DD%" goto nodocker
echo Запускаю Docker Desktop, это может занять несколько минут...
start "" "%DD%"
set TRIES=0
:wait
ping -n 6 127.0.0.1 >nul
docker info >nul 2>&1
if not errorlevel 1 goto ready
set /a TRIES+=1
if %TRIES% lss 36 goto wait
goto nodocker

:ready

echo.
echo Выберите папку установки в открывшемся окне.
set DEST=
for /f "usebackq delims=" %%i in (`powershell -NoProfile -STA -Command "Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.FolderBrowserDialog; $f.Description = 'Выберите папку для установки (Отмена - оставить текущую)'; $o = New-Object System.Windows.Forms.Form -Property @{TopMost=$true}; if ($f.ShowDialog($o) -eq 'OK') { $p = $f.SelectedPath; if ((Split-Path $p -Leaf) -ne 'ai-chart-terminal') { $p = Join-Path $p 'ai-chart-terminal' }; $p }"`) do set "DEST=%%i"
if not defined DEST goto run
set "DEST=%DEST:"=%"
if "%DEST:~-1%"=="\" set "DEST=%DEST%ai-chart-terminal"
if /i "%DEST%"=="%CD%" goto run
robocopy "%CD%" "%DEST%" /E /NFL /NDL /NJH /NJS /XD .git node_modules "%CD%\data" "%CD%\logs" "%DEST%" /XF .env.live
if errorlevel 8 goto copyfail
cd /d "%DEST%"
if errorlevel 1 goto copyfail
echo Программа установлена в %CD%

:run
set "BASH=%ProgramFiles%\Git\bin\bash.exe"
if not exist "%BASH%" set "BASH=%LocalAppData%\Programs\Git\bin\bash.exe"
"%BASH%" -c "sed -i 's/\r$//' install.sh && bash install.sh"
if errorlevel 1 goto done
set "APP_DIR=%CD%"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; $app=$env:APP_DIR; $d=[Environment]::GetFolderPath('Desktop'); if([string]::IsNullOrWhiteSpace($d)){$d=Join-Path $env:USERPROFILE 'Desktop'}; if(-not (Test-Path -LiteralPath $d)){New-Item -ItemType Directory -Force -Path $d|Out-Null}; $l=Join-Path $d 'AI Chart Terminal.lnk'; if(Test-Path -LiteralPath $l){Remove-Item -Force -LiteralPath $l -ErrorAction SilentlyContinue}; $s=(New-Object -ComObject WScript.Shell).CreateShortcut($l); $s.TargetPath=Join-Path $app 'start.bat'; $s.WorkingDirectory=$app; $s.Description='AI Chart Terminal'; $s.Save()"
if errorlevel 1 (echo Не удалось создать ярлык.) else echo Ярлык "AI Chart Terminal" обновлён на рабочем столе.
:done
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

:copyfail
echo Не удалось скопировать файлы. Выберите другую папку и запустите install.bat снова.
pause
exit /b 1
