// 스코어메이트 — MIDI 파일(.mid) 불러오기 → 악보
// 트랙·채널별 파트, 템포·박자·조표, 16분음표(또는 셋잇단) 격자로 박자 맞추기, 피아노는 큰보표
import * as M from './model.js';

const TPQ = M.TPQ;

function readSMF(buf) {
  const d = new DataView(buf);
  let p = 0;
  const str = (n) => { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(d.getUint8(p + i)); p += n; return s; };
  const u32 = () => { const v = d.getUint32(p); p += 4; return v; };
  const u16 = () => { const v = d.getUint16(p); p += 2; return v; };
  if (str(4) !== 'MThd') throw new Error('MIDI 파일이 아닙니다.');
  const hlen = u32();
  const format = u16(); const ntr = u16(); const div = u16();
  p = 8 + hlen;
  if (div & 0x8000) throw new Error('SMPTE 시간 형식의 MIDI는 지원하지 않습니다.');
  const tracks = [];
  for (let t = 0; t < ntr && p < buf.byteLength; t++) {
    const id = str(4); const len = u32(); const end = p + len;
    if (id !== 'MTrk') { p = end; continue; }
    const evs = []; let tick = 0; let run = 0;
    const vlq = () => { let v = 0; let b; do { b = d.getUint8(p++); v = (v << 7) | (b & 0x7f); } while (b & 0x80); return v; };
    while (p < end) {
      tick += vlq();
      let st = d.getUint8(p);
      if (st < 0x80) st = run; else { p++; if (st < 0xf0) run = st; }
      if (st === 0xff) {
        const type = d.getUint8(p++); const l = vlq();
        const data = new Uint8Array(buf, p, l); p += l;
        evs.push({ tick, meta: type, data });
      } else if (st === 0xf0 || st === 0xf7) { p += vlq(); }
      else {
        const hi = st & 0xf0; const ch = st & 0x0f;
        const a = d.getUint8(p++); const b = hi === 0xc0 || hi === 0xd0 ? 0 : d.getUint8(p++);
        evs.push({ tick, type: hi, ch, a, b });
      }
    }
    p = end;
    tracks.push(evs);
  }
  return { format, div, tracks };
}

const KEY_PIANO = (prog) => prog <= 7;

export function importMidi(buf, name = 'MIDI') {
  const smf = readSMF(buf);
  const scale = TPQ / smf.div;
  let tempo = null; let ts = null; let key = null; let title = '';
  const tempos = []; const tsList = [];
  // 음표 모으기: (트랙, 채널) 단위
  const groups = new Map();
  smf.tracks.forEach((evs, ti) => {
    let tname = '';
    const on = new Map();
    const prog = {};
    for (const e of evs) {
      const tick = Math.round(e.tick * scale);
      if (e.meta != null) {
        if (e.meta === 0x51 && e.data.length >= 3) { const us = (e.data[0] << 16) | (e.data[1] << 8) | e.data[2]; tempos.push({ tick, bpm: Math.round(60000000 / us) }); if (tempo == null) tempo = Math.round(60000000 / us); }
        if (e.meta === 0x58) { const t = { tick, beats: e.data[0], beatType: 2 ** e.data[1] }; tsList.push(t); if (!ts) ts = t; }
        if (e.meta === 0x59 && key == null) key = (e.data[0] << 24) >> 24;
        if (e.meta === 0x03) { tname = new TextDecoder().decode(e.data).trim(); if (ti === 0 && !title) title = tname; }
        continue;
      }
      const gk = `${ti}:${e.ch}`;
      if (!groups.has(gk)) groups.set(gk, { ti, ch: e.ch, name: '', program: 0, notes: [] });
      const g = groups.get(gk);
      if (tname && !g.name) g.name = tname;
      if (e.type === 0xc0) { prog[e.ch] = e.a; g.program = e.a; }
      if (e.type === 0x90 && e.b > 0) on.set(`${e.ch}:${e.a}`, { tick, vel: e.b });
      if (e.type === 0x80 || (e.type === 0x90 && e.b === 0)) {
        const k = `${e.ch}:${e.a}`;
        const s = on.get(k);
        if (s) { g.notes.push({ midi: e.a, start: s.tick, end: Math.max(s.tick + 30, tick), vel: s.vel }); on.delete(k); }
      }
    }
  });
  return buildScoreFromNotes([...groups.values()], { ts, tsList, tempo, tempos, key, title, name });
}

