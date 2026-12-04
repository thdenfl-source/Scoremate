"""스코어메이트 서버 — 웹 앱 제공 + PDF/사진 악보 인식(OMR)

실행:  python server/app.py   (기본 http://localhost:8765)

악보 인식은 오픈소스 OMR 엔진 Audiveris(https://audiveris.github.io)를 사용합니다.
설치 위치를 자동으로 찾고, 못 찾으면 환경변수 AUDIVERIS 에 실행 파일 경로를 지정하세요.
"""
from __future__ import annotations

import glob
import io
import json
import os
import platform
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import uuid
import webbrowser
import zipfile
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
MAX_UPLOAD = 80 * 1024 * 1024  # 80MB
OMR_TIMEOUT = int(os.environ.get("OMR_TIMEOUT", "900"))  # 초
ALLOWED = {".pdf", ".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp", ".gif", ".webp"}

app = FastAPI(title="ScoreMate")
_omr_lock = threading.Semaphore(int(os.environ.get("OMR_PARALLEL", "1")))

# 앱 아이콘으로 실행한 경우(AUTO_EXIT=1): 브라우저 창을 닫고 한동안 쓰지 않으면 서버 자동 종료
# 자동 종료: 화면을 닫으면(작별 신호) 3분 뒤, 창을 내려놓기만 했으면 6시간 동안은 켜 둠
# (창을 최소화하면 브라우저가 신호를 늦게 보내서, 예전엔 20분 뒤 꺼져 버렸음)
RUN_HOST = ""  # 지금 서버가 열려 있는 주소 (기본 127.0.0.1 = 이 컴퓨터만)
IDLE_EXIT_SEC = int(os.environ.get("IDLE_EXIT_SEC", str(6 * 3600)))
CLOSED_EXIT_SEC = int(os.environ.get("CLOSED_EXIT_SEC", "180"))
_bye_at = 0.0
_last_seen = time.time()
_active_jobs = 0


# ───── 스코어메이트 화면은 이 컴퓨터에서만 ─────
# 다른 기기와 주고받는 건 '휴대폰에서 받기'(QR) 하나뿐 — 받기 창을 연 동안에만 따로 작은 창구를 엶 (아래)
# 도커처럼 이 컴퓨터 밖에서 여는 게 정상인 경우에만 ALLOW_REMOTE=1
ALLOW_REMOTE = os.environ.get("ALLOW_REMOTE") == "1"
# 밖에서 열 때(ALLOW_REMOTE=1)는 비밀번호 필수 (브라우저가 묻는 창에 이 비밀번호, 아이디는 아무거나)
REMOTE_PASSWORD = os.environ.get("SCOREMATE_PASSWORD", "")


def _is_loopback(request) -> bool:
    host = request.client.host if request.client else ""
    return host in ("127.0.0.1", "::1", "localhost") or host.startswith("::ffff:127.")


def _split_host(h: str) -> tuple[str, str]:
    """'localhost:8765' → ('localhost', '8765'), '[::1]:8765' → ('[::1]', '8765')"""
    h = (h or "").strip().lower()
    if h.startswith("["):
        end = h.find("]")
        return h[: end + 1], h[end + 2:] if end >= 0 else ""
    name, _, port = h.partition(":")
    return name, port


_LOCAL_NAMES = {"localhost", "127.0.0.1", "[::1]"}
# 다른 웹사이트가 몰래 보내는 요청(CSRF)으로 실행되면 위험한 것 — 출처(Origin)가 꼭 있어야 함
_STRICT_ORIGIN = {"/api/update", "/api/yt-tool", "/api/inbox/open"}


def _remote_auth_ok(request) -> bool:
    import base64
    import secrets

    auth = request.headers.get("authorization", "")
    if not REMOTE_PASSWORD or not auth.lower().startswith("basic "):
        return False
    try:
        _, _, pw = base64.b64decode(auth[6:].strip()).decode("utf-8").partition(":")
    except Exception:  # noqa: BLE001
        return False
    return secrets.compare_digest(pw.encode(), REMOTE_PASSWORD.encode())


def _guard(request):
    """막아야 할 요청이면 (상태 코드, 안내 문구), 괜찮으면 None"""
    loop = _is_loopback(request)
    host = request.headers.get("host", "")
    if loop:
        # DNS 리바인딩 막기: 이 컴퓨터에서 온 요청은 주소창 주소도 localhost여야 함
        if _split_host(host)[0] not in _LOCAL_NAMES:
            return 400, "스코어메이트는 http://localhost 주소로 열어 주세요."
    elif not ALLOW_REMOTE:
        return 403, "스코어메이트는 이 컴퓨터에서만 쓸 수 있어요."
    elif not REMOTE_PASSWORD:
        return 403, "밖에서 열려면 SCOREMATE_PASSWORD 환경변수로 비밀번호를 정해 주세요 (docker run -e SCOREMATE_PASSWORD=...)."
    elif not _remote_auth_ok(request):
        return 401, "비밀번호가 필요해요."
    # 상태를 바꾸는 요청은 스코어메이트 화면에서 보낸 것만 (다른 사이트가 몰래 보낸 요청 차단)
    path = request.url.path
    if path.startswith("/api/") and request.method not in ("GET", "HEAD", "OPTIONS"):
        origin = request.headers.get("origin", "")
        if not origin:
            if path in _STRICT_ORIGIN:
                return 403, "스코어메이트 화면에서만 할 수 있어요."
        else:
            from urllib.parse import urlsplit

            o = urlsplit(origin)
            o_name, o_port = _split_host(o.netloc)
            h_name, h_port = _split_host(host)
            if loop:
                ok = o.scheme == "http" and o_name in _LOCAL_NAMES and (o_port or "80") == (h_port or "80")
            else:
                ok = o.netloc.lower() == host.lower()
            if not ok:
                return 403, "다른 사이트에서 보낸 요청은 받지 않아요."
    return None


# 휴대폰·아이패드 스코어메이트 앱이 '컴퓨터로 보내기'를 할 때의 출처 (안드로이드·iOS 앱 화면)
_APP_ORIGINS = {"http://localhost", "https://localhost", "capacitor://localhost", "ionic://localhost"}


def _cors(request, response):
    origin = request.headers.get("origin", "")
    if origin in _APP_ORIGINS:
        response.headers["Access-Control-Allow-Origin"] = origin
        response.headers["Access-Control-Allow-Headers"] = "Content-Type, X-SM-Key"
        response.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
        response.headers["Access-Control-Max-Age"] = "600"
        response.headers["Vary"] = "Origin"
    return response


_PAGE_CSS = """body{font-family:-apple-system,"Apple SD Gothic Neo","Noto Sans KR",sans-serif;margin:0;min-height:100vh;background:#f2f3f7;color:#1d2330;-webkit-text-size-adjust:100%}
.w{max-width:460px;margin:0 auto;padding:28px 18px 40px}.card{background:#fff;border-radius:22px;box-shadow:0 10px 34px rgba(20,30,60,.08);padding:26px 22px;text-align:center;line-height:1.6}
.l{font-size:46px;color:#2563eb;line-height:1}h1{font-size:22px;margin:10px 0 4px}p{margin:8px 0}.m{color:#6b7385;font-size:14px}
@media (prefers-color-scheme:dark){body{background:#0f1117;color:#e7e9ef}.card{background:#1a1d26;box-shadow:none}.m{color:#9aa2b4}}"""

_DENIED_HTML = f"""<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>스코어메이트</title><style>{_PAGE_CSS}</style></head><body><div class="w"><div class="card"><div class="l">𝄞</div>
<h1>이 주소는 쓸 수 없어요</h1><p>휴대폰 파일을 컴퓨터로 보내려면, 컴퓨터의 스코어메이트에서 <b>휴대폰에서 받기</b>를 누르고 화면의 <b>QR 코드</b>를 찍어 주세요.</p>
<p class="m">받기 창을 닫았거나 오래 쓰지 않으면 QR 코드가 바뀌어요. 그럴 땐 새 QR 코드를 다시 찍으면 돼요.</p></div></div></body></html>"""


