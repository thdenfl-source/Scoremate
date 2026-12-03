// 스코어메이트 — 악보에 어울리는 기타 코드 자동 추천
// 마디(또는 반 마디)마다 울리는 음을 모아 코드 후보와 맞춰 보고, 조성·코드 흐름까지 고려해서 고름
import { measureLength, TPQ } from './model.js';
import { parseChord } from './chords.js';
import { estimateKey } from './transcribe.js';

// 악보의 음 목록 (조성 추정용)
function scoreNotes(score) {
  const out = [];
  for (const p of score.parts) {
    if (p.isDrum) continue;
    for (const m of p.measures) for (const list of Object.values(m.voices)) for (const ev of list) {
      if (ev.rest || ev.grace || ev.hidden) continue;
      for (const n of ev.notes) out.push({ midi: (n.octave + 1) * 12 + PC[n.step] + (n.alter || 0) + (p.transposeChromatic || 0), dur: ev.dur / TPQ, amp: 0.5 });
    }
  }
  return out;
}

const TYPES = [
  // [접미사, 구성음, 기본 가산점]  — 기타 반주에서 흔한 코드 위주
  ['', [0, 4, 7], 0],
  ['m', [0, 3, 7], 0],
  ['7', [0, 4, 7, 10], -0.05],
  ['m7', [0, 3, 7, 10], -0.07],
  ['maj7', [0, 4, 7, 11], -0.08],
  ['sus4', [0, 5, 7], -0.1],
  ['dim', [0, 3, 6], -0.12],
];
const SHARP = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const SHARP2 = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const mod = (a, n) => ((a % n) + n) % n;
const PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

function rootName(pc, fifths) {
  if (fifths < 0) return FLAT[pc];
  if (fifths >= 3) return SHARP2[pc];
  return SHARP[pc];
}

// 조성 안의 코드에 가산점 (장조 기준 I·IV·V·vi 높게)
function keyBonus(root, type, fifths, minor) {
  const tonic = mod(7 * fifths, 12); // 장조 으뜸음
  const deg = mod(root - tonic, 12);
  const maj = type === '' || type === 'maj7' || type === '7';
  const min = type === 'm' || type === 'm7';
  if (deg === 0 && maj && type !== '7') return 0.14;
  if (deg === 5 && maj && type !== '7') return 0.12;
  if (deg === 7 && maj) return 0.14; // V, V7
  if (deg === 9 && min) return minor ? 0.13 : 0.1; // vi (단조의 i)
  if (deg === 2 && min) return 0.06; // ii
  if (deg === 4 && min) return 0.03; // iii
  if (deg === 4 && type === '7') return minor ? 0.08 : 0.02; // 단조의 V7 (E7 in Am)
  if (deg === 4 && type === '' && minor) return 0.06; // 단조의 V (E in Am)
  if (deg === 11 && type === 'dim') return 0.03;
  if (type === '7' && (deg === 2 || deg === 9 || deg === 4)) return 0.02; // 부속 7화음
  return -0.04;
}

// 한 구간 안에서 울리는 음 → 음이름별 무게
function windowWeights(score, mi, t0, t1) {
  const w = new Array(12).fill(0);
  let low = null;
  let total = 0;
  score.parts.forEach((p) => {
    if (p.isDrum) return;
    const m = p.measures[mi];
    if (!m) return;
    const tc = p.transposeChromatic || 0;
    for (const list of Object.values(m.voices)) {
      let pos = 0;
      for (const ev of list) {
        const s = pos; const e = pos + ev.dur;
        pos = e;
        if (ev.rest || ev.grace || ev.hidden) continue;
        const ov = Math.min(e, t1) - Math.max(s, t0);
        if (ov <= 0) continue;
        const strong = s === t0 || s % TPQ === 0 ? 1.25 : 1;
        for (const n of ev.notes) {
          const midi = (n.octave + 1) * 12 + PC[n.step] + (n.alter || 0) + tc;
          const wt = ov * strong * (n.low ? 0.5 : 1);
          w[mod(midi, 12)] += wt;
          total += wt;
          if (low == null || midi < low.midi || (midi === low.midi && wt > low.wt)) low = { midi, wt };
        }
      }
    }
  });
  return { w, total, bass: low ? mod(low.midi, 12) : null };
}