// 음표 목록(틱 단위) → 악보: 박자 격자에 맞추고, 쉼표·붙임줄·마디를 만듦
// groups: [{ name, program, ch, notes: [{ midi, start, end, vel }] }]
export function buildScoreFromNotes(groupsIn, { ts = null, tsList = null, tempo = null, tempos = [], key = null, title = '', name = '악보', grid: gridOpt = 'auto', staves: forceStaves = null, clefs: forceClefs = null } = {}) {
  const parts = groupsIn.filter((g) => g.notes.length);
  if (!parts.length) throw new Error('MIDI 파일에 음표가 없습니다.');
  ts = ts || { beats: 4, beatType: 4 };
  const lastTick = Math.max(...parts.flatMap((g) => g.notes.map((n) => n.end)));
  // 마디 경계: 박자 바뀜(tsList)을 따라 마디마다 길이를 정함 (첫 박자는 처음부터 적용)
  const lenOf = (t) => Math.max(1, Math.round((t.beats * 4 * TPQ) / t.beatType));
  const changes = (tsList || []).filter((t) => t.beats > 0 && t.beatType > 0).slice().sort((a, b) => a.tick - b.tick);
  const bars = []; // { start, len, time }
  {
    let cur = ts; let t = 0; let ci = 0;
    while (t < lastTick || !bars.length) {
      while (ci < changes.length && changes[ci].tick <= t + 1) cur = changes[ci++];
      const len = lenOf(cur);
      bars.push({ start: t, len, time: { beats: cur.beats, beatType: cur.beatType } });
      t += len;
      if (bars.length > 20000) break;
    }
  }
  const nMeasures = bars.length;
  const barAt = (tick) => { let i = 0; while (i + 1 < nMeasures && bars[i + 1].start <= tick) i++; return i; };

  // 격자: 16분음표 또는 셋잇단 8분 중 더 잘 맞는 쪽
  const allStarts = parts.flatMap((g) => g.notes.map((n) => n.start));
  const err = (grid) => allStarts.reduce((s, t) => s + Math.abs(t - Math.round(t / grid) * grid), 0);
  const grid = gridOpt !== 'auto' && Number(gridOpt) > 0 ? Number(gridOpt) : (err(160) < err(120) * 0.6 ? 160 : 120);
  const q = (t) => Math.round(t / grid) * grid;

  const fifths = key != null && key >= -7 && key <= 7 ? key : 0;
  const score = { title: title || name, composer: '', parts: [] };
  parts.forEach((g, pi) => {
    const drum = g.ch === 9;
    const piano = forceStaves != null ? forceStaves === 2 : !drum && KEY_PIANO(g.program) && (Math.max(...g.notes.map((n) => n.midi)) - Math.min(...g.notes.map((n) => n.midi)) > 20);
    const staves = piano ? 2 : 1;
    const avg = g.notes.reduce((s, n) => s + n.midi, 0) / g.notes.length;
    const part = { id: `P${pi + 1}`, name: g.name || (drum ? '드럼' : piano ? '피아노' : `파트 ${pi + 1}`), program: drum ? 0 : g.program, staves, transposeChromatic: 0, volume: 0.8, muted: false, measures: [] };
    if (drum) part.isDrum = true;
    for (let mi = 0; mi < nMeasures; mi++) part.measures.push({ number: String(mi + 1), attrs: null, tempo: null, directions: [], voices: {} });
    part.measures[0].attrs = {
      key: { fifths: drum ? 0 : fifths, mode: 'major' }, time: { ...bars[0].time },
      clefs: forceClefs || drum ? (forceClefs || [{ staff: 1, sign: 'percussion' }]) : piano ? [{ staff: 1, sign: 'G', line: 2 }, { staff: 2, sign: 'F', line: 4 }] : [{ staff: 1, sign: avg < 55 ? 'F' : 'G', line: avg < 55 ? 4 : 2 }],
    };
    // 박자가 바뀌는 마디에 박자표
    for (let mi = 1; mi < nMeasures; mi++) {
      const a = bars[mi - 1].time; const b = bars[mi].time;
      if (a.beats !== b.beats || a.beatType !== b.beatType) part.measures[mi].attrs = { time: { ...b } };
    }
    if (pi === 0) part.measures[0].tempo = tempo || 120;
    if (pi === 0) for (const t of tempos.slice(1)) {
      const mi = barAt(t.tick);
      if (t.tick < bars[mi].start + bars[mi].len) part.measures[mi].directions.push({ tick: q(t.tick - bars[mi].start), tempo: t.bpm, xml: '' });
    }
    for (let s = 1; s <= staves; s++) {
      const notes = g.notes.filter((n) => !piano || (s === 1 ? n.midi >= 60 : n.midi < 60))
        .map((n) => ({ ...n, qs: q(n.start), qe: Math.max(q(n.start) + grid, q(n.end)) }));
      // 같은 시작점 = 화음, 다음 시작점에서 끊음 (한 성부)
      const byStart = new Map();
      for (const n of notes) { if (!byStart.has(n.qs)) byStart.set(n.qs, []); byStart.get(n.qs).push(n); }
      const starts = [...byStart.keys()].sort((a, b) => a - b);
      const segs = starts.map((st, i) => {
        const ns = byStart.get(st);
        const end = Math.min(Math.max(...ns.map((n) => n.qe)), starts[i + 1] ?? Infinity);
        return { start: st, end, ns };
      });
      const v = String((s - 1) * 4 + 1);
      for (let mi = 0; mi < nMeasures; mi++) {
        const m0 = bars[mi].start; const m1 = m0 + bars[mi].len;
        const list = [];
        let pos = m0;
        const pushRest = (len) => { if (len > 0) list.push(...M.makeRests(len, s)); };
        for (const sg of segs) {
          if (sg.end <= m0 || sg.start >= m1) continue;
          const a = Math.max(sg.start, m0); const b = Math.min(sg.end, m1);
          if (a > pos) pushRest(a - pos);
          // 길이를 표준 음표들로 나누고 붙임줄로 연결
          const pieces = M.makeRests(b - a, s);
          pieces.forEach((pc, k) => {
            const ev = { ...pc, rest: false, notes: sg.ns.map((n) => {
              const base = drum ? M.drumNote(n.midi) : { ...M.spellMidi(n.midi, fifths, true), tieStart: false, tieStop: false, notationsXml: '' };
              return { ...base, tieStart: !drum && (k < pieces.length - 1 || b < sg.end), tieStop: !drum && (k > 0 || a > sg.start) };
            }) };
            const seen = new Set();
            ev.notes = ev.notes.filter((n) => { const key2 = drum ? n.drum : M.pitchToMidi(n); if (seen.has(key2)) return false; seen.add(key2); return true; });
            ev.notes.sort((x, y) => M.pitchToMidi(x) - M.pitchToMidi(y));
            list.push(ev);
          });
          pos = b;
        }
        if (pos < m1) pushRest(m1 - pos);
        if (list.length === 1 && list[0].rest) { list[0].measureRest = true; list[0].type = 'whole'; list[0].dots = 0; }
        part.measures[mi].voices[v] = list;
      }
    }
    score.parts.push(part);
  });
  score.parts.forEach((p) => { p.measures[p.measures.length - 1].barStyle = 'light-heavy'; });
  M.normalizeScore(score);
  return score;
}
