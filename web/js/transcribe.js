// 스코어메이트 — 음악을 듣고 자동 채보 (음원 → 음표·리듬)
// 음 찾기: Spotify Basic Pitch 인공지능 모델 (브라우저 안에서 실행, 인터넷 필요 없음)
// 빠르기·첫 박·조성 추정, 박자 격자에 맞추기는 스코어메이트가 처리
import { buildScoreFromNotes } from './midiimport.js';

const SR = 22050;
const TPQ = 480;

// ───── 모델 불러오기 ─────
let bpPromise = null;
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error('자동 채보 모듈을 불러오지 못했어요.'));
    document.head.appendChild(s);
  });
}
// 계산 방식: 빠른 일반 계산(wasm·SIMD — 어느 기기든 되고 가장 빠름) → 그래픽 칩(webgl) → 그래픽 칩 단순 모드 → 일반 계산(cpu)
// 어떤 휴대폰은 그래픽 칩이 계산용 셰이더를 못 읽어서("Failed to compile fragment shader") — 그러면 다음 방식으로
const GPU_ERR = /shader|webgl|gl context|context lost|compile|texture|framebuffer/i;
const LS_KEY = 'sm.tfMode2';
const MODES = ['wasm', 'webgl', 'webgl-nopack', 'cpu'];
let mode = null;
function savedMode() { try { return localStorage.getItem(LS_KEY); } catch (e) { return null; } }
async function useMode(m) {
  const tf = window.tf;
  if (m === 'webgl-nopack') { tf.env().set('WEBGL_PACK', false); }
  if (m === 'wasm' && !tf.wasm) {
    await loadScript('vendor/tfwasm/tf-backend-wasm.min.js');
    tf.wasm.setWasmPaths(new URL('vendor/tfwasm/', location.href).href);
  }
  const ok = await tf.setBackend(m === 'webgl-nopack' ? 'webgl' : m).catch(() => false);
  if (!ok) throw new Error(`no backend ${m}`);
  await tf.ready();
  mode = m;
}
async function makeModel() {
  const mod = await import('./basicpitch.js');
  const bp = new mod.BasicPitch('vendor/basicpitch/model.json');
  await bp.model;
  return { bp, mod };
}
// 짧은 무음으로 한 번 돌려 봐서 이 기기에서 되는 방식인지 확인
async function tryRun(m) {
  await useMode(m);
  const r = await makeModel();
  if (m !== 'cpu') await r.bp.evaluateModel(new Float32Array(SR * 2), () => {}, () => {});
  return r;
}
async function pickWorking(start = 0) {
  let last = null;
  for (let i = start; i < MODES.length; i++) {
    try {
      const r = await tryRun(MODES[i]);
      if (i > 0) { try { localStorage.setItem(LS_KEY, MODES[i]); } catch (e) { /* */ } }
      return r;
    } catch (e) { last = e; console.warn('채보 계산 방식', MODES[i], '안 됨:', e?.message || e); }
  }
  throw last || new Error('자동 채보를 이 기기에서 실행하지 못했어요.');
}
export function loadModel() {
  if (!bpPromise) {
    bpPromise = (async () => {
      if (!window.tf) await loadScript('vendor/tf.min.js');
      const saved = MODES.indexOf(savedMode());
      return pickWorking(Math.max(0, saved));
    })().catch((e) => { bpPromise = null; throw e; });
  }
  return bpPromise;
}
// 계산 중에 그래픽 칩 오류가 나면 다음 방식으로 바꿔 다시
async function fallBack() {
  const i = MODES.indexOf(mode);
  if (i < 0 || i >= MODES.length - 1) return false;
  bpPromise = pickWorking(i + 1).catch((e) => { bpPromise = null; throw e; });
  await bpPromise;
  return true;
}
export function backendName() { return mode === 'cpu' ? '일반 계산' : mode === 'wasm' ? '빠른 계산' : '그래픽 가속'; }

