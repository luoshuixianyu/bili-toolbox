@echo off
setlocal
set FW=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319
if not exist "%FW%\csc.exe" set FW=%WINDIR%\Microsoft.NET\Framework\v4.0.30319
if not exist "%FW%\csc.exe" (
  echo csc.exe not found. Please install .NET Framework 4.x.
  pause
  exit /b 1
)

set OUT=%~dp0..\BiliHubTray.exe
"%FW%\csc.exe" /nologo /target:winexe /platform:anycpu /optimize+ /codepage:65001 /utf8output ^
  /out:"%OUT%" ^
  /r:"%FW%\System.dll" ^
  /r:"%FW%\System.Core.dll" ^
  /r:"%FW%\System.Web.Extensions.dll" ^
  /r:"%FW%\System.Windows.Forms.dll" ^
  /r:"%FW%\System.Drawing.dll" ^
  "%~dp0BiliHubTray.cs"

if errorlevel 1 (
  echo.
  echo Build failed. If BiliHubTray.exe is running, exit it from the tray first.
  pause
  exit /b 1
)

echo Built: %OUT%