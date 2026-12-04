"""스코어메이트 켜기 (앱 아이콘용 — Windows·리눅스 공용)

- 이미 켜져 있으면 브라우저만 엶
- 아니면 서버를 뒤에서(창 없이) 켜고, 서버가 브라우저를 열어 줌
- 앱 안 업데이트로 requirements.txt가 바뀌었으면 구성요소를 먼저 설치
- 브라우저 탭을 닫으면 3분 뒤 서버가 저절로 꺼짐 (AUTO_EXIT=1)
"""
from __future__ import annotations

import os
import subprocess
import sys
import time
import urllib.request
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PORT = int(os.environ.get("PORT", "8765"))
URL = f"http://localhost:{PORT}"
LOG = ROOT / "server.log"
# 켜져 있는지 확인할 때는 127.0.0.1로 직접, 프록시 설정은 무시
# (Windows는 'localhost'를 ::1부터 시도하는데, 닫힌 포트면 거절까지 2초쯤 걸려서 확인이 늦어짐)
_STATUS = f"http://127.0.0.1:{PORT}/api/status"
_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def running() -> bool:
    try:
        with _opener.open(_STATUS, timeout=1.5) as r:
            return r.status == 200
    except Exception:  # noqa: BLE001
        return False


def console_python() -> str:
    """pip은 창 없는 pythonw가 아니라 python으로 실행"""
    exe = Path(sys.executable)
    if exe.name.lower() == "pythonw.exe":
        cand = exe.with_name("python.exe")
        if cand.exists():
            return str(cand)
    return str(exe)


def ensure_requirements(log) -> None:
    req = ROOT / "requirements.txt"
    stamp = ROOT / ".venv" / ".scoremate-req"
    if not req.exists():
        return
    want = req.read_text(encoding="utf-8")
    try:
        if stamp.read_text(encoding="utf-8") == want:
            return
    except OSError:
        pass
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    env = dict(os.environ, PYTHONIOENCODING="utf-8")  # 기록 파일이 UTF-8이라 맞춰 줌
    r = subprocess.run([console_python(), "-m", "pip", "install", "-q", "-r", str(req)],
                       stdout=log, stderr=log, stdin=subprocess.DEVNULL, env=env,
                       creationflags=flags, check=False)
    if r.returncode == 0:
        try:
            stamp.write_text(want, encoding="utf-8")
        except OSError:
            pass


def main() -> int:
    if running():
        webbrowser.open(URL)
        return 0
    with open(LOG, "a", encoding="utf-8") as log:
        log.write(f"\n===== {time.strftime('%Y-%m-%d %H:%M:%S')} 스코어메이트 켜기 =====\n")
        log.flush()
        ensure_requirements(log)
        env = dict(os.environ, AUTO_EXIT="1", DETACH="1", PYTHONIOENCODING="utf-8")
        kw: dict = {"cwd": str(ROOT), "stdout": log, "stderr": log, "stdin": subprocess.DEVNULL, "env": env}
        if os.name == "nt":
            # Windows: 서버는 창 없는 pythonw가 아니라 python.exe + CREATE_NO_WINDOW(숨은 콘솔)로 켬.
            # DETACHED_PROCESS(콘솔 없음)나 pythonw로 켜면, 서버가 부르는 Audiveris·pip 같은
            # 콘솔 프로그램마다 검은 창이 새로 떠 버림. 숨은 콘솔은 자식들도 같이 써서 창이 안 뜸.
            # (DETACHED_PROCESS와 같이 쓰면 CREATE_NO_WINDOW는 무시됨)
            # 이 프로그램이 끝나도 서버는 계속 돌아감. 설치 프로그램이 명령줄의 server\app.py 전체 경로로
            # 서버를 찾아 끄므로 경로는 절대 경로 그대로 넘김
            exe = console_python()
            kw["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
        else:
            exe = sys.executable
            kw["start_new_session"] = True
        proc = subprocess.Popen([exe, str(ROOT / "server" / "app.py")], **kw)  # noqa: S603
    # 서버가 켜지면 서버가 브라우저를 열어 줌.
    # 처음 켤 때는 Windows 백신 검사 등으로 꽤 걸릴 수 있어 서버가 살아 있는 동안은 90초까지 기다림.
    # 서버가 꺼져 버렸거나 끝내 안 켜지면 기록 파일을 열어 원인을 보여 줌
    for _ in range(180):
        time.sleep(0.5)
        if running():
            return 0
        if proc.poll() is not None:
            # 같은 순간에 아이콘을 두 번 눌러 다른 서버가 먼저 켜진 경우일 수 있음
            time.sleep(1.0)
            if running():
                return 0
            break
    show_log()
    return 1


def show_log() -> None:
    try:
        if os.name == "nt":
            os.startfile(str(LOG))  # noqa: S606  # 메모장으로 열림 (file:// 주소는 한글 경로에서 안 열릴 때가 있음)
        else:
            webbrowser.open(LOG.as_uri())
    except Exception:  # noqa: BLE001
        pass


if __name__ == "__main__":
    sys.exit(main())
