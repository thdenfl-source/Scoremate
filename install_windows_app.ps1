# 스코어메이트 — Windows 앱 설치 (시작 메뉴·바탕화면 아이콘)
#
# 사용법: scoremate 폴더의 install_windows_app.bat 을 더블클릭
#         (지우기: uninstall_windows_app.bat → 이 스크립트를 -Uninstall 로 실행)
#
# 하는 일
#  1) 프로그램 파일을 %LOCALAPPDATA%\ScoreMate 로 복사
#     (설치 후에는 다운로드 폴더의 scoremate 폴더를 지워도 됩니다)
#  2) 필요한 구성요소(Python 패키지) 설치
#  3) 시작 메뉴와 바탕화면에 '스코어메이트' 아이콘 만들기
#     아이콘을 누르면 서버가 뒤에서(창 없이) 켜지고 브라우저가 열려요. (자세한 일은 server\launch.py)
#     이미 켜져 있으면 브라우저만 열어요. 브라우저 탭을 닫으면 3분 뒤 저절로 꺼져요.
#
# 주의: Windows PowerShell 5.1이 한글을 읽으려면 이 파일은 'UTF-8 (BOM 있음)'으로 저장해야 해요.
#       문자열 안에서 변수 바로 뒤에 한글을 붙이면 변수 이름으로 읽히므로 꼭 $($변수) 꼴로 써요.
param([switch]$Uninstall)

# 외부 프로그램(pip 등)이 경고를 내도 멈추지 않게 — 성공 여부는 종료 코드($LASTEXITCODE)로 확인
$ErrorActionPreference = 'Continue'

function Say([string]$Msg) { Write-Host ''; Write-Host "▶ $Msg" -ForegroundColor Cyan }
function Warn([string]$Msg) { Write-Host "  [!] $Msg" -ForegroundColor Yellow }
function Fail([string]$Msg) { Write-Host ''; Write-Host "[!] $Msg" -ForegroundColor Red; exit 1 }

if (-not $env:LOCALAPPDATA) { Fail 'LOCALAPPDATA 폴더를 찾지 못했어요. Windows 사용자 계정으로 로그인한 상태에서 실행해 주세요.' }

$Src = $PSScriptRoot
$Dest = Join-Path $env:LOCALAPPDATA 'ScoreMate'
$VenvDir = Join-Path $Dest '.venv'
$VPy = Join-Path $VenvDir 'Scripts\python.exe'
$VPyw = Join-Path $VenvDir 'Scripts\pythonw.exe'
$Launch = Join-Path $Dest 'server\launch.py'
$Ico = Join-Path $Dest 'scoremate.ico'
$LnkName = '스코어메이트.lnk'
$StartMenu = [Environment]::GetFolderPath('Programs')   # 시작 메뉴 (이 사용자)
$Desktop = [Environment]::GetFolderPath('Desktop')      # OneDrive로 옮겨진 바탕화면도 맞게 찾아 줌
$Library = Join-Path $env:USERPROFILE '.scoremate'

# 설치된 스코어메이트 끄기 (명령줄에 설치 폴더의 server\ 경로가 있거나, 설치 폴더의 파이썬으로 돈 것)
function Stop-ScoreMate {
    $needle = "$Dest\server\"
    $venvPrefix = "$VenvDir\"
    $procs = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        $_.ProcessId -ne $PID -and (
            ($_.CommandLine -and $_.CommandLine.IndexOf($needle, [StringComparison]::OrdinalIgnoreCase) -ge 0) -or
            ($_.ExecutablePath -and $_.ExecutablePath.StartsWith($venvPrefix, [StringComparison]::OrdinalIgnoreCase)))
    })
    if ($procs.Count -eq 0) { return }
    Write-Host '  켜져 있는 스코어메이트를 먼저 끌게요...'
    foreach ($p in $procs) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 2
}