// 코드 후보 점수
function chordScore(win, root, type, tones, fifths, minor) {
  if (!win.total) return -9;
  const set = new Set(tones.map((iv) => mod(root + iv, 12)));
  let inW = 0;
  for (let pc = 0; pc < 12; pc++) if (set.has(pc)) inW += win.w[pc];
  const fit = inW / win.total; // 코드음 비율
  const maxW = Math.max(...win.w);
  // 코드음 중 빠진 음 (특히 3음) 감점
  let missing = 0;
  tones.forEach((iv, k) => { if (win.w[mod(root + iv, 12)] < maxW * 0.08) missing += k === 1 ? 1.3 : k === 0 ? 1 : 0.6; });
  let sc = fit - 0.11 * missing + 0.12 * (win.w[root] / maxW);
  if (win.bass === root) sc += 0.12; else if (win.bass != null && set.has(win.bass)) sc += 0.03;
  return sc + keyBonus(root, type, fifths, minor);
}

// 기타로 치기 쉬운 정도 (카포 추천용) — 개방 코드는 쉬움, 바레 코드는 어려움
const EASY = new Set(['C', 'A', 'G', 'E', 'D', 'Am', 'Em', 'Dm', 'A7', 'E7', 'D7', 'G7', 'C7', 'B7', 'Am7', 'Em7', 'Dm7', 'Cmaj7', 'Fmaj7', 'Amaj7', 'Dmaj7', 'Gmaj7', 'Asus4', 'Dsus4', 'Esus4']);
const MID = new Set(['F', 'Bm', 'Bb', 'Bm7', 'F#m', 'Fm', 'Gm', 'Cm', 'Bdim', 'Edim', 'F#m7', 'Gm7', 'Cm7', 'Fm7']);
function chordCost(pc, type) {
  const nm = SHARP[pc] + type;
  if (EASY.has(nm)) return 1;
  if (MID.has(nm)) return 2;
  return 3;
}
export function suggestCapo(chords) {
  if (!chords.length) return { capo: 0 };
  const cost = (c) => chords.reduce((s, x) => s + chordCost(mod(x.root - c, 12), x.type), 0);
  const base = cost(0);
  let best = { capo: 0, cost: base };
  for (let c = 1; c <= 7; c++) { const k = cost(c); if (k < best.cost - 0.01) best = { capo: c, cost: k }; }
  if (best.capo && best.cost > base * 0.85) best = { capo: 0, cost: base }; // 15% 넘게 쉬워질 때만 추천
  const shapes = [...new Set(chords.map((x) => SHARP[mod(x.root - best.capo, 12)] + x.type))];
  return { capo: best.capo, shapes, easier: base ? Math.round((1 - best.cost / base) * 100) : 0 };
}

