@echo off
rem Double-click to open the Factory Console. Installs and builds on first use.
cd /d "%~dp0"
if not exist api\node_modules call npm --prefix api install || goto :fail
if not exist web\node_modules call npm --prefix web install || goto :fail
if not exist web\dist\web\browser\index.html call npm --prefix web run build || goto :fail
start "" http://localhost:4310
call npm --prefix api start
goto :eof
:fail
echo.
echo Setup failed - see the messages above.
pause