# ═════════════ 지우기 (uninstall_windows_app.bat) ═════════════
if ($Uninstall) {
    # 지울 폴더 안에 머물러 있으면 폴더가 안 지워지므로 임시 폴더로 옮겨 감
    Set-Location -LiteralPath ([IO.Path]::GetTempPath())
    Say '스코어메이트 지우기'
    Stop-ScoreMate

    foreach ($dir in @($StartMenu, $Desktop)) {
        if (-not $dir) { continue }
        $lnk = Join-Path $dir $LnkName
        if (Test-Path -LiteralPath $lnk) {
            Remove-Item -LiteralPath $lnk -Force -ErrorAction SilentlyContinue
            if (Test-Path -LiteralPath $lnk) { Warn "아이콘을 지우지 못했어요: $($lnk)" }
            else { Write-Host "  아이콘을 지웠어요: $($lnk)" }
        }
    }

    # 안전 확인: LOCALAPPDATA 바로 아래의 ScoreMate 폴더만 지움
    $localFull = [IO.Path]::GetFullPath($env:LOCALAPPDATA).TrimEnd('\')
    $target = [IO.Path]::GetFullPath($Dest).TrimEnd('\')
    $safe = $target.EndsWith('\ScoreMate', [StringComparison]::OrdinalIgnoreCase) -and
            $target.StartsWith($localFull + '\', [StringComparison]::OrdinalIgnoreCase) -and
            ($target.Length -gt $localFull.Length + 1)
    if (-not $safe) { Fail "지울 폴더 경로가 이상해서 멈췄어요: $($target)" }

    if (Test-Path -LiteralPath $target) {
        $item = Get-Item -LiteralPath $target -Force
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            Fail "프로그램 폴더가 다른 곳에 연결된 링크라서 자동으로 지우지 않았어요. 직접 지워 주세요: $($target)"
        }
        Write-Host "  프로그램 폴더를 지우는 중이에요: $($target)"
        Remove-Item -LiteralPath $target -Recurse -Force -ErrorAction SilentlyContinue
        if (Test-Path -LiteralPath $target) { & cmd.exe /c rd /s /q "$target" 2>$null }
        if (Test-Path -LiteralPath $target) {
            Warn '쓰는 중인 파일이 있어서 일부를 지우지 못했어요. 컴퓨터를 다시 시작한 뒤 uninstall_windows_app.bat 을 한 번 더 실행하거나 이 폴더를 직접 지워 주세요:'
            Write-Host "      $($target)"
        }
    } else {
        Write-Host '  설치된 프로그램 폴더는 없어요. (이미 지워졌어요)'
    }

    Write-Host ''
    Write-Host '★ 스코어메이트를 지웠어요.' -ForegroundColor Green
    Write-Host '  · 악보 보관함은 지우지 않고 그대로 남겨 뒀어요. 다시 설치하면 그대로 이어서 쓸 수 있어요.'
    Write-Host "      보관함 위치: $($Library)"
    Write-Host '    완전히 지우고 싶으면 이 폴더도 직접 지워 주세요.'
    Write-Host '  · 휴대폰에서 받은 파일(다운로드\ScoreMate 폴더)도 그대로 있어요.'
    Write-Host '  · Audiveris(악보 인식 엔진)를 설치했다면 설정 → 앱에서 따로 지울 수 있어요.'
    exit 0
}

# ═════════════ 설치 ═════════════
if (-not $Src -or -not (Test-Path -LiteralPath (Join-Path $Src 'server\app.py'))) {
    Fail 'scoremate 폴더 안의 install_windows_app.bat 을 실행해 주세요. (zip 파일이면 먼저 [압축 풀기]를 한 뒤 실행해요)'
}

# ── 1. Python 확인 (py 런처 → python 순서, Microsoft Store 바로가기는 실제로 실행해 보고 걸러 냄) ──
Say 'Python 확인'
$verCheck = 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)'
$Py = $null
foreach ($cand in @(@{ Exe = 'py'; Pre = @('-3') }, @{ Exe = 'python'; Pre = @() })) {
    if (-not (Get-Command $cand.Exe -CommandType Application -ErrorAction SilentlyContinue)) { continue }
    $pre = $cand.Pre
    try { & $cand.Exe @pre -c $verCheck 2>$null | Out-Null } catch { continue }
    if ($LASTEXITCODE -eq 0) { $Py = $cand; break }
}
if (-not $Py) {
    Write-Host ''
    Write-Host '[!] Python 3.9 이상이 없어요. https://www.python.org/downloads/ 에서 설치해 주세요.' -ForegroundColor Red
    Write-Host '    설치 첫 화면에서 "Add Python to PATH" 를 꼭 체크하세요.'
    Write-Host '    (설정 → 앱 → 고급 앱 설정 → 앱 실행 별칭에서 python.exe 스토어 바로가기를 꺼야 할 수도 있어요)'
    Write-Host '    설치한 뒤 이 창을 닫고 install_windows_app.bat 을 다시 실행해 주세요.'
    exit 1
}
$PyExe = $Py.Exe
$PyPre = $Py.Pre
$pyVer = (& $PyExe @PyPre -c 'import sys; print(sys.version.split()[0])' 2>$null | Select-Object -First 1)
$pyCmd = (@($PyExe) + @($PyPre)) -join ' '
Write-Host "  찾았어요: Python $($pyVer)  ($($pyCmd))"

# ── 2. 프로그램 파일 복사 (.venv·.git·mobile 은 빼고 — 새 자리에서 새로 만듦) ──
Say "프로그램 파일 복사 → $($Dest)"
Stop-ScoreMate
$srcFull = [IO.Path]::GetFullPath($Src).TrimEnd('\')
$destFull = [IO.Path]::GetFullPath($Dest).TrimEnd('\')
if ([string]::Equals($srcFull, $destFull, [StringComparison]::OrdinalIgnoreCase)) {
    Write-Host '  이미 설치 폴더에서 실행했어요. 복사는 건너뛸게요.'
} else {
    New-Item -ItemType Directory -Path $Dest -Force | Out-Null
    # robocopy 는 "…\" 처럼 따옴표 앞에 \ 가 오면 경로를 잘못 읽으므로 끝의 \ 를 떼서 넘김 (D:\ 같은 드라이브 맨 위는 D:\.)
    $from = $srcFull
    if ($from -match '^[A-Za-z]:$') { $from = "$from\." }
    & robocopy.exe $from $destFull /E /R:1 /W:1 /NFL /NDL /NJH /NJS /NP `
        /XD (Join-Path $srcFull '.venv') (Join-Path $srcFull '.git') (Join-Path $srcFull 'mobile') '__pycache__' `
        /XF 'server.log'
    # robocopy 종료 코드: 0~7 은 성공, 8 이상이 실패
    if ($LASTEXITCODE -ge 8) { Fail "프로그램 파일을 복사하지 못했어요 (robocopy 오류 $($LASTEXITCODE)). 백신 프로그램이 막았는지 확인하고 다시 실행해 주세요." }
}

# ── 3. 구성요소 설치 ──
Say '구성요소 설치 (처음엔 몇 분 걸려요)'
$venvOk = $false
if ((Test-Path -LiteralPath $VPy) -and (Test-Path -LiteralPath $VPyw)) {
    try { & $VPy -c 'import pip' 2>$null | Out-Null; $venvOk = ($LASTEXITCODE -eq 0) } catch { $venvOk = $false }
}
if (-not $venvOk) {
    if (Test-Path -LiteralPath $VenvDir) {
        Write-Host '  지난번에 쓴 구성요소가 망가져 있어서 새로 만들어요...'
        Remove-Item -LiteralPath $VenvDir -Recurse -Force -ErrorAction SilentlyContinue
    }
    # 폴더를 먼저 만들어 둠 (Microsoft Store판 Python은 AppData에 새로 만드는 폴더를 다른 곳에 따로 저장할 때가 있음)
    New-Item -ItemType Directory -Path $VenvDir -Force | Out-Null
    & $PyExe @PyPre -m venv --clear $VenvDir
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $VPy) -or -not (Test-Path -LiteralPath $VPyw)) {
        Fail '가상환경을 만들지 못했어요. https://www.python.org/downloads/ 에서 Python을 다시 설치한 뒤(Microsoft Store판이면 python.org판으로) 다시 실행해 주세요.'
    }
}
& $VPy -m pip install -q --disable-pip-version-check --upgrade pip
if ($LASTEXITCODE -ne 0) { Warn 'pip 업데이트는 건너뛰었어요. (그대로 계속해요)' }
& $VPy -m pip install --disable-pip-version-check -r (Join-Path $Dest 'requirements.txt')
if ($LASTEXITCODE -ne 0) {
    Fail '필요한 구성요소를 설치하지 못했어요. 인터넷 연결을 확인하고 install_windows_app.bat 을 다시 실행해 주세요.'
}
# 아이콘으로 켤 때 requirements.txt 가 바뀌었는지 비교하는 표시 (똑같은 사본)
Copy-Item -LiteralPath (Join-Path $Dest 'requirements.txt') -Destination (Join-Path $VenvDir '.scoremate-req') -Force

# ── 4. 아이콘 그림(.ico) 만들기 ──
Say '시작 메뉴·바탕화면에 아이콘 만들기'
$png = Join-Path $Dest 'web\icons\icon-512.png'
if (-not (Test-Path -LiteralPath $png)) { $png = Join-Path $Dest 'mac\icon.png' }
$icoCode = "import sys; from PIL import Image; im = Image.open(sys.argv[1]).convert('RGBA'); im.save(sys.argv[2], format='ICO', sizes=[(s, s) for s in (16, 24, 32, 48, 64, 128, 256)])"
& $VPy -c $icoCode $png $Ico
$icoOk = ($LASTEXITCODE -eq 0) -and (Test-Path -LiteralPath $Ico)
if (-not $icoOk) { Warn '아이콘 그림을 만들지 못해서 기본 그림으로 만들어요.' }

# ── 5. 시작 메뉴·바탕화면 바로 가기 ──
$made = @()
$shell = New-Object -ComObject WScript.Shell
foreach ($dir in @($StartMenu, $Desktop)) {
    if (-not $dir) { continue }
    $lnk = Join-Path $dir $LnkName
    try {
        New-Item -ItemType Directory -Path $dir -Force -ErrorAction SilentlyContinue | Out-Null
        $s = $shell.CreateShortcut($lnk)
        $s.TargetPath = $VPyw
        $s.Arguments = '"' + $Launch + '"'
        $s.WorkingDirectory = $Dest
        if ($icoOk) { $s.IconLocation = "$Ico,0" }
        $s.Description = '스코어메이트 — 악보 인식·연주·편집·자동 채보'
        $s.WindowStyle = 1
        $s.Save()
        $made += $lnk
        Write-Host "  만들었어요: $($lnk)"
    } catch {
        Warn "바로 가기를 만들지 못했어요: $($lnk)  ($($_.Exception.Message))"
    }
}
if ($made.Count -eq 0) { Fail '시작 메뉴와 바탕화면에 아이콘을 만들지 못했어요. run.bat 으로 실행해 주세요.' }

# ── 6. 악보 인식 엔진(Audiveris) 확인 ──
$audiveris = $null
foreach ($base in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA)) {
    if (-not $base) { continue }
    $hit = Get-ChildItem -Path (Join-Path $base 'Audiveris*') -Directory -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($hit) { $audiveris = $hit.FullName; break }
}