// ───── 음원 → 22050Hz 모노 ─────
export async function decodeAudio(arrayBuffer) {
  const AC = window.AudioContext || window.webkitAudioContext;
  const ctx = new AC();
  let buf;
  try {
    buf = await new Promise((resolve, reject) => {
      const pr = ctx.decodeAudioData(arrayBuffer.slice(0), resolve, reject);
      if (pr && pr.then) pr.then(resolve, reject);
    });
  } catch (e) {
    throw new Error('이 음원 파일을 읽지 못했어요. MP3·M4A·WAV 파일로 시도해 주세요.');
  } finally { try { ctx.close(); } catch (e) { /* */ } }
  const len = Math.ceil(buf.duration * SR);
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const off = new OAC(1, len, SR);
  const src = off.createBufferSource();
  src.buffer = buf;
  src.connect(off.destination);
  src.start();
  const out = await off.startRendering();
  const data = out.getChannelData(0);
  // 소리 크기 맞추기 (너무 작게 녹음된 경우)
  let peak = 0;
  for (let i = 0; i < data.length; i += 7) peak = Math.max(peak, Math.abs(data[i]));
  if (peak > 0 && peak < 0.5) { const g = 0.8 / peak; for (let i = 0; i < data.length; i++) data[i] *= g; }
  return { samples: data, duration: buf.duration };
}

// ───── 인공지능으로 음 찾기 (시간이 걸리는 부분 — 한 번만) ─────
export async function analyze(samples, onProgress = () => {}) {
  for (;;) {
    const { bp } = await loadModel();
    // 프레임마다 88음 값(Float32Array). contours(음높이 미세 변화)는 쓰지 않아서 받지 않음
    const frames = []; const onsets = [];
    try {
      await bp.evaluateModel(samples, (f, o) => { for (const r of f) frames.push(r); for (const r of o) onsets.push(r); }, (p) => onProgress(p));
      return { frames, onsets };
    } catch (e) {
      if (!GPU_ERR.test(String(e?.message || e)) || !(await fallBack())) throw e;
      onProgress(0);
    }
  }
}

// ───── 찾은 결과 → 음 목록 (감도를 바꿔 여러 번 다시 해도 빠름) ─────
export async function extractNotes(raw, { sensitivity = 0.5, minNote = 0.06, melody = false, lowest = 21, highest = 108 } = {}) {
  const { mod } = await loadModel();
  // 감도 0(엄격)~1(민감) → 모델 기준값
  const onsetThresh = 0.65 - 0.35 * sensitivity;
  const frameThresh = 0.4 - 0.2 * sensitivity;
  const minFrames = Math.max(3, Math.round(minNote * (SR / 256)));
  const ev = mod.noteFramesToTime(mod.outputToNotesPoly(raw.frames, raw.onsets, onsetThresh, frameThresh, minFrames, true, null, null, true, 11));
  let notes = ev.map((n) => ({ midi: n.pitchMidi, start: n.startTimeSeconds, dur: n.durationSeconds, amp: n.amplitude }))
    .filter((n) => n.midi >= lowest && n.midi <= highest && n.dur > 0.03)
    .sort((a, b) => a.start - b.start || b.midi - a.midi);
  notes = mergeSplits(notes);
  notes = dropGhosts(notes);
  if (melody) notes = melodyLine(notes);
  return notes;
}

// 한 음이 둘로 쪼개진 것 합치기 (같은 높이, 틈이 거의 없고 앞 조각이 아주 짧을 때)
function mergeSplits(notes) {
  const byPitch = new Map();
  const out = [];
  for (const n of notes) {
    const prev = byPitch.get(n.midi);
    const gap = prev ? n.start - (prev.start + prev.dur) : 1;
    if (prev && gap < 0.05 && gap > -0.05 && prev.dur < 0.2) {
      prev.dur = n.start + n.dur - prev.start;
      prev.amp = Math.max(prev.amp, n.amp);
      continue;
    }
    const c = { ...n };
    byPitch.set(n.midi, c);
    out.push(c);
  }
  return out;
}