@app.middleware("http")
async def _touch(request, call_next):
    global _last_seen
    # 스코어메이트 화면·기능은 이 컴퓨터에서만 (같은 Wi‑Fi의 다른 기기는 못 들어옴)
    bad = _guard(request)
    if bad:
        from fastapi.responses import HTMLResponse

        code, msg = bad
        hdr = {"WWW-Authenticate": 'Basic realm="ScoreMate", charset="UTF-8"'} if code == 401 else None
        if code == 403 and not ALLOW_REMOTE and not _is_loopback(request) and not request.url.path.startswith("/api/"):
            return HTMLResponse(_DENIED_HTML, status_code=403)
        return JSONResponse({"detail": msg}, status_code=code, headers=hdr)
    _last_seen = time.time()
    response = await call_next(request)
    # 업데이트 후 브라우저가 예전 화면 파일을 쓰지 않도록 항상 최신 여부 확인 (사운드폰트는 예외)
    if "/soundfonts/" not in request.url.path:
        response.headers["Cache-Control"] = "no-cache"
    return response


@app.post("/api/ping")
def ping():
    return {"ok": True}


# ───── 악보 보관함 (이 컴퓨터에 저장 → Mac·아이패드가 같은 목록을 씀) ─────
def library_dir() -> Path:
    env = os.environ.get("SCOREMATE_LIBRARY")
    if env:
        d = Path(env)
    elif platform.system() == "Darwin":
        # 프로그램 폴더 밖에 둬서 업데이트(재설치)해도 지워지지 않게
        d = Path.home() / "Library" / "Application Support" / "ScoreMate-Library"
    else:
        d = Path.home() / ".scoremate" / "library"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _lib_path(item_id: str) -> Path:
    import re

    if not re.fullmatch(r"[A-Za-z0-9_.-]{1,80}", item_id or ""):
        raise HTTPException(400, "잘못된 악보 번호입니다.")
    return library_dir() / f"{item_id}.json"


_lib_lock = threading.Lock()


@app.get("/api/lib")
def lib_list():
    out = []
    for f in library_dir().glob("*.json"):
        try:
            with open(f, encoding="utf-8") as fh:
                d = json.load(fh)
            d.pop("score", None)
            out.append(d)
        except Exception:  # noqa: BLE001
            continue
    out.sort(key=lambda x: x.get("updatedAt", 0), reverse=True)
    return out


@app.get("/api/lib/{item_id}")
def lib_get(item_id: str):
    p = _lib_path(item_id)
    if not p.exists():
        raise HTTPException(404, "보관함에 없는 악보입니다.")
    return JSONResponse(json.loads(p.read_text("utf-8")))


@app.put("/api/lib/{item_id}")
async def lib_put(item_id: str, request: Request):
    p = _lib_path(item_id)
    data = await request.body()
    if len(data) > 60 * 1024 * 1024:
        raise HTTPException(413, "악보가 너무 큽니다.")
    try:
        item = json.loads(data)
    except Exception:  # noqa: BLE001
        raise HTTPException(400, "악보 내용을 읽지 못했습니다.")
    if not isinstance(item, dict) or "score" not in item:
        raise HTTPException(400, "악보 내용이 없습니다.")
    item["id"] = item_id
    with _lib_lock:
        tmp = p.with_suffix(".tmp")
        tmp.write_text(json.dumps(item, ensure_ascii=False), "utf-8")
        tmp.replace(p)  # 쓰다가 끊겨도 기존 파일이 깨지지 않게
    return {"ok": True}


@app.delete("/api/lib/{item_id}")
def lib_del(item_id: str):
    p = _lib_path(item_id)
    with _lib_lock:
        if p.exists():
            p.unlink()
    return {"ok": True}


@app.post("/api/pdf")
async def make_pdf(request: Request):
    """화면에 그린 악보 쪽(SVG)들 → A4 PDF"""
    try:
        import pymupdf as fitz
    except ImportError:
        import fitz
    body = await request.json()
    pages = body.get("pages") or []
    if not pages or len(pages) > 200:
        raise HTTPException(400, "PDF로 만들 쪽이 없습니다.")
    fmt = body.get("format", "A4_P")
    w, h = {"A4_P": (595, 842), "A4_L": (842, 595), "Letter_P": (612, 792), "Letter_L": (792, 612)}.get(fmt, (595, 842))
    out = fitz.open()
    for svg in pages:
        try:
            src = fitz.open(stream=svg.encode("utf-8"), filetype="svg")
            pdf = fitz.open("pdf", src.convert_to_pdf())
        except Exception as e:  # noqa: BLE001
            raise HTTPException(400, f"쪽 그림을 PDF로 바꾸지 못했습니다: {e}")
        pg = out.new_page(width=w, height=h)
        pg.show_pdf_page(pg.rect, pdf, 0)  # 비율을 지키며 쪽에 맞춤
    out.set_metadata({"title": str(body.get("title") or "악보"), "creator": "ScoreMate"})
    try:
        out.subset_fonts()  # 한글 글꼴을 쓴 글자만 남겨서 파일 크기를 줄임 (5MB → 0.2MB)
    except Exception:  # noqa: BLE001
        pass
    data = out.tobytes(garbage=4, deflate=True)
    out.close()
    from fastapi.responses import Response

    return Response(content=data, media_type="application/pdf")


@app.post("/api/bye")
def bye():
    """화면(탭)을 닫을 때 보내는 신호"""
    global _bye_at
    _bye_at = time.time() + 0.001
    return {"ok": True}


def server_host() -> str:
    # 스코어메이트 화면은 이 컴퓨터에서만 열림 (휴대폰 파일 받기는 따로 잠깐 여는 창구로)
    return os.environ.get("HOST", "127.0.0.1")


# ───── 휴대폰에서 파일 받기 (QR) ─────
# 컴퓨터에서 [휴대폰에서 받기]를 누르면 같은 Wi‑Fi에 '받기 전용' 작은 창구를 열고 QR 코드를 보여 줌.
# 휴대폰 카메라(또는 스코어메이트 앱의 [컴퓨터로 보내기])로 찍으면 파일을 골라 보낼 수 있음.
#  · 창구는 파일을 받는 일만 함 (악보·보관함·설정은 볼 수 없음)
#  · QR 안의 열쇠는 받기를 켤 때마다 새로 만들어짐 → 받기 창을 닫으면 예전 QR은 못 씀
#  · 휴대폰이 15분 동안 아무것도 보내지 않으면 저절로 닫힘
#  · 받은 파일은 '다운로드/ScoreMate' 폴더에 저장 (SCOREMATE_INBOX 환경변수로 바꿀 수 있음)
INBOX_IDLE_SEC = int(os.environ.get("INBOX_IDLE_SEC", "900"))
INBOX_MAX_TOTAL = 1024 * 1024 * 1024  # 한 번에 받는 양 최대 1GB
INBOX_MAX_FILES = 50
INBOX_DISK_MARGIN = 500 * 1024 * 1024  # 받은 뒤에도 디스크에 500MB는 남게
_rx = {"server": None, "token": "", "port": 0, "last": 0.0, "files": []}
_rx_lock = threading.Lock()


