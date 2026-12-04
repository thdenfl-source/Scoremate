// 스코어메이트 앱 — 기기 안에서 파이썬(Pyodide)으로 악보 인식 (화면이 멈추지 않게 따로 실행)
//  · 타브 인식: Mac 서버의 server/tabomr.py 를 그대로 씀 → 결과가 서버와 같음
//  · 오선 악보 인식: homr(파이썬) + 인공지능 모델 3개(ONNX Runtime Web)
let pyReady = null;
let omrReady = null;

function init(base) {
  if (!pyReady) {
    pyReady = (async () => {
      importScripts(`${base}vendor/pyodide/pyodide.js`);
      // eslint-disable-next-line no-undef
      const py = await loadPyodide({ indexURL: `${base}vendor/pyodide/` });
      await py.loadPackage(['numpy', 'opencv-python']);
      for (const f of ['tabomr.py', 'tab_digits.npz', 'tab_timesig.npz']) {
        const r = await fetch(`${base}py/${f}`);
        if (!r.ok) throw new Error(`인식 부품(${f})을 찾지 못했어요.`);
        py.FS.writeFile(`/home/pyodide/${f}`, new Uint8Array(await r.arrayBuffer()));
      }
      py.runPython("import sys; sys.path.insert(0, '/home/pyodide')");
      return py;
    })().catch((e) => { pyReady = null; throw e; });
  }
  return pyReady;
}

// ───── 앱의 네이티브 인식 엔진 (안드로이드: 폰의 여러 코어) — 작업자는 화면 쪽에 부탁해서 부름 ─────
const nativeWait = new Map();
let nativeSeq = 0;
function nativeCall(method, args, transfer = []) {
  const id = ++nativeSeq;
  return new Promise((resolve, reject) => {
    nativeWait.set(id, { resolve, reject });
    self.postMessage({ nativeReq: { id, method, args } }, transfer);
  });
}

// ───── 오선 악보 인식 준비: homr 파이썬 파일 + 모델 ─────
// 네이티브 엔진이 한 번 실패하면 이 작업자에서는 다시 쓰지 않음 (앱 안 엔진으로)
let nativeBroken = false;
function initOmr(base, progress, useNative = false) {
  if (nativeBroken) useNative = false;
  if (!omrReady) {
    omrReady = (async () => {
      progress('앱 안 파이썬 준비 중…');
      const py = await init(base);
      progress('악보 인식 준비 중… (처음 한 번은 30초쯤 걸려요)');
      await py.loadPackage(['pillow', 'typing-extensions', 'lzma']);
      const files = await (await fetch(`${base}py/homr-files.json`)).json();
      for (const f of files) {
        const r = await fetch(`${base}py/${f}`);
        if (!r.ok) throw new Error(`인식 부품(${f})을 찾지 못했어요.`);
        const dst = `/home/pyodide/${f}`;
        py.FS.mkdirTree(dst.slice(0, dst.lastIndexOf('/')));
        py.FS.writeFile(dst, new Uint8Array(await r.arrayBuffer()));
      }
      py.runPython('import homr_web');
      if (useNative) {
        progress('빠른 인식 엔진 준비 중…');
        try {
          const r = await nativeCall('load', {});
          return { py, native: true, threads: r.threads };
        } catch (e) { console.warn('네이티브 엔진 사용 안 함 → 앱 안 엔진으로:', e?.message || e); }
      }
      importScripts(`${base}vendor/ort/ort.webgpu.min.js`);
      const ort = self.ort;
      ort.env.wasm.wasmPaths = `${base}vendor/ort/`;
      ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
      const opts = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
      const sess = {};
      const env = { py, ort, sess, segGpu: false, segBuf: null, opts };
      for (const [k, label] of [['segnet', '악보 그림 분석'], ['encoder', '보표 읽기 1'], ['decoder', '보표 읽기 2']]) {
        progress(`인식 모델 불러오는 중… (${label})`);
        const r = await fetch(`${base}models/${k}.onnx`);
        if (!r.ok) throw new Error(`인식 모델(${k})을 찾지 못했어요.`);
        const buf = new Uint8Array(await r.arrayBuffer());
        if (k === 'segnet') {
          env.segBuf = buf;
          // 그림 분석은 계산이 많아서, 폰의 그래픽칩(WebGPU)을 쓸 수 있으면 씀 (안 되면 CPU)
          try {
            if (self.navigator?.gpu && (await navigator.gpu.requestAdapter())) {
              sess.segnet = await ort.InferenceSession.create(buf, { ...opts, executionProviders: ['webgpu'] });
              env.segGpu = true;
            }
          } catch (e) { console.warn('WebGPU 사용 안 함:', e?.message || e); }
          if (!sess.segnet) sess.segnet = await ort.InferenceSession.create(buf, opts);
        } else {
          sess[k] = await ort.InferenceSession.create(buf, opts);
        }
      }
      return env;
    })().catch((e) => { omrReady = null; throw e; });
  }
  return omrReady;
}

