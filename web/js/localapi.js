// 스코어메이트 앱 — "단독 실행 모드"
// 휴대폰·태블릿 앱은 컴퓨터 없이 혼자 돌아가도록, 서버에 보내던 요청(api/…)을 모두 기기 안에서 처리함.
//  · 타브 인식: 기기 안 파이썬(Pyodide)으로 server/tabomr.py 그대로 실행
//  · PDF 만들기·PDF 쪽 그림: 기기 안에서 (jsPDF·pdf.js)
//  · 오선 악보 사진 인식: 기기 안 (homr 인공지능)
//  · 보관함: 기기 안에 저장
//  · 컴퓨터와는 '컴퓨터로 보내기'(컴퓨터 화면의 QR을 찍어 파일 보내기) 하나만 주고받음 — app.js
export const IS_NATIVE = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
export const STANDALONE = IS_NATIVE || /[?&]standalone=1/.test(location.search);
export const PLATFORM = IS_NATIVE ? window.Capacitor.getPlatform() : 'web';

const realFetch = window.fetch.bind(window);
const BASE = new URL('./', location.href).href;
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });

// ───── 기기 안 타브 인식 (파이썬 작업자) ─────
let worker = null;
const jobs = new Map();
let jobSeq = 0;

// ───── 안드로이드 네이티브 인식 엔진 (폰의 여러 코어) ─────
export const NATIVE_OMR = IS_NATIVE && PLATFORM === 'android';
// 안드로이드 네이티브 파이썬(Chaquopy) 경로 — 4.9에서 끔 (4.4 방식으로 되돌림)
const NATIVE_PY = false;
function u8ToB64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
function b64ToU8(b64) {
  const s = atob(b64 || '');
  const u8 = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
  return u8;
}
async function handleNative({ id, method, args }) {
  const reply = (msg, transfer = []) => worker.postMessage({ nativeReply: id, ...msg }, transfer);
  try {
    const P = plugin('OmrNative');
    if (!P) throw new Error('네이티브 엔진 없음');
    let result;
    logOmr(`[엔진] ${method}`);
    if (method === 'load') result = await withTimeout(P.load(), 40000, '모델 준비가');
    else if (method === 'segment') {
      const r = await withTimeout(P.segment({ data: u8ToB64(args.data), win: args.win }), 120000, '그림 분석이');
      result = b64ToU8(r.data);
    } else if (method === 'readStaves') {
      const c = args.cfg;
      const r = await withTimeout(P.readStaves({ xs: args.xs.map((x) => u8ToB64(new Uint8Array(x.buffer))), shape: args.shape, maxSeqLen: c.max_seq_len, eos: c.eos_token, depth: c.depth, heads: c.heads, dim: c.dim }), 300000, '보표 읽기가');
      result = r.tokens.map((t, k) => ({ toks: new Int32Array(b64ToU8(t).buffer), att: new Float32Array(b64ToU8(r.attention[k]).buffer) }));
    } else if (method === 'readStaff') {
      const c = args.cfg;
      const r = await withTimeout(P.readStaff({ x: u8ToB64(new Uint8Array(args.x.buffer)), shape: args.shape, maxSeqLen: c.max_seq_len, eos: c.eos_token, depth: c.depth, heads: c.heads, dim: c.dim }), 120000, '보표 읽기가');
      result = { toks: new Int32Array(b64ToU8(r.tokens).buffer), att: new Float32Array(b64ToU8(r.attention).buffer) };
    }
    reply({ result });
  } catch (e) {
    reply({ error: e?.message || String(e) });
  }
}
// ───── 인식 기록 (정보 창에서 볼 수 있음 — 문제가 생겼을 때 알려 주기 좋게) ─────
let omrLog = [];
let omrLogT0 = Date.now();
export function logOmr(msg, reset = false) {
  if (reset) { omrLog = []; omrLogT0 = Date.now(); }
  const line = `${((Date.now() - omrLogT0) / 1000).toFixed(1)}초 ${msg}`;
  if (omrLog[omrLog.length - 1]?.endsWith(` ${msg}`)) return;
  omrLog.push(line);
  if (omrLog.length > 40) omrLog.shift();
  try { localStorage.setItem('sm.omrLog', JSON.stringify(omrLog)); } catch (e) { /* */ }
}
export function recentOmrLog(n = 3) { return omrLog.slice(-n); }
export function getOmrLog() { try { return JSON.parse(localStorage.getItem('sm.omrLog') || '[]'); } catch (e) { return omrLog; } }