// 배음 때문에 생긴 가짜 음 빼기: 거의 같은 때 시작한 더 큰 음의 옥타브·12도 위(또는 옥타브 아래)이고 훨씬 작은 음
function dropGhosts(notes) {
  const drop = new Set();
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i];
    for (let j = 0; j < notes.length; j++) {
      if (i === j) continue;
      const m = notes[j];
      if (m.start - n.start > 0.08) break;
      if (Math.abs(m.start - n.start) > 0.08 || drop.has(j)) continue;
      const d = n.midi - m.midi;
      // 실제로 옥타브를 겹쳐 치는 경우가 많아서, 훨씬 약한 음만 배음으로 봄
      if (d === 12 && n.amp < m.amp * 0.4) { drop.add(i); break; }
      if ((d === 19 || d === 24) && n.amp < m.amp * 0.55) { drop.add(i); break; }
      if (d === -12 && n.amp < m.amp * 0.35) { drop.add(i); break; }
    }
  }
  return notes.filter((_, i) => !drop.has(i));
}

// 한 줄 멜로디: 동시에 나는 음 중 가장 높은(또는 가장 큰) 음만, 겹치면 앞 음을 자름
function melodyLine(notesIn) {
  // 더 높은 음이 함께 울리고 있는 동안 시작한 음(반주·베이스)은 뺌
  const notes = notesIn.filter((n) => !notesIn.some((m) => m !== n && m.midi > n.midi + 2 && m.start <= n.start + 0.06 && m.start + m.dur >= n.start + Math.min(n.dur, 0.25) * 0.6));
  // 멜로디 음역에서 한 옥타브 넘게 아래로 튄 짧은 음도 뺌
  const sorted = notes.map((n) => n.midi).sort((a, b) => a - b);
  const mid = sorted[Math.floor(sorted.length * 0.6)] || 60;
  const kept = notes.filter((n) => n.midi >= mid - 14);
  notes.length = 0; notes.push(...kept);
  const out = [];
  for (const n of notes) {
    const last = out[out.length - 1];
    if (last && Math.abs(n.start - last.start) < 0.05) {
      if (n.midi > last.midi && n.amp > last.amp * 0.5) out[out.length - 1] = n; // 같은 때: 높은 음
      continue;
    }
    if (last && last.start + last.dur > n.start) last.dur = Math.max(0.05, n.start - last.start);
    out.push({ ...n });
  }
  // 앞뒤 음과 동떨어진 아주 짧은 음(잡음) 빼기
  return out.filter((n, i) => {
    if (n.dur >= 0.12) return true;
    const a = out[i - 1]; const b = out[i + 1];
    return !((!a || Math.abs(n.midi - a.midi) > 7) && (!b || Math.abs(n.midi - b.midi) > 7));
  });
}

// ───── 빠르기(BPM)·박 위치 추정 ─────
// 음의 시작점이 일정한 박 격자에 얼마나 잘 맞는지(원형 통계)로 고름 — 흔한 빠르기(약 110)를 조금 더 믿음
export function estimateTempo(notes) {
  const on = [];
  for (const n of notes) {
    const last = on[on.length - 1];
    if (last && n.start - last.t < 0.04) { last.w += n.amp; continue; }
    on.push({ t: n.start, w: n.amp + Math.min(1, n.dur) * 0.5 });
  }
  if (on.length < 4) return { bpm: 100, phase: notes[0]?.start || 0, confidence: 0 };
  const R = (period) => {
    let c = 0; let s = 0; let W = 0;
    for (const o of on) { const a = (2 * Math.PI * o.t) / period; c += o.w * Math.cos(a); s += o.w * Math.sin(a); W += o.w; }
    return { r: Math.hypot(c, s) / W, ang: Math.atan2(s, c) };
  };
  let best = null;
  for (let bpm = 45; bpm <= 210; bpm += 0.5) {
    const beat = 60 / bpm;
    const r1 = R(beat); const r2 = R(beat / 2); const r4 = R(beat / 4);
    const prior = Math.exp(-0.5 * (Math.log2(bpm / 105) / 0.55) ** 2);
    const score = (0.55 * r1.r + 0.3 * r2.r + 0.15 * r4.r) * (0.55 + 0.45 * prior);
    if (!best || score > best.score) best = { bpm, score, ang: r1.ang, r: r1.r };
  }
  const beat = 60 / best.bpm;
  let phase = ((best.ang / (2 * Math.PI)) * beat + beat) % beat;
  // 첫 음 바로 앞(또는 그 자리)의 박을 1마디 첫 박으로
  const first = on[0].t;
  phase += Math.floor((first - phase) / beat + 0.25) * beat;
  return { bpm: Math.round(best.bpm), phase: Math.max(0, phase), confidence: best.r };
}