def inbox_dir() -> Path:
    env = os.environ.get("SCOREMATE_INBOX")
    d = Path(env) if env else Path.home() / "Downloads" / "ScoreMate"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _lan_ips() -> list[str]:
    import socket

    ips = []
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))  # 실제로 보내지는 않음 — 이 컴퓨터의 내부망 주소 확인용
        ips.append(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    return [ip for ip in ips if not ip.startswith("127.")]


def _computer_name() -> str:
    import socket

    n = socket.gethostname() or ""
    return n[:-6] if n.endswith(".local") else n.split(".")[0]


def _rx_on() -> bool:
    srv = _rx["server"]
    return bool(srv and srv.started and not srv.should_exit)


def _rx_stop() -> None:
    with _rx_lock:
        srv = _rx["server"]
        if srv:
            srv.should_exit = True
        _rx["server"] = None
        _rx["token"] = ""


def _rx_watch(srv) -> None:
    while _rx["server"] is srv and not srv.should_exit:
        time.sleep(5)
        if time.time() - _rx["last"] > INBOX_IDLE_SEC:
            print("[휴대폰에서 받기] 오래 쓰지 않아 받기 창구를 닫습니다.", flush=True)
            _rx_stop()


def _rx_start() -> None:
    import secrets
    import socket

    import uvicorn

    with _rx_lock:
        _rx["last"] = time.time()
        if _rx_on():
            return
        sock = None
        want = int(os.environ.get("INBOX_PORT", str(int(os.environ.get("PORT", "8765")) + 1)))
        for port in (want, 0):
            try:
                sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                sock.bind(("0.0.0.0", port))
                break
            except OSError:
                sock.close()
                sock = None
        if sock is None:
            raise HTTPException(500, "받기 창구를 열 자리(포트)를 찾지 못했어요.")
        _rx["token"] = secrets.token_urlsafe(12)
        _rx["port"] = sock.getsockname()[1]
        srv = uvicorn.Server(uvicorn.Config(rx_app, log_level="warning", access_log=False))
        _rx["server"] = srv
        threading.Thread(target=srv.run, kwargs={"sockets": [sock]}, daemon=True).start()
        threading.Thread(target=_rx_watch, args=(srv,), daemon=True).start()
    for _ in range(60):
        if srv.started:
            break
        time.sleep(0.05)
    print(f"[휴대폰에서 받기] 받기 창구를 열었어요 (포트 {_rx['port']})", flush=True)


def _rx_info() -> dict:
    ips = _lan_ips()
    on = _rx_on()
    url = f"http://{ips[0]}:{_rx['port']}/?k={_rx['token']}" if on and ips else ""
    return {"on": on, "url": url, "ips": ips, "port": _rx["port"] if on else 0, "name": _computer_name(),
            "folder": str(inbox_dir()), "idle": INBOX_IDLE_SEC,
            "files": [{k: f[k] for k in ("id", "name", "size", "at")} for f in _rx["files"]]}


@app.post("/api/inbox/open")
def inbox_open():
    """받기 창구 열기 (이미 열려 있으면 그대로) → QR 코드 주소"""
    _rx_start()
    return _rx_info()


@app.post("/api/inbox/close")
def inbox_close():
    _rx_stop()
    return {"ok": True}


@app.get("/api/inbox")
def inbox_list():
    return _rx_info()


@app.get("/api/inbox/{file_id}")
def inbox_get(file_id: str):
    from fastapi.responses import FileResponse

    for f in _rx["files"]:
        if f["id"] == file_id and Path(f["path"]).exists():
            return FileResponse(f["path"], filename=f["name"])
    raise HTTPException(404, "받은 파일을 찾을 수 없어요. 폴더에서 옮기거나 지웠을 수 있어요.")


def _safe_inbox_name(name: str) -> str:
    import re

    n = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "_", Path(name or "").name).strip().lstrip(".") or "file"
    if len(n) > 120:
        stem, dot, ext = n.rpartition(".")
        n = (stem[: 110] + "." + ext[:8]) if dot and len(ext) <= 8 else n[:120]
    return n


def _unique_path(d: Path, name: str) -> Path:
    p = d / name
    stem, ext = os.path.splitext(name)
    n = 1
    while p.exists():
        p = d / f"{stem} ({n}){ext}"
        n += 1
    return p


# 받기 전용 창구 (같은 Wi‑Fi에서 열림 — 파일 받기만, 열쇠가 맞아야 함)
rx_app = FastAPI(title="ScoreMate inbox", docs_url=None, redoc_url=None, openapi_url=None)


def _rx_ok(request) -> bool:
    import secrets

    tok = _rx["token"]
    got = request.query_params.get("k") or request.headers.get("x-sm-key") or ""
    return bool(tok) and secrets.compare_digest(got.encode(), tok.encode())


@rx_app.middleware("http")
async def _rx_guard(request, call_next):
    from fastapi.responses import HTMLResponse, Response

    if request.method == "OPTIONS":
        return _cors(request, Response(status_code=204))
    if not _rx_ok(request):
        if request.url.path != "/":
            return _cors(request, JSONResponse({"detail": "QR 코드가 바뀌었어요. 컴퓨터 화면의 새 QR 코드를 다시 찍어 주세요."}, status_code=403))
        return HTMLResponse(_DENIED_HTML, status_code=403)
    _rx["last"] = time.time()
    if request.url.path == "/up":
        # 받기 전에 크기·남은 공간부터 확인 (한 번에 최대 1GB, 디스크는 넉넉히 남기기)
        try:
            size = int(request.headers.get("content-length") or -1)
        except ValueError:
            size = -1
        msg = None
        if size < 0:
            code, msg = 411, "파일 크기를 알 수 없어 받지 않았어요."
        elif size > INBOX_MAX_TOTAL:
            code, msg = 413, f"한 번에 보내는 파일이 너무 커요 (최대 {INBOX_MAX_TOTAL // 1048576}MB)."
        elif _disk_free(inbox_dir()) < size + INBOX_DISK_MARGIN:
            code, msg = 507, "컴퓨터 저장 공간이 부족해요."
        if msg:
            return _cors(request, JSONResponse({"detail": msg}, status_code=code))
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-store"
    return _cors(request, response)


def _disk_free(d: Path) -> int:
    try:
        return shutil.disk_usage(d).free
    except OSError:
        return 1 << 62


@rx_app.get("/")
def rx_page():
    from fastapi.responses import HTMLResponse

    return HTMLResponse(_RX_PAGE.replace("__NAME__", _computer_name().replace("<", "").replace("&", "") or "컴퓨터"))


@rx_app.get("/ping")
def rx_ping():
    return {"ok": True, "app": "scoremate", "name": _computer_name()}


@rx_app.post("/up")
async def rx_up(files: list[UploadFile] = File(...)):
    saved = []
    d = inbox_dir()
    if len(files) > INBOX_MAX_FILES:
        raise HTTPException(413, f"한 번에 {INBOX_MAX_FILES}개까지 보낼 수 있어요.")
    for uf in files:
        data = await uf.read(MAX_UPLOAD + 1)
        if len(data) > MAX_UPLOAD:
            raise HTTPException(413, f"{uf.filename}: 파일이 너무 커요 (최대 {MAX_UPLOAD // 1048576}MB).")
        if _disk_free(d) < len(data) + INBOX_DISK_MARGIN:
            raise HTTPException(507, "컴퓨터 저장 공간이 부족해요.")
        p = _unique_path(d, _safe_inbox_name(uf.filename or "file"))
        p.write_bytes(data)
        item = {"id": uuid.uuid4().hex, "name": p.name, "size": len(data), "at": time.time(), "path": str(p)}
        _rx["files"].append(item)
        del _rx["files"][:-200]
        saved.append(p.name)
        print(f"[휴대폰에서 받기] {p.name} ({len(data) // 1024}KB) 받음", flush=True)
    return {"ok": True, "saved": saved}


