"""스코어메이트 앱 — 기기 안 오선 악보 인식 (homr)

homr(https://github.com/liebharc/homr, AGPL-3.0)의 파이썬 처리를 그대로 쓰고,
인공지능 모델 계산(악보 그림 분석 segnet, 보표 읽기 encoder·decoder)만 바깥(앱의 ONNX Runtime Web)에
맡겨요. 파이썬은 "이 계산이 필요해요"라고 알려 주고 멈춘 뒤, 결과를 받아 처음부터 다시 돌면서
저장된 결과를 꺼내 씁니다. (휴대폰 안 파이썬은 모델 계산을 기다리는 동안 멈춰 있을 수 없어서)

    step(img_bytes, opts) → {"xml": ...}                       끝
                          → {"need": "segnet", "key", "patches"}  악보 그림 분석 필요
                          → {"need": "tromr", "items": [...]}     보표 읽기 필요
    put_segnet(key, classes)  /  put_tromr(key, tokens, attention)
"""

from __future__ import annotations

import copy
import hashlib
import os
import re
import sys
import tempfile
import types
import xml.etree.ElementTree as ET

import numpy as np


def _stub(name: str, **attrs) -> None:
    """앱에는 없는 부품(PDF 읽기·제목 글자 인식·내려받기·onnxruntime)은 빈 껍데기로"""
    try:
        __import__(name)
    except Exception:  # noqa: BLE001
        mod = types.ModuleType(name)
        for k, v in attrs.items():
            setattr(mod, k, v)
        sys.modules[name] = mod


class _Unavailable:
    def __init__(self, *a, **k):
        raise RuntimeError("not available in the app")


_stub("onnxruntime", InferenceSession=_Unavailable, OrtValue=_Unavailable, SessionOptions=_Unavailable,
      get_available_providers=lambda: ["CPUExecutionProvider"], get_device=lambda: "CPU")
_stub("pypdfium2")
_stub("rapidocr", RapidOCR=_Unavailable)
_stub("requests")

import cv2  # noqa: E402

# 안드로이드 네이티브 파이썬의 OpenCV(4.5)에는 cv2.typing(형식 이름만 담긴 모듈, 4.8부터)이 없음 → 빈 이름으로 채움
try:
    import cv2.typing  # noqa: F401,E402
except Exception:  # noqa: BLE001
    _cvt = types.ModuleType("cv2.typing")
    for _n in ("MatLike", "RotatedRect", "Point", "Point2f", "Size", "Rect", "Scalar", "NumPyArrayNumeric"):
        setattr(_cvt, _n, object)
    sys.modules["cv2.typing"] = _cvt
    cv2.typing = _cvt

from homr import main as hm  # noqa: E402
from homr import staff_parsing as sp  # noqa: E402
from homr import staff_parsing_tromr as spt  # noqa: E402
from homr.music_xml_generator import XmlGeneratorArguments, generate_xml  # noqa: E402
from homr.segmentation.inference_segnet import ExtractResult, extract_patch, merge_patches  # noqa: E402
from homr.transformer.configs import Config  # noqa: E402
from homr.transformer.staff2score import _transform  # noqa: E402
from homr.transformer.vocabulary import EncodedSymbol  # noqa: E402

WIN = 320  # segnet 입력 크기


class _Need(Exception):
    pass


_seg_cache: dict[str, np.ndarray] = {}
_detect_cache: dict = {}
_tromr_cache: dict[str, list[EncodedSymbol]] = {}
_tromr_pending: dict[str, np.ndarray] = {}
_config = Config()
_vocab = {
    "rhythm": {v: k for k, v in _config.rhythm_vocab.items()},
    "pitch": {v: k for k, v in _config.pitch_vocab.items()},
    "lift": {v: k for k, v in _config.lift_vocab.items()},
    "articulation": {v: k for k, v in _config.articulation_vocab.items()},
    "slur": {v: k for k, v in _config.slur_vocab.items()},
    "position": {v: k for k, v in _config.position_vocab.items()},
}


def _key(arr: np.ndarray) -> str:
    return hashlib.sha1(np.ascontiguousarray(arr).tobytes()).hexdigest() + "x".join(map(str, arr.shape))


# ───── 1) 악보 그림 분석 (segnet) ─────
def _tiles(h: int, w: int, step: int):
    for y_loop in range(0, max(h, WIN), step):
        y = min(y_loop, h - WIN)
        for x_loop in range(0, max(w, WIN), step):
            yield y, min(x_loop, w - WIN)


