"""스코어메이트 안드로이드 앱 — 네이티브 파이썬(Chaquopy)에서 오선 악보 인식 전체를 실행

웹뷰 안 파이썬(Pyodide)보다 몇 배 빠름. homr_web 의 단계(그림 분석 → 보표 찾기 → 보표 읽기 → 마무리)를
그대로 쓰고, 모델 계산은 같은 앱 안의 자바 엔진(OmrEngine)을 bridge 로 바로 부름.
"""

from __future__ import annotations

import json
import os
import tempfile
import time

import numpy as np

import homr_web as hw


_workdir = None


def set_workdir(path: str) -> str:
    """안드로이드에는 /tmp 가 없음 → 앱의 임시 폴더를 씀 (homr_web 의 사진 임시 파일 포함)"""
    global _workdir
    _workdir = path
    os.makedirs(path, exist_ok=True)
    tempfile.tempdir = path
    os.environ["TMPDIR"] = path
    return path


def _tmp(name: str) -> str:
    return os.path.join(_workdir or tempfile.gettempdir(), name)


def warm() -> str:
    """앱을 켤 때 미리 불러 두기 (numpy·cv2·homr import)"""
    return "ok"


def recognize_pages(paths_json: str, title: str, bridge) -> str:
    paths = json.loads(paths_json)
    T = {"py": 0.0, "seg": 0.0, "staff": 0.0}
    results = []
    for i, path in enumerate(paths):
        with open(path, "rb") as f:
            data = f.read()
        suffix = os.path.splitext(path)[1].lower() or ".jpg"
        page = f" ({i + 1}/{len(paths)}쪽)" if len(paths) > 1 else ""
        hw.reset()
        done = None
        try:
            for _round in range(8):
                bridge.progress("악보 구조 찾는 중…" + page)
                t0 = time.time()
                r = hw.step(data, json.dumps({"suffix": suffix, "title": title if len(paths) == 1 else ""}))
                T["py"] += time.time() - t0
                t0 = time.time()
                if "xml" in r:
                    done = r
                    break
                if r["need"] == "segnet":
                    patches = np.ascontiguousarray(r["patches"], dtype=np.uint8)
                    pin, pout = _tmp("sm_seg_in.bin"), _tmp("sm_seg_out.bin")
                    patches.tofile(pin)
                    bridge.segmentFile(pin, int(len(patches)), int(r["win"]), pout, page)
                    hw.put_segnet(r["key"], np.fromfile(pout, dtype=np.uint8))
                    T["seg"] += time.time() - t0
                elif r["need"] == "tromr":
                    c = r["config"]
                    items = r["items"]
                    bridge.progress(f"보표 읽는 중… ({len(items)}줄 동시에){page}")
                    shape = [int(v) for v in items[0]["x"].shape]  # 1×1×h×w (모든 줄이 같은 크기)
                    sin, sout = _tmp("sm_staff_in.bin"), _tmp("sm_staff_out.bin")
                    np.concatenate([np.ascontiguousarray(it["x"], dtype="<f4").ravel() for it in items]).tofile(sin)
                    bridge.readStavesFile(sin, len(items), shape[2], shape[3], int(c["max_seq_len"]),
                                          int(c["eos_token"]), int(c["depth"]), int(c["heads"]), int(c["dim"]), sout)
                    buf = np.fromfile(sout, dtype=np.uint8).tobytes()
                    pos = 0
                    for it in items:
                        nt, na = np.frombuffer(buf, dtype="<i4", count=2, offset=pos)
                        pos += 8
                        toks = np.frombuffer(buf, dtype="<i4", count=int(nt), offset=pos)
                        pos += 4 * int(nt)
                        att = np.frombuffer(buf, dtype="<f4", count=int(na), offset=pos)
                        pos += 4 * int(na)
                        hw.put_tromr(it["key"], toks, att)
                    T["staff"] += time.time() - t0
            if done is None:
                results.append({"ok": False, "error": "악보를 끝까지 읽지 못했어요."})
            else:
                results.append({"ok": True, "xml": done["xml"], "staffs": done.get("staffs", 0)})
        except Exception as e:  # noqa: BLE001 — 한 쪽이 실패해도 나머지 쪽은 계속
            msg = str(e).strip().splitlines()[-1] if str(e).strip() else type(e).__name__
            results.append({"ok": False, "error": msg})
    timing = (f"그림 분석 {T['seg']:.1f}초 · 보표 읽기 {T['staff']:.1f}초 · 구조 찾기 {T['py']:.1f}초 "
              f"— 빠른 엔진(네이티브 파이썬)")
    return json.dumps({"results": results, "timing": timing})


def detect_layout(path: str) -> str:
    """타브 악보인지 오선 악보인지 (오선 인식에 타브를 넣었을 때 타브 인식을 권하려고)"""
    try:
        from smtab import tabomr

        with open(path, "rb") as f:
            data = f.read()
        return json.dumps(tabomr.detect_layout(data, os.path.splitext(path)[1].lower() or ".jpg"))
    except Exception:  # noqa: BLE001
        return "null"