_RX_PAGE = """<!doctype html><html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>컴퓨터로 보내기 · 스코어메이트</title>
<style>""" + _PAGE_CSS + """
.pick{display:block;margin:18px 0 6px;padding:16px;border-radius:16px;background:linear-gradient(180deg,#3b82f6,#2563eb);color:#fff;font-size:18px;font-weight:700;cursor:pointer;box-shadow:0 6px 18px rgba(37,99,235,.3)}
.pick:active{transform:scale(.97)}input{display:none}ul{list-style:none;padding:0;margin:14px 0 0;text-align:left}
li{padding:10px 12px;border-radius:12px;background:rgba(127,140,170,.1);margin-top:8px;font-size:14px;word-break:break-all}
li .b{height:6px;border-radius:3px;background:rgba(127,140,170,.25);margin-top:6px;overflow:hidden}li .b i{display:block;height:100%;width:0;background:#2563eb;transition:width .2s}
li.ok .b i{background:#16a34a}li.err{color:#dc2626}.ok-t{color:#16a34a;font-weight:700}</style></head>
<body><div class="w"><div class="card"><div class="l">𝄞</div><h1>컴퓨터로 보내기</h1>
<p><b>__NAME__</b>의 스코어메이트로 파일을 보내요.</p>
<label class="pick">보낼 파일 고르기<input id="f" type="file" multiple></label>
<p class="m">악보 사진·PDF·MusicXML·Guitar Pro·MIDI·녹음 등 어떤 파일이든 돼요. 여러 개를 한 번에 골라도 돼요.</p>
<ul id="l"></ul><p id="s" class="m"></p></div></div>
<script>
const k=new URLSearchParams(location.search).get('k')||'';const L=document.getElementById('l');const S=document.getElementById('s');
const kb=(n)=>n>1048576?(n/1048576).toFixed(1)+'MB':Math.max(1,Math.round(n/1024))+'KB';
function send(file){return new Promise((res)=>{const li=document.createElement('li');li.innerHTML='<span></span><div class="b"><i></i></div>';
li.firstChild.textContent=file.name+' · '+kb(file.size);L.appendChild(li);const bar=li.querySelector('i');const x=new XMLHttpRequest();
x.open('POST','up?k='+encodeURIComponent(k));x.upload.onprogress=(e)=>{if(e.lengthComputable)bar.style.width=(e.loaded/e.total*100)+'%'};
x.onload=()=>{if(x.status===200){li.className='ok';bar.style.transition='none';bar.style.width='100%';li.firstChild.textContent='✓ '+file.name}else{li.className='err';let d='';try{d=JSON.parse(x.responseText).detail}catch(e){}li.firstChild.textContent='✕ '+file.name+' — '+(d||'보내지 못했어요')}res(x.status===200)};
x.onerror=()=>{li.className='err';li.firstChild.textContent='✕ '+file.name+' — 컴퓨터에 닿지 않아요 (같은 Wi‑Fi인지 확인해 주세요)';res(false)};
const fd=new FormData();fd.append('files',file,file.name);x.send(fd)})}
document.getElementById('f').onchange=async(e)=>{const fs=[...e.target.files];e.target.value='';if(!fs.length)return;S.textContent='보내는 중…';
let ok=0;for(const f of fs)if(await send(f))ok++;S.innerHTML=ok?'<span class="ok-t">'+ok+'개를 보냈어요!</span> 컴퓨터 화면에 바로 나타나요.':'보내지 못했어요. 컴퓨터의 받기 창이 열려 있는지 확인해 주세요.'};
</script></body></html>"""


def _idle_watcher():
    while True:
        time.sleep(30)
        idle = time.time() - _last_seen
        closed = _bye_at >= _last_seen  # 작별 신호 뒤로 아무 요청이 없음 = 화면이 모두 닫힘
        if _active_jobs == 0 and (idle > IDLE_EXIT_SEC or (closed and idle > CLOSED_EXIT_SEC)):
            print("사용하지 않아 스코어메이트 서버를 종료합니다.", flush=True)
            os._exit(0)


def find_audiveris() -> str | None:
    env = os.environ.get("AUDIVERIS")
    if env and Path(env).exists():
        return env
    for name in ("audiveris", "Audiveris"):
        p = shutil.which(name)
        if p:
            return p
    cands: list[str] = []
    system = platform.system()
    if system == "Windows":
        for base in filter(None, [os.environ.get("ProgramFiles"), os.environ.get("ProgramFiles(x86)"), os.environ.get("LOCALAPPDATA")]):
            cands += glob.glob(os.path.join(base, "Audiveris*", "Audiveris.exe"))
            cands += glob.glob(os.path.join(base, "Audiveris*", "bin", "Audiveris.bat"))
    elif system == "Darwin":
        cands += glob.glob("/Applications/Audiveris*.app/Contents/MacOS/Audiveris")
        cands += glob.glob(os.path.expanduser("~/Applications/Audiveris*.app/Contents/MacOS/Audiveris"))
    else:
        cands += ["/opt/audiveris/bin/Audiveris", "/usr/bin/audiveris", "/usr/local/bin/audiveris"]
        cands += glob.glob("/opt/audiveris*/bin/Audiveris")
    # 프로젝트 안 tools/ 폴더
    cands += glob.glob(str(ROOT / "tools" / "audiveris*" / "bin" / "Audiveris*"))
    cands += glob.glob(str(ROOT / "tools" / "Audiveris*" / "Audiveris*"))
    for c in cands:
        if Path(c).is_file():
            return c
    return None


