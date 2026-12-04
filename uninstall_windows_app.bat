@echo off
chcp 65001 > nul
rem 스코어메이트 지우기 (시작 메뉴·바탕화면 아이콘과 %LOCALAPPDATA%\ScoreMate 폴더)
rem 악보 보관함(%USERPROFILE%\.scoremate)은 지우지 않아요.
rem 이 파일이 지울 폴더 안에 있을 수도 있어서, 임시 폴더로 옮긴 뒤 한 덩어리 ( ) 로 실행해요.
rem (cmd는 괄호 덩어리를 미리 다 읽어 두므로 실행 중에 이 파일이 지워져도 괜찮아요)
set "PSEXE=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%PSEXE%" set "PSEXE=powershell"
cd /d "%TEMP%"
(
  "%PSEXE%" -NoProfile -ExecutionPolicy Bypass -File "%~dp0install_windows_app.ps1" -Uninstall
  pause
  exit /b
)
