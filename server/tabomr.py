"""스코어메이트 — 타브(TAB) 악보 인식기

PDF/사진 속 기타·베이스·우쿨렐레 타브를 읽어 MusicXML(오선 악보)로 변환합니다.

순서
 1. 페이지 이미지화 → 이진화 → 기울기 보정
 2. 가로줄 검출 → 같은 간격의 N줄 묶음 = 타브 보표 (5줄짜리 일반 오선은 건너뜀)
 3. 보표마다 마디선 검출
 4. 줄 위의 숫자(프렛) 검출 및 인식 (여러 글꼴로 미리 만든 숫자 견본과 비교)
 5. 같은 세로 위치의 숫자 = 동시에 치는 음(화음)
 6. 리듬: 보표 아래 기둥·빔이 있으면 그것을 읽고, 없으면 숫자 간격으로 추정
 7. MusicXML 생성 (줄/프렛 정보 포함)
"""
from __future__ import annotations

import io
import math
from dataclasses import dataclass, field
from pathlib import Path

import cv2
import numpy as np

HERE = Path(__file__).resolve().parent
TEMPLATE_FILE = HERE / "tab_digits.npz"
TPQ = 480
GLYPH_W, GLYPH_H = 20, 28

TUNINGS = {  # 낮은 줄 → 높은 줄
    "guitar": [40, 45, 50, 55, 59, 64],
    "bass": [28, 33, 38, 43],
    "ukulele": [67, 60, 64, 69],
}
CLEFS = {
    "guitar": ("G", 2, -1),
    "bass": ("F", 4, -1),
    "ukulele": ("G", 2, 0),
}
PROGRAMS = {"guitar": 25, "bass": 34, "ukulele": 25}
NAMES = {"guitar": "기타", "bass": "베이스", "ukulele": "우쿨렐레"}


# ───────────────────────── 숫자 견본 ─────────────────────────

def _normalize_glyph(img: np.ndarray) -> np.ndarray | None:
    """잉크=1 이진 이미지 조각 → 고정 크기 특징 (비율 유지, 가운데 정렬)"""
    ys, xs = np.nonzero(img)
    if len(xs) == 0:
        return None
    img = img[ys.min():ys.max() + 1, xs.min():xs.max() + 1].astype(np.float32)
    h, w = img.shape
    scale = min((GLYPH_H - 2) / h, (GLYPH_W - 2) / w)
    nh, nw = max(1, round(h * scale)), max(1, round(w * scale))
    small = cv2.resize(img, (nw, nh), interpolation=cv2.INTER_AREA)
    out = np.zeros((GLYPH_H, GLYPH_W), np.float32)
    y0, x0 = (GLYPH_H - nh) // 2, (GLYPH_W - nw) // 2
    out[y0:y0 + nh, x0:x0 + nw] = small
    out = cv2.GaussianBlur(out, (3, 3), 0.8)
    v = out.flatten()
    v -= v.mean()
    n = np.linalg.norm(v)
    return v / n if n > 0 else None