def read_mxl(data: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        path = None
        if "META-INF/container.xml" in z.namelist():
            import re

            m = re.search(r'full-path="([^"]+)"', z.read("META-INF/container.xml").decode("utf-8", "replace"))
            if m:
                path = m.group(1)
        if not path:
            path = next((n for n in z.namelist() if n.lower().endswith((".xml", ".musicxml")) and not n.startswith("META-INF")), None)
        if not path:
            raise ValueError("MXL 안에 악보가 없습니다")
        return z.read(path).decode("utf-8", "replace")


@app.get("/api/status")
def status():
    exe = find_audiveris()
    return {"omr": bool(exe), "engine": "Audiveris" if exe else None, "path": exe, "ocr": ocr_languages()[0] or "eng",
            "version": app_version(), "library": str(library_dir()), "root": str(ROOT_DIR),
            "inbox": str(inbox_dir()), "yt": _yt_version(), "python": sys.version.split()[0]}


ROOT_DIR = Path(__file__).resolve().parent.parent
MAX_UPDATE = 400 * 1024 * 1024  # 업데이트 zip 최대 400MB


def app_version() -> str:
    try:
        return (ROOT_DIR / "VERSION").read_text("utf-8").strip()
    except OSError:
        return "?"


@app.post("/api/update")
async def update_app(request: Request, file: UploadFile = File(...)):
    """새 버전 zip으로 업데이트 (이 컴퓨터에서만 — 같은 Wi‑Fi의 다른 기기에서는 못 함)"""
    host = request.client.host if request.client else ""
    if host not in ("127.0.0.1", "::1", "localhost"):
        raise HTTPException(403, "업데이트는 스코어메이트가 설치된 컴퓨터에서만 할 수 있어요.")
    data = await file.read(MAX_UPDATE + 1)
    if len(data) > MAX_UPDATE:
        raise HTTPException(413, f"업데이트 파일이 너무 커요 (최대 {MAX_UPDATE // 1048576}MB).")
    try:
        z = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        raise HTTPException(400, "zip 파일이 아닙니다. 받은 scoremate.zip을 그대로 골라 주세요.")
    names = z.namelist()
    # zip 안의 최상위 폴더(scoremate/) 찾기
    roots = [n[: -len("server/app.py")] for n in names if n.endswith("server/app.py") and n.count("/") <= 3]
    if not roots:
        raise HTTPException(400, "스코어메이트 프로그램 파일이 아닙니다.")
    base = roots[0]
    newver = z.read(base + "VERSION").decode("utf-8", "replace").strip() if (base + "VERSION") in names else "?"
    # 먼저 전부 확인 — 프로그램 폴더 밖을 가리키는 이름(../, C:/, /…)·바로가기(링크)가 하나라도 있으면 거절
    from pathlib import PurePosixPath, PureWindowsPath

    root = ROOT_DIR.resolve()
    todo = []
    for info in z.infolist():
        n = info.filename
        if not n.startswith(base) or n.endswith("/"):
            continue
        rel = n[len(base):]
        parts = Path(rel).parts
        if not rel or "__pycache__" in parts or parts[0] in (".venv",):
            continue
        bad = (".." in PurePosixPath(rel.replace("\\", "/")).parts or rel.startswith(("/", "\\"))
               or PureWindowsPath(rel).drive or PureWindowsPath(rel).root or (info.external_attr >> 16) & 0o170000 == 0o120000)
        dest = (ROOT_DIR / rel).resolve()
        if bad or not dest.is_relative_to(root) or dest == root:
            raise HTTPException(400, f"zip 안에 이상한 파일 이름이 있어 업데이트하지 않았어요: {n[:80]}")
        todo.append((n, dest))
    count = 0
    for n, dest in todo:
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_name(dest.name + ".new")
        tmp.write_bytes(z.read(n))
        tmp.replace(dest)
        count += 1
    print(f"[업데이트] {app_version()} 파일 {count}개 → 새 버전 {newver}", flush=True)

    def restart():
        # 필요한 구성요소 설치 후 같은 자리에서 새 버전으로 다시 시작
        try:
            subprocess.run([sys.executable, "-m", "pip", "install", "-q", "-r", str(ROOT_DIR / "requirements.txt")],
                           timeout=600, capture_output=True)
        except Exception as e:  # noqa: BLE001
            print(f"[업데이트] 구성요소 설치 실패(계속 진행): {e!r}", flush=True)
        argv = [sys.executable] + sys.argv
        if os.name == "nt":
            # Windows의 execv는 인자를 따옴표로 묶지 않아, 사용자 폴더 이름에 빈칸이 있으면 경로가 쪼개짐
            argv = [subprocess.list2cmdline([a]) for a in argv]
        os.execv(sys.executable, argv)

    threading.Timer(0.8, restart).start()
    return {"ok": True, "version": newver, "files": count}


# ───── 유튜브 주소 → 음원 (음악 → 악보) ─────
# 유튜브 영상의 소리만 받아서(yt-dlp) 화면으로 돌려줌 → 화면의 자동 채보(Basic Pitch)가 악보로 만듦.
# 유튜브가 자주 바뀌어서, 안 되면 [유튜브 도구 업데이트]로 yt-dlp를 새로 받으면 대부분 해결됨.
YT_MAX_SEC = int(os.environ.get("YT_MAX_SEC", "600"))  # 화면의 채보도 10분까지
YT_JOBS: dict[str, dict] = {}
_YT_URL = r"^https?://([\w-]+\.)?(youtube\.com|youtu\.be|youtube-nocookie\.com)/\S+$"


def _yt_version() -> str | None:
    try:
        from yt_dlp.version import __version__

        return __version__
    except Exception:  # noqa: BLE001
        return None


def _run_yt_job(job_id: str, url: str) -> None:
    job = YT_JOBS[job_id]
    tmp = Path(tempfile.mkdtemp(prefix="sm-yt-"))
    job["tmp"] = str(tmp)
    try:
        from yt_dlp import YoutubeDL

        def hook(d):
            if d.get("status") == "downloading":
                total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
                if total:
                    job["pct"] = min(0.99, (d.get("downloaded_bytes") or 0) / total)
                    job["progress"] = f"소리 받는 중… {int(job['pct'] * 100)}%"

        opts = {
            # 화면(브라우저)이 바로 읽을 수 있는 소리 형식 우선 (m4a = 모든 브라우저)
            "format": "bestaudio[ext=m4a]/bestaudio[acodec^=mp4a]/bestaudio[ext=webm]/bestaudio/best[height<=360]",
            "outtmpl": str(tmp / "audio.%(ext)s"),
            "noplaylist": True, "quiet": True, "no_warnings": True, "noprogress": True,
            "progress_hooks": [hook], "socket_timeout": 20, "retries": 3,
            "max_filesize": 300 * 1024 * 1024, "cachedir": False,
        }
        job["progress"] = "영상 정보를 확인하는 중…"
        with YoutubeDL(opts) as y:
            # 먼저 겉만 훑어서 재생목록·채널 주소는 거절 (영상 수백 개를 다 확인하지 않게)
            pre, hops = y.extract_info(url, download=False, process=False), 0
            while pre.get("_type") in ("url", "url_transparent") and pre.get("url") and hops < 4:
                pre, hops = y.extract_info(pre["url"], download=False, process=False, ie_key=pre.get("ie_key")), hops + 1
            if (pre.get("_type") or "video") != "video":
                raise ValueError("재생목록·채널이 아닌 영상 하나의 주소를 넣어 주세요.")
            info = y.extract_info(url, download=False)
            if info.get("_type") == "playlist":
                raise ValueError("재생목록이 아닌 영상 하나의 주소를 넣어 주세요.")
            if info.get("is_live"):
                raise ValueError("실시간 방송은 받을 수 없어요.")
            dur = int(info.get("duration") or 0)
            job["title"] = info.get("title") or "유튜브"
            job["duration"] = dur
            if dur > YT_MAX_SEC:
                raise ValueError(f"{dur // 60}분 {dur % 60}초짜리 영상이에요. 채보는 {YT_MAX_SEC // 60}분까지 돼요 — 짧은 영상(한 곡)으로 해 주세요.")
            job["progress"] = "소리 받는 중…"
            y.process_ie_result(info, download=True)
        files = [f for f in tmp.iterdir() if f.is_file() and not f.name.endswith((".part", ".ytdl"))]
        if not files:
            raise ValueError("소리 파일을 받지 못했어요.")
        f = max(files, key=lambda x: x.stat().st_size)
        job.update(state="done", path=str(f), pct=1.0, progress="다 받았어요", ext=f.suffix.lstrip("."))
    except Exception as e:  # noqa: BLE001
        msg = str(e)
        low = msg.lower()
        if "yt_dlp" in msg and "No module" in msg:
            msg = "유튜브 도구(yt-dlp)가 아직 설치되어 있지 않아요. [유튜브 도구 설치]를 눌러 주세요."
            job["update"] = True
        elif any(k in low for k in ("getaddrinfo", "timed out", "unable to connect", "proxy", "network is unreachable",
                                     "name or service not known", "nodename nor servname", "connection refused", "connection reset")):
            msg = "인터넷에 연결되어 있지 않거나 유튜브에 닿지 않아요. 인터넷 연결을 확인해 주세요."
        elif "not a bot" in low:
            msg = "유튜브가 잠시 막았어요(로봇 확인). 조금 뒤에 다시 하거나 [유튜브 도구 업데이트]를 눌러 보세요."
            job["update"] = True
        elif "private video" in low or "age-restricted" in low or "age restricted" in low or "sign in to confirm your age" in low or "members-only" in low or "join this channel" in low:
            msg = "비공개·연령 제한·회원 전용 영상은 받을 수 없어요."
        elif "video unavailable" in low or "not available" in low or "has been removed" in low:
            msg = "볼 수 없는 영상이에요 (삭제·지역 제한 등). 주소를 확인해 주세요."
        elif not isinstance(e, ValueError):
            msg = "유튜브에서 소리를 받지 못했어요. 유튜브가 바뀌었을 수 있어요 — [유튜브 도구 업데이트]를 누른 뒤 다시 해 보세요."
            job["update"] = True
            print(f"[유튜브] 실패: {e!r}", flush=True)
        job.update(state="error", error=msg)
        shutil.rmtree(tmp, ignore_errors=True)


@app.post("/api/yt")
async def yt_start(request: Request):
    import re

    body = await request.json()
    url = str(body.get("url") or "").strip()
    if not re.match(_YT_URL, url, re.I) and os.environ.get("SCOREMATE_YT_ANY") != "1":
        raise HTTPException(400, "유튜브 영상 주소(https://youtu.be/… 또는 https://www.youtube.com/watch?v=…)를 넣어 주세요.")
    if _yt_version() is None:
        raise HTTPException(501, "유튜브 도구(yt-dlp)가 아직 설치되어 있지 않아요. [유튜브 도구 설치]를 눌러 주세요.")
    # 오래된 작업 정리
    for k, j in list(YT_JOBS.items()):
        if time.time() - j["created"] > 3600:
            if j.get("tmp"):
                shutil.rmtree(j["tmp"], ignore_errors=True)
            YT_JOBS.pop(k, None)
    job_id = uuid.uuid4().hex
    YT_JOBS[job_id] = {"state": "running", "created": time.time(), "progress": "준비 중…", "pct": 0.0}
    threading.Thread(target=_run_yt_job, args=(job_id, url), daemon=True).start()
    return {"job": job_id}


@app.get("/api/yt/{job_id}")
def yt_status(job_id: str):
    j = YT_JOBS.get(job_id)
    if not j:
        raise HTTPException(404, "작업을 찾을 수 없어요.")
    return {k: j.get(k) for k in ("state", "progress", "pct", "title", "duration", "error", "update", "ext")}


@app.get("/api/yt/{job_id}/audio")
def yt_audio(job_id: str):
    from fastapi.responses import FileResponse

    j = YT_JOBS.get(job_id)
    if not j or j.get("state") != "done" or not Path(j["path"]).exists():
        raise HTTPException(404, "받은 소리가 없어요.")
    mime = {"m4a": "audio/mp4", "mp4": "audio/mp4", "webm": "audio/webm", "opus": "audio/ogg", "mp3": "audio/mpeg", "wav": "audio/wav"}.get(j.get("ext", ""), "application/octet-stream")
    return FileResponse(j["path"], media_type=mime)


@app.post("/api/yt-tool")
def yt_tool_update():
    """유튜브 도구(yt-dlp) 설치·업데이트 — 유튜브가 바뀌어 안 될 때"""
    before = _yt_version()
    try:
        r = subprocess.run([sys.executable, "-m", "pip", "install", "-q", "-U", "yt-dlp"], timeout=300, capture_output=True, text=True)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(500, f"설치하지 못했어요: {e}")
    if r.returncode != 0:
        raise HTTPException(500, "설치하지 못했어요. 인터넷 연결을 확인해 주세요. " + (r.stderr or "")[-300:])
    import importlib

    for m in [m for m in list(sys.modules) if m == "yt_dlp" or m.startswith("yt_dlp.")]:
        sys.modules.pop(m, None)
    importlib.invalidate_caches()
    return {"ok": True, "before": before, "version": _yt_version()}


# 인식은 시간이 오래 걸리므로 "작업"으로 백그라운드 실행하고, 브라우저는 짧은 요청으로 진행 상황을 확인
# (Safari 등은 응답이 60초 넘게 없으면 연결을 끊기 때문)
JOBS: dict[str, dict] = {}


def _audiveris_env() -> dict:
    """Audiveris(Java) 실행 환경. 일부 악보에서 나는 정렬 오류
    (Comparison method violates its general contract)를 피하는 옵션을 넣음"""
    env = dict(os.environ)
    opt = "-Djava.util.Arrays.useLegacyMergeSort=true"
    if opt not in env.get("JAVA_TOOL_OPTIONS", ""):
        env["JAVA_TOOL_OPTIONS"] = (env.get("JAVA_TOOL_OPTIONS", "") + " " + opt).strip()
    return env


def _natural(path: str):
    """input.mvt2 < input.mvt10 처럼 숫자 순서대로 정렬"""
    import re

    return [int(t) if t.isdigit() else t for t in re.split(r"(\d+)", path)]


def _collect_results(out: Path, name_from: str, name_to: str) -> list[dict]:
    results = []
    files = sorted(glob.glob(str(out / "**" / "*.mxl"), recursive=True), key=_natural)
    files += sorted(glob.glob(str(out / "**" / "*.musicxml"), recursive=True), key=_natural)
    files += sorted((f for f in glob.glob(str(out / "**" / "*.xml"), recursive=True) if "META-INF" not in f), key=_natural)
    for f in files:
        p = Path(f)
        try:
            xml = read_mxl(p.read_bytes()) if p.suffix == ".mxl" else p.read_text("utf-8", "replace")
        except Exception:  # noqa: BLE001
            continue
        if "<score-partwise" not in xml:
            continue
        results.append({"name": p.stem.replace(name_from, name_to), "xml": xml})
    return results


def _tessdata_dirs() -> list[Path]:
    home = Path.home()
    cands = [os.environ.get("TESSDATA_PREFIX", ""), "/opt/homebrew/share/tessdata", "/usr/local/share/tessdata",
             "/usr/share/tesseract-ocr/5/tessdata", "/usr/share/tesseract-ocr/4.00/tessdata", "/usr/share/tessdata",
             str(home / "Library/Application Support/AudiverisLtd/audiveris/tessdata"),
             str(home / ".config/AudiverisLtd/audiveris/tessdata"),
             str(Path(os.environ.get("APPDATA", "")) / "AudiverisLtd/audiveris/tessdata") if os.environ.get("APPDATA") else ""]
    return [Path(c) for c in cands if c and Path(c).is_dir()]


def ocr_languages() -> tuple[str | None, str | None]:
    """가사·코드 글자 인식 언어. 한국어 데이터(kor.traineddata)가 있으면 영어+한국어
    (SCOREMATE_OCR_LANG 환경변수로 직접 지정 가능, 예: eng+kor)"""
    env = os.environ.get("SCOREMATE_OCR_LANG")
    if env:
        return env, None
    for d in _tessdata_dirs():
        if (d / "kor.traineddata").exists() and (d / "eng.traineddata").exists():
            return "eng+kor", str(d)
    return None, None


def _run_audiveris(exe: str, src: Path, out: Path, lang: bool = True):
    out.mkdir(parents=True, exist_ok=True)
    cmd = [exe, "-batch", "-export", "-output", str(out)]
    env = _audiveris_env()
    lg, tdir = ocr_languages() if lang else (None, None)
    if lg:
        cmd += ["-option", f"org.audiveris.omr.text.Language.defaultSpecification={lg}"]
        if tdir and not env.get("TESSDATA_PREFIX"):
            env["TESSDATA_PREFIX"] = tdir
    cmd += ["--", str(src)]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=OMR_TIMEOUT, encoding="utf-8",
                          errors="replace", stdin=subprocess.DEVNULL, env=env)
    if lg and not _collect_results(out, "", ""):
        # 언어 설정 때문에 실패했을 수 있으니 기본 설정으로 한 번 더
        print(f"[글자 인식 언어 {lg} 없이 다시 시도]", flush=True)
        return _run_audiveris(exe, src, out, lang=False)
    return proc


