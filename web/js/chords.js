// 스코어메이트 — 코드(화음 기호): 해석·MusicXML 변환·전조·기타 코드 다이어그램
const STEPS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const STEP_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const mod = (a, n) => ((a % n) + n) % n;

// 접미사 → MusicXML kind
const KINDS = [
  ['', 'major'], ['M', 'major'], ['maj', 'major'], ['m', 'minor'], ['min', 'minor'], ['-', 'minor'],
  ['7', 'dominant'], ['maj7', 'major-seventh'], ['M7', 'major-seventh'], ['Δ7', 'major-seventh'], ['m7', 'minor-seventh'], ['min7', 'minor-seventh'],
  ['dim', 'diminished'], ['°', 'diminished'], ['dim7', 'diminished-seventh'], ['°7', 'diminished-seventh'], ['aug', 'augmented'], ['+', 'augmented'],
  ['m7b5', 'half-diminished'], ['m7♭5', 'half-diminished'], ['ø', 'half-diminished'], ['6', 'major-sixth'], ['m6', 'minor-sixth'],
  ['9', 'dominant-ninth'], ['maj9', 'major-ninth'], ['m9', 'minor-ninth'], ['11', 'dominant-11th'], ['13', 'dominant-13th'],
  ['sus4', 'suspended-fourth'], ['sus', 'suspended-fourth'], ['sus2', 'suspended-second'], ['7sus4', 'suspended-fourth'], ['5', 'power'], ['add9', 'major'], ['mM7', 'major-minor'],
];
const KIND_OF = Object.fromEntries(KINDS);
const SUFFIX_OF_KIND = { major: '', minor: 'm', dominant: '7', 'major-seventh': 'maj7', 'minor-seventh': 'm7', diminished: 'dim', 'diminished-seventh': 'dim7', augmented: 'aug', 'half-diminished': 'm7b5', 'major-sixth': '6', 'minor-sixth': 'm6', 'dominant-ninth': '9', 'major-ninth': 'maj9', 'minor-ninth': 'm9', 'dominant-11th': '11', 'dominant-13th': '13', 'suspended-fourth': 'sus4', 'suspended-second': 'sus2', power: '5', 'major-minor': 'mM7', 'minor-11th': 'm11', 'minor-13th': 'm13', 'major-11th': 'maj11', 'major-13th': 'maj13', 'augmented-seventh': 'aug7' };