def _web_extract(original_image, img_path_str, use_cache=False, use_gpu_inference=True,
                 batch_size=8, step_size=-1, win_size=WIN):
    step = win_size // 2 if step_size < 0 else step_size
    gray = original_image if original_image.ndim == 2 else cv2.cvtColor(original_image, cv2.COLOR_BGR2GRAY)
    k = _key(gray) + f"s{step}"
    if k not in _seg_cache:
        # 회색 한 장(0~255)만 넘김 → 앱에서 3채널 float로 바꿔 모델에 넣음
        img = gray[None, :, :]
        h, w = gray.shape
        patches = np.stack([extract_patch(img, y, x, WIN)[0] for y, x in _tiles(h, w, step)]).astype(np.uint8)
        raise _Need({"need": "segnet", "key": k, "patches": patches, "win": WIN})
    data = list(_seg_cache[k])
    merged = merge_patches(data, (int(gray.shape[0]), int(gray.shape[1])), WIN, step)
    stems_rests = (merged == 1).astype(np.uint8)
    notehead = (merged == 2).astype(np.uint8)
    clefs_keys = (merged == 3).astype(np.uint8)
    staff = (merged == 4).astype(np.uint8)
    symbols = (merged == 5).astype(np.uint8)
    original_image = cv2.resize(original_image, (staff.shape[1], staff.shape[0]))
    return ExtractResult(img_path_str, original_image, staff, symbols, stems_rests, notehead, clefs_keys)


hm.extract = _web_extract


# ───── 2) 보표 읽기 (TrOMR encoder + decoder) ─────
class _WebStaff2Score:
    def predict(self, image: np.ndarray) -> list[EncodedSymbol]:
        x = _transform(image=image)
        k = _key(x)
        if k in _tromr_cache:
            return _tromr_cache[k]
        _tromr_pending[k] = x
        return []  # 일단 빈 결과로 끝까지 돌며 필요한 보표를 모두 모음


spt.inference = _WebStaff2Score()


def _arr(x, dtype) -> np.ndarray:
    """앱(JS)의 배열·파이썬 목록 모두 numpy로"""
    if hasattr(x, "to_bytes"):  # JS 타입 배열 (Uint8Array·Int32Array·Float32Array)
        return np.frombuffer(x.to_bytes(), dtype=dtype).copy()
    return np.asarray(x, dtype=dtype)


# ───── 보표 그림 만들기(펴기)는 단계마다 같은 결과 → 한 번만 ─────
_prep_cache: dict = {}
_orig_prepare = sp.prepare_staff_image


def _staff_sig(index, staff) -> tuple:
    g = staff.grid
    return (index, len(g), round(g[0].x, 2), round(g[-1].x, 2), tuple(round(v, 2) for v in g[0].y), tuple(round(v, 2) for v in g[-1].y))


def _cached_prepare(debug, index, staff, image, regions):
    k = _staff_sig(index, staff)
    if k not in _prep_cache:
        _prep_cache[k] = _orig_prepare(debug, index, staff, image, regions)
    img, transformed, to_page = _prep_cache[k]
    return img.copy(), copy.deepcopy(transformed), to_page


sp.prepare_staff_image = _cached_prepare


def put_segnet(key: str, classes) -> None:
    _seg_cache[key] = _arr(classes, np.uint8).reshape(-1, WIN, WIN)


def put_tromr(key: str, tokens, attention) -> None:
    """tokens: 단계마다 [rhythm, pitch, lift, articulation, slur, position] 번호, attention: 단계마다 좌표"""
    toks = _arr(tokens, np.int32).reshape(-1, 6)
    att = _arr(attention, np.float32).reshape(len(toks), -1) if len(toks) else np.zeros((0, 2), np.float32)
    out = []
    for i, (r, p, l, a, s, pos) in enumerate(toks):
        def tok(kind, n):
            t = _vocab[kind].get(int(n), "")
            return "" if t in ("[BOS]", "[EOS]", "[PAD]") else t
        out.append(EncodedSymbol(rhythm=tok("rhythm", r), pitch=tok("pitch", p), lift=tok("lift", l),
                                 articulation=tok("articulation", a), slur=tok("slur", s),
                                 position=tok("position", pos), coordinates=att[i]))
    _tromr_cache[key] = out


def decoder_config() -> dict:
    c = _config
    return {"max_seq_len": int(c.max_seq_len), "eos_token": int(c.eos_token), "depth": int(c.decoder_depth),
            "heads": int(c.decoder_heads), "dim": int(c.decoder_dim)}