def _split_pdf(src: Path, dest: Path) -> list[Path]:
    """PDF를 한 페이지씩 나눈 파일들로"""
    try:
        try:
            import pymupdf as fitz
        except ImportError:
            import fitz
    except ImportError:
        return []
    doc = fitz.open(str(src))
    pages = []
    for i in range(doc.page_count):
        one = fitz.open()
        one.insert_pdf(doc, from_page=i, to_page=i)
        pth = dest / f"page{i + 1:03d}.pdf"
        one.save(str(pth))
        one.close()
        pages.append(pth)
    doc.close()
    return pages


def _run_pages(job: dict, exe: str, tmp: str, pages: list, display_stem: str, label: str = "페이지별로 다시 인식 중…"):
    """여러 페이지(또는 사진 여러 장)를 한 장씩 인식"""
    results: list[dict] = []
    failed: list[int] = []
    pp = None
    for i, pg in enumerate(pages):
        job["progress"] = f"{label} {i + 1}/{len(pages)}쪽"
        try:
            pp = _run_audiveris(exe, pg, Path(tmp) / f"out_p{i + 1}")
            r = _collect_results(Path(tmp) / f"out_p{i + 1}", pg.stem, f"{display_stem} {i + 1}쪽")
        except subprocess.TimeoutExpired:
            r, pp = [], None
        if r:
            for x in r:
                x["page"] = i + 1
            results += r
            print(f"  {i + 1}쪽 성공", flush=True)
        else:
            failed.append(i + 1)
            tail = ((pp.stdout or "") + (pp.stderr or ""))[-800:] if pp else "시간 초과"
            print(f"  {i + 1}쪽 실패\n{tail}", flush=True)
    return results, failed, pp