def build_templates(font_dir: Path, out_file: Path = TEMPLATE_FILE):
    """여러 글꼴로 0~9를 그려 견본 파일 생성 (개발 시 한 번 실행)"""
    from PIL import Image, ImageDraw, ImageFont

    feats, labels, aspects = [], [], []
    for font_path in sorted(Path(font_dir).glob("*.ttf")):
        for size in (16, 22, 36, 60):
            font = ImageFont.truetype(str(font_path), size)
            for d in "0123456789":
                im = Image.new("L", (size * 2, size * 2), 0)
                ImageDraw.Draw(im).text((size // 2, size // 4), d, fill=255, font=font)
                arr = (np.array(im) > 127).astype(np.uint8)
                variants = [arr]
                if size >= 36:  # 획 굵기 변화
                    variants += [cv2.erode(arr, np.ones((2, 2), np.uint8)), cv2.dilate(arr, np.ones((3, 3), np.uint8))]
                # 흐린 사진 흉내: 흐리게 한 뒤 다시 이진화
                blur = cv2.GaussianBlur(np.array(im), (0, 0), max(0.8, size / 30))
                variants += [(blur > 100).astype(np.uint8), (blur > 160).astype(np.uint8)]
                for a in variants:
                    f = _normalize_glyph(a)
                    if f is None:
                        continue
                    ys, xs = np.nonzero(a)
                    feats.append(f)
                    labels.append(int(d))
                    aspects.append((xs.max() - xs.min() + 1) / (ys.max() - ys.min() + 1))
    np.savez_compressed(out_file, feats=np.array(feats, np.float32), labels=np.array(labels, np.int8),
                        aspects=np.array(aspects, np.float32))


TIMESIG_FILE = HERE / "tab_timesig.npz"


def build_timesig_templates(font_files: list[str], out_file: Path = TIMESIG_FILE):
    """박자표용 굵은 숫자 견본 (굵은 글꼴 + 악보 글꼴 Bravura, 좁게/넓게 변형 포함) — 개발 시 한 번 실행"""
    from PIL import Image, ImageDraw, ImageFont

    feats, labels, aspects = [], [], []
    for fp in font_files:
        smufl = "bravura" in Path(fp).name.lower()
        for size in (40, 64):
            try:
                font = ImageFont.truetype(fp, size)
            except Exception:  # noqa: BLE001
                continue
            # 0~9 숫자 + TAB 표시 글자(10=T, 11=A, 12=B: 박자표로 착각하지 않도록 견본에 포함)
            for dgt in range(13 if not smufl else 10):
                ch = chr(0xE080 + dgt) if smufl else ("0123456789TAB"[dgt])
                im = Image.new("L", (size * 3, size * 3), 0)
                ImageDraw.Draw(im).text((size // 2, size // 2), ch, fill=255, font=font)
                arr = (np.array(im) > 127).astype(np.uint8)
                if arr.sum() < 10:
                    continue
                for sx in (0.7, 0.85, 1.0, 1.2):  # 좁은/넓은 글꼴 흉내
                    a = cv2.resize(arr, (max(1, int(arr.shape[1] * sx)), arr.shape[0]), interpolation=cv2.INTER_NEAREST)
                    for b in (a, cv2.dilate(a, np.ones((3, 3), np.uint8))):
                        f = _normalize_glyph(b)
                        if f is None:
                            continue
                        ys, xs = np.nonzero(b)
                        feats.append(f)
                        labels.append(dgt)
                        aspects.append((xs.max() - xs.min() + 1) / (ys.max() - ys.min() + 1))
    np.savez_compressed(out_file, feats=np.array(feats, np.float32), labels=np.array(labels, np.int8),
                        aspects=np.array(aspects, np.float32))


_TEMPLATES = None
_TS_TEMPLATES = None


def _templates():
    global _TEMPLATES
    if _TEMPLATES is None:
        z = np.load(TEMPLATE_FILE)
        _TEMPLATES = (z["feats"], z["labels"], z["aspects"])
    return _TEMPLATES


def _ts_templates():
    global _TS_TEMPLATES
    if _TS_TEMPLATES is None:
        if TIMESIG_FILE.exists():
            z = np.load(TIMESIG_FILE)
            a = (z["feats"], z["labels"], z["aspects"])
            b = _templates()
            # 일반 숫자 견본도 함께 사용
            _TS_TEMPLATES = (np.concatenate([a[0], b[0]]), np.concatenate([a[1].astype(np.int16), b[1].astype(np.int16)]),
                             np.concatenate([a[2], b[2]]))
        else:
            _TS_TEMPLATES = _templates()
    return _TS_TEMPLATES


LOW_CONF = 0.88  # 이보다 낮으면 '확인할 음'으로 표시 (시험 악보 기준 하위 3% 정도)


def classify_digit(glyph: np.ndarray, timesig: bool = False, allowed=None) -> tuple[int | None, float]:
    f = _normalize_glyph(glyph)
    if f is None:
        return None, 0.0
    feats, labels, aspects = _ts_templates() if timesig else _templates()
    ys, xs = np.nonzero(glyph)
    asp = (xs.max() - xs.min() + 1) / (ys.max() - ys.min() + 1)
    sims = feats @ f - (0.3 if timesig else 0.6) * np.abs(aspects - asp)
    if timesig:
        # 글자(T·A·B)와 더 닮았으면 박자표 숫자가 아님
        letter = float(sims[labels >= 10].max()) if (labels >= 10).any() else -9
        digit = float(sims[(labels < 10) & np.isin(labels, list(allowed if allowed is not None else range(10)))].max())
        if letter > digit:
            return None, 0.0
    # 숫자별 최고 점수
    best = {}
    for d in (allowed if allowed is not None else range(10)):
        s = sims[labels == d]
        if len(s):
            best[d] = float(s.max())
    order = sorted(best.items(), key=lambda kv: -kv[1])
    d, s = order[0]
    margin = s - order[1][1] if len(order) > 1 else s
    return d, s + 0.25 * margin


# ───────────────────────── 이미지 준비 ─────────────────────────

def prepare_color(bgr: np.ndarray) -> np.ndarray:
    """컬러 이미지 → 흰 바탕/검은 글자 회색조.
    유튜브 화면 캡처처럼 검은 바탕이면 반전하고, 재생 위치 표시(파란 상자·노란 세로선)는 지움"""
    if bgr.ndim == 2:
        gray = bgr
        return gray if np.median(gray) >= 110 else 255 - gray
    if bgr.shape[2] == 4:
        bgr = cv2.cvtColor(bgr, cv2.COLOR_BGRA2BGR)
    bch, gch, rch = [c.astype(np.int16) for c in cv2.split(bgr)]
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    yellow = (rch > 120) & (gch > 110) & (rch - bch > 40) & (gch - bch > 30)
    yellow = cv2.dilate(yellow.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
    dark = float(np.median(gray)) < 110
    if dark:
        # 빨강·초록 중 작은 값 사용 → 진한 파란 강조 상자는 검은 바탕처럼 되고, 그 안의 줄·숫자는 그대로 보임
        gray = np.minimum(rch, gch).astype(np.uint8)
        gray[yellow] = 0
        gray = 255 - gray
    else:
        tint = (np.abs(bch - rch) > 40) | (np.abs(bch - gch) > 40)  # 색깔 있는 강조 상자
        gray = gray.copy()
        gray[yellow] = 255
        light_tint = tint & (gray > 120)
        gray[light_tint] = 255
    return gray


def load_pages(data: bytes, suffix: str, dpi: int = 300, max_pages: int | None = None) -> list[np.ndarray]:
    """페이지(또는 PDF 안의 캡처 이미지)들을 흰 바탕 회색조 이미지 목록으로
    (max_pages: 앞쪽 몇 장만 필요할 때 — 나머지 쪽은 그리지 않음)"""
    pages = []
    if suffix == ".pdf":
        try:
            import pymupdf as fitz  # PyMuPDF (새 이름)
        except ImportError:
            import fitz  # PyMuPDF (예전 이름)

        doc = fitz.open(stream=data, filetype="pdf")
        for page in doc:
            if max_pages and len(pages) >= max_pages:
                break
            # 화면 캡처를 붙여 만든 PDF: 안에 든 그림을 원래 해상도로 하나씩 꺼냄 (위→아래 순서)
            placed = []
            area = page.rect.width * page.rect.height
            covered = 0.0
            for info in page.get_images(full=True):
                xref = info[0]
                try:
                    rects = page.get_image_rects(xref)
                except Exception:  # noqa: BLE001
                    rects = []
                for r in rects:
                    placed.append((r.y0, r.x0, xref))
                    covered += r.width * r.height
            if placed and covered > 0.25 * area and not page.get_text().strip():
                for _, _, xref in sorted(placed):
                    pix = fitz.Pixmap(doc, xref)
                    if pix.n - pix.alpha >= 4:  # CMYK
                        pix = fitz.Pixmap(fitz.csRGB, pix)
                    arr = np.frombuffer(pix.samples, np.uint8).reshape(pix.height, pix.width, pix.n)
                    if pix.n >= 3:
                        arr = cv2.cvtColor(arr[:, :, :3].copy(), cv2.COLOR_RGB2BGR)
                    else:
                        arr = arr[:, :, 0].copy()
                    if arr.shape[0] >= 40 and arr.shape[1] >= 60:
                        pages.append(prepare_color(arr))
                continue
            pix = page.get_pixmap(matrix=fitz.Matrix(dpi / 72, dpi / 72), alpha=False)
            arr = np.frombuffer(pix.samples, np.uint8).reshape(pix.height, pix.width, pix.n)
            pages.append(prepare_color(cv2.cvtColor(arr[:, :, :3].copy(), cv2.COLOR_RGB2BGR)))
    else:
        arr = np.frombuffer(data, np.uint8)
        img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        if img is None:
            from PIL import Image

            img = cv2.cvtColor(np.array(Image.open(io.BytesIO(data)).convert("RGB")), cv2.COLOR_RGB2BGR)
        pages.append(prepare_color(img))
    return pages[:max_pages] if max_pages else pages


def binarize(gray: np.ndarray) -> np.ndarray:
    """잉크=255 이진 이미지"""
    g = cv2.GaussianBlur(gray, (3, 3), 0)
    # 그림자가 있는 사진도 다루기 위해 배경 평탄화 후 Otsu
    bg = cv2.medianBlur(g, 51) if min(g.shape) > 200 else g
    norm = cv2.divide(g, bg, scale=255)
    otsu, _ = cv2.threshold(norm, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    # 연한 회색 줄(타브 프로그램 출력에 흔함)도 잡도록 기준을 넉넉히
    t = max(otsu, 195)
    b = np.where(norm < t, 255, 0).astype(np.uint8)
    # 사진: 흐리고 가는 줄은 주변보다 조금 어두운 정도 → 국소(적응형) 기준도 함께 사용
    if norm.std() > 0:
        noise = float(np.median(np.abs(norm[norm > 200].astype(int) - 255))) if (norm > 200).any() else 0
        if noise > 1.5:  # 잡음이 있는 사진 이미지
            ad = cv2.adaptiveThreshold(norm, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 31, 12)
            b = cv2.bitwise_or(b, ad)
            b = cv2.morphologyEx(b, cv2.MORPH_OPEN, np.ones((2, 2), np.uint8)) | cv2.morphologyEx(
                b, cv2.MORPH_OPEN, np.ones((1, 9), np.uint8))
    return b


def light_mask(gray: np.ndarray) -> np.ndarray:
    """아주 연한 회색 줄까지 잡는 민감한 이진화 (보표 줄·마디선 찾기 전용)"""
    g = cv2.GaussianBlur(gray, (3, 3), 0)
    bg = cv2.medianBlur(g, 51) if min(g.shape) > 200 else g
    norm = cv2.divide(g, bg, scale=255)
    return np.where(norm < 240, 255, 0).astype(np.uint8)


def deskew(gray: np.ndarray, binary: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    h, w = binary.shape
    small = cv2.resize(binary, (w // 4, h // 4), interpolation=cv2.INTER_AREA) if w > 800 else binary
    best, best_a = -1, 0.0
    for a in np.arange(-4, 4.01, 0.25):
        m = cv2.getRotationMatrix2D((small.shape[1] / 2, small.shape[0] / 2), a, 1)
        r = cv2.warpAffine(small, m, (small.shape[1], small.shape[0]))
        score = float(np.var(r.sum(axis=1)))
        if score > best:
            best, best_a = score, a
    if abs(best_a) < 0.2:
        return gray, binary
    m = cv2.getRotationMatrix2D((w / 2, h / 2), best_a, 1)
    gray = cv2.warpAffine(gray, m, (w, h), borderValue=255)
    binary = cv2.warpAffine(binary, m, (w, h), borderValue=0)
    return gray, binary


# ───────────────────────── 보표 찾기 ─────────────────────────

@dataclass
class Staff:
    page: int
    lines: list[float]          # 위 → 아래 y (위 = 가장 높은 줄 = 1번 줄)
    x0: int
    x1: int
    spacing: float
    barlines: list[int] = field(default_factory=list)
    tokens: list[dict] = field(default_factory=list)


def find_lines(binary: np.ndarray) -> tuple[np.ndarray, list[tuple[float, int, int]]]:
    h, w = binary.shape
    k = max(25, w // 40)
    horiz = cv2.morphologyEx(binary, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (k, 1)))
    rows = horiz.sum(axis=1) / 255
    thr = max(w * 0.06, rows.max() * 0.12) if rows.max() > 0 else 1
    cand = np.nonzero(rows > thr)[0]
    lines = []
    if len(cand):
        start = prev = cand[0]
        for y in list(cand[1:]) + [None]:
            if y is not None and y - prev <= 2:
                prev = y
                continue
            band = horiz[start:prev + 1]
            xs = np.nonzero(band.max(axis=0))[0]
            weights = rows[start:prev + 1]
            yc = float((np.arange(start, prev + 1) * weights).sum() / max(weights.sum(), 1))
            lines.append((yc, int(xs.min()), int(xs.max())))
            if y is not None:
                start = prev = y
    return horiz, lines


def group_staves(lines, n_lines: int, page: int) -> tuple[list[Staff], int]:
    staves, other = [], 0
    i = 0
    while i < len(lines):
        group = [lines[i]]
        j = i + 1
        while j < len(lines):
            gap = lines[j][0] - group[-1][0]
            if len(group) == 1:
                if gap < 4 or gap > 60 * 4:
                    break
            else:
                d = (group[-1][0] - group[0][0]) / (len(group) - 1)
                if abs(gap - d) > 0.22 * d:
                    break
            # 같은 보표의 줄은 길이·위치가 거의 같음 (셋잇단 괄호선 같은 짧은 선은 제외)
            a, b = group[-1], lines[j]
            ov = min(a[2], b[2]) - max(a[1], b[1])
            if ov < 0.8 * max(a[2] - a[1], b[2] - b[1]):
                break
            group.append(lines[j])
            j += 1
        if len(group) >= n_lines and len(group) % n_lines == 0:
            for g0 in range(0, len(group), n_lines):
                g = group[g0:g0 + n_lines]
                ys = [x[0] for x in g]
                staves.append(Staff(page, ys, int(np.median([x[1] for x in g])), int(np.median([x[2] for x in g])),
                                    (ys[-1] - ys[0]) / (n_lines - 1)))
            i = j
        else:
            if len(group) >= 4:
                other += 1
            i = max(j, i + 1)
    return staves, other


def find_barlines(binary: np.ndarray, st: Staff) -> list[int]:
    y0, y1 = int(st.lines[0]), int(st.lines[-1])
    hgt = y1 - y0
    region = binary[max(0, y0 - 2):y1 + 3, st.x0:st.x1 + 1]
    k = max(5, int(hgt * 0.9))
    vert = cv2.morphologyEx(region, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (1, k)))
    cand = np.nonzero(vert.max(axis=0))[0]
    # 리듬 기둥(보표 아래로 길게 이어짐)과 구분: 마디선은 맨 아래 줄 밑으로 내려가지 않음
    below0 = y1 + int(0.5 * st.spacing)
    below1 = min(binary.shape[0], y1 + int(1.6 * st.spacing))
    cols = []
    for c in cand:
        x = c + st.x0
        under = binary[below0:below1, max(0, x - 1):x + 2]
        if under.size and (under.max(axis=1) > 0).mean() > 0.6:
            continue
        # 맨 위 줄까지 닿아야 함
        if binary[max(0, y0 - 1):y0 + int(0.35 * st.spacing), max(0, x - 1):x + 2].max(initial=0) == 0:
            continue
        cols.append(c)
    cols = np.array(cols, int)
    xs = []
    if len(cols):
        start = prev = cols[0]
        for c in list(cols[1:]) + [None]:
            if c is not None and c - prev <= max(2, st.spacing * 0.9):
                prev = c
                continue
            xs.append(int((start + prev) / 2) + st.x0)
            if c is not None:
                start = prev = c
    return xs


# ───────────────────────── 숫자 찾기 ─────────────────────────

def erase_lines(ink: np.ndarray, hz: np.ndarray, lines: list[float], top: int, d: float, cross_any: bool = False) -> None:
    """보표 줄 지우기. 위아래로 다른 획이 지나가는 곳(숫자·기둥·쉼표)은 남김"""
    span = max(4, int(0.22 * d))
    for ly in lines:
        yc = int(round(ly)) - top
        lo, hi = max(0, yc - span), min(ink.shape[0], yc + span + 1)
        sums = hz[lo:hi].sum(axis=1)
        if sums.max() == 0:
            continue
        rows = [lo + i for i, v in enumerate(sums) if v > 0.3 * sums.max()]
        ra, rb = min(rows), max(rows)
        line_cols = hz[ra:rb + 1].max(axis=0) > 0
        above = ink[ra - 2] > 0 if ra - 2 >= 0 else np.zeros(ink.shape[1], bool)
        below = ink[rb + 2] > 0 if rb + 2 < ink.shape[0] else np.zeros(ink.shape[1], bool)
        both = (above | below) if cross_any else (above & below)
        cross = cv2.dilate(both.astype(np.uint8)[None, :], np.ones((1, 3), np.uint8))[0] > 0
        ink[max(0, ra - 1):rb + 2, line_cols & ~cross] = 0


def find_tokens(binary: np.ndarray, horiz: np.ndarray, st: Staff, bar_xs: list[int]) -> list[dict]:
    d = st.spacing
    top = max(0, int(st.lines[0] - 0.75 * d))
    bot = min(binary.shape[0], int(st.lines[-1] + 0.75 * d) + 1)
    x0, x1 = st.x0, st.x1 + 1
    ink = binary[top:bot, x0:x1].copy()
    hz = horiz[top:bot, x0:x1]
    # 줄 지우기: 숫자·기둥·박자표처럼 줄을 가로지르는 글자는 끊기지 않게
    erase_lines(ink, hz, st.lines, top, d)
    # 보표 위아래로 길게 뻗은 세로선(영상 재생 커서 등) 지우기
    # (기둥과 달리 커서는 맨 위 줄보다 위로도 길게 뻗어 있음)
    def _full_cols(y_a, y_b):
        y_a, y_b = max(0, int(y_a)), min(binary.shape[0], int(y_b))
        if y_b - y_a < 3:
            return np.zeros(x1 - x0, bool)
        reg_ = binary[y_a:y_b, x0:x1]
        op = cv2.morphologyEx(reg_, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (1, max(3, int((y_b - y_a) * 0.95)))))
        return op.max(axis=0) > 0
    if st.lines[0] - 1.8 * d > 0:
        cur = _full_cols(st.lines[0] - 1.8 * d, st.lines[0] - 0.3 * d) & _full_cols(st.lines[0], st.lines[-1]) \
            & _full_cols(st.lines[-1] + 0.3 * d, st.lines[-1] + 1.8 * d)
        for cx in np.nonzero(cur)[0]:
            ink[:, max(0, cx - 1):cx + 2] = 0
    for bx in bar_xs:  # 마디선 지우기
        a = max(0, bx - x0 - int(0.25 * d) - 2)
        ink[:, a:bx - x0 + int(0.25 * d) + 3] = 0
    ink = cv2.morphologyEx(ink, cv2.MORPH_CLOSE, np.ones((2, 2), np.uint8))
    n, lab, stats, _ = cv2.connectedComponentsWithStats((ink > 0).astype(np.uint8), 8)
    comps = []
    for i in range(1, n):
        x, y, w, h, area = stats[i]
        if 1.5 * d < h < 2.7 * d and 0.25 * d < w < 1.3 * d and 0 < y and y + h < ink.shape[0] - 1:
            # 위아래 줄의 숫자가 붙어버린 경우(흐린 사진) → 가장 얇은 가로 위치에서 나눔
            m = (lab[y:y + h, x:x + w] == i).astype(np.uint8)
            prof = m.sum(axis=1)
            lo, hi = int(h * 0.3), int(h * 0.7) + 1
            cut = lo + int(np.argmin(prof[lo:hi]))
            halves = []
            for (yy, mm) in ((y, m[:cut]), (y + cut, m[cut:])):
                ys_, xs_ = np.nonzero(mm)
                if len(xs_) == 0:
                    break
                cy_abs = top + yy + (ys_.min() + ys_.max()) / 2
                if min(abs(cy_abs - ly) for ly in st.lines) > 0.25 * d:
                    break  # 줄 위에 놓인 숫자가 아님 (쉼표 기호 등)
                halves.append((yy, mm))
            if len(halves) < 2:
                continue
            for (yy, mm) in halves:
                ys_, xs_ = np.nonzero(mm)
                if len(xs_) == 0:
                    continue
                sub = mm[ys_.min():ys_.max() + 1, xs_.min():xs_.max() + 1]
                sh, sw = sub.shape
                if 0.35 * d <= sh <= 1.25 * d:
                    comps.append({"x": x + xs_.min(), "y": yy + ys_.min(), "w": sw, "h": sh, "id": i, "mask": sub})
            continue
        if h < 0.35 * d or h > 1.25 * d or w > 1.3 * d or area < max(6, 0.04 * d * d):
            continue
        # 검사 영역 위/아래 끝에 닿은 것 = 기둥·꼬리처럼 영역 밖으로 이어지는 획
        if y <= 0 or y + h >= ink.shape[0] - 1:
            continue
        # 아주 가늘고 긴 것(기둥 조각)은 숫자 1보다 훨씬 가늘다
        if w < 0.12 * d and h > 0.5 * d:
            continue
        comps.append({"x": x, "y": y, "w": w, "h": h, "id": i})
    comps.sort(key=lambda c: c["x"])
    # 옆에 붙은 숫자 묶기 (예: 1 2 → 12)
    groups = []
    for c in comps:
        cy = c["y"] + c["h"] / 2
        if groups:
            g = groups[-1]
            last = g[-1]
            lcy = last["y"] + last["h"] / 2
            if c["x"] - (last["x"] + last["w"]) < 0.3 * d and abs(cy - lcy) < 0.3 * d:
                g.append(c)
                continue
        groups.append([c])
    # 글자 높이 기준: 타브 숫자보다 훨씬 큰 것(TAB 글자, 박자표)은 제외
    if groups:
        med_h = float(np.median([max(c["h"] for c in g) for g in groups]))
        # 너무 작은 것(마디 번호 등 작은 글씨)도 제외
        groups = [g for g in groups if 0.72 * med_h <= max(c["h"] for c in g) <= 1.25 * med_h]
    tokens = []
    for g in groups:
        digits, confs = [], []
        for c in g:
            glyph = c["mask"] if "mask" in c else (lab[c["y"]:c["y"] + c["h"], c["x"]:c["x"] + c["w"]] == c["id"]).astype(np.uint8)
            dgt, conf = classify_digit(glyph)
            if (conf < 0.6 or c["w"] > 0.95 * c["h"]) and c["w"] > 0.75 * c["h"]:
                # 붙어버린 두 자리 숫자(예: 11) → 가장 얇은 세로 위치에서 나눠 보기
                prof = glyph.sum(axis=0).astype(float)
                lo, hi = int(len(prof) * 0.3), int(len(prof) * 0.7) + 1
                if hi > lo:
                    cut = lo + int(np.argmin(prof[lo:hi]))
                    d1, c1 = classify_digit(glyph[:, :cut])
                    d2, c2 = classify_digit(glyph[:, cut:])
                    if d1 is not None and d2 is not None and min(c1, c2) > max(conf, 0.5):
                        digits += [d1, d2]
                        confs += [c1, c2]
                        continue
            digits.append(dgt)
            confs.append(conf)
        if any(x is None for x in digits) or min(confs) < 0.55:
            continue
        if len(digits) > 2:
            continue
        fret = int("".join(str(x) for x in digits))
        if fret > 24:
            continue
        gx0 = min(c["x"] for c in g) + x0
        gx1 = max(c["x"] + c["w"] for c in g) + x0
        gy0 = min(c["y"] for c in g) + top
        gy1 = max(c["y"] + c["h"] for c in g) + top
        cy = (gy0 + gy1) / 2
        dists = [abs(cy - ly) for ly in st.lines]
        s = int(np.argmin(dists))
        if dists[s] > 0.42 * d:
            continue
        tokens.append({"x": (gx0 + gx1) / 2, "x0": gx0, "x1": gx1, "y0": gy0, "y1": gy1, "line": s, "fret": fret,
                       "conf": float(min(confs))})
    return tokens


# ───────────────────────── 리듬 ─────────────────────────

def stem_info(binary: np.ndarray, st: Staff, x: float, x_lo: float, x_hi: float) -> dict | None:
    """숫자 열 아래(보표 밑)의 기둥·빔/꼬리 개수·점 찾기"""
    d = st.spacing
    yb = st.lines[-1]
    y_top = int(yb + 0.3 * d)
    y_bot = min(binary.shape[0], int(yb + 4.5 * d))
    xa, xb = int(x - 0.6 * d), int(x + 0.6 * d) + 1
    reg = binary[y_top:y_bot, max(0, xa):xb]
    if reg.size == 0:
        return None
    k = max(4, int(0.8 * d))
    vert = cv2.morphologyEx(reg, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (1, k)))
    cols = vert.sum(axis=0)
    if cols.max() == 0:
        return None
    c = int(np.argmax(cols))
    ys = np.nonzero(vert[:, c])[0]
    if len(ys) == 0:
        return None
    s_top, s_bot = int(ys.min()) + y_top, int(ys.max()) + y_top
    sx = c + max(0, xa)
    # 기둥의 실제 시작점: 위로 잉크가 이어지는 곳까지 (줄은 지나쳐 올라감)
    true_top = s_top
    while true_top > 0 and binary[true_top - 1, max(0, sx - 1):sx + 2].max() > 0:
        true_top -= 1
    length = s_bot - true_top
    # 빔/꼬리: 이 기둥과 연결된 획만 세기 (옆 음표의 꼬리는 제외)
    by0 = max(0, s_top - int(0.2 * d))
    by1 = min(binary.shape[0], s_bot + int(0.6 * d))
    bx0, bx1 = max(0, sx - int(1.2 * d)), min(binary.shape[1], sx + int(1.2 * d) + 1)
    sub = (binary[by0:by1, bx0:bx1] > 0).astype(np.uint8)
    nl, lab = cv2.connectedComponents(sub, connectivity=8)
    own = lab[max(0, s_bot - by0 - 2):s_bot - by0 + 1, sx - bx0]
    own_id = int(own[own > 0][0]) if (own > 0).any() else 0
    mask = (lab == own_id) if own_id else sub.astype(bool)
    beams = 0
    for off in (int(0.3 * d), -int(0.3 * d)):
        cx = sx - bx0 + off
        if not (0 <= cx < mask.shape[1]):
            continue
        prof = mask[:, max(0, cx - 1):cx + 2].any(axis=1)
        runs, inrun = 0, False
        for v in prof:
            if v and not inrun:
                runs += 1
            inrun = v
        beams = max(beams, runs)
    # 점음표: 기둥 끝 오른쪽의 작은 점
    dot = False
    dz = binary[s_bot - int(0.6 * d):s_bot + int(0.4 * d), sx + int(0.15 * d):sx + int(0.7 * d)]
    if dz.size:
        n, _, stt, _ = cv2.connectedComponentsWithStats((dz > 0).astype(np.uint8), 8)
        for i in range(1, n):
            w, h, a = stt[i][2], stt[i][3], stt[i][4]
            if 0.08 * d < w < 0.45 * d and 0.08 * d < h < 0.45 * d and abs(w - h) < 0.25 * d and a > 0.5 * w * h:
                if stt[i][0] > 1:  # 기둥에 붙지 않은 것
                    dot = True
    return {"x": sx, "top": true_top, "bot": s_bot, "len": length, "beams": min(beams, 4), "dot": dot}


def _head_comp(lab, stats, ids, d):
    """머리처럼 생긴 덩어리 (폭 0.7~2.6칸, 높이 0.5~5칸)"""
    best = None
    for i in ids:
        x, y, w, h, a = stats[i]
        if 0.7 * d <= w <= 2.6 * d and 0.5 * d <= h <= 5.2 * d and a >= 0.22 * d * d:
            if best is None or a > stats[best][4]:
                best = i
    return best


def staff_rhythm(binary: np.ndarray, horiz: np.ndarray, s5: Staff, x: float, y_limit: float) -> dict | None:
    """타브 위 오선 악보에서, 타브 숫자 열(x)에 해당하는 음표의 길이 읽기
    (머리 속이 빈지·찬지, 기둥, 빔/꼬리 개수, 점)"""
    d = s5.spacing
    y_top = int(max(0, s5.lines[0] - 6.5 * d))
    y_bot = int(min(binary.shape[0], s5.lines[-1] + 6.5 * d, y_limit))
    xa, xb = int(max(0, x - 3.2 * d)), int(min(binary.shape[1], x + 3.2 * d))
    if y_bot - y_top < 5 * d or xb - xa < 3 * d:
        return None
    raw = binary[y_top:y_bot, xa:xb]
    reg = raw.copy()
    erase_lines(reg, horiz[y_top:y_bot, xa:xb], s5.lines, y_top, d)
    cx = x - xa
    # 1) 기둥: 숫자 열 근처의 가장 긴 세로 획
    k = max(5, int(2.4 * d))
    vert = cv2.morphologyEx(reg, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (1, k)))
    lo, hi = int(max(0, cx - 1.15 * d)), int(min(reg.shape[1], cx + 1.15 * d + 1))
    best = None
    for c in range(lo, hi):
        ys = np.nonzero(vert[:, c])[0]
        if len(ys) == 0:
            continue
        # 가장 긴 연속 구간
        splits = np.nonzero(np.diff(ys) > 1)[0]
        starts = np.r_[ys[0], ys[splits + 1]]
        ends = np.r_[ys[splits], ys[-1]]
        j = int(np.argmax(ends - starts))
        ln = ends[j] - starts[j]
        if best is None or ln > best[3] + 1:
            best = (c, int(starts[j]), int(ends[j]), int(ln))
    sub = (reg > 0).astype(np.uint8)
    if best is None:
        # 기둥 없음 → 온음표 (속이 빈 머리)
        nl, lab, stt, _ = cv2.connectedComponentsWithStats(sub, 8)
        ids = [i for i in range(1, nl) if abs(stt[i][0] + stt[i][2] / 2 - cx) < 1.0 * d]
        hc = _head_comp(lab, stt, ids, d)
        if hc is None:
            return None
        return {"dur": 1920, "type": "whole", "dots": 0, "hollow": True}
    sc, s_top, s_bot, ln = best
    # 마디선(보표 높이와 똑같은 세로선)은 제외
    if abs((s_top + y_top) - s5.lines[0]) < 0.35 * d and abs((s_bot + y_top) - s5.lines[-1]) < 0.35 * d:
        return None
    # 2) 기둥을 지우고 덩어리 나누기
    sw = max(1, int(0.12 * d))
    nost = sub.copy()
    nost[s_top:s_bot + 1, max(0, sc - sw):sc + sw + 1] = 0
    nl, lab, stt, _ = cv2.connectedComponentsWithStats(nost, 8)

    def comps_near(end_y, side):
        x0 = sc + (0.1 * d if side > 0 else -1.8 * d)
        x1 = sc + (1.8 * d if side > 0 else -0.1 * d)
        y0, y1 = end_y - 0.9 * d, end_y + 0.9 * d
        sl = lab[int(max(0, y0)):int(min(lab.shape[0], y1)), int(max(0, x0)):int(min(lab.shape[1], x1))]
        return [int(i) for i in np.unique(sl) if i > 0]

    # 기둥이 위로(머리가 아래 왼쪽) / 아래로(머리가 위 오른쪽)
    h_up = _head_comp(lab, stt, comps_near(s_bot, -1), d)
    h_dn = _head_comp(lab, stt, comps_near(s_top, +1), d)
    if h_up is not None and (h_dn is None or stt[h_up][4] >= stt[h_dn][4]):
        head, head_end, free_end, direction = h_up, s_bot, s_top, 1
    elif h_dn is not None:
        head, head_end, free_end, direction = h_dn, s_top, s_bot, -1
    else:
        return None
    # 3) 머리 속이 비었는지 (2분음표): 줄을 지우지 않은 원본에서 머리 안쪽 구멍 찾기
    #    (기둥 옆 머리 자리만 잘라서 보므로 올림표의 빈 칸에는 속지 않음)
    hx, hy, hw, hh, ha = stt[head]
    hcx = sc - direction * 0.62 * d
    # 기둥까지 포함해서 잘라야 머리 테두리가 닫힘
    cx0 = int(max(0, sc - 1.55 * d)) if direction == 1 else int(max(0, sc - 0.2 * d))
    cx1 = int(sc + 0.2 * d) + 1 if direction == 1 else int(min(raw.shape[1], sc + 1.55 * d))
    cy0, cy1 = int(max(0, head_end - 0.85 * d)), int(min(raw.shape[0], head_end + 0.85 * d))
    crop = (raw[cy0:cy1, cx0:cx1] > 0).astype(np.uint8)
    hollow = False
    if crop.size:
        pad = np.pad(crop, 1)
        cv2.floodFill(pad, None, (0, 0), 1)
        holes = (pad[1:-1, 1:-1] == 0).astype(np.uint8)
        n3, _, s3, c3 = cv2.connectedComponentsWithStats(holes, 8)
        for i in range(1, n3):
            if s3[i][4] >= 0.05 * d * d and abs(c3[i][0] + cx0 - hcx) < 0.5 * d and s3[i][2] < 1.2 * d:
                hollow = True
    # 4) 빔·꼬리 개수: 기둥 끝(머리 반대쪽)에서 머리 쪽으로 훑으며 가로 획 세기
    span = int(min(2.6 * d, max(0.8 * d, ln - 1.1 * d)))
    beams = 0
    for off in (int(0.45 * d), -int(0.45 * d)):
        c2 = sc + off
        if not (0 <= c2 < sub.shape[1]):
            continue
        if direction == 1:
            a, b = max(0, free_end - int(0.3 * d)), min(sub.shape[0], free_end + span)
        else:
            a, b = max(0, free_end - span), min(sub.shape[0], free_end + int(0.3 * d) + 1)
        prof = sub[a:b, max(0, c2 - 1):c2 + 2].any(axis=1)
        # 얇은 덧줄·길쭉한 올림표 획은 빼고, 두께가 빔·꼬리만 한 획만 셈
        # (왼쪽은 올림표가 걸리기 쉬워 기둥 끝 가까이만 봄)
        if off < 0:
            prof = prof[: int(1.7 * d)] if direction == 1 else prof[-int(1.7 * d):]
        runs, ln_ = 0, 0
        for v in list(prof) + [False]:
            if v:
                ln_ += 1
            else:
                if max(3, 0.22 * d) <= ln_ <= (0.95 if off < 0 else 99) * d:
                    runs += 1
                ln_ = 0
        beams = max(beams, runs)
    beams = min(beams, 4)
    # 5) 점: 머리 오른쪽의 작은 둥근 점
    dot = False
    dz0, dz1 = hx + hw + int(0.12 * d), hx + hw + int(1.1 * d)
    hy_c = hy + hh / 2 if hh < 1.6 * d else (head_end)
    dzy0, dzy1 = int(max(0, hy_c - 0.75 * d)), int(min(sub.shape[0], hy_c + 0.75 * d))
    if dz1 > dz0 and dzy1 > dzy0:
        dzone = nost[dzy0:dzy1, max(0, dz0):min(sub.shape[1], dz1)]
        n2, _, s2, _ = cv2.connectedComponentsWithStats(dzone, 8)
        for i in range(1, n2):
            w, h, a = s2[i][2], s2[i][3], s2[i][4]
            if 0.18 * d < w < 0.62 * d and 0.18 * d < h < 0.62 * d and abs(w - h) < 0.3 * d and a > 0.45 * w * h:
                dot = True
    if hollow:
        dur, ty = 960, "half"
    else:
        dur, ty = BEAM_DUR[beams]
    return {"dur": int(dur * (1.5 if dot else 1)), "type": ty, "dots": 1 if dot else 0, "hollow": hollow, "beams": beams}


def find_time_sigs(binary: np.ndarray, horiz: np.ndarray, st: Staff, bar_xs: list[int],
                   tokens: list[dict] | None = None) -> list[dict]:
    """보표 안의 박자표(위아래로 쌓인 큰 숫자 두 개, 예: 3/4) 찾기"""
    d = st.spacing
    H = st.lines[-1] - st.lines[0]
    tokens = tokens or []
    # 박자표 숫자는 프렛 숫자보다 확실히 큼
    tok_h = float(np.median([t["y1"] - t["y0"] for t in tokens])) if tokens else 0.65 * d
    min_h = max(0.26 * H, 1.25 * tok_h)
    top, bot = max(0, int(st.lines[0] - 0.3 * d)), min(binary.shape[0], int(st.lines[-1] + 0.3 * d) + 1)
    x0, x1 = st.x0, st.x1 + 1
    ink = binary[top:bot, x0:x1].copy()
    erase_lines(ink, horiz[top:bot, x0:x1], st.lines, top, d)
    for bx in bar_xs:
        ink[:, max(0, bx - x0 - 2):bx - x0 + 3] = 0
    # 가운데에 걸친 글자 (TAB 표시의 'A' 같은 것) — 박자표와 구분용 (잇기 전에 확인)
    _, _, stt0, _ = cv2.connectedComponentsWithStats((ink > 0).astype(np.uint8), 8)
    mid0 = (st.lines[0] + st.lines[-1]) / 2 - top
    centered = [(x, x + w) for (x, y, w, h, a) in stt0[1:]
                if h >= 0.5 * tok_h and h < 0.45 * H and y < mid0 - 0.1 * d and y + h > mid0 + 0.1 * d
                and abs((y + h / 2) - mid0) < 0.35 * d]
    # 줄 지우기로 끊긴 굵은 숫자 다시 잇기 (세로로 줄 두께만큼)
    ink = cv2.morphologyEx(ink, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_RECT, (1, max(3, int(0.25 * d)))))
    n, lab, stt, _ = cv2.connectedComponentsWithStats((ink > 0).astype(np.uint8), 8)
    mid = (st.lines[0] + st.lines[-1]) / 2 - top
    halves = {"top": [], "bot": []}
    def add(x, y, w, h, mask):
        cy = y + h / 2
        side = "top" if cy < mid else "bot"
        # 박자표 숫자는 위/아래 절반 안에 들어감
        if side == "top" and y + h > mid + 0.35 * d:
            return
        if side == "bot" and y < mid - 0.35 * d:
            return
        halves[side].append({"x": x, "y": y, "w": w, "h": h, "mask": mask})

    for i in range(1, n):
        x, y, w, h, a = stt[i]
        if not (0.3 * d <= w <= 2.4 * d):
            continue
        mask = (lab[y:y + h, x:x + w] == i).astype(np.uint8)
        if 0.45 * H < h <= 1.2 * H and y < mid - 0.25 * d and y + h > mid + 0.25 * d:
            # 위아래 숫자가 붙어버린 경우 → 가운데 가장 얇은 곳에서 나눔
            # 박자표의 두 숫자는 보표 한가운데에서 만남 → 그 근처의 가장 얇은 곳
            prof = mask.sum(axis=1)
            c0 = int(round(mid - y))
            lo, hi = max(1, c0 - max(2, int(0.04 * h))), min(h - 1, c0 + max(2, int(0.04 * h)) + 1)
            if hi <= lo:
                continue
            cut = lo + int(np.argmin(prof[lo:hi]))
            for yy, mm in ((y, mask[:cut]), (y + cut, mask[cut:])):
                ys_, xs_ = np.nonzero(mm)
                if len(ys_) == 0:
                    continue
                sub = mm[ys_.min():ys_.max() + 1, xs_.min():xs_.max() + 1]
                if min_h <= sub.shape[0] <= 0.62 * H:
                    add(x + xs_.min(), yy + ys_.min(), sub.shape[1], sub.shape[0], sub)
            continue
        if min_h <= h <= 0.62 * H:
            add(x, y, w, h, mask)

    def groups(comps):
        comps = sorted(comps, key=lambda c: c["x"])
        out = []
        for c in comps:
            if out and c["x"] - (out[-1][-1]["x"] + out[-1][-1]["w"]) < 0.35 * d:
                out[-1].append(c)
            else:
                out.append([c])
        return out

    def read(g, allowed):
        # 박자표에 올 수 있는 숫자만 후보로 (위: 2~9·12, 아래: 2·4·8)
        val, conf = "", 9.0
        for k, c in enumerate(g):
            glyph = c["mask"]
            al = allowed if len(g) == 1 else ((1,) if k == 0 else (2, 6))  # 두 자리: 12, 16
            dgt, cf = classify_digit(glyph, timesig=True, allowed=al)
            if dgt is None:
                return None, 0.0
            val += str(dgt)
            conf = min(conf, cf)
        return int(val), conf

    found = []
    for gt in groups(halves["top"]):
        tx0 = min(c["x"] for c in gt)
        tx1 = max(c["x"] + c["w"] for c in gt)
        for gb in groups(halves["bot"]):
            bx0 = min(c["x"] for c in gb)
            bx1 = max(c["x"] + c["w"] for c in gb)
            if min(tx1, bx1) - max(tx0, bx0) < 0.4 * min(tx1 - tx0, bx1 - bx0):
                continue
            beats, c1 = read(gt, (2, 3, 4, 5, 6, 7, 9))
            btype, c2 = read(gb, (2, 4, 8))
            if beats is None or btype is None or min(c1, c2) < 0.3:
                continue
            cx_abs = x0 + (min(tx0, bx0) + max(tx1, bx1)) / 2
            # 위·가운데·아래 세 글자가 쌓여 있으면 TAB 표시 (박자표는 두 개)
            if any(min(cx1, max(tx1, bx1)) - max(cx0, min(tx0, bx0)) > 0.3 * (cx1 - cx0) for cx0, cx1 in centered):
                continue
            if cx_abs > st.x1 - 2.0 * d:  # 보표 맨 끝은 제외
                continue
            # 이미 프렛 숫자로 읽힌 자리(화음)는 박자표가 아님
            if any(t["x0"] - 0.2 * d < cx_abs < t["x1"] + 0.2 * d for t in tokens):
                continue
            if btype in (2, 4, 8, 16) and 1 <= beats <= 16:
                found.append({"x": x0 + (min(tx0, bx0) + max(tx1, bx1)) / 2, "beats": beats, "beat_type": btype})
    found.sort(key=lambda f: f["x"])
    return found


def find_rests(binary: np.ndarray, st: Staff, tokens: list[dict], bar_xs: list[int]) -> list[dict]:
    """보표 안의 쉼표 기호(줄을 가로지르는 1~3칸 높이의 기호) 찾기"""
    d = st.spacing
    top, bot = int(st.lines[0] - 0.2 * d), int(st.lines[-1] + 0.2 * d)
    x0, x1 = st.x0, st.x1 + 1
    reg = binary[top:bot, x0:x1].copy()
    # 줄 지우기 (쉼표 기호가 끊기지 않게)
    k = max(10, int(1.5 * d))
    hz = cv2.morphologyEx(reg, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (k, 1)))
    erase_lines(reg, hz, st.lines, top, d, cross_any=True)
    # 마디선 지우기
    for bx in bar_xs:
        reg[:, max(0, bx - x0 - int(0.3 * d)):bx - x0 + int(0.3 * d) + 1] = 0
    reg[:, :int(1.8 * d)] = 0  # 맨 앞 TAB 글자
    n, lab, stt, _ = cv2.connectedComponentsWithStats((reg > 0).astype(np.uint8), 8)
    out = []
    for i in range(1, n):
        x, y, w, h, a = stt[i]
        if not (0.9 * d < h < 3.4 * d and 0.25 * d < w < 1.1 * d):
            continue
        if y + h >= reg.shape[0] - 1 or y <= 0:  # 보표 밖으로 이어짐 = 기둥
            continue
        cx = x + x0 + w / 2
        if any(t["x0"] - 0.3 * d < cx < t["x1"] + 0.3 * d for t in tokens):
            continue
        if a < 0.15 * w * h:
            continue
        if out and abs(out[-1]["x"] - cx) < 0.5 * d:  # 같은 쉼표의 조각
            out[-1]["h"] = max(out[-1]["h"], h / d)
            continue
        out.append({"x": cx, "h": h / d})
    out.sort(key=lambda r: r["x"])
    if tokens:  # 첫 음보다 앞(박자표 자리)은 제외
        first_x = min(t["x0"] for t in tokens)
        out = [r for r in out if r["x"] > first_x]
    return out


def assign_rest_durations(rests: list[dict], missing: int) -> list[int] | None:
    """찾은 쉼표 기호들에 길이 배정 (합계 = 모자란 길이). 기호 높이로 종류를 짐작"""
    k = len(rests)
    if k == 0 or k > 4:
        return None
    from itertools import product

    def prior(h):
        return 480 if h > 2.0 else (120 if h > 1.5 else 240)
    best, best_cost = None, 1e9
    for combo in product([120, 240, 480, 960], repeat=k):
        if sum(combo) != missing:
            continue
        cost = sum(0 if v == prior(r["h"]) else 1 for v, r in zip(combo, rests))
        if cost < best_cost:
            best, best_cost = list(combo), cost
    return best


STD = [(1920, "whole", 0), (1440, "half", 1), (960, "half", 0), (720, "quarter", 1), (480, "quarter", 0),
       (360, "eighth", 1), (240, "eighth", 0), (180, "16th", 1), (120, "16th", 0), (60, "32nd", 0)]


def split_std(ticks: int) -> list[tuple[int, str, int]]:
    out = []
    left = ticks
    while left >= 60:
        for t, ty, dots in STD:
            if t <= left:
                out.append((t, ty, dots))
                left -= t
                break
    return out


def quantize_by_spacing(xs: list[float], x_start: float, x_end: float, total: int) -> list[int]:
    """숫자 간격 비율로 길이 추정 → 16분음표 단위로 맞추고 합계를 마디 길이에 맞춤"""
    n = len(xs)
    if n == 0:
        return []
    bounds = xs + [x_end]
    # 악보 조판은 길이가 2배여도 간격은 2배보다 덜 벌어짐 → 지수로 보정
    gaps = [max(1.0, bounds[i + 1] - bounds[i]) ** 1.6 for i in range(n)]
    unit = 120  # 16분음표
    units_total = total // unit
    if units_total < n:
        unit = 60
        units_total = total // unit
    raw = [g / sum(gaps) * units_total for g in gaps]
    nice = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32]
    # 동적 계획법: 각 음에 '좋은 길이'를 배정해 합계를 정확히 맞춤
    inf = float("inf")
    dp = [dict() for _ in range(n + 1)]
    dp[0][0] = (0.0, None)
    for i in range(n):
        for s, (cost, _) in dp[i].items():
            for v in nice:
                ns = s + v
                if ns > units_total:
                    break
                c = cost + (v - raw[i]) ** 2 / max(raw[i], 0.5) + (0.35 if v in (3, 6, 12, 24) else 0)
                if c < dp[i + 1].get(ns, (inf,))[0]:
                    dp[i + 1][ns] = (c, (s, v))
    if units_total in dp[n]:
        vals = []
        s = units_total
        for i in range(n, 0, -1):
            _, (ps, v) = dp[i][s]
            vals.append(v)
            s = ps
        return [v * unit for v in reversed(vals)]
    # 맞출 수 없으면 비율대로 반올림
    vals = [max(1, round(r)) for r in raw]
    return [v * unit for v in vals]


# ───────────────────────── 조성 추정 / MusicXML ─────────────────────────

STEPS = "CDEFGAB"
STEP_PC = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}


def key_alter(step: str, fifths: int) -> int:
    sharps, flats = "FCGDAEB", "BEADGCF"
    if fifths > 0 and step in sharps[:fifths]:
        return 1
    if fifths < 0 and step in flats[:-fifths]:
        return -1
    return 0


def estimate_key(midis: list[int]) -> int:
    if not midis:
        return 0
    hist = np.bincount(np.array(midis) % 12, minlength=12)
    best, best_f = -1e9, 0
    for f in range(-6, 7):
        scale = {(STEP_PC[s] + key_alter(s, f)) % 12 for s in STEPS}
        tonic = (7 * f) % 12
        score = sum(hist[pc] for pc in scale) + 0.15 * hist[tonic] - 0.01 * abs(f)
        if score > best:
            best, best_f = score, f
    return best_f


def spell(midi: int, fifths: int) -> tuple[str, int, int]:
    pc = midi % 12
    for s in STEPS:
        a = key_alter(s, fifths)
        if (STEP_PC[s] + a) % 12 == pc:
            return s, a, (midi - STEP_PC[s] - a) // 12 - 1
    table = "CCDDEFFGGAAB" if fifths >= 0 else "CDDEEFGGAABB"
    s = table[pc]
    a = (pc - STEP_PC[s] + 6) % 12 - 6
    return s, a, (midi - STEP_PC[s] - a) // 12 - 1


def build_musicxml(measures: list[list[dict]], instrument: str, tuning: list[int], capo: int,
                   beats: int, beat_type: int, title: str, tempo: int = 100,
                   times: list[tuple[int, int]] | None = None) -> str:
    allm = [n["midi"] for m in measures for ev in m for n in ev.get("notes", [])]
    fifths = estimate_key(allm)
    sign, line, octch = CLEFS[instrument]
    esc = lambda s: s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")  # noqa: E731
    o = ['<?xml version="1.0" encoding="UTF-8"?>', '<score-partwise version="4.0">',
         f"<work><work-title>{esc(title)}</work-title></work>",
         '<part-list><score-part id="P1">', f"<part-name>{NAMES[instrument]}</part-name>",
         f'<midi-instrument id="P1-I1"><midi-channel>1</midi-channel><midi-program>{PROGRAMS[instrument]}</midi-program></midi-instrument>',
         "</score-part></part-list>", '<part id="P1">']
    nstr = len(tuning)
    for mi, m in enumerate(measures):
        o.append(f'<measure number="{mi + 1}">')
        if mi == 0 and times:
            beats, beat_type = times[0]
        if mi > 0 and times and times[mi] != times[mi - 1]:
            # 박자가 바뀌는 마디
            o.append(f"<attributes><time><beats>{times[mi][0]}</beats><beat-type>{times[mi][1]}</beat-type></time></attributes>")
        if mi == 0:
            tun = "".join(
                f'<staff-tuning line="{i + 1}"><tuning-step>{spell(t, 0)[0]}</tuning-step>'
                + (f"<tuning-alter>{spell(t, 0)[1]}</tuning-alter>" if spell(t, 0)[1] else "")
                + f"<tuning-octave>{spell(t, 0)[2]}</tuning-octave></staff-tuning>" for i, t in enumerate(tuning))
            o.append(f"<attributes><divisions>{TPQ}</divisions><key><fifths>{fifths}</fifths></key>"
                     f"<time><beats>{beats}</beats><beat-type>{beat_type}</beat-type></time>"
                     f"<clef><sign>{sign}</sign><line>{line}</line>"
                     + (f"<clef-octave-change>{octch}</clef-octave-change>" if octch else "") + "</clef>"
                     f"<staff-details><staff-lines>5</staff-lines>{tun}" + (f"<capo>{capo}</capo>" if capo else "")
                     + "</staff-details></attributes>")
            o.append(f'<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit>'
                     f'<per-minute>{tempo}</per-minute></metronome></direction-type><sound tempo="{tempo}"/></direction>')
        for ev in m:
            dur, ty, dots = ev["dur"], ev["type"], ev["dots"]
            dot_xml = "<dot/>" * dots
            if not ev.get("notes"):
                o.append(f"<note><rest/><duration>{dur}</duration><voice>1</voice><type>{ty}</type>{dot_xml}</note>")
                continue
            for k, n in enumerate(sorted(ev["notes"], key=lambda n: n["midi"])):
                s, a, octv = spell(n["midi"], fifths)
                tie = ""
                nots = f"<technical><string>{n['string']}</string><fret>{n['fret']}</fret></technical>"
                if n.get("tie_stop"):
                    tie += '<tie type="stop"/>'
                    nots = '<tied type="stop"/>' + nots
                if n.get("tie_start"):
                    tie += '<tie type="start"/>'
                    nots = '<tied type="start"/>' + nots
                low = "<?scoremate-low?>" if n.get("conf", 1.0) < LOW_CONF else ""  # 숫자를 자신 없게 읽은 음
                o.append("<note>" + ("<chord/>" if k else "")
                         + f"<pitch><step>{s}</step>" + (f"<alter>{a}</alter>" if a else "") + f"<octave>{octv}</octave></pitch>"
                         f"<duration>{dur}</duration>{tie}<voice>1</voice><type>{ty}</type>{dot_xml}"
                         f"<notations>{nots}</notations>{low}</note>")
        if mi == len(measures) - 1:
            o.append('<barline location="right"><bar-style>light-heavy</bar-style></barline>')
        o.append("</measure>")
    o.append("</part></score-partwise>")
    return "\n".join(o)


# ───────────────────────── 전체 흐름 ─────────────────────────

BEAM_DUR = {0: (480, "quarter"), 1: (240, "eighth"), 2: (120, "16th"), 3: (60, "32nd"), 4: (30, "64th")}


def staff_spacing(gray: np.ndarray) -> float | None:
    """오선(5줄) 줄 간격(픽셀) 추정 — 없으면 None"""
    b = binarize(gray)
    _, lines = find_lines(b)
    st, _ = group_staves(lines, 5, 0)
    if not st:
        return None
    return float(np.median([x.spacing for x in st]))


def detect_layout(data: bytes, suffix: str, max_pages: int = 2) -> dict:
    """악보 종류 빠르게 훑어보기: 5줄(오선) / 6줄(기타 타브) / 4줄(베이스·우쿨렐레 타브) 보표 개수"""
    pages = load_pages(data, suffix, dpi=150, max_pages=max_pages)
    counts = {4: 0, 5: 0, 6: 0}
    for gray in pages:
        if gray.shape[1] < 2400:
            f = 2400 / gray.shape[1]
            f = min(f, (40e6 / (gray.shape[0] * gray.shape[1])) ** 0.5)  # 아주 긴 그림은 4천만 화소까지만
            if f > 1:
                gray = cv2.resize(gray, None, fx=f, fy=f, interpolation=cv2.INTER_CUBIC)
        b = binarize(gray)
        gray, b = deskew(gray, b)
        horiz, lines = find_lines(b)
        lm_h, lm_lines = find_lines(light_mask(gray))
        for n in (6, 5, 4):
            st, _ = group_staves(lines, n, 0)
            src_h = horiz
            if not st and n != 5:
                st, _ = group_staves(lm_lines, n, 0)
                src_h = lm_h
            if n == 5:
                counts[5] += len(st)
                continue
            # 타브로 인정하려면 줄 위에 프렛 숫자가 있어야 함
            for one in st:
                one.barlines = find_barlines(b, one)
                if len(find_tokens(b, src_h, one, one.barlines)) >= 3:
                    counts[n] += 1
    return {"staff5": counts[5], "tab6": counts[6], "tab4": counts[4]}


def recognize_tab(data: bytes, suffix: str, instrument: str = "guitar", tuning: list[int] | None = None,
                  capo: int = 0, time_sig: str = "auto", rhythm: str = "auto", title: str = "타브 악보",
                  tempo: int = 100) -> dict:
    tuning = list(tuning or TUNINGS[instrument])
    n_lines = len(tuning)
    pages = load_pages(data, suffix)
    systems: list[tuple[Staff, np.ndarray]] = []
    other_staves = 0
    diag: list[str] = []
    for pi, gray in enumerate(pages):
        # 너무 작은 사진은 확대
        if gray.shape[1] < 2400:
            f = 2400 / gray.shape[1]
            gray = cv2.resize(gray, None, fx=f, fy=f, interpolation=cv2.INTER_CUBIC)
        b = binarize(gray)
        gray, b = deskew(gray, b)
        horiz, lines = find_lines(b)
        staves, other = group_staves(lines, n_lines, pi)
        lm = None
        if not staves:
            # 아주 연한 회색 줄 → 민감한 기준으로 다시 찾기 (위치만 사용)
            lm = light_mask(gray)
            _, lines = find_lines(lm)
            staves, other = group_staves(lines, n_lines, pi)
        other_staves += other
        diag.append(f"{pi + 1}쪽: 가로줄 {len(lines)}개, {n_lines}줄 보표 {len(staves)}개")
        found_in_light = lm is not None
        # 오선+타브 악보: 각 타브 바로 위의 5줄 오선 (리듬 읽기용)
        five, _ = group_staves(lines, 5, pi) if n_lines != 5 else ([], 0)
        for st in staves:
            cands = [s5 for s5 in five if s5.lines[-1] < st.lines[0] and st.lines[0] - s5.lines[-1] < 14 * st.spacing
                     and min(s5.x1, st.x1) - max(s5.x0, st.x0) > 0.5 * (st.x1 - st.x0)]
            st.above = max(cands, key=lambda s5: s5.lines[-1]) if cands else None
            st.hz = horiz
        if found_in_light:
            horiz = cv2.morphologyEx(lm, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (max(25, lm.shape[1] // 40), 1)))
        for st in staves:
            # 줄이 아주 연한 악보는 마디선도 연함 → 민감한 기준으로 찾기
            st.barlines = find_barlines(lm if found_in_light else b, st)
            if len(st.barlines) < 2 and not found_in_light:
                if lm is None:
                    lm = light_mask(gray)
                st.barlines = find_barlines(lm, st)
            st.tokens = find_tokens(b, horiz, st, st.barlines)
            st.timesigs = find_time_sigs(b, horiz, st, st.barlines, st.tokens)
            st.rests = [r for r in find_rests(b, st, st.tokens, st.barlines)
                        if all(abs(r["x"] - t["x"]) > 1.2 * st.spacing for t in st.timesigs)]
            systems.append((st, b))
    if not systems:
        hint = f" ({other_staves}개의 다른 보표는 찾았어요 — 악기/줄 수 설정을 확인해 주세요)" if other_staves else ""
        print("[타브 진단] " + " / ".join(diag), flush=True)
        raise ValueError(f"{n_lines}줄 타브 보표를 찾지 못했습니다{hint}. [진단: {' / '.join(diag[:3])}]")

    # 마디 나누기 + 열(동시에 치는 음) 묶기
    raw_measures = []  # 각 마디: {cols:[{x, notes, stem}], xs, xe, staff}
    for st, b in systems:
        d = st.spacing
        bars = sorted(st.barlines)
        # 보표 시작선/끝선 보정
        edges = [st.x0] + [x for x in bars if st.x0 + 0.8 * d < x < st.x1 - 0.8 * d] + [st.x1]
        if bars and bars[0] <= st.x0 + 0.8 * d:
            pass
        # 보표 앞부분(TAB 표시/박자표) 건너뛰기: 첫 숫자 앞의 넓은 빈칸
        for k in range(len(edges) - 1):
            xs, xe = edges[k], edges[k + 1]
            toks = [t for t in st.tokens if xs < t["x"] < xe]
            if xe - xs < 1.5 * d:
                continue
            toks.sort(key=lambda t: t["x"])
            cols = []
            for t in toks:
                near = cols and (abs(t["x"] - cols[-1]["x"]) < 0.55 * d or (t["x0"] < max(q["x1"] for q in cols[-1]["toks"]) and t["x1"] > min(q["x0"] for q in cols[-1]["toks"])))
                if near and all(n["line"] != t["line"] for n in cols[-1]["toks"]):
                    cols[-1]["toks"].append(t)
                    cols[-1]["x"] = float(np.mean([q["x"] for q in cols[-1]["toks"]]))
                else:
                    cols.append({"x": t["x"], "toks": [t]})
            limit = min(cols[0]["x"] if cols else xe, xs + 8 * d)
            ts_here = [t for t in getattr(st, "timesigs", []) if xs - 0.5 * d < t["x"] < limit]
            raw_measures.append({"cols": cols, "xs": xs, "xe": xe, "staff": st, "bin": b, "first": k == 0,
                                 "ts": (ts_here[-1]["beats"], ts_here[-1]["beat_type"]) if ts_here else None,
                                 "rests": sorted((r for r in getattr(st, "rests", []) if xs < r["x"] < xe), key=lambda r: r["x"])})
    # 시스템 첫 마디에 숫자가 없고 폭이 좁으면 (TAB 글자 영역) 제거
    # (단, 박자표만 있는 좁은 칸이면 그 박자를 다음 마디로 넘김)
    kept, carry = [], None
    for m in raw_measures:
        if m["cols"] or (m["xe"] - m["xs"]) > 4 * m["staff"].spacing:
            if carry and not m["ts"]:
                m["ts"] = carry
            carry = None
            kept.append(m)
        elif m["ts"]:
            carry = m["ts"]
    raw_measures = kept

    # 리듬 표시 읽기
    stems_found = total_cols = 0
    for m in raw_measures:
        st = m["staff"]
        for c in m["cols"]:
            lo = min(t["x0"] for t in c["toks"])
            hi = max(t["x1"] for t in c["toks"])
            c["stem"] = stem_info(m["bin"], st, c["x"], lo, hi)
            total_cols += 1
            if c["stem"]:
                stems_found += 1
    use_stems = rhythm == "notation" or (rhythm == "auto" and total_cols and stems_found / total_cols > 0.6)
    # 오선+타브 악보: 위 오선의 음표 모양으로 리듬 읽기 (가장 정확)
    use_staff = False
    if rhythm in ("auto", "staff") and total_cols:
        staff_ok = 0
        for m in raw_measures:
            st = m["staff"]
            a = getattr(st, "above", None)
            for c in m["cols"]:
                c["srh"] = staff_rhythm(m["bin"], st.hz, a, c["x"], st.lines[0] - 0.4 * st.spacing) if a else None
                if c["srh"]:
                    staff_ok += 1
        use_staff = rhythm == "staff" or staff_ok / total_cols > 0.7
        if use_staff:
            for m in raw_measures:
                for c in m["cols"]:
                    r = c.get("srh") or {"dur": 1, "type": "quarter", "dots": 0}  # 못 읽은 열 → 이 마디는 간격으로 추정
                    c["dur"], c["type"], c["dots"] = r["dur"], r["type"], r["dots"]

    if use_stems and not use_staff:
        # 반음표(짧은 기둥) 판별용 기준 길이
        lens = [c["stem"]["len"] for m in raw_measures for c in m["cols"] if c.get("stem") and c["stem"]["beams"] == 0]
        ref = float(np.percentile(lens, 75)) if lens else 0
        for m in raw_measures:
            for c in m["cols"]:
                s = c.get("stem")
                if not s:
                    dur, ty = 1920, "whole"
                elif s["beams"] == 0 and s["top"] - max(t["y1"] for t in c["toks"]) > 0.8 * m["staff"].spacing:
                    # 2분음표: 기둥이 숫자에 붙지 않고 떨어져서 시작
                    dur, ty = 960, "half"
                else:
                    dur, ty = BEAM_DUR[s["beams"]]
                dots = 1 if s and s["dot"] else 0
                c["dur"], c["type"], c["dots"] = int(dur * (1.5 if dots else 1)), ty, dots

    # 박자 결정: 악보에 적힌 박자표가 있으면 마디마다 그대로 따르고,
    # 첫 박자표 전까지는 사용자가 고른 박자 → 없으면 자동 추정
    detected = [m["ts"] for m in raw_measures if m.get("ts")]
    if raw_measures and raw_measures[0].get("ts"):
        beats, beat_type = raw_measures[0]["ts"]
    elif time_sig and time_sig != "auto":
        beats, beat_type = (int(x) for x in time_sig.split("/"))
    elif detected:
        beats, beat_type = detected[0]
    elif use_stems or use_staff:
        sums = [sum(c["dur"] for c in m["cols"]) for m in raw_measures[1:-1] if m["cols"]] or \
               [sum(c["dur"] for c in m["cols"]) for m in raw_measures if m["cols"]]
        # 쉼표는 못 읽으므로 합계가 모자란 마디가 생김 → 자주 나오는 값 중 큰 쪽을 박자로
        # 마디 절반 이상이 정확히 같은 길이면 그 박자, 아니면 가장 흔한 4/4
        common = 1920
        if sums:
            best_v, best_n = 1920, 0
            for v in (1920, 1440, 960, 2400):
                cnt = sum(1 for x in sums if x == v)
                if cnt > best_n:
                    best_v, best_n = v, cnt
            if best_n >= 0.5 * len(sums):
                common = best_v
        beats, beat_type = {1920: (4, 4), 1440: (3, 4), 960: (2, 4), 720: (6, 8), 2400: (5, 4), 1080: (9, 8)}.get(common, (4, 4))
        if common == 1440 and all(c["type"] in ("eighth", "16th") for m in raw_measures for c in m["cols"]):
            beats, beat_type = 6, 8
    else:
        beats, beat_type = 4, 4
    cur = (beats, beat_type)
    for m in raw_measures:
        if m.get("ts"):
            cur = m["ts"]
        m["time"] = cur
    n_changes = sum(1 for i in range(1, len(raw_measures)) if raw_measures[i]["time"] != raw_measures[i - 1]["time"])

    measures_out = []
    times_out = []
    for m in raw_measures:
        st = m["staff"]
        cols = m["cols"]
        total = m["time"][0] * 4 * TPQ // m["time"][1]
        times_out.append(m["time"])
        if not cols:
            measures_out.append([{"dur": total, "type": "whole", "dots": 0}])
            continue
        inserts: dict[int, list[int]] = {}  # 몇 번째 열 뒤에 넣을 쉼표 길이들 (-1 = 마디 맨 앞)
        s_read = sum(c["dur"] for c in cols) if (use_stems or use_staff) else 0
        if (use_stems or use_staff) and s_read <= total and (total - s_read) % 60 == 0:
            durs = [(c["dur"], c["type"], c["dots"]) for c in cols]
            if s_read < total:
                missing = total - s_read
                rests = m.get("rests", [])
                assigned = assign_rest_durations(rests, missing)
                if assigned:
                    for r, du in zip(rests, assigned):
                        idx = sum(1 for c in cols if c["x"] < r["x"]) - 1
                        inserts.setdefault(idx, []).append(du)
                else:
                    # 쉼표 기호를 못 찾으면: 길이에 비해 간격이 가장 넓은 곳에 넣음
                    start_x = cols[0]["x"] if m.get("first") else m["xs"] + 1.2 * st.spacing
                    xs_ = [start_x] + [c["x"] for c in cols] + [m["xe"]]
                    best_i, best_r = len(cols) - 1, -1.0
                    for i in range(-1, len(cols)):
                        gap = xs_[i + 2] - xs_[i + 1]
                        r = gap / max(cols[i]["dur"], 60) if i >= 0 else gap / 240
                        if r > best_r:
                            best_r, best_i = r, i
                    inserts[best_i] = [missing]
        else:
            # 간격으로 추정 (또는 리듬 읽기 결과가 마디 길이와 안 맞을 때)
            ticks = quantize_by_spacing([c["x"] for c in cols], m["xs"], m["xe"] - 0.3 * st.spacing, total)
            durs = []
            for t in ticks:
                parts = split_std(t) or [(t, "quarter", 0)]
                durs.append(parts)  # 여러 조각이면 붙임줄로 연결
        evs = []
        for rd in inserts.get(-1, []):
            for du, ty, dots in split_std(rd):
                evs.append({"dur": du, "type": ty, "dots": dots})
        for ci, (c, dd) in enumerate(zip(cols, durs)):
            notes = []
            for t in c["toks"]:
                string_no = t["line"] + 1  # 위 = 1번 줄(가장 높은 줄)
                open_midi = tuning[n_lines - string_no]
                notes.append({"midi": open_midi + capo + t["fret"], "string": string_no, "fret": t["fret"], "conf": t.get("conf", 1.0)})
            pieces = dd if isinstance(dd, list) else [dd]
            for pi_, (du, ty, dots) in enumerate(pieces):
                ns = [dict(n) for n in notes]
                for n in ns:
                    if pi_ < len(pieces) - 1:
                        n["tie_start"] = True
                    if pi_ > 0:
                        n["tie_stop"] = True
                evs.append({"dur": du, "type": ty, "dots": dots, "notes": ns})
            for rd in inserts.get(ci, []):
                for du, ty, dots in split_std(rd):
                    evs.append({"dur": du, "type": ty, "dots": dots})
        # 마디 길이 맞추기
        s = sum(e["dur"] for e in evs)
        if s < total:
            for du, ty, dots in split_std(total - s):
                evs.append({"dur": du, "type": ty, "dots": dots})
        elif s > total:
            acc, cut = 0, []
            for e in evs:
                if acc + e["dur"] > total:
                    left = total - acc
                    if left >= 60:
                        du, ty, dots = split_std(left)[0]
                        cut.append({**e, "dur": du, "type": ty, "dots": dots})
                    break
                cut.append(e)
                acc += e["dur"]
            evs = cut
            s2 = sum(e["dur"] for e in evs)
            for du, ty, dots in split_std(total - s2):
                evs.append({"dur": du, "type": ty, "dots": dots})
        measures_out.append(evs)

    xml = build_musicxml(measures_out, instrument, tuning, capo, beats, beat_type, title, tempo, times=times_out)
    n_notes = sum(len(c["toks"]) for m in raw_measures for c in m["cols"])
    return {
        "xml": xml,
        "stats": {
            "pages": len(pages), "systems": len(systems), "measures": len(measures_out), "notes": n_notes,
            "rhythm": "staff" if use_staff else "notation" if use_stems else "spacing",
            "time": f"{beats}/{beat_type}" + (f" (박자 변경 {n_changes}번)" if n_changes else ""),
        },
    }


if __name__ == "__main__":
    import sys

    if len(sys.argv) >= 3 and sys.argv[1] == "build-timesig":
        build_timesig_templates(sys.argv[2:])
        print("박자표 견본 생성 완료:", TIMESIG_FILE)
    if len(sys.argv) >= 3 and sys.argv[1] == "build-templates":
        build_templates(Path(sys.argv[2]))
        print("견본 생성 완료:", TEMPLATE_FILE)