// 표에 없는 접미사(Am11, Cmi7, Cmadd9 …)는 앞머리로 종류를 짐작
function inferKind(suffix) {
  const s = String(suffix || '').replace(/[(),\s]/g, '');
  if (/^(?:min|mi|m|-)(?:maj|M|Δ)/.test(s)) return 'major-minor';
  if (/sus2/.test(s)) return 'suspended-second';
  if (/sus/.test(s)) return 'suspended-fourth';
  const ext = (r) => r.replace(/add\d+/g, '').replace(/[#b♯♭+\-]\d+/g, ''); // add9·♭9·♯11 같은 덧붙임은 뺌
  const pick = (r, k13, k11, k9, k7, k0) => { const e = ext(r); return /13/.test(e) ? k13 : /11/.test(e) ? k11 : /9/.test(e) ? k9 : /7/.test(e) ? k7 : k0; };
  let m;
  if ((m = s.match(/^(?:maj|M|Δ)(.*)$/))) return pick(m[1], 'major-13th', 'major-11th', 'major-ninth', 'major-seventh', 'major');
  if ((m = s.match(/^(?:min|mi|m|-)(.*)$/))) {
    if (/^7[b♭]5/.test(m[1])) return 'half-diminished';
    if (/^6/.test(m[1])) return 'minor-sixth';
    return pick(m[1], 'minor-13th', 'minor-11th', 'minor-ninth', 'minor-seventh', 'minor');
  }
  if ((m = s.match(/^(?:dim|°)(.*)$/))) return /7/.test(ext(m[1])) ? 'diminished-seventh' : 'diminished';
  if (/^ø/.test(s)) return 'half-diminished';
  if ((m = s.match(/^(?:aug|\+)(.*)$/))) return /7/.test(ext(m[1])) ? 'augmented-seventh' : 'augmented';
  if (/^6/.test(s)) return 'major-sixth';
  if (/^5$/.test(s)) return 'power';
  if (/^\d/.test(s)) return pick(s, 'dominant-13th', 'dominant-11th', 'dominant-ninth', 'dominant', 'major');
  return 'major';
}

export function parseChord(sym) {
  const s = String(sym || '').trim().replace(/♯/g, '#').replace(/♭/g, 'b');
  const m = s.match(/^([A-G])([#b]?)([^/]*)(?:\/([A-G])([#b]?))?$/);
  if (!m) return null;
  const suffix = m[3];
  // 코드 접미사로 쓰는 글자만 허용 (Allegro·Dolce 같은 낱말을 코드로 착각하지 않게)
  if (!(suffix in KIND_OF) && !/^(?:maj|min|mi|m|M|dim|aug|sus|add|alt|omit|no|°|ø|Δ|\+|-|\d|b|#|\(|\)|,)*$/.test(suffix)) return null;
  return {
    root: m[1], alter: m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0, suffix,
    kind: KIND_OF[suffix] ?? inferKind(suffix),
    bass: m[4] ? { step: m[4], alter: m[5] === '#' ? 1 : m[5] === 'b' ? -1 : 0 } : null,
  };
}

const accTxt = (a) => (a === 1 ? '♯' : a === -1 ? '♭' : a === 2 ? '𝄪' : a === -2 ? '𝄫' : '');
export function chordName(c) {
  if (!c) return '';
  return `${c.root}${accTxt(c.alter)}${c.suffix}${c.bass ? `/${c.bass.step}${accTxt(c.bass.alter)}` : ''}`;
}

export function chordToXML(c) {
  const alt = (a) => (a ? `<root-alter>${a}</root-alter>` : '');
  const balt = (a) => (a ? `<bass-alter>${a}</bass-alter>` : '');
  return `<harmony print-frame="no"><root><root-step>${c.root}</root-step>${alt(c.alter)}</root><kind text="${String(c.suffix).replace(/"/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}">${c.kind}</kind>${c.bass ? `<bass><bass-step>${c.bass.step}</bass-step>${balt(c.bass.alter)}</bass>` : ''}</harmony>`;
}

export function chordFromXML(el) {
  const q = (sel) => el.querySelector(sel)?.textContent.trim();
  const root = q('root > root-step');
  // 음이름은 A~G 한 글자만 (이상한 값이 화면·SVG로 새지 않게)
  if (!root || !/^[A-G]$/.test(root)) return null;
  const kindEl = el.querySelector('kind');
  const kind = kindEl?.textContent.trim() || 'major';
  const textAttr = kindEl?.getAttribute('text');
  const suffix = (textAttr != null ? textAttr : (SUFFIX_OF_KIND[kind] ?? '')).slice(0, 16);
  const bs = q('bass > bass-step');
  const okBass = bs && /^[A-G]$/.test(bs);
  return { root, alter: Number(q('root > root-alter') || 0) || 0, suffix, kind, bass: okBass ? { step: bs, alter: Number(q('bass > bass-alter') || 0) || 0 } : null };
}

// 전조: 음이름 단계 이동(dSteps)과 반음 이동(semis)
function moveNote(step, alter, dSteps, semis) {
  const li = STEPS.indexOf(step) + dSteps;
  const ns = STEPS[mod(li, 7)];
  const pc = mod(STEP_PC[step] + alter + semis, 12);
  let a = mod(pc - STEP_PC[ns] + 6, 12) - 6;
  if (Math.abs(a) > 2) a = Math.sign(a) * 2;
  return { step: ns, alter: a };
}
export function transposeChord(c, dSteps, semis) {
  const r = moveNote(c.root, c.alter, dSteps, semis);
  return { ...c, root: r.step, alter: r.alter, bass: c.bass ? (({ step, alter }) => ({ step, alter }))(moveNote(c.bass.step, c.bass.alter, dSteps, semis)) : null };
}

// 조성의 다이어토닉 코드 (빠른 입력용)
export function diatonicChords(fifths, minor = false) {
  const tonicPc = mod(7 * fifths + (minor ? 9 : 0), 12);
  const majorQual = ['', 'm', 'm', '', '', 'm', 'dim'];
  const minorQual = ['m', 'dim', '', 'm', 'm', '', ''];
  const majSteps = [0, 2, 4, 5, 7, 9, 11];
  const minSteps = [0, 2, 3, 5, 7, 8, 10];
  const sharps = fifths >= 0;
  const names = sharps ? ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] : ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  return (minor ? minSteps : majSteps).map((st, i) => `${names[mod(tonicPc + st, 12)]}${(minor ? minorQual : majorQual)[i]}`);
}

// ───── 기타 코드 다이어그램 ─────
// 프렛 배열: 6번줄 → 1번줄 (-1 = 치지 않음)
const OPEN = {
  C: [-1, 3, 2, 0, 1, 0], A: [-1, 0, 2, 2, 2, 0], G: [3, 2, 0, 0, 0, 3], E: [0, 2, 2, 1, 0, 0], D: [-1, -1, 0, 2, 3, 2], F: [1, 3, 3, 2, 1, 1],
  Am: [-1, 0, 2, 2, 1, 0], Em: [0, 2, 2, 0, 0, 0], Dm: [-1, -1, 0, 2, 3, 1],
  C7: [-1, 3, 2, 3, 1, 0], A7: [-1, 0, 2, 0, 2, 0], G7: [3, 2, 0, 0, 0, 1], E7: [0, 2, 0, 1, 0, 0], D7: [-1, -1, 0, 2, 1, 2], B7: [-1, 2, 1, 2, 0, 2],
  Cmaj7: [-1, 3, 2, 0, 0, 0], Amaj7: [-1, 0, 2, 1, 2, 0], Dmaj7: [-1, -1, 0, 2, 2, 2], Fmaj7: [-1, -1, 3, 2, 1, 0], Gmaj7: [3, 2, 0, 0, 0, 2], Emaj7: [0, 2, 1, 1, 0, 0],
  Am7: [-1, 0, 2, 0, 1, 0], Em7: [0, 2, 0, 0, 0, 0], Dm7: [-1, -1, 0, 2, 1, 1],
  Asus4: [-1, 0, 2, 2, 3, 0], Dsus4: [-1, -1, 0, 2, 3, 3], Esus4: [0, 2, 2, 2, 0, 0], Asus2: [-1, 0, 2, 2, 0, 0], Dsus2: [-1, -1, 0, 2, 3, 0],
  Cadd9: [-1, 3, 2, 0, 3, 0], G6: [3, 2, 0, 0, 0, 0], A6: [-1, 0, 2, 2, 2, 2],
};
// 옮겨 잡는 바레 모양 (근음 프렛 기준 상대값): E형(6번줄 근음), A형(5번줄 근음)
const SHAPES = {
  '': [[0, 2, 2, 1, 0, 0], [-1, 0, 2, 2, 2, 0]], m: [[0, 2, 2, 0, 0, 0], [-1, 0, 2, 2, 1, 0]],
  7: [[0, 2, 0, 1, 0, 0], [-1, 0, 2, 0, 2, 0]], maj7: [[0, -1, 1, 1, 0, -1], [-1, 0, 2, 1, 2, 0]], m7: [[0, 2, 0, 0, 0, 0], [-1, 0, 2, 0, 1, 0]],
  sus4: [[0, 2, 2, 2, 0, 0], [-1, 0, 2, 2, 3, 0]], sus2: [[0, 2, 4, 4, 0, 0], [-1, 0, 2, 2, 0, 0]],
  dim: [[-1, 0, 1, 2, 1, -1], [-1, 0, 1, 2, 1, -1]], dim7: [[-1, 0, 1, -1, 1, 2], [-1, 0, 1, -1, 1, 2]], aug: [[-1, 3, 2, 1, 1, -1], [-1, 0, 3, 2, 2, 1]],
  m7b5: [[0, -1, 0, 0, -1, -1], [-1, 0, 1, 0, 1, -1]], 6: [[0, -1, -1, 1, 2, 0], [-1, 0, 2, 2, 2, 2]], m6: [[0, -1, -1, 0, 2, 0], [-1, 0, 2, 2, 1, 2]],
  9: [[0, -1, 0, 1, 0, 2], [-1, 0, -1, 0, 0, 0]], add9: [[0, 2, 4, 1, 0, 0], [-1, 0, 2, 4, 2, 0]], 5: [[0, 2, 2, -1, -1, -1], [-1, 0, 2, 2, -1, -1]],
};
const ALIAS = { M: '', maj: '', min: 'm', '-': 'm', min7: 'm7', M7: 'maj7', 'Δ7': 'maj7', '°': 'dim', '°7': 'dim7', '+': 'aug', 'm7♭5': 'm7b5', ø: 'm7b5', sus: 'sus4', '7sus4': 'sus4' };

export function chordShape(c) {
  if (!c) return null;
  const suf = ALIAS[c.suffix] ?? c.suffix;
  const pc = mod(STEP_PC[c.root] + c.alter, 12);
  const sharpNames = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const key = `${sharpNames[pc]}${suf}`;
  const flatKey = `${['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'][pc]}${suf}`;
  if (OPEN[key]) return OPEN[key];
  if (OPEN[flatKey]) return OPEN[flatKey];
  const sh = SHAPES[suf] || SHAPES[''];
  // E형: 6번줄(E=4) 근음, A형: 5번줄(A=9) 근음 — 낮은 프렛 쪽 선택
  const fE = mod(pc - 4, 12) || 12;
  const fA = mod(pc - 9, 12) || 12;
  const useE = fE <= fA;
  const base = useE ? fE : fA;
  return sh[useE ? 0 : 1].map((d) => (d < 0 ? -1 : base + d));
}

// SVG 다이어그램
const escXml = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function chordSVG(name, frets, { w = 64, h = 84 } = {}) {
  if (!frets) return '';
  name = escXml(name);
  const played = frets.filter((f) => f > 0);
  const minF = played.length ? Math.min(...played) : 1;
  const maxF = played.length ? Math.max(...played) : 1;
  const start = maxF <= 4 ? 1 : minF;
  const x0 = 10; const y0 = 22; const sw = (w - 20) / 5; const fh = (h - 30) / 5;
  let s = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" class="chord-svg"><text x="${w / 2}" y="11" text-anchor="middle" class="cd-name">${name}</text>`;
  s += `<line x1="${x0}" y1="${y0}" x2="${x0 + sw * 5}" y2="${y0}" stroke-width="${start === 1 ? 3 : 1}" class="cd-line"/>`;
  for (let i = 1; i <= 5; i++) s += `<line x1="${x0}" y1="${y0 + fh * i}" x2="${x0 + sw * 5}" y2="${y0 + fh * i}" class="cd-line"/>`;
  for (let i = 0; i < 6; i++) s += `<line x1="${x0 + sw * i}" y1="${y0}" x2="${x0 + sw * i}" y2="${y0 + fh * 5}" class="cd-line"/>`;
  if (start > 1) s += `<text x="${x0 + sw * 5 + 2}" y="${y0 + fh * 0.75}" class="cd-fret">${start}</text>`;
  frets.forEach((f, i) => {
    const x = x0 + sw * i;
    if (f < 0) s += `<text x="${x}" y="${y0 - 3}" text-anchor="middle" class="cd-mark">×</text>`;
    else if (f === 0) s += `<circle cx="${x}" cy="${y0 - 6}" r="2.6" class="cd-open"/>`;
    else s += `<circle cx="${x}" cy="${y0 + fh * (f - start + 0.5)}" r="${Math.min(sw, fh) * 0.36}" class="cd-dot"/>`;
  });
  return `${s}</svg>`;
}