# ───── 3) 한 페이지 처리 ─────
def step(img_bytes, opts_json: str = "{}") -> dict:
    import json

    opts = json.loads(opts_json or "{}")
    data = bytes(img_bytes.to_py() if hasattr(img_bytes, "to_py") else img_bytes)
    tmp = os.path.join(tempfile.gettempdir(), "sm_page" + (opts.get("suffix") or ".png"))
    with open(tmp, "wb") as f:
        f.write(data)
    cfg = hm.ProcessingConfig(
        enable_debug=False, enable_cache=False, write_staff_positions=False, read_staff_positions=False,
        selected_staff=-1, transformer_use_gpu=False, segnet_use_gpu=False, coreml_encoder=False,
        title_detection=False,
    )
    _tromr_pending.clear()
    try:
        # 보표 찾기(가장 오래 걸리는 파이썬 처리)는 쪽마다 한 번만 하고, 다음 단계에서는 저장해 둔 결과를 씀
        dkey = hashlib.sha1(data).hexdigest()
        if dkey in _detect_cache:
            # 마지막 단계: 저장해 둔 것을 그대로 씀 (복사 생략 — 더 쓸 일이 없음)
            multi_staffs, image, debug, to_input_image = _detect_cache.pop(dkey)
        else:
            multi_staffs, image, debug, _title, _n, to_input_image = hm.detect_staffs_in_image(tmp, cfg)
            multi_staffs = hm.repair_systems(debug, multi_staffs)
            _detect_cache.clear()
            _detect_cache[dkey] = copy.deepcopy((multi_staffs, image, debug, to_input_image))
        tcfg = Config()
        tcfg.use_gpu_inference = False
        result_staffs = hm.parse_staffs(debug, multi_staffs, image, selected_staff=-1, config=tcfg,
                                        page_to_input_image=to_input_image)
    except _Need as need:
        return need.args[0]
    except Exception:
        if not _tromr_pending:  # 빈 결과 때문에 생긴 오류면 보표 읽기부터 하고 다시
            raise
    if _tromr_pending:
        items = [{"key": k, "x": v} for k, v in _tromr_pending.items()]
        _tromr_pending.clear()
        return {"need": "tromr", "items": items, "config": decoder_config()}
    title = opts.get("title") or ""
    xml = generate_xml(XmlGeneratorArguments(False, None, None), result_staffs, title)
    _drop_empty_measures(xml)
    text = ET.tostring(xml, encoding="unicode")
    # 음표의 사진 속 위치(픽셀) → 0~1 비율로 (앱이 원본 사진 위에 연주 커서를 그림)
    shape = cv2.imread(tmp).shape
    h, w = float(shape[0]), float(shape[1])
    text = re.sub(r"<!--\s*imgpos:\s*([-\d.]+),\s*([-\d.]+)\s*-->",
                  lambda m: f"<?scoremate-img {float(m.group(1)) / w:.4f} {float(m.group(2)) / h:.4f}?>", text)
    n_staffs = len(result_staffs)
    return {"xml": '<?xml version="1.0" encoding="UTF-8"?>\n' + text, "staffs": n_staffs}


def _drop_empty_measures(root) -> None:
    """음표가 하나도 없는 마디(예: 반복 기호 뒤 줄바꿈만 든 마디)는 다음 마디에 합침"""
    for part in root.findall("part"):
        measures = part.findall("measure")
        carry = []
        for m in measures:
            if m.find("note") is None:
                carry.extend(list(m))
                part.remove(m)
                continue
            if carry:
                for i, child in enumerate(c for c in carry if c.tag != "barline"):
                    m.insert(i, child)
                carry = []
        for n, m in enumerate(part.findall("measure"), start=1):
            m.set("number", str(n))


def step_js(img_bytes, opts_json: str = "{}") -> str:
    """앱용: 큰 배열은 바이트로 바꿔 넘김 (JSON 안에는 크기·자리만)"""
    import json

    global _blobs
    r = step(img_bytes, opts_json)
    _blobs = []
    if r.get("need") == "segnet":
        _blobs = [r["patches"].tobytes()]
        return json.dumps({"need": "segnet", "key": r["key"], "count": int(len(r["patches"])), "win": WIN})
    if r.get("need") == "tromr":
        items = []
        for it in r["items"]:
            _blobs.append(np.ascontiguousarray(it["x"], dtype=np.float32).tobytes())
            items.append({"key": it["key"], "shape": list(it["x"].shape)})
        return json.dumps({"need": "tromr", "items": items, "config": r["config"]})
    return json.dumps(r)


_blobs: list[bytes] = []


def blob(i: int) -> bytes:
    return _blobs[i]


def reset() -> None:
    _seg_cache.clear()
    _detect_cache.clear()
    _prep_cache.clear()
    _tromr_cache.clear()
    _tromr_pending.clear()