function argmax(data, off, n) {
  let best = 0; let bv = -Infinity;
  for (let i = 0; i < n; i++) { const v = data[off + i]; if (v > bv) { bv = v; best = i; } }
  return best;
}

// 악보 그림 분석: 320×320 조각마다 6가지(배경·기둥/쉼표·음머리·음자리표/조표·오선·기호)로 나눔
async function runSegnet(env, gray, count, win, progress) {
  const px = win * win;
  if (env.native) {
    // 네이티브: 6조각씩 나눠 보내며 진행 표시
    const out = new Uint8Array(count * px);
    const N = 6;
    for (let i = 0; i < count; i += N) {
      const part = gray.slice(i * px, Math.min(count, i + N) * px);
      const res = await nativeCall('segment', { data: part, win }, [part.buffer]);
      out.set(res, i * px);
      progress(`악보 그림 분석 중… ${Math.min(100, Math.round(((i + N) / count) * 100))}%`);
    }
    return out;
  }
  const { ort, sess } = env;
  const out = new Uint8Array(count * px); // 0 = 배경
  // 잉크가 거의 없는 빈 조각(여백)은 계산하지 않고 배경으로
  const todo = [];
  for (let i = 0; i < count; i++) {
    const src = gray.subarray(i * px, (i + 1) * px);
    let dark = 0;
    for (let p = 0; p < px && dark <= 20; p++) if (src[p] < 128) dark++;
    if (dark > 20) todo.push(i);
  }
  const B = env.segGpu ? 4 : 1; // CPU는 한 조각씩 (메모리 절약, 속도는 같음)
  for (let t = 0; t < todo.length; t += B) {
    const idx = todo.slice(t, t + B);
    const b = idx.length;
    const input = new Float32Array(b * 3 * px);
    idx.forEach((pi, j) => {
      const src = gray.subarray(pi * px, (pi + 1) * px);
      for (let c = 0; c < 3; c++) input.set(src, (j * 3 + c) * px);
    });
    let res;
    try {
      res = await sess.segnet.run({ input: new ort.Tensor('float32', input, [b, 3, win, win]) });
    } catch (e) {
      if (!env.segGpu) throw e;
      console.warn('WebGPU 계산 실패 → CPU로', e?.message || e);
      env.segGpu = false;
      sess.segnet = await ort.InferenceSession.create(env.segBuf, env.opts);
      res = await sess.segnet.run({ input: new ort.Tensor('float32', input, [b, 3, win, win]) });
    }
    const o = res.output.data; // [b,6,win,win]
    idx.forEach((pi, j) => {
      const base = j * 6 * px;
      const dst = pi * px;
      for (let p = 0; p < px; p++) {
        let best = 0; let bv = o[base + p];
        for (let c = 1; c < 6; c++) { const v = o[base + c * px + p]; if (v > bv) { bv = v; best = c; } }
        out[dst + p] = best;
      }
    });
    progress(`악보 그림 분석 중… ${Math.min(100, Math.round(((t + b) / Math.max(1, todo.length)) * 100))}%${env.segGpu ? ' (그래픽칩)' : ''}`);
  }
  return out;
}