def _run_job(job_id: str, exe: str, tmp: str, src, display_stem: str):
    global _active_jobs
    job = JOBS[job_id]
    _active_jobs += 1
    try:
        with _omr_lock:
            job["state"] = "running"
            job["started"] = time.time()
            print(f"[인식 시작] {display_stem}", flush=True)
            failed_pages: list[int] = []
            by_page = False
            if isinstance(src, list):
                # 사진 여러 장: 한 장씩 인식해서 이어 붙임
                by_page = True
                results, failed_pages, proc = _run_pages(job, exe, tmp, src, display_stem, "사진 인식 중…")
                src = src[0]
                if proc is None:
                    proc = subprocess.CompletedProcess([], 1, "", "시간 초과")
            else:
                # 1) 전체를 한 번에
                proc = _run_audiveris(exe, src, Path(tmp) / "out")
                results = _collect_results(Path(tmp) / "out", "input", display_stem)
            # 2) 실패하면(한 페이지 오류로 전체가 안 나오는 경우 등) 페이지별로 다시
            if not results and src.suffix == ".pdf":
                log = ((proc.stdout or "")[-3000:] + "\n" + (proc.stderr or "")[-3000:]).strip()
                print(f"[전체 인식 실패 → 페이지별로 다시 시도] {display_stem}\n{log[-1500:]}", flush=True)
                pdir = Path(tmp) / "pages"
                pdir.mkdir()
                pages = _split_pdf(src, pdir)
                if len(pages) > 1:
                    by_page = True
                    results, failed_pages, _ = _run_pages(job, exe, tmp, pages, display_stem)
        if results:
            job.update(state="done", files=results, by_page=by_page, failed_pages=failed_pages)
            msg = f" (실패한 쪽: {failed_pages})" if failed_pages else ""
            print(f"[인식 완료] {display_stem}: {len(results)}개{msg}", flush=True)
        else:
            log = ((proc.stdout or "")[-4000:] + "\n" + (proc.stderr or "")[-4000:]).strip()
            print(f"[인식 실패] {display_stem} (exit {proc.returncode})\n{log[-3000:]}", flush=True)
            job.update(state="error", error="악보를 인식하지 못했습니다. 스캔 해상도(300dpi 이상)와 기울기를 확인해 주세요.",
                       log=log[-1500:])
    except subprocess.TimeoutExpired:
        job.update(state="error", error=f"인식 시간이 너무 오래 걸려 중단했습니다 ({OMR_TIMEOUT}초). 페이지 수를 줄여 보세요.")
    except Exception as e:  # noqa: BLE001
        print(f"[인식 오류] {e!r}", flush=True)
        job.update(state="error", error=f"인식 엔진을 실행하지 못했습니다: {e}")
    finally:
        _active_jobs -= 1
        job["finished"] = time.time()
        shutil.rmtree(tmp, ignore_errors=True)


OMR_MAX_PIXELS = 40_000_000  # 확대한 그림 최대 4천만 화소


def _upscale_for_omr(data: bytes, tmp: Path, name: str = "input.png") -> Path | None:
    """오선 줄 간격이 약 20픽셀이 되도록 확대한 PNG 경로 (확대가 필요 없으면 None)"""
    import cv2
    import numpy as np

    import tabomr

    img = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        return None
    gray = tabomr.prepare_color(img)  # 검은 바탕이면 반전, 색 표시 정리
    sp = tabomr.staff_spacing(gray)
    if sp:
        f = 20.0 / sp
    else:
        f = 2400.0 / gray.shape[1]
    f = max(1.0, min(4.0, f))
    f = min(f, (OMR_MAX_PIXELS / (gray.shape[0] * gray.shape[1])) ** 0.5)  # 너무 큰 그림이 되지 않게
    if f < 1.15 and gray is not None and float(np.median(gray)) > 110:
        return None
    big = cv2.resize(gray, None, fx=f, fy=f, interpolation=cv2.INTER_CUBIC)
    # 확대 후 살짝 선명하게
    blur = cv2.GaussianBlur(big, (0, 0), 1.0)
    big = cv2.addWeighted(big, 1.5, blur, -0.5, 0)
    out = tmp / name
    cv2.imwrite(str(out), big)
    print(f"[이미지 확대] 줄 간격 {sp and round(sp, 1)}px → x{f:.2f}", flush=True)
    return out


def _images_to_pdf(items: list[tuple[bytes, str]]) -> bytes:
    """사진 여러 장 → 한 PDF (한 장 = 한 쪽)"""
    try:
        import pymupdf as fitz
    except ImportError:
        import fitz
    doc = fitz.open()
    for data, suf in items:
        if suf == ".pdf":
            doc.insert_pdf(fitz.open("pdf", data))
            continue
        im = fitz.open(stream=data, filetype=suf.lstrip(".") or "png")
        pdfb = im.convert_to_pdf()
        im.close()
        doc.insert_pdf(fitz.open("pdf", pdfb))
    out = doc.tobytes()
    doc.close()
    return out


async def _read_more(more) -> list[tuple[bytes, str]]:
    items = []
    for f in more or []:
        if not getattr(f, "filename", None):
            continue
        suf = Path(f.filename).suffix.lower()
        if suf not in ALLOWED:
            raise HTTPException(400, f"지원하지 않는 파일 형식입니다: {suf}")
        items.append((await f.read(), suf))
    return items


@app.post("/api/pages")
async def pdf_pages(file: UploadFile = File(...)):
    """PDF 원본을 쪽별 그림으로 (원본 대조 화면용)"""
    import base64

    try:
        import pymupdf as fitz
    except ImportError:
        import fitz
    data = await file.read()
    if len(data) > MAX_UPLOAD:
        raise HTTPException(413, "파일이 너무 큽니다.")
    try:
        doc = fitz.open("pdf", data)
    except Exception:  # noqa: BLE001
        raise HTTPException(400, "PDF를 열지 못했습니다.")

    def render():
        pages = []
        for i in range(min(doc.page_count, 40)):
            pix = doc[i].get_pixmap(dpi=110)
            pages.append("data:image/png;base64," + base64.b64encode(pix.tobytes("png")).decode())
        doc.close()
        return pages

    return {"pages": await run_in_threadpool(render)}


def _prepare_omr_inputs(tmp: str, data: bytes, suffix: str, extra: list[tuple[bytes, str]]):
    src = Path(tmp) / f"input{suffix}"
    src.write_bytes(data)
    # 작은 사진·이미지는 확대해서 넘김 (Audiveris는 오선 줄 간격이 충분히 커야 읽음)
    if suffix != ".pdf":
        try:
            src = _upscale_for_omr(data, Path(tmp)) or src
        except Exception as e:  # noqa: BLE001
            print(f"[확대 실패, 원본으로 진행] {e!r}", flush=True)
    if not extra:
        return src
    # 사진 여러 장: 장마다 따로 저장(확대)해서 차례로 인식
    srcs = [src]
    for i, (d, suf) in enumerate(extra, start=2):
        p = Path(tmp) / f"photo{i:02d}{suf}"
        p.write_bytes(d)
        if suf != ".pdf":
            try:
                p = _upscale_for_omr(d, Path(tmp), f"photo{i:02d}.png") or p
            except Exception as e:  # noqa: BLE001
                print(f"[확대 실패, 원본으로 진행] {e!r}", flush=True)
        srcs.append(p)
    return srcs


