@echo off
setlocal
cd /d "%~dp0"

tasklist /FI "IMAGENAME eq photocraft.exe" 2>NUL | find /I "photocraft.exe" >NUL
if errorlevel 1 (
  if exist "G:\gitky\photocraft\rj\photocraft.exe" (
    start "" "G:\gitky\photocraft\rj\photocraft.exe"
    timeout /t 2 /nobreak >NUL
  )
)

start "" "%~dp0node_modules\electron\dist\electron.exe" .
exit /b 0