// 보표 한 줄 읽기: 인코더로 그림을 읽고, 디코더가 기호를 하나씩 적어 나감
async function runTromr(env, x, shape, cfg) {
  if (env.native) return nativeCall('readStaff', { x, shape, cfg }, [x.buffer]);
  const { ort, sess } = env;
  const enc = await sess.encoder.run({ input: new ort.Tensor('float32', x, shape) });
  const ctx = enc.output; // [1, T, D]
  const D = ctx.dims[2];
  const ctxReduced = new ort.Tensor('float32', ctx.data.slice(0, D), [1, 1, D]);
  const hd = cfg.dim / cfg.heads;
  let cache = [];
  for (let i = 0; i < cfg.depth * 4; i++) cache.push(new ort.Tensor('float32', new Float32Array(0), [1, cfg.heads, 0, hd]));
  const i64 = (v) => new ort.Tensor('int64', BigInt64Array.from([BigInt(v)]), [1, 1]);
  let last = [1, 0, 0, 0, 0]; // rhythm pitch lift articulation slur
  const toks = []; const att = [];
  for (let step = 0; step < cfg.max_seq_len; step++) {
    const feed = {
      rhythms: i64(last[0]), pitchs: i64(last[1]), lifts: i64(last[2]), articulations: i64(last[3]), slurs: i64(last[4]),
      context: step === 0 ? ctx : ctxReduced,
      cache_len: new ort.Tensor('int64', BigInt64Array.from([BigInt(step)]), [1]),
    };
    cache.forEach((t, i) => { feed[`cache_in${i}`] = t; });
    const o = await sess.decoder.run(feed);
    cache = cache.map((_, i) => o[`cache_out${i}`]);
    const am = (name) => { const t = o[name]; const n = t.dims[t.dims.length - 1]; return argmax(t.data, t.data.length - n, n); };
    const r = am('out_rhythms');
    if (r === cfg.eos_token) break;
    const p = am('out_pitchs'); const l = am('out_lifts'); const pos = am('out_positions');
    const a = am('out_articulations'); const s = am('out_slurs');
    toks.push(r, p, l, a, s, pos);
    const at = o.attention.data; att.push(at[0], at[1]);
    last = [r, p, l, a, s];
  }
  return { toks: Int32Array.from(toks), att: Float32Array.from(att) };
}

async function recognizeStaff(base, images, opts, progress) {
  const T = { start: Date.now(), prep: 0, seg: 0, py: 0, staff: 0 };
  let env = await initOmr(base, progress, !!opts.native);
  T.prep = Date.now() - T.start;
  const { py } = env;
  const hw = py.pyimport('homr_web');
  const results = [];
  for (let i = 0; i < images.length; i++) {
    try {
      results.push(await readPage(env, hw, images, i, opts, progress, T));
    } catch (e) {
      if (!env.native) throw e;
      // 네이티브 엔진이 멈추거나 실패 → 앱 안 엔진으로 바꿔서 이 쪽부터 다시
      console.warn('네이티브 엔진 실패 → 앱 안 엔진으로 다시:', e?.message || e);
      nativeBroken = true; omrReady = null;
      progress('빠른 엔진이 응답하지 않아 다른 방법으로 다시 읽는 중…');
      env = await initOmr(base, progress, false);
      results.push(await readPage(env, hw, images, i, opts, progress, T));
    }
  }
  hw.destroy();
  const sec = (ms) => Math.round(ms / 100) / 10;
  const engine = env.native ? `빠른 엔진(코어 ${env.threads}개)` : env.segGpu ? '앱 안 엔진(그래픽칩)' : '앱 안 엔진';
  results.timing = `준비 ${sec(T.prep)}초 · 그림 분석 ${sec(T.seg)}초 · 보표 읽기 ${sec(T.staff)}초 · 구조 찾기 ${sec(T.py)}초 — ${engine}`;
  return results;
}
async function readPage(env, hw, images, i, opts, progress, T) {
  {
    const page = images.length > 1 ? ` (${i + 1}/${images.length}쪽)` : '';
    hw.reset();
    let done = null;
    for (let round = 0; round < 8 && !done; round++) {
      progress(`악보 구조 찾는 중…${page}`);
      let t0 = Date.now();
      const r = JSON.parse(hw.step_js(images[i].bytes, JSON.stringify({ suffix: images[i].suffix, title: opts.title || '' })));
      T.py += Date.now() - t0;
      t0 = Date.now();
      if (r.xml) { done = r; break; }
      if (r.need === 'segnet') {
        const bp = hw.blob(0); const gray = bp.toJs(); bp.destroy();
        const out = await runSegnet(env, gray, r.count, r.win, (m) => progress(m + page));
        hw.put_segnet(r.key, out);
        T.seg += Date.now() - t0;
      } else if (r.need === 'tromr') {
        for (let k = 0; k < r.items.length; k++) {
          progress(`보표 읽는 중… ${k + 1}/${r.items.length}줄${page}`);
          const bp = hw.blob(k); const u8 = bp.toJs(); bp.destroy();
          const x = new Float32Array(u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength));
          const { toks, att } = await runTromr(env, x, r.items[k].shape, r.config);
          hw.put_tromr(r.items[k].key, toks, att);
        }
        T.staff += Date.now() - t0;
      }
    }
    if (!done) throw new Error('악보를 끝까지 읽지 못했어요.');
    return { ok: true, xml: done.xml, staffs: done.staffs };
  }
}