@app.post("/api/omr")
async def omr_start(file: UploadFile = File(...), force: str = Form(""), more: list[UploadFile] = File(default=[])):
    exe = find_audiveris()
    if not exe:
        raise HTTPException(503, "Audiveris가 설치되어 있지 않습니다. README의 설치 안내를 따라 주세요.")
    suffix = Path(file.filename or "score.pdf").suffix.lower()
    if suffix not in ALLOWED:
        raise HTTPException(400, f"지원하지 않는 파일 형식입니다: {suffix} (PDF, PNG, JPG, TIFF 가능)")
    data = await file.read()
    extra = await _read_more(more)
    if len(data) + sum(len(d) for d, _ in extra) > MAX_UPLOAD:
        raise HTTPException(413, "파일이 너무 큽니다 (최대 80MB).")
    # 타브 악보인지 먼저 확인 (Audiveris는 오선 전용이라 타브를 엉뚱하게 읽음)
    if force != "1":
        try:
            import tabomr

            lay = await run_in_threadpool(tabomr.detect_layout, data, suffix, 2)  # 무거운 그림 처리는 따로 (서버가 멈추지 않게)
            tabs = lay["tab6"] + lay["tab4"]
            if tabs >= 1 and tabs >= 0.5 * lay["staff5"]:
                return JSONResponse({"looks_like_tab": True, "layout": lay})
        except Exception as e:  # noqa: BLE001  (확인 실패 시 그냥 진행)
            print(f"[악보 종류 확인 실패] {e!r}", flush=True)
    # 오래된 작업 기록 정리
    for jid in [j for j, v in JOBS.items() if v.get("finished") and time.time() - v["finished"] > 1800]:
        JOBS.pop(jid, None)
    tmp = tempfile.mkdtemp(prefix="scoremate_")
    src = await run_in_threadpool(_prepare_omr_inputs, tmp, data, suffix, extra)
    job_id = uuid.uuid4().hex
    JOBS[job_id] = {"state": "queued", "created": time.time()}
    threading.Thread(target=_run_job, args=(job_id, exe, tmp, src, Path(file.filename or "score").stem), daemon=True).start()
    return {"job": job_id}


@app.get("/api/omr/{job_id}")
def omr_status(job_id: str):
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(404, "인식 작업을 찾을 수 없습니다. (프로그램이 다시 시작되었을 수 있어요)")
    resp = {"state": job["state"], "elapsed": round(time.time() - job.get("started", job["created"]))}
    if job.get("progress"):
        resp["progress"] = job["progress"]
    if job["state"] == "done":
        resp["files"] = job["files"]
        if job.get("stats"):
            resp["stats"] = job["stats"]
        resp["by_page"] = job.get("by_page", False)
        resp["failed_pages"] = job.get("failed_pages", [])
    if job["state"] == "error":
        resp["error"] = job["error"]
        resp["log"] = job.get("log", "")
    return JSONResponse(resp)


def _run_tab_job(job_id: str, data: bytes, suffix: str, opts: dict, display_stem: str):
    global _active_jobs
    job = JOBS[job_id]
    _active_jobs += 1
    try:
        with _omr_lock:
            job["state"] = "running"
            job["started"] = time.time()
            print(f"[타브 인식 시작] {display_stem} {opts}", flush=True)
            import tabomr  # 필요할 때만 불러옴 (이미지 처리 라이브러리)

            res = tabomr.recognize_tab(data, suffix, title=display_stem, **opts)
        job.update(state="done", files=[{"name": display_stem, "xml": res["xml"]}], stats=res["stats"])
        print(f"[타브 인식 완료] {display_stem}: {res['stats']}", flush=True)
    except ValueError as e:
        job.update(state="error", error=str(e))
        print(f"[타브 인식 실패] {display_stem}: {e}", flush=True)
    except Exception as e:  # noqa: BLE001
        import traceback

        traceback.print_exc()
        job.update(state="error", error=f"타브 인식 중 오류가 났습니다: {e}")
    finally:
        _active_jobs -= 1
        job["finished"] = time.time()


@app.post("/api/tab")
async def tab_start(file: UploadFile = File(...), instrument: str = Form("guitar"), tuning: str = Form(""),
                    capo: int = Form(0), time_sig: str = Form("auto"), rhythm: str = Form("auto"),
                    more: list[UploadFile] = File(default=[])):
    try:
        import cv2  # noqa: F401
        import numpy  # noqa: F401
    except ImportError:
        raise HTTPException(503, "타브 인식에 필요한 구성요소가 없습니다. install_mac_app.sh 또는 run 스크립트를 다시 실행해 주세요.")
    suffix = Path(file.filename or "tab.png").suffix.lower()
    if suffix not in ALLOWED:
        raise HTTPException(400, f"지원하지 않는 파일 형식입니다: {suffix} (PDF, PNG, JPG 가능)")
    if instrument not in ("guitar", "bass", "ukulele"):
        raise HTTPException(400, "악기는 기타·베이스·우쿨렐레 중에서 골라 주세요.")
    data = await file.read()
    extra = await _read_more(more)
    if len(data) + sum(len(d) for d, _ in extra) > MAX_UPLOAD:
        raise HTTPException(413, "파일이 너무 큽니다 (최대 80MB).")
    if extra:
        data = await run_in_threadpool(_images_to_pdf, [(data, suffix)] + extra)
        suffix = ".pdf"
    tun = [int(x) for x in tuning.split(",") if x.strip().lstrip("-").isdigit()] or None
    opts = {"instrument": instrument, "tuning": tun, "capo": max(0, min(12, capo)),
            "time_sig": time_sig if time_sig in ("auto", "4/4", "3/4", "2/4", "6/8", "12/8", "2/2", "5/4") else "auto",
            "rhythm": rhythm if rhythm in ("auto", "notation", "staff", "spacing") else "auto"}
    job_id = uuid.uuid4().hex
    JOBS[job_id] = {"state": "queued", "created": time.time()}
    threading.Thread(target=_run_tab_job, args=(job_id, data, suffix, opts, Path(file.filename or "tab").stem),
                     daemon=True).start()
    return {"job": job_id}


app.mount("/", StaticFiles(directory=str(WEB), html=True), name="web")


def main():
    import uvicorn

    # 로그 파일에 바로바로 기록
    try:
        sys.stdout.reconfigure(line_buffering=True)
        sys.stderr.reconfigure(line_buffering=True)
    except Exception:  # noqa: BLE001
        pass
    # Mac 앱 아이콘으로 실행한 경우: 실행 앱이 끝나도 서버가 같이 종료되지 않도록 독립 세션으로 분리
    if os.environ.get("DETACH") == "1" and hasattr(os, "setsid"):
        try:
            os.setsid()
        except OSError:
            pass
        if hasattr(signal, "SIGHUP"):
            signal.signal(signal.SIGHUP, signal.SIG_IGN)

    global RUN_HOST
    host = server_host()
    RUN_HOST = host
    port = int(os.environ.get("PORT", "8765"))
    exe = find_audiveris()
    print("=" * 60)
    print(" 스코어메이트 (ScoreMate)")
    print(f" 주소: http://localhost:{port}  (이 컴퓨터 전용 · 휴대폰 파일은 [휴대폰에서 받기] QR로)")
    print(f" 악보 인식 엔진: {exe or '없음 — PDF 인식을 쓰려면 Audiveris를 설치하세요'}")
    print(" 종료: Ctrl+C")
    print("=" * 60)
    if os.environ.get("AUTO_EXIT") == "1":
        threading.Thread(target=_idle_watcher, daemon=True).start()
    if "--no-browser" not in sys.argv and os.environ.get("NO_BROWSER") != "1":
        threading.Timer(1.2, lambda: webbrowser.open(f"http://localhost:{port}")).start()
    uvicorn.run(app, host=host, port=port, log_level="info", access_log=False)


if __name__ == "__main__":
    main()
