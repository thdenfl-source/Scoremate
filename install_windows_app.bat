@echo off
chcp 65001 > nul
rem 스코어메이트 — Windows 앱 설치 (시작 메뉴·바탕화면 아이콘). 더블클릭하세요.
rem 실제 설치는 install_windows_app.ps1 이 해요.
set "PSEXE=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%PSEXE%" set "PSEXE=powershell"
"%PSEXE%" -NoProfile -ExecutionPolicy Bypass -File "%~dp0install_windows_app.ps1"
pause