async function recognizeTab(base, images, opts, progress) {
  progress('인식 준비 중… (처음 한 번은 10초쯤 걸려요)');
  const py = await init(base);
  const results = [];
  for (let i = 0; i < images.length; i++) {
    progress(images.length > 1 ? `타브 인식 중… ${i + 1}/${images.length}쪽` : '타브 인식 중…');
    py.globals.set('img_bytes', images[i].bytes);
    py.globals.set('img_suffix', images[i].suffix);
    py.globals.set('opts_json', JSON.stringify(opts));
    const out = py.runPython(`
import json, tabomr
_o = json.loads(opts_json)
try:
    _r = tabomr.recognize_tab(bytes(img_bytes.to_py()), img_suffix, **_o)
    _res = json.dumps({"ok": True, "xml": _r["xml"], "stats": _r["stats"]})
except ValueError as _e:
    _res = json.dumps({"ok": False, "error": str(_e)})
_res
`);
    results.push(JSON.parse(out));
  }
  return results;
}

// 타브 악보인지 오선 악보인지 미리 확인 (오선 인식에 타브 악보를 넣었을 때 타브 인식을 권하려고)
async function detectLayout(base, images, progress) {
  progress('악보 종류 확인 중…');
  const py = await init(base);
  py.globals.set('img_bytes', images[0].bytes);
  py.globals.set('img_suffix', images[0].suffix);
  const out = py.runPython(`
import json, tabomr
try:
    _res = json.dumps(tabomr.detect_layout(bytes(img_bytes.to_py()), img_suffix))
except Exception:
    _res = "null"
_res
`);
  return [JSON.parse(out)];
}

self.onmessage = async (e) => {
  if (e.data.nativeReply) {
    const w = nativeWait.get(e.data.nativeReply);
    nativeWait.delete(e.data.nativeReply);
    if (w) { if (e.data.error) w.reject(new Error(e.data.error)); else w.resolve(e.data.result); }
    return;
  }
  const { id, base, images, opts, kind } = e.data;
  if (kind === 'warm') { // 인식 메뉴를 열면 미리 준비 (첫 인식이 빨라지게)
    initOmr(base, () => {}, !!opts?.native).catch(() => {});
    return;
  }
  const progress = (m) => self.postMessage({ id, progress: m });
  // 인식 엔진(파이썬 쪽 상태)은 하나뿐이라, 작업은 한 번에 하나씩 차례로 (두 작업이 섞이지 않게)
  if (busy) progress('앞의 인식 작업이 끝나기를 기다리는 중…');
  const run = async () => {
    busy = true;
    try {
      const results = kind === 'omr' ? await recognizeStaff(base, images, opts || {}, progress)
        : kind === 'detect' ? await detectLayout(base, images, progress)
          : await recognizeTab(base, images, opts, progress);
      self.postMessage({ id, done: true, results, timing: results.timing });
    } catch (err) {
      console.error(err);
      const msg = String(err?.message || err).trim().split('\n').filter(Boolean).pop() || '인식하지 못했어요.';
      self.postMessage({ id, done: true, error: msg });
    } finally { busy = false; }
  };
  queue = queue.then(run, run);
};
let queue = Promise.resolve();
let busy = false;