const withTimeout = (p, ms, label) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} ${Math.round(ms / 1000)}초 동안 응답 없음`)), ms))]);
// 네이티브 파이썬이 한 번 멈추거나 실패하면 3일 동안은 쓰지 않음 (그동안은 앱 안 파이썬으로)
// (새 버전을 설치하면 바로 다시 시도)
function pyAllowed() {
  try {
    const f = JSON.parse(localStorage.getItem('sm.pyFail') || 'null');
    if (!f) return true;
    if (appVersion && f.ver !== appVersion) return true;
    return Date.now() - f.at > 3 * 864e5;
  } catch (e) { return true; }
}
function pyFailed(why) {
  pyState = 'failed'; pyReadyP = null;
  try { localStorage.setItem('sm.pyFail', JSON.stringify({ at: Date.now(), ver: appVersion, why })); localStorage.setItem('sm.pyFailAt', String(Date.now())); } catch (e) { /* */ }
  logOmr(`빠른 엔진(네이티브 파이썬) 사용 안 함: ${why}`);
  pyNative = Promise.resolve(null);
}

export function warmOmr() {
  if (!STANDALONE || warmed) return;
  warmed = true;
  // 안드로이드: 네이티브 파이썬을 미리 켬 (안 되면 앱 안 파이썬을 미리 준비)
  if (NATIVE_PY && NATIVE_OMR && pyAllowed()) {
    const t0 = Date.now();
    pyState = 'warming';
    pyNative = (async () => {
      const P = plugin('OmrNative');
      if (!P?.pyWarm) throw new Error('없음');
      try { await P.addListener('omrLog', (d) => logOmr(`[앱] ${d.message}`)); } catch (e) { /* */ }
      logOmr('빠른 엔진(네이티브 파이썬) 준비 시작');
      await withTimeout(P.pyWarm(), 120000, '준비가');
      logOmr(`빠른 엔진 준비 완료 ${((Date.now() - t0) / 1000).toFixed(1)}초`);
      pyState = 'ready';
      pyReadyP = P;
      return P;
    })();
    pyNative.catch((e) => { pyFailed(e?.message || String(e)); });
    // 대체 경로(앱 안 파이썬)도 함께 미리 준비 — 빠른 엔진이 안 되면 바로 이어서 쓸 수 있게 (조금 뒤에 시작)
    setTimeout(() => pyWorker().postMessage({ id: 'warm', base: BASE, kind: 'warm', opts: { native: NATIVE_OMR } }), 4000);
    return;
  }
  pyWorker().postMessage({ id: 'warm', base: BASE, kind: 'warm', opts: { native: NATIVE_OMR } });
}
let warmed = false;
let pyNative = null; // 네이티브 파이썬(Chaquopy) 준비 약속 — 실패하면 앱 안 파이썬(Pyodide)으로
let pyState = 'off'; // off · warming · ready · failed
let pyReadyP = null;

// 네이티브 파이썬이 이미 준비됐을 때만 씀 — 준비 중이면 기다리지 않고 이번엔 앱 안 파이썬으로 (멈춤 방지)
async function nativePy() {
  if (!NATIVE_PY || !NATIVE_OMR || !pyAllowed()) return null;
  if (!pyNative) { warmed = false; warmOmr(); }
  if (pyState === 'warming') { try { await Promise.race([pyNative, new Promise((res) => setTimeout(res, 3000))]); } catch (e) { /* */ } }
  logOmr(`빠른 엔진(네이티브 파이썬): ${pyState === 'ready' ? '준비됨 → 사용' : pyState === 'warming' ? '아직 준비 중 → 이번엔 다른 방법' : '사용 안 함'}`);
  return pyState === 'ready' ? pyReadyP : null;
}
async function runOmrNativePy(P, job, images, title) {
  let last = Date.now();
  const sub = await P.addListener('omrProgress', (d) => { job.progress = d.message; last = Date.now(); logOmr(d.message); });
  let watch = null;
  try {
    const t0 = Date.now();
    logOmr('빠른 엔진(네이티브 파이썬)으로 인식 시작');
    // 감시: 75초 동안 진행이 없거나 4분이 넘으면 포기하고 다른 방법으로
    const stalled = new Promise((_, rej) => {
      watch = setInterval(() => {
        if (Date.now() - last > 45000) rej(new Error(`멈춤 (마지막: ${job.progress || '시작'})`));
        if (Date.now() - t0 > 180000) rej(new Error('3분이 넘게 걸림'));
      }, 2000);
    });
    const r = await Promise.race([P.pyRecognize({ images: images.map((im) => u8ToB64(im.bytes)), suffixes: images.map((im) => im.suffix), title }), stalled]);
    const results = r.results || [];
    const ok = results.filter((x) => x.ok);
    if (!ok.length) { // 사진에서 악보를 못 찾은 것 (엔진 문제는 아님) → 다시 시도하지 않음
      job.state = 'error'; job.error = results[0]?.error || '악보를 찾지 못했어요. 악보가 화면에 꽉 차게, 밝은 곳에서 다시 찍어 주세요.'; job.finished = Date.now();
      logOmr(`악보를 찾지 못함: ${job.error}`);
      return;
    }
    job.state = 'done';
    job.files = ok.map((x, i) => ({ name: `${job.name}${ok.length > 1 ? ` ${i + 1}쪽` : ''}`, xml: x.xml, page: i + 1 }));
    job.by_page = ok.length > 1;
    job.failed_pages = results.map((x, i) => (x.ok ? 0 : i + 1)).filter(Boolean);
    job.timing = `준비 ${Math.round((r.prepMs || 0) / 100) / 10}초 · ${r.timing || ''}`;
    job.finished = Date.now();
    logOmr(`완료 ${((Date.now() - t0) / 1000).toFixed(1)}초 — ${job.timing}`);
  } catch (e) {
    pyFailed(e?.message || String(e));
    throw e;
  } finally {
    clearInterval(watch);
    sub?.remove?.();
  }
}

function pyWorker() {
  if (!worker) {
    worker = new Worker(`${BASE}js/pyworker.js`);
    // 작업자가 죽으면(메모리 부족 등) 기다리던 작업을 모두 실패로 알리고, 다음 요청 때 새로 만듦
    const fail = (ev) => {
      const why = '인식 도구가 갑자기 멈췄어요. 기기 메모리가 부족할 수 있어요 — 다른 앱을 닫고, 사진 수를 줄여 다시 해 보세요.';
      console.warn('인식 작업자 오류', ev?.message || ev);
      logOmr(`작업자 오류: ${ev?.message || '알 수 없음'}`);
      for (const [id, job] of jobs) {
        if (job.resolve) { jobs.delete(id); job.reject(new Error(why)); } else if (job.state === 'running') { job.state = 'error'; job.error = why; job.finished = Date.now(); }
      }
      try { worker?.terminate(); } catch (e) { /* */ }
      worker = null; warmed = false;
    };
    worker.onerror = (ev) => { ev.preventDefault?.(); fail(ev); };
    worker.onmessageerror = fail;
    worker.onmessage = (e) => {
      if (e.data.nativeReq) { handleNative(e.data.nativeReq); return; }
      const { id, progress, done, results, error, timing } = e.data;
      const job = jobs.get(id);
      if (!job) return;
      if (progress) { job.progress = progress; if (job.kind === 'omr') logOmr(progress); }
      if (done && job.resolve) { jobs.delete(id); if (error) job.reject(new Error(error)); else job.resolve(results); return; }
      if (done) {
        job.finished = Date.now();
        if (error) { job.state = 'error'; job.error = error; return; }
        const ok = results.filter((r) => r.ok);
        if (!ok.length) { job.state = 'error'; job.error = results[0]?.error || (job.kind === 'omr' ? '악보를 찾지 못했어요.' : '타브 보표를 찾지 못했어요.'); return; }
        let st = null;
        if (job.kind !== 'omr') {
          st = { ...ok[0].stats };
          if (ok.length > 1) { st.measures = ok.reduce((s, r) => s + r.stats.measures, 0); st.notes = ok.reduce((s, r) => s + r.stats.notes, 0); st.pages = ok.length; }
        }
        job.failed_pages = results.map((r, i) => (r.ok ? 0 : i + 1)).filter(Boolean);
        job.timing = timing || '';
        if (job.kind === 'omr') logOmr(`완료 — ${job.timing}`);
        job.state = 'done';
        job.files = ok.map((r, i) => ({ name: `${job.name}${ok.length > 1 ? ` ${i + 1}쪽` : ''}`, xml: r.xml, page: i + 1 }));
        job.stats = st;
        job.by_page = ok.length > 1;
      }
    };
  }
  return worker;
}

// PDF → 쪽 그림 (pdf.js)
let pdfjsP = null;
function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error(`${src}를 불러오지 못했어요.`)); document.head.appendChild(s); });
}
async function pdfjs() {
  if (!pdfjsP) {
    pdfjsP = (async () => {
      if (!window.pdfjsLib) await loadScript(`${BASE}vendor/pdfjs/pdf.min.js`);
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = `${BASE}vendor/pdfjs/pdf.worker.min.js`;
      return window.pdfjsLib;
    })();
  }
  return pdfjsP;
}
export async function pdfToImages(buf, { scale = 2.2, max = 40, type = 'image/png' } = {}) {
  const lib = await pdfjs();
  const doc = await lib.getDocument({ data: new Uint8Array(buf) }).promise;
  const out = [];
  for (let i = 1; i <= Math.min(doc.numPages, max); i++) {
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale });
    const cv = document.createElement('canvas');
    cv.width = Math.ceil(vp.width); cv.height = Math.ceil(vp.height);
    const g = cv.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
    await page.render({ canvasContext: g, viewport: vp }).promise;
    out.push(await new Promise((res) => cv.toBlob(res, type, 0.9)));
  }
  return out;
}

async function filesToImages(files) {
  const images = [];
  for (const f of files) {
    const name = f.name || 'page.png';
    if (/\.pdf$/i.test(name) || f.type === 'application/pdf') {
      for (const b of await pdfToImages(await f.arrayBuffer())) images.push({ bytes: new Uint8Array(await b.arrayBuffer()), suffix: '.png' });
    } else {
      images.push({ bytes: new Uint8Array(await f.arrayBuffer()), suffix: (name.match(/\.[a-z0-9]+$/i)?.[0] || '.png').toLowerCase() });
    }
  }
  return images;
}

function workerCall(kind, images, opts = {}) {
  const id = `call-${++jobSeq}`;
  return new Promise((resolve, reject) => {
    jobs.set(id, { resolve, reject });
    pyWorker().postMessage({ id, base: BASE, images, opts, kind });
  });
}

// 오선 악보 인식 (기기 안 homr)
async function startOmrJob(fd) {
  logOmr('인식 요청', true);
  const files = [fd.get('file'), ...fd.getAll('more')].filter(Boolean);
  const images = await filesToImages(files);
  const P = await nativePy();
  if (fd.get('force') !== '1' && images.length) {
    // 타브 악보 같으면 타브 인식을 권함 (Mac 서버와 같은 기준)
    let lay = null;
    if (P) {
      lay = null; // 빠른 엔진: 타브 확인은 건너뜀
    } else {
      [lay] = await workerCall('detect', [images[0]]).catch(() => [null]);
    }
    if (lay) {
      const tabs = (lay.tab6 || 0) + (lay.tab4 || 0);
      if (tabs >= 1 && tabs >= 0.5 * (lay.staff5 || 0)) return json({ looks_like_tab: true, layout: lay });
    }
  }
  const title = (files[0]?.name || '악보').replace(/\.[a-z0-9]+$/i, '');
  const id = `local-${++jobSeq}`;
  const job = { state: 'running', created: Date.now(), name: title, kind: 'omr' };
  jobs.set(id, job);
  const viaWorker = () => pyWorker().postMessage({ id, base: BASE, images, opts: { title: files.length > 1 ? '' : title, native: NATIVE_OMR }, kind: 'omr' });
  if (P) {
    // 가장 빠른 길: 네이티브 파이썬. 문제가 생기면 앱 안 파이썬으로 다시
    runOmrNativePy(P, job, images, files.length > 1 ? '' : title).catch((e) => {
      console.warn('네이티브 파이썬 인식 실패 → 앱 안 파이썬으로:', e?.message || e);
      job.progress = '빠른 엔진이 응답하지 않아 다른 방법으로 다시 읽는 중…';
      logOmr('앱 안 파이썬으로 다시 시작');
      viaWorker();
    });
  } else viaWorker();
  return json({ job: id });
}

async function startTabJob(fd) {
  const files = [fd.get('file'), ...fd.getAll('more')].filter(Boolean);
  const images = await filesToImages(files);
  const tuning = String(fd.get('tuning') || '').split(',').map(Number).filter((x) => !Number.isNaN(x) && String(x) !== '');
  const opts = {
    instrument: fd.get('instrument') || 'guitar', capo: Number(fd.get('capo') || 0),
    time_sig: fd.get('time_sig') || 'auto', rhythm: fd.get('rhythm') || 'auto',
    title: (files[0]?.name || '타브 악보').replace(/\.[a-z0-9]+$/i, ''),
  };
  if (tuning.length) opts.tuning = tuning;
  const id = `local-${++jobSeq}`;
  jobs.set(id, { state: 'running', created: Date.now(), name: opts.title, kind: 'tab' });
  pyWorker().postMessage({ id, base: BASE, images, opts, kind: 'tab' });
  return json({ job: id });
}

// ───── PDF 만들기: 악보 쪽 그림을 선명한 그림으로 바꿔 A4 PDF로 ─────
let jspdfP = null;
async function makePdf(body) {
  if (!jspdfP) jspdfP = window.jspdf ? Promise.resolve() : loadScript(`${BASE}vendor/jspdf.umd.min.js`);
  await jspdfP;
  const { jsPDF } = window.jspdf;
  const land = /_L$/.test(body.format || '');
  const letter = /^Letter/.test(body.format || '');
  const doc = new jsPDF({ orientation: land ? 'landscape' : 'portrait', unit: 'pt', format: letter ? 'letter' : 'a4', compress: true });
  const W = doc.internal.pageSize.getWidth(); const H = doc.internal.pageSize.getHeight();
  for (let i = 0; i < body.pages.length; i++) {
    const svg = body.pages[i];
    const img = new Image();
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('쪽 그림을 만들지 못했어요.')); img.src = url; });
    const sc = Math.min(3, 2480 / img.width); // A4 폭 약 300dpi
    const cv = document.createElement('canvas');
    cv.width = Math.round(img.width * sc); cv.height = Math.round(img.height * sc);
    const g = cv.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
    g.drawImage(img, 0, 0, cv.width, cv.height);
    URL.revokeObjectURL(url);
    if (i > 0) doc.addPage();
    const r = Math.min(W / cv.width, H / cv.height);
    doc.addImage(cv.toDataURL('image/jpeg', 0.92), 'JPEG', (W - cv.width * r) / 2, (H - cv.height * r) / 2, cv.width * r, cv.height * r, undefined, 'FAST');
  }
  doc.setProperties({ title: body.title || '악보', creator: 'ScoreMate' });
  return new Response(doc.output('blob'), { headers: { 'Content-Type': 'application/pdf' } });
}

let appVersion = '';
// 앱 버전 — 'version.txt' (확장자 없는 파일은 앱이 첫 화면 문서를 대신 돌려줘서), 숫자 모양만 믿기
const readVersion = () => realFetch(`${BASE}version.txt`, { cache: 'no-store' }).then((r) => (r.ok ? r.text() : '')).then((t) => (/^\d+(\.\d+){0,3}$/.test(t.trim()) ? t.trim() : '')).catch(() => '');
if (STANDALONE) readVersion().then((v) => { appVersion = appVersion || v; });
// ───── 서버 요청 가로채기 ─────
if (STANDALONE) {
  window.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const m = url.match(/^(?:\.\/|\/|https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\/)?api\/([^?]*)/);
    if (!m || /^https?:\/\/(?!localhost|127\.)/.test(url)) return realFetch(input, init);
    const path = m[1];
    const method = String(init.method || (typeof input !== 'string' && input.method) || 'GET').toUpperCase();
    try {
      if (path === 'status') {
        if (!appVersion) appVersion = await readVersion();
        return json({ appVersion, omr: true, engine: '기기 안(homr)', standalone: true, library: '이 기기', ocr: 'eng' });
      }
      if (path === 'ping' || path === 'bye') return json({ ok: true });
      if (path === 'tab' && method === 'POST') return await startTabJob(init.body);
      if (path.startsWith('omr/') && path.slice(4).startsWith('local-')) {
        const job = jobs.get(path.slice(4));
        if (!job) return json({ detail: '인식 작업을 찾을 수 없어요.' }, 404);
        const resp = { state: job.state, elapsed: Math.round((Date.now() - job.created) / 1000), progress: job.progress };
        if (job.state === 'done') Object.assign(resp, { files: job.files, stats: job.stats, by_page: job.by_page, failed_pages: job.failed_pages || [], timing: job.timing || '' });
        if (job.state === 'error') resp.error = job.error;
        return json(resp);
      }
      if (path === 'pages' && method === 'POST') {
        const f = init.body.get('file');
        const blobs = await pdfToImages(await f.arrayBuffer(), { scale: 1.4, type: 'image/jpeg' });
        return json({ pages: blobs.map((b) => URL.createObjectURL(b)) });
      }
      if (path === 'pdf' && method === 'POST') return await makePdf(JSON.parse(init.body));
      // 오선 악보 인식: 기기 안(homr)에서
      if (path === 'omr' && method === 'POST') return await startOmrJob(init.body);
      if (path.startsWith('omr/')) return json({ detail: '인식 작업을 찾을 수 없어요.' }, 404);
      // 보관함: 기기 안 (store.js가 이 응답을 보고 기기 안에 저장)
      if (path.startsWith('lib')) return json({ detail: '앱은 기기 안 보관함을 써요' }, 503);
      if (path === 'update') return json({ detail: '앱은 새 앱 파일을 설치해서 업데이트해요.' }, 403);
      return json({ detail: '앱에서는 쓸 수 없는 기능이에요.' }, 404);
    } catch (e) {
      return json({ detail: e.message || String(e) }, 500);
    }
  };
}

// ───── 파일 저장 (앱: 공유 시트로 '파일에 저장'·메신저 보내기) ─────
// 앱의 기기 기능(파일·공유·뒤로 가기) — vendor/capacitor.js가 있을 때만
const plugins = {};
export function plugin(name) {
  if (!IS_NATIVE) return null;
  const reg = window.Capacitor?.registerPlugin || window.capacitorExports?.registerPlugin;
  if (!plugins[name] && reg) { try { plugins[name] = reg(name); } catch (e) { plugins[name] = null; } }
  return plugins[name] || null;
}
// 유튜브 틀면서 받아 적기: 앱 안에서 재생되는 소리 받기 (안드로이드 앱만)
export function canCaptureAudio() {
  return !!(IS_NATIVE && PLATFORM === 'android' && window.Capacitor?.isPluginAvailable?.('AudioCapture'));
}
const blobB64 = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(blob); });
// 기기에 바로 저장할 수 있나 (안드로이드 앱: 사진첩·내 파일)
export function canSaveToDevice() {
  return !!(IS_NATIVE && window.Capacitor?.isPluginAvailable?.('DeviceSave'));
}
// 사진첩(where='gallery') 또는 내 파일의 다운로드(where='downloads')에 저장 → 저장된 곳 이름
export async function saveToDevice(files, where = 'downloads') {
  const P = plugin('DeviceSave');
  if (!P) throw new Error('이 기기에서는 바로 저장할 수 없어요.');
  let place = '';
  for (const f of files) {
    const r = await P.save({ name: f.name, data: await blobB64(f.blob), mime: f.blob.type || 'application/octet-stream', where });
    place = r?.place || place;
  }
  return place;
}
// 여러 파일을 한 번에 공유 창으로 (예: 쪽마다 그림)
export async function saveFilesNative(files) {
  const P = { Filesystem: plugin('Filesystem'), Share: plugin('Share') };
  if (!P.Filesystem || !P.Share) return false;
  const uris = [];
  for (const f of files) {
    const b64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(f.blob); });
    const safe = f.name.replace(/[\\/:*?"<>|]/g, '_');
    const w = await P.Filesystem.writeFile({ path: safe, data: b64, directory: 'CACHE' });
    uris.push(w.uri);
  }
  if (uris.length === 1) await P.Share.share({ title: files[0].name, url: uris[0], dialogTitle: '악보 보내기·저장' });
  else await P.Share.share({ title: '악보 그림', files: uris, dialogTitle: '악보 그림 보내기·저장' });
  return true;
}

export async function saveFileNative(name, blob) {
  const P = { Filesystem: plugin('Filesystem'), Share: plugin('Share') };
  if (!P.Filesystem || !P.Share) return false;
  const b64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(blob); });
  const safe = name.replace(/[\\/:*?"<>|]/g, '_');
  const w = await P.Filesystem.writeFile({ path: safe, data: b64, directory: 'CACHE' });
  await P.Share.share({ title: safe, url: w.uri, dialogTitle: '악보 파일 보내기·저장' });
  return true;
}