Write-Host ''
Write-Host '★ 설치 완료!' -ForegroundColor Green
Write-Host "  · 시작 메뉴나 바탕화면의 '스코어메이트' 아이콘을 누르세요. 브라우저에 화면이 열려요."
Write-Host '    검은 창 없이 뒤에서 켜지고, 이미 켜져 있으면 브라우저만 열어요. (처음 켤 때는 10~30초쯤 걸릴 수 있어요)'
Write-Host '  · 브라우저 탭을 닫으면 3분 뒤 서버가 저절로 꺼져요.'
Write-Host '  · 다운로드 폴더의 scoremate 폴더는 이제 지워도 돼요.'
Write-Host "  · 프로그램 위치: $($Dest)   (안 켜질 때 기록: server.log)"
Write-Host '  · 지우려면: uninstall_windows_app.bat 을 더블클릭하세요. (위 프로그램 위치 폴더 안에도 있어요)'
Write-Host "    악보 보관함($($Library))은 지우지 않고 남겨 둬요."
if ($audiveris) {
    Write-Host "  · PDF·사진 악보 인식 엔진(Audiveris)도 찾았어요: $($audiveris)"
} else {
    Write-Host '  · PDF·사진 악보 인식을 쓰려면(선택) 악보 인식 엔진 Audiveris를 따로 설치하세요.'
    Write-Host '    https://github.com/Audiveris/audiveris/releases 에서 Windows용 .msi 를 받아 설치하면'
    Write-Host '    스코어메이트가 Program Files 에서 저절로 찾아요. 없어도 편집·전조·연주는 다 돼요.'
}
exit 0