// ───── 조성 추정 (크럼한슬 음계 분포) ─────
const MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
export function estimateKey(notes) {
  const h = new Array(12).fill(0);
  for (const n of notes) h[n.midi % 12] += n.dur * (0.5 + n.amp);
  const corr = (prof, r) => { const x = h; const y = prof.map((_, i) => prof[(i - r + 12) % 12]); const mx = x.reduce((a, b) => a + b) / 12; const my = y.reduce((a, b) => a + b) / 12; let n = 0; let dx = 0; let dy = 0; for (let i = 0; i < 12; i++) { n += (x[i] - mx) * (y[i] - my); dx += (x[i] - mx) ** 2; dy += (y[i] - my) ** 2; } return n / Math.sqrt(dx * dy || 1); };
  let best = { c: -2, tonic: 0, minor: false };
  for (let r = 0; r < 12; r++) {
    const a = corr(MAJ, r); if (a > best.c) best = { c: a, tonic: r, minor: false };
    const b = corr(MIN, r); if (b > best.c) best = { c: b, tonic: r, minor: true };
  }
  // 으뜸음 → 조표(5도권 수)
  const majTonic = best.minor ? (best.tonic + 3) % 12 : best.tonic;
  const FIFTHS = { 0: 0, 7: 1, 2: 2, 9: 3, 4: 4, 11: 5, 6: 6, 1: -5, 8: -4, 3: -3, 10: -2, 5: -1 };
  return { fifths: FIFTHS[majTonic], minor: best.minor };
}

// ───── 음 목록 → 악보 ─────
// kind: 'piano'(양손 큰보표) | 'melody'(한 줄) | 'guitar'(한 줄, 타브는 부르는 쪽에서)
export function notesToScore(notes, { bpm, phase = 0, beats = 4, beatType = 4, kind = 'piano', title = '자동 채보', grid = 'auto', name = '채보' } = {}) {
  const sec2tick = (t) => ((t - phase) * bpm * TPQ) / 60;
  const ns = notes
    .map((n) => ({ midi: n.midi, start: Math.max(0, Math.round(sec2tick(n.start))), end: Math.max(1, Math.round(sec2tick(n.start + n.dur))), vel: Math.round(40 + 80 * Math.min(1, n.amp)) }))
    .filter((n) => n.end > 0);
  if (!ns.length) throw new Error('음을 찾지 못했어요. 감도를 높이거나 다른 음원으로 시도해 주세요.');
  const { fifths } = estimateKey(notes);
  const group = { name: kind === 'piano' ? '피아노' : kind === 'guitar' ? '기타' : '멜로디', program: kind === 'guitar' ? 25 : 0, ch: 0, notes: ns };
  const score = buildScoreFromNotes([group], {
    ts: { beats, beatType }, tempo: bpm, key: fifths, title, name, grid,
    staves: kind === 'piano' ? 2 : 1,
    clefs: kind === 'piano' ? null : kind === 'guitar' ? [{ staff: 1, sign: 'G', line: 2, octaveChange: -1 }] : null,
  });
  return score;
}
