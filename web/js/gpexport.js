// 스코어메이트 — Guitar Pro(.gp) 내보내기: 악보 → alphaTex → alphaTab → GP7 파일
import * as M from './model.js';
import { loadAlphaTab } from './tab.js';

const JUMP = { segno: 'Segno', coda: 'Coda', toCoda: 'DaCoda', fine: 'Fine' };
function navJumps(m) {
  const out = [];
  for (const d of m.directions || []) {
    const inf = M.navInfo(d.xml);
    if (!inf) continue;
    if (inf.jump) out.push(`\\jump ${inf.jump === 'ds' ? 'DalSegno' : 'DaCapo'}${inf.al === 'fine' ? 'AlFine' : inf.al === 'coda' ? 'AlCoda' : ''}`);
    for (const k of Object.keys(JUMP)) if (inf[k]) out.push(`\\jump ${JUMP[k]}`);
  }
  return [...new Set(out)];
}
const asciiChord = (c) => `${c.root}${c.alter > 0 ? '#'.repeat(c.alter) : 'b'.repeat(-c.alter)}${c.suffix}${c.bass ? `/${c.bass.step}${c.bass.alter > 0 ? '#' : c.bass.alter < 0 ? 'b' : ''}` : ''}`;

// 가사 → alphaTex \lyrics (음절은 띄어쓰기, 이어지는 음절은 -, 가사 없는 음은 _)
function lyricLines(part) {
  const verses = new Set();
  const evs = [];
  for (const m of part.measures) {
    const vids = Object.keys(m.voices).filter((v) => (m.voices[v][0]?.staff || 1) === 1).sort((a, b) => Number(a) - Number(b));
    for (const ev of (vids.length ? m.voices[vids[0]] : [])) {
      if (ev.hidden || ev.rest || ev.grace) continue;
      evs.push(ev);
      for (const l of M.getLyrics(ev)) verses.add(l.number);
    }
  }
  return [...verses].sort((a, b) => a - b).map((vn) => evs.map((ev) => {
    const l = M.getLyric(ev, vn);
    if (!l || !l.text) return '_';
    const t = l.text.replace(/[\s"]+/g, '+');
    return l.syllabic === 'begin' || l.syllabic === 'middle' ? `${t}-` : t;
  }).join(' ').replace(/- /g, '-'));
}

const DUR = { breve: 1, whole: 1, half: 2, quarter: 4, eighth: 8, '16th': 16, '32nd': 32, '64th': 64 };
const KS = { '-7': 'Cb', '-6': 'Gb', '-5': 'Db', '-4': 'Ab', '-3': 'Eb', '-2': 'Bb', '-1': 'F', 0: 'C', 1: 'G', 2: 'D', 3: 'A', 4: 'E', 5: 'B', 6: 'F#', 7: 'C#' };
const PC = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const q = (s) => `"${String(s ?? '').replace(/"/g, "'")}"`;

function pitchName(n) {
  const acc = { '-2': 'bb', '-1': 'b', 0: '', 1: '#', 2: '##' }[n.alter || 0] ?? '';
  return `${n.step}${acc}${n.octave}`;
}

function noteEffects(n, pitched) {
  const t = n.tech || {};
  const e = [];
  if (t.bend?.length) e.push(`b (${t.bend.map(([p, s]) => `${Math.round(p * 60)} ${Math.round(s * 2)}`).join(' ')})`);
  if (t.hpo) e.push('h');
  if (t.slide === 'legato') e.push('sl'); else if (t.slide === 'shift') e.push('ss');
  else if (t.slide === 'outUp') e.push('sou'); else if (t.slide === 'outDown') e.push('sod');
  if (t.slideIn === 'below') e.push('sib'); else if (t.slideIn === 'above') e.push('sia');
  if (t.vib) e.push('v');
  if (t.pm) e.push('pm');
  if (t.ring) e.push('lr');
  if (t.harm === 'N') e.push('nh'); else if (t.harm) e.push('ah');
  if (t.ghost) e.push('g');
  if (pitched && n.tieStop) e.push('t');
  return e.length ? `{${e.join(' ')}}` : '';
}

function noteToken(n, part) {
  if (part.isDrum) return `${n.drum ?? 38}`;
  if (part.tab && n.string >= 1 && n.fret != null) {
    if (n.tieStop) return `-.${n.string}`;
    if (n.tech?.dead) return `x.${n.string}${noteEffects({ ...n, tech: { ...n.tech, dead: false } }, false)}`;
    return `${n.fret}.${n.string}${noteEffects(n, false)}`;
  }
  return `${pitchName(n)}${noteEffects(n, true)}`;
}

function eventToken(ev, part, chord) {
  const d = DUR[ev.type] || 4;
  const be = [];
  if (chord) be.push(`ch ${q(asciiChord(chord))}`);
  if (ev.dots === 1) be.push('d'); else if (ev.dots >= 2) be.push('dd');
  if (ev.timeMod) be.push(`tu ${ev.timeMod.actual}`);
  if (ev.grace) be.push('gr');
  const beff = be.length ? `{${be.join(' ')}}` : '';
  if (ev.rest || !ev.notes.length) return `r.${d}${beff}`;
  const toks = ev.notes.map((n) => noteToken(n, part));
  const body = toks.length > 1 ? `(${toks.join(' ')})` : toks[0];
  return `${body}.${d}${beff}`;
}

// 악보 → alphaTex 글
export function scoreToAlphaTex(score) {
  const out = [];
  const tempo = Math.round(score.parts[0]?.measures[0]?.tempo || 100);
  out.push(`\\title ${q(score.title || '악보')}`);
  if (score.composer) out.push(`\\music ${q(score.composer)}`);
  out.push(`\\tempo ${tempo}`, '.');
  for (const part of score.parts) {
    const staves = part.isDrum || part.tab ? 1 : part.staves;
    out.push(`\\track ${q(part.name || '파트')}`);
    out.push(part.isDrum ? '\\instrument percussion' : `\\instrument ${Math.max(0, Math.min(127, part.program || 0))}`);
    if (!part.isDrum) for (const line of lyricLines(part)) out.push(`\\lyrics ${q(line)}`);
    for (let s = 1; s <= staves; s++) {
      // 첫 보표는 트랙 기본 보표를 그대로 씀 (\\staff를 쓰면 보표가 하나 더 생김)
      if (s > 1) out.push('\\staff {score}');
      if (part.isDrum) { /* 타악기 기본 보표 */ } else if (part.tab) {
        const names = [...part.tab.tuning].reverse().map((m) => `${PC[m % 12]}${Math.floor(m / 12) - 1}`);
        out.push(`\\tuning ${names.join(' ')}`);
        if (part.tab.capo) out.push(`\\capo ${part.tab.capo}`);
      } else out.push('\\tuning piano');
      const bars = [];
      let prevTime = null; let prevKey = null; let clef = null;
      part.measures.forEach((m, mi) => {
        const meta = [];
        const time = m.time || { beats: 4, beatType: 4 };
        if (!prevTime || prevTime.beats !== time.beats || prevTime.beatType !== time.beatType) meta.push(`\\ts ${time.beats} ${time.beatType}`);
        prevTime = time;
        const key = m.key?.fifths ?? 0;
        if (!part.isDrum && key !== prevKey) meta.push(`\\ks ${KS[key] || 'C'}`);
        prevKey = key;
        const c = m.attrs?.clefs?.find((x) => x.staff === s);
        if (c && !part.isDrum && !part.tab) {
          const cl = c.sign === 'F' ? 'F4' : c.sign === 'C' ? 'C3' : 'G2';
          if (cl !== clef) { meta.push(`\\clef ${cl}`); clef = cl; }
        }
        if (m.repeatStart) meta.push('\\ro');
        if (m.repeatEnd) meta.push(`\\rc ${m.repeatTimes || 2}`);
        if (m.ending?.length) meta.push(`\\ae (${m.ending.join(' ')})`);
        if (mi > 0 && part === score.parts[0] && m.tempo) meta.push(`\\tempo ${Math.round(m.tempo)}`);
        if (s === 1) meta.push(...navJumps(score.parts[0].measures[mi]));
        // 이 보표의 첫 성부
        const vids = Object.keys(m.voices).filter((v) => (m.voices[v][0]?.staff || 1) === s).sort((a, b) => Number(a) - Number(b));
        const list = (vids.length ? m.voices[vids[0]] : []).filter((e) => !e.hidden);
        let pos = 0;
        const toks = list.map((ev) => {
          const h = s === 1 && !ev.grace ? (m.harmonies || []).find((x) => x.tick === pos) : null;
          pos += ev.dur;
          return eventToken(ev, part, h?.chord);
        });
        bars.push(`${meta.join(' ')} ${toks.length ? toks.join(' ') : 'r.1'}`.trim());
      });
      out.push(bars.join(' |\n'));
    }
  }
  return out.join('\n');
}

export async function exportGuitarPro(score) {
  const at = await loadAlphaTab();
  const tex = scoreToAlphaTex(score);
  const st = new at.Settings();
  const imp = new at.importer.AlphaTexImporter();
  imp.initFromString(tex, st);
  let sc;
  try { sc = imp.readScore(); } catch (e) { console.warn(tex); throw new Error(`Guitar Pro로 바꾸지 못했습니다: ${e.message}`); }
  return new at.exporter.Gp7Exporter().export(sc, st);
}