// ───── 추천 실행 ─────
// mode: 'auto'(마디마다, 확실히 나을 때만 반 마디) | 'measure' | 'half'
export function suggestChords(score, { mode = 'auto', from = 0, to = null, key = null } = {}) {
  const ms = score.parts[0].measures;
  const end = to == null ? ms.length - 1 : to;
  const fifths = key?.fifths ?? ms[0]?.attrs?.key?.fifths ?? ms[0]?.key?.fifths ?? 0;
  // 장조·단조는 음 분포로 판단 (조표가 같은 나란한조 구분)
  let minor = key ? !!key.minor : (ms[0]?.attrs?.key?.mode === 'minor');
  if (!key) { const est = estimateKey(scoreNotes(score)); if (est.fifths === fifths) minor = est.minor; }
  const tc0 = score.parts[0].transposeChromatic || 0; // 이조 악기면 적는 음 기준 이름
  const cands = [];
  for (let r = 0; r < 12; r++) for (const [suf, tones, pri] of TYPES) cands.push({ root: r, type: suf, tones, pri });
  // 구간 나누기
  const wins = []; // {mi, t0, t1, half}
  for (let mi = from; mi <= end; mi++) {
    const len = measureLength(score, mi);
    const t = ms[mi].time || { beats: 4, beatType: 4 };
    const canHalf = t.beats % 2 === 0 && t.beats >= 2 && !(t.beatType === 8 && t.beats === 6 && false);
    if (mode === 'half' && canHalf) { wins.push({ mi, t0: 0, t1: len / 2 }, { mi, t0: len / 2, t1: len }); continue; }
    if (mode === 'auto' && canHalf) {
      const whole = windowWeights(score, mi, 0, len);
      const a = windowWeights(score, mi, 0, len / 2); const b = windowWeights(score, mi, len / 2, len);
      const best = (win) => Math.max(...cands.map((c) => chordScore(win, c.root, c.type, c.tones, fifths, minor) + c.pri));
      const bi = (win) => cands.reduce((x, c) => { const s = chordScore(win, c.root, c.type, c.tones, fifths, minor) + c.pri; return s > x.s ? { s, c } : x; }, { s: -99, c: null });
      const A = bi(a); const B = bi(b);
      if (a.total && b.total && A.c && B.c && (A.c.root !== B.c.root || A.c.type !== B.c.type) && (A.s + B.s) / 2 > best(whole) + 0.12) {
        wins.push({ mi, t0: 0, t1: len / 2 }, { mi, t0: len / 2, t1: len, half: true });
        continue;
      }
    }
    wins.push({ mi, t0: 0, t1: len });
  }
  // 비터비: 코드 흐름 (자주 바꾸면 감점, 마디 중간에서 바꾸면 조금 더 감점)
  const W = wins.map((x) => windowWeights(score, x.mi, x.t0, x.t1));
  const N = cands.length;
  let prev = null; const back = [];
  for (let i = 0; i < wins.length; i++) {
    const emit = cands.map((c) => (W[i].total ? chordScore(W[i], c.root, c.type, c.tones, fifths, minor) + c.pri : 0));
    const cur = new Array(N);
    const bp = new Array(N);
    for (let j = 0; j < N; j++) {
      if (!prev) { cur[j] = emit[j]; bp[j] = -1; continue; }
      const change = wins[i].half ? 0.16 : 0.1;
      let bv = -Infinity; let bk = 0;
      for (let k = 0; k < N; k++) { const v = prev[k] - (k === j ? 0 : change); if (v > bv) { bv = v; bk = k; } }
      cur[j] = bv + emit[j]; bp[j] = bk;
    }
    back.push(bp); prev = cur;
  }
  if (!prev) return { chords: [], capo: { capo: 0 } };
  let j = prev.indexOf(Math.max(...prev));
  const path = new Array(wins.length);
  for (let i = wins.length - 1; i >= 0; i--) { path[i] = j; j = back[i][j]; }
  // 결과: 바뀌는 곳(그리고 마디 첫 박)에만 코드 적기
  const out = [];
  let last = null;
  path.forEach((ci, i) => {
    if (!W[i].total) return; // 쉼표만 있는 곳은 비워 둠
    const c = cands[ci];
    const name = rootName(mod(c.root - tc0, 12), fifths) + c.type;
    const firstInMeasure = wins[i].t0 === 0;
    if (name !== last || firstInMeasure) out.push({ mi: wins[i].mi, tick: wins[i].t0, name, root: c.root, type: c.type });
    last = name;
  });
  return { chords: out, capo: suggestCapo(out) };
}

// 악보에 적기 (첫 파트 위) — 고른 범위의 예전 코드는 지움
export function applyChords(score, chords, { from = 0, to = null } = {}) {
  const end = to == null ? score.parts[0].measures.length - 1 : to;
  for (const p of score.parts) for (let mi = from; mi <= end; mi++) if (p.measures[mi]) p.measures[mi].harmonies = [];
  for (const c of chords) {
    const ch = parseChord(c.name);
    if (ch) score.parts[0].measures[c.mi].harmonies.push({ tick: c.tick, staff: 1, chord: ch });
  }
}
