// 스코어메이트 — 연주 엔진
// 반복 펼치기, 사운드폰트 재생, 연주 기법(벤딩·슬라이드·해머링·비브라토·팜뮤트·하모닉스),
// 구간 반복·속도 트레이너·카운트인, MIDI 내보내기
import { TPQ, pitchToMidi, measureLength, navMarks } from './model.js';

// 사용 가능한 악기 (FluidR3 GM 사운드폰트)
export const INSTRUMENTS = [
  { key: 'acoustic_grand_piano', name: '피아노', program: 0, group: '건반' },
  { key: 'electric_piano_1', name: '전자 피아노', program: 4, group: '건반' },
  { key: 'church_organ', name: '오르간', program: 19, group: '건반' },
  { key: 'marimba', name: '마림바', program: 12, group: '건반' },
  { key: 'acoustic_guitar_nylon', name: '클래식 기타 (나일론)', program: 24, group: '기타' },
  { key: 'acoustic_guitar_steel', name: '통기타 (스틸)', program: 25, group: '기타' },
  { key: 'electric_guitar_jazz', name: '일렉기타 재즈', program: 26, group: '기타' },
  { key: 'electric_guitar_clean', name: '일렉기타 클린', program: 27, group: '기타' },
  { key: 'electric_guitar_muted', name: '일렉기타 뮤트', program: 28, group: '기타' },
  { key: 'overdriven_guitar', name: '일렉기타 오버드라이브', program: 29, group: '기타' },
  { key: 'distortion_guitar', name: '일렉기타 디스토션', program: 30, group: '기타' },
  { key: 'acoustic_bass', name: '어쿠스틱 베이스', program: 32, group: '베이스' },
  { key: 'electric_bass_finger', name: '일렉베이스 (핑거)', program: 33, group: '베이스' },
  { key: 'electric_bass_pick', name: '일렉베이스 (피크)', program: 34, group: '베이스' },
  { key: 'fretless_bass', name: '프렛리스 베이스', program: 35, group: '베이스' },
  { key: 'slap_bass_1', name: '슬랩 베이스', program: 36, group: '베이스' },
  { key: 'violin', name: '바이올린', program: 40, group: '현악·관악' },
  { key: 'cello', name: '첼로', program: 42, group: '현악·관악' },
  { key: 'string_ensemble_1', name: '현악 합주', program: 48, group: '현악·관악' },
  { key: 'choir_aahs', name: '합창 (아~)', program: 52, group: '현악·관악' },
  { key: 'trumpet', name: '트럼펫', program: 56, group: '현악·관악' },
  { key: 'alto_sax', name: '알토 색소폰', program: 65, group: '현악·관악' },
  { key: 'clarinet', name: '클라리넷', program: 71, group: '현악·관악' },
  { key: 'flute', name: '플루트', program: 73, group: '현악·관악' },
];
const isGuitarKey = (k) => /guitar/.test(k);
const isElectricGuitarKey = (k) => /electric_guitar|overdriven|distortion/.test(k);

// GM 프로그램 번호 → 가장 가까운 보유 악기
export function instrumentForProgram(program) {
  const exact = INSTRUMENTS.find((i) => i.program === program);
  if (exact) return exact;
  const near = { 31: 'distortion_guitar', 37: 'slap_bass_1', 38: 'electric_bass_pick', 39: 'electric_bass_finger' };
  if (near[program]) return INSTRUMENTS.find((i) => i.key === near[program]);
  const family = Math.floor(program / 8);
  const byFamily = {
    0: 'acoustic_grand_piano', 1: 'marimba', 2: 'church_organ', 3: 'acoustic_guitar_steel', 4: 'electric_bass_finger',
    5: 'string_ensemble_1', 6: 'string_ensemble_1', 7: 'trumpet', 8: 'alto_sax', 9: 'flute', 10: 'electric_piano_1', 11: 'string_ensemble_1',
  };
  return INSTRUMENTS.find((i) => i.key === byFamily[family]) || INSTRUMENTS[0];
}

const DYN = { fp: 0.5, sfp: 0.5, pppp: 0.15, ppp: 0.2, pp: 0.3, p: 0.42, mp: 0.55, mf: 0.68, f: 0.8, ff: 0.9, fff: 1.0, ffff: 1.0, sf: 0.9, sfz: 0.9, fz: 0.9 };

// 자연 하모닉스: 프렛 → 개방현보다 몇 반음 위가 울리는지
const NATURAL_HARM = { 12: 12, 24: 24, 7: 19, 19: 19, 5: 24, 17: 24, 4: 28, 9: 28, 16: 28, 3: 31, 2: 36 };

// 반복기호/volta를 펼친 연주 순서
export function playOrder(score) {
  const M = score.parts[0].measures;
  const n = M.length;
  const order = [];
  let pass = 1; let start = 0;
  const done = new Set();
  let jumped = false;
  // 도약 기호: D.C./D.S. 뒤에는 반복을 생략하고 마지막 괄호로 감
  const nav = navMarks(score);
  const usedJump = new Set();
  let afterJump = null; // null | 'fine' | 'coda' | 'plain'
  const groupMax = (i) => {
    let a = i; while (a > 0 && M[a - 1].ending && !M[a - 1].endingStop) a--;
    let mx = 1; for (let j = a; j < n && M[j].ending; j++) { mx = Math.max(mx, ...M[j].ending); if (M[j].endingStop && !(M[j + 1]?.ending)) break; }
    return mx;
  };
  for (let i = 0; i < n && order.length < 5000;) {
    const m = M[i];
    if (m.repeatStart && !jumped) { start = i; pass = 1; }
    jumped = false;
    if (afterJump && m.ending) pass = groupMax(i);
    if (m.ending && !m.ending.includes(pass)) {
      let j = i;
      while (j < n && M[j].ending && !M[j].ending.includes(pass) && !M[j].endingStop) j++;
      i = j + 1;
      continue;
    }
    order.push(i);
    const mk = nav.marks[i] || {};
    if (afterJump && mk.fine && afterJump !== 'coda') break;
    if (afterJump && mk.toCoda && afterJump !== 'fine' && nav.codaIdx > i) { i = nav.codaIdx; pass = 1; afterJump = 'done'; jumped = true; continue; }
    if (afterJump && m.repeatEnd) { if (m.endingStop) pass = 1; }
    else if (m.repeatEnd && !done.has(i)) {
      const times = m.repeatTimes || 2;
      if (pass < times) { pass++; i = start; jumped = true; continue; }
      done.add(i); pass = 1;
    } else if (m.endingStop && !m.repeatEnd) {
      pass = 1;
    }
    if (mk.jump && !usedJump.has(i) && afterJump !== 'done') {
      usedJump.add(i);
      afterJump = mk.al || 'plain';
      i = mk.jump === 'ds' && nav.segnoIdx >= 0 ? nav.segnoIdx : 0;
      pass = 1; start = i; jumped = true;
      continue;
    }
    i++;
  }
  return order;
}

// 연주용 타임라인 생성
// 코드 종류 → 구성음 (근음에서 반음 수)
const CHORD_TONES = {
  major: [0, 4, 7], minor: [0, 3, 7], dominant: [0, 4, 7, 10], 'major-seventh': [0, 4, 7, 11], 'minor-seventh': [0, 3, 7, 10],
  diminished: [0, 3, 6], 'diminished-seventh': [0, 3, 6, 9], augmented: [0, 4, 8], 'half-diminished': [0, 3, 6, 10],
  'major-sixth': [0, 4, 7, 9], 'minor-sixth': [0, 3, 7, 9], 'dominant-ninth': [0, 4, 7, 10, 14], 'major-ninth': [0, 4, 7, 11, 14],
  'minor-ninth': [0, 3, 7, 10, 14], 'dominant-11th': [0, 4, 7, 10, 17], 'dominant-13th': [0, 4, 7, 10, 21], 'suspended-fourth': [0, 5, 7],
  'suspended-second': [0, 2, 7], power: [0, 7], 'major-minor': [0, 3, 7, 11],
  'minor-11th': [0, 3, 7, 10, 17], 'minor-13th': [0, 3, 7, 10, 21], 'major-11th': [0, 4, 7, 11, 17], 'major-13th': [0, 4, 7, 11, 21], 'augmented-seventh': [0, 4, 8, 10],
};
const PCS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
export const ACCOMP_INST = { piano: 'acoustic_grand_piano', guitar: 'acoustic_guitar_steel' };

// 코드 기호로 반주 음 만들기 (피아노: 1박 베이스+화음 / 기타: 박마다 스트로크)
function accompNotes(score, segs, style, partIndex) {
  const out = [];
  let cur = null;
  for (const seg of segs) {
    let hs = []; let tc = 0;
    for (const p of score.parts) { const h = p.measures[seg.mi]?.harmonies; if (h?.length) { hs = h.slice().sort((a, b) => a.tick - b.tick); tc = p.transposeChromatic || 0; break; } }
    const beatLen = (TPQ * 4) / (seg.beatType || 4);
    const compound = seg.beatType === 8 && seg.beats % 3 === 0 && seg.beats > 3;
    const step = compound ? beatLen * 3 : beatLen;
    for (let t = 0, k = 0; t < seg.len - 1; t += step, k++) {
      for (const h of hs) if (h.tick <= t + 1) cur = { chord: h.chord, tc };
      // 박 중간에 바뀌는 코드는 그 자리에서도 침
      const hits = [t, ...hs.filter((h) => h.tick > t + 1 && h.tick < t + step).map((h) => h.tick)];
      hits.forEach((ht, hi) => {
        if (hi > 0) cur = { chord: hs.find((h) => h.tick === ht).chord, tc };
        if (!cur) return;
        const c = cur.chord;
        const root = (PCS[c.root] ?? 0) + (c.alter || 0) + cur.tc;
        const bass = c.bass ? (PCS[c.bass.step] ?? 0) + (c.bass.alter || 0) + cur.tc : root;
        const tones = CHORD_TONES[c.kind] || CHORD_TONES.major;
        const len = Math.min(step, seg.len - ht) - (hi + 1 < hits.length ? 0 : 0);
        const start = seg.start + ht;
        const strong = k === 0 && hi === 0;
        if (style === 'guitar') {
          // 스트로크: 낮은 음부터 조금씩 늦게
          const vs = [40 + ((bass - 40) % 12 + 12) % 12, ...tones.map((iv) => 52 + ((root + iv - 52) % 12 + 12) % 12), 60 + ((root + tones[1 % tones.length] - 60) % 12 + 12) % 12];
          vs.sort((a, b) => a - b).forEach((m, i) => out.push({ part: partIndex, midi: m, start: start + i * 10, end: start + len * 0.95, vel: strong ? 0.62 : 0.5, fx: {} }));
        } else {
          const b = 36 + ((bass - 36) % 12 + 12) % 12;
          if (strong || compound || seg.beats <= 2 || k === 2) out.push({ part: partIndex, midi: b, start, end: start + len * 0.95, vel: 0.55, fx: {} });
          tones.slice(0, 4).forEach((iv) => out.push({ part: partIndex, midi: 55 + ((root + iv - 55) % 12 + 12) % 12, start, end: start + len * 0.85, vel: strong ? 0.42 : 0.34, fx: {} }));
        }
      });
    }
  }
  return out;
}

const TIE_TOL = TPQ / 16; // 붙임줄 이음 허용 오차 (tick)

export function buildTimeline(score, { tempoScale = 1, accomp = 'off' } = {}) {
  const order = playOrder(score);
  const lens = score.parts[0].measures.map((_, mi) => measureLength(score, mi));
  const segs = []; // {mi, start(unrolled tick), len, scoreStart, beats, beatType}
  const scoreStarts = [];
  let acc = 0;
  lens.forEach((l, i) => { scoreStarts[i] = acc; acc += l; });
  let t = 0;
  for (const mi of order) {
    const tm = score.parts[0].measures[mi].time || { beats: 4, beatType: 4 };
    segs.push({ mi, start: t, len: lens[mi], scoreStart: scoreStarts[mi], beats: tm.beats, beatType: tm.beatType });
    t += lens[mi];
  }
  const totalTicks = t;

  // 템포 맵
  let tempoEvents = [];
  for (const seg of segs) {
    for (const part of score.parts) {
      const m = part.measures[seg.mi];
      if (m.tempo) tempoEvents.push({ tick: seg.start, bpm: m.tempo });
      for (const d of m.directions) if (d.tempo) tempoEvents.push({ tick: seg.start + d.tick, bpm: d.tempo });
    }
  }
  tempoEvents.sort((a, b) => a.tick - b.tick);
  tempoEvents = tempoEvents.filter((e, i, arr) => !(arr[i + 1] && arr[i + 1].tick === e.tick));
  if (!tempoEvents.length || tempoEvents[0].tick > 0) tempoEvents.unshift({ tick: 0, bpm: tempoEvents[0]?.bpm || 100 });
  const tmap = [];
  let sec = 0; let prev = { tick: 0, bpm: tempoEvents[0].bpm };
  for (const te of tempoEvents) {
    sec += ((te.tick - prev.tick) * 60) / (prev.bpm * tempoScale * TPQ);
    tmap.push({ tick: te.tick, sec, bpm: te.bpm });
    prev = te;
  }
  const entryAtTick = (tick) => { let e = tmap[0]; for (const x of tmap) { if (x.tick <= tick) e = x; else break; } return e; };
  const tickToSec = (tick) => { const e = entryAtTick(tick); return e.sec + ((tick - e.tick) * 60) / (e.bpm * tempoScale * TPQ); };
  const secToTick = (s) => {
    let e = tmap[0];
    for (const x of tmap) { if (x.sec <= s) e = x; else break; }
    return e.tick + ((s - e.sec) * e.bpm * tempoScale * TPQ) / 60;
  };
  const bpmAt = (tick) => entryAtTick(tick).bpm * tempoScale;
  const segAt = (tick) => { let sg = segs[0]; for (const x of segs) { if (x.start <= tick) sg = x; else break; } return sg; };

  // 음표 이벤트
  const notes = []; // {part, midi, start, end, vel, fx}
  score.parts.forEach((part, pi) => {
    const pendingTies = new Map();
    let vel = 0.68;
    for (const seg of segs) {
      const m = part.measures[seg.mi];
      const dyns = [];
      for (const d of m.directions) {
        const mm = d.xml && d.xml.match(/<dynamics[^>]*>\s*<(\w+)/);
        if (mm && DYN[mm[1]] != null) dyns.push({ tick: d.tick, vel: DYN[mm[1]] });
      }
      dyns.sort((a, b) => a.tick - b.tick);
      for (const [vid, list] of Object.entries(m.voices)) {
        let pos = 0;
        let graceQueue = [];
        const linkKey = `${vid}`;
        for (const ev of list) {
          const start = seg.start + pos;
          if (ev.grace) { graceQueue.push(ev); continue; }
          for (const dd of dyns) if (dd.tick <= pos) vel = dd.vel;
          if (!ev.rest) {
            if (graceQueue.length) {
              const gd = Math.min(TPQ / 8, ev.dur / (graceQueue.length + 1));
              graceQueue.forEach((g, gi) => {
                for (const n of g.notes) {
                  const gs = start - gd * (graceQueue.length - gi);
                  notes.push({ part: pi, midi: pitchToMidi(n) + part.transposeChromatic, start: Math.max(0, gs), end: Math.max(0, gs) + gd, vel, fx: {} });
                }
              });
            }
            // 앞 음의 슬라이드·해머링이 이 음으로 이어짐
            const links = part._links?.[linkKey] || [];
            const evNotes = [];
            for (const n of ev.notes) {
              if (part.isDrum || n.drum != null) {
                notes.push({ part: pi, midi: n.drum ?? 38, start, end: start + Math.min(ev.dur, TPQ), vel: n.tech?.ghost ? vel * 0.45 : vel, fx: { drum: true } });
                continue;
              }
              const midi0 = pitchToMidi(n) + part.transposeChromatic;
              const tch = n.tech || {};
              if (n.tieStop && pendingTies.has(midi0)) {
                const pt = pendingTies.get(midi0);
                // 앞 음이 바로 여기서 끝날 때만 붙임 (끊긴 붙임줄이 한참 뒤 같은 음을 삼키지 않게)
                if (Math.abs(pt.end - start) <= TIE_TOL) {
                  pt.end = start + ev.dur;
                  pt.note.end = Math.max(pt.note.end, pt.end);
                  if (!n.tieStart) pendingTies.delete(midi0);
                  continue;
                }
                pendingTies.delete(midi0);
              }
              let midi = midi0;
              if (tch.harm === 'N' && n.fret != null) midi = midi0 - n.fret + (NATURAL_HARM[n.fret] ?? n.fret + 12);
              else if (tch.harm) midi = midi0 + 12;
              const fx = {};
              if (tch.bend) fx.bend = tch.bend;
              if (tch.vib) fx.vib = tch.vib;
              if (tch.pm) fx.pm = true;
              if (tch.dead) fx.dead = true;
              if (tch.ghost) fx.ghost = true;
              if (tch.harm) fx.harm = true;
              if (tch.slideIn) fx.slideIn = tch.slideIn;
              if (tch.slide === 'outUp' || tch.slide === 'outDown') fx.slideOut = tch.slide;
              let end = start + ev.dur;
              if (/staccato/.test(n.notationsXml || '')) end = start + ev.dur * 0.5;
              const accent = /<(strong-)?accent[\s/>]/.test(ev.notes[0]?.notationsXml || '') ? 1.22 : 1;
              if (/<fermata[\s/>]/.test(ev.notes[0]?.notationsXml || '')) end = start + ev.dur * 1.6;
              if (tch.pm) end = start + Math.min(ev.dur, TPQ * 0.6);
              if (tch.dead) end = start + Math.min(ev.dur, TPQ / 8);
              if (tch.ring) end = Math.max(end, seg.start + seg.len + TPQ / 2); // 마디 끝까지 울림
              const note = { part: pi, midi, start, end, vel: Math.min(1, (tch.ghost ? vel * 0.45 : vel) * accent), fx, string: n.string, fret: n.fret };
              notes.push(note);
              evNotes.push({ note, tech: tch, string: n.string });
              if (n.tieStart) pendingTies.set(midi0, { note, end: start + ev.dur });
            }
            // 이어지는 음 연결 (같은 줄 우선, 없으면 가장 가까운 음)
            for (const lk of links) {
              if (!evNotes.length) break;
              const same = evNotes.find((x) => x.string && x.string === lk.string);
              const tgt = same || evNotes.reduce((a, b) => (Math.abs(b.note.midi - lk.note.midi) < Math.abs(a.note.midi - lk.note.midi) ? b : a));
              if (lk.kind === 'slide') lk.note.fx.slideTo = tgt.note.midi;
              if (lk.kind === 'slide' && lk.legato) tgt.note.fx.legato = true;
              if (lk.kind === 'hp') tgt.note.fx.legato = true;
            }
            const next = [];
            for (const x of evNotes) {
              if (x.tech.slide === 'legato' || x.tech.slide === 'shift') next.push({ kind: 'slide', legato: x.tech.slide === 'legato', note: x.note, string: x.string });
              if (x.tech.hpo) next.push({ kind: 'hp', note: x.note, string: x.string });
            }
            part._links = part._links || {};
            part._links[linkKey] = next;
          }
          graceQueue = [];
          pos += ev.dur;
        }
      }
    }
    delete part._links;
  });
  if (accomp && accomp !== 'off') notes.push(...accompNotes(score, segs, accomp, score.parts.length));
  notes.sort((a, b) => a.start - b.start);
  for (const n of notes) { n.t0 = tickToSec(n.start); n.t1 = tickToSec(n.end); }

  // 박자 (메트로놈)
  const beats = [];
  for (const seg of segs) {
    const bt = (TPQ * 4) / (seg.beatType || 4);
    for (let b = 0, k = 0; b < seg.len - 1; b += bt, k++) beats.push({ tick: seg.start + b, strong: k === 0, t: tickToSec(seg.start + b) });
  }

  return { segs, notes, beats, totalTicks, totalSec: tickToSec(totalTicks), tickToSec, secToTick, bpmAt, segAt, tempoEvents, tempoScale };
}

// 악보 마디 번호 범위(A~B) → 펼친 타임라인의 tick 구간
export function loopTicks(timeline, aMeasure, bMeasure) {
  const segA = timeline.segs.find((s) => s.mi === aMeasure);
  if (!segA) return null;
  const segB = timeline.segs.find((s) => s.mi === bMeasure && s.start >= segA.start) || segA;
  return { startTick: segA.start, endTick: segB.start + segB.len };
}

// ───────────────────────── 사운드폰트 ─────────────────────────

export class Player {
  constructor({ baseUrl = 'soundfonts/' } = {}) {
    this.baseUrl = baseUrl;
    this.ctx = null;
    this.raw = {}; // key → {index, data}
    this.buffers = {}; // key → {midi: AudioBuffer}
    this.loading = {};
    this.playing = false;
    this.timer = null;
    this.active = [];
    this.metronome = false;
    this.onTick = null; // (tick) => void
    this.onEnd = null;
    this.onCount = null; // 카운트인 표시 (n, total) / (0) 끝
  }

  ensureCtx() {
    if (!this.ctx) {
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.9;
      const comp = this.ctx.createDynamicsCompressor();
      this.master.connect(comp);
      comp.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  }

  // 파트별 채널: 입력 → 좌우(팬) → 마스터, 울림(리버브)으로 일부 보냄
  channelIn(ch) {
    if (ch == null || !this.parts?.[ch]) return this.master;
    this.chans = this.chans || {};
    let c = this.chans[ch];
    if (!c || c.ctx !== this.ctx) {
      const inp = this.ctx.createGain();
      const pan = this.ctx.createStereoPanner ? this.ctx.createStereoPanner() : null;
      const send = this.ctx.createGain();
      if (pan) { inp.connect(pan); pan.connect(this.master); } else inp.connect(this.master);
      inp.connect(send); send.connect(this.reverbIn());
      c = this.chans[ch] = { ctx: this.ctx, inp, pan, send };
    }
    const p = this.parts[ch];
    if (c.pan) c.pan.pan.value = Math.max(-1, Math.min(1, p.pan || 0));
    c.send.gain.value = Math.max(0, Math.min(1, p.reverb ?? 0.15));
    return c.inp;
  }

  reverbIn() {
    if (!this._rev || this._rev.ctx !== this.ctx) {
      const ctx = this.ctx;
      const len = Math.floor(ctx.sampleRate * 2.2);
      const ir = ctx.createBuffer(2, len, ctx.sampleRate);
      for (let c = 0; c < 2; c++) {
        const d = ir.getChannelData(c);
        for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 2.6;
      }
      const conv = ctx.createConvolver();
      conv.buffer = ir;
      const wet = ctx.createGain();
      wet.gain.value = 0.45;
      conv.connect(wet); wet.connect(this.master);
      this._rev = { ctx, inp: conv };
    }
    return this._rev.inp;
  }

  // 사운드폰트 묶음(.sfp): 'SMSF' + 머리글 길이 + JSON 색인 + mp3 데이터
  async loadRaw(key) {
    if (this.raw[key]) return this.raw[key];
    if (!this.loading[key]) {
      this.loading[key] = fetch(`${this.baseUrl}${key}.sfp`).then((r) => {
        if (!r.ok) throw new Error(`악기 소리를 불러오지 못했습니다: ${key}`);
        return r.arrayBuffer();
      }).then((buf) => {
        const dv = new DataView(buf);
        const hlen = dv.getUint32(4, true);
        const index = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, hlen)));
        this.raw[key] = { index, data: buf, base: 8 + hlen };
        return this.raw[key];
      });
    }
    return this.loading[key];
  }

  // 필요한 음만 디코딩
  async prepare(key, midis) {
    const ctx = this.ensureCtx();
    const raw = await this.loadRaw(key);
    const bufs = (this.buffers[key] = this.buffers[key] || {});
    const avail = Object.keys(raw.index).map(Number);
    const jobs = [];
    for (const midi of new Set(midis)) {
      const src = raw.index[midi] ? midi : avail.reduce((a, b) => (Math.abs(b - midi) < Math.abs(a - midi) ? b : a), avail[0]);
      if (bufs[src] || src == null) continue;
      bufs[src] = 'pending';
      const [off, len] = raw.index[src];
      const slice = raw.data.slice(raw.base + off, raw.base + off + len);
      jobs.push(ctx.decodeAudioData(slice).then((ab) => { bufs[src] = ab; }).catch(() => { delete bufs[src]; }));
    }
    await Promise.all(jobs);
  }

  // 연주 기법에 따라 실제로 쓸 음색
  sampleKey(key, fx) {
    if (fx?.pm && isElectricGuitarKey(key) && this.buffers.electric_guitar_muted) return 'electric_guitar_muted';
    if (fx?.harm && isGuitarKey(key) && this.buffers.guitar_harmonics) return 'guitar_harmonics';
    return key;
  }

  voice(key, midi, when, dur, vel, gain = 1, fx = {}, ch = null) {
    const ctx = this.ctx;
    key = this.sampleKey(key, fx);
    const bufs = this.buffers[key] || {};
    let src = midi; let rate = 1;
    if (!(bufs[src] instanceof AudioBuffer)) {
      const avail = Object.keys(bufs).filter((k) => bufs[k] instanceof AudioBuffer).map(Number);
      if (!avail.length) return;
      src = avail.reduce((a, b) => (Math.abs(b - midi) < Math.abs(a - midi) ? b : a));
      rate = 2 ** ((midi - src) / 12);
    }
    const node = ctx.createBufferSource();
    node.buffer = bufs[src];
    const pr = node.playbackRate;
    const R = (semis) => rate * 2 ** (semis / 12);
    pr.setValueAtTime(rate, when);
    // 슬라이드 인: 아래/위에서 미끄러져 들어옴
    if (fx.slideIn) {
      pr.setValueAtTime(R(fx.slideIn === 'below' ? -3 : 3), when);
      pr.linearRampToValueAtTime(rate, when + Math.min(0.12, dur * 0.3));
    }
    // 벤딩: [위치(0~1), 반음]
    if (fx.bend && fx.bend.length) {
      pr.setValueAtTime(R(fx.bend[0][1]), when);
      for (const [p, s] of fx.bend.slice(1)) pr.linearRampToValueAtTime(R(s), when + Math.max(0.005, p * dur));
    }
    // 슬라이드: 다음 음까지 미끄러짐 / 슬라이드 아웃
    if (fx.slideTo != null) {
      pr.setValueAtTime(rate, when + dur * 0.55);
      pr.linearRampToValueAtTime(R(fx.slideTo - midi), when + dur * 0.97);
    } else if (fx.slideOut) {
      pr.setValueAtTime(rate, when + dur * 0.5);
      pr.linearRampToValueAtTime(R(fx.slideOut === 'outUp' ? 7 : -7), when + dur);
    }
    let out = node;
    // 비브라토: 음높이를 빠르게 흔듦
    if (fx.vib) {
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 5.5;
      const depth = ctx.createGain();
      depth.gain.value = rate * (2 ** ((fx.vib === 2 ? 0.6 : 0.3) / 12) - 1);
      lfo.connect(depth); depth.connect(pr);
      lfo.start(when + Math.min(0.08, dur * 0.2));
      lfo.stop(when + dur + 0.3);
    }
    // 팜뮤트·데드노트: 고음을 깎아 둔탁하게 / 하모닉스: 맑게
    if (fx.pm || fx.dead || fx.harm) {
      const f = ctx.createBiquadFilter();
      if (fx.harm) { f.type = 'highpass'; f.frequency.value = 700; } else { f.type = 'lowpass'; f.frequency.value = fx.dead ? 650 : 1300; }
      out.connect(f); out = f;
    }
    const g = ctx.createGain();
    let peak = Math.max(0.0001, vel * gain);
    if (fx.legato) peak *= 0.6; // 해머링·풀링·레가토 슬라이드: 줄을 다시 치지 않음
    if (fx.pm) peak *= 0.85;
    const attack = fx.legato ? 0.02 : 0.006;
    const release = fx.pm || fx.dead ? 0.05 : (/piano|marimba|guitar|bass/.test(key) ? 0.25 : 0.12);
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(peak, when + attack);
    g.gain.setValueAtTime(peak, when + Math.max(attack + 0.005, dur));
    g.gain.exponentialRampToValueAtTime(0.0001, when + dur + release);
    out.connect(g); g.connect(this.channelIn(ch));
    node.start(when);
    node.stop(when + dur + release + 0.05);
    this.track(node);
  }

  // 실시간 연주 중 예약한 소리: 정지할 때 함께 끊도록 기억 (파일 만들기 중에는 제외)
  track(node) {
    if (this.rendering) return;
    this.active.push(node);
    node.onended = () => { this.active = this.active.filter((x) => x !== node); };
  }

  // 드럼 합성음 (GM 타악기 번호)
  noise() {
    if (!this._noise || this._noise.sampleRate !== this.ctx.sampleRate) {
      const len = this.ctx.sampleRate * 1.5;
      const b = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = b.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      this._noise = b;
    }
    return this._noise;
  }

  drum(midi, when, vel = 0.7, gain = 1, ch = null) {
    const ctx = this.ctx;
    const out = this.channelIn(ch);
    const amp = Math.max(0.0001, vel * gain);
    const env = (node, peak, decay, attack = 0.002) => {
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, when);
      g.gain.exponentialRampToValueAtTime(peak, when + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, when + decay);
      node.connect(g); g.connect(out);
      return g;
    };
    const tone = (type, f0, f1, peak, decay) => {
      const o = ctx.createOscillator(); o.type = type;
      o.frequency.setValueAtTime(f0, when);
      if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, when + decay * 0.6);
      env(o, peak, decay); o.start(when); o.stop(when + decay + 0.05);
      this.track(o);
    };
    const noise = (type, freq, q, peak, decay) => {
      const s = ctx.createBufferSource(); s.buffer = this.noise();
      const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
      s.connect(f); env(f, peak, decay); s.start(when); s.stop(when + decay + 0.05);
      this.track(s);
    };
    const TOMS = { 41: 82, 43: 98, 45: 115, 47: 138, 48: 160, 50: 185 };
    if (midi === 35 || midi === 36) { tone('sine', 150, 42, amp * 1.4, 0.38); noise('lowpass', 900, 0.7, amp * 0.25, 0.03); }
    else if (midi === 38 || midi === 40) { tone('triangle', 210, 160, amp * 0.6, 0.12); noise('highpass', 1300, 0.8, amp * 0.9, 0.2); }
    else if (midi === 37) noise('bandpass', 1800, 4, amp * 0.9, 0.05);
    else if (midi === 39) { noise('bandpass', 1500, 1.5, amp * 0.8, 0.08); noise('bandpass', 1500, 1.5, amp * 0.6, 0.15); }
    else if (TOMS[midi]) tone('sine', TOMS[midi] * 1.5, TOMS[midi], amp * 1.1, 0.42);
    else if (midi === 42 || midi === 44) noise('highpass', 7500, 0.8, amp * 0.45, 0.05);
    else if (midi === 46) noise('highpass', 7000, 0.8, amp * 0.45, 0.38);
    else if ([49, 57, 52, 55].includes(midi)) { noise('highpass', 5000, 0.6, amp * 0.55, 1.3); noise('bandpass', 9000, 1, amp * 0.25, 0.9); }
    else if (midi === 51 || midi === 59) { noise('bandpass', 8000, 2, amp * 0.3, 0.7); tone('sine', 3200, 3200, amp * 0.08, 0.6); }
    else if (midi === 53) { tone('sine', 1100, 1100, amp * 0.3, 0.6); tone('sine', 2350, 2350, amp * 0.18, 0.5); }
    else if (midi === 54) noise('highpass', 6000, 1, amp * 0.5, 0.16);
    else if (midi === 56) { tone('square', 800, 800, amp * 0.25, 0.18); tone('square', 540, 540, amp * 0.18, 0.18); }
    else noise('bandpass', 3000, 1, amp * 0.5, 0.12);
  }

  click(when, strong, loud = 1) {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = strong ? 1600 : 1000;
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime((strong ? 0.5 : 0.3) * loud, when + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, when + 0.05);
    o.connect(g); g.connect(this.master);
    o.start(when); o.stop(when + 0.06);
    this.track(o);
  }

  // 단일 음 미리듣기 (편집 시)
  async preview(key, midi) {
    if (this.rendering) return; // 소리 파일을 만드는 중에는 섞이지 않게
    this.ensureCtx();
    await this.prepare(key, [midi]);
    this.voice(key, midi, this.ctx.currentTime + 0.01, 0.45, 0.7);
  }

  // 악기별로 필요한 음 미리 디코딩 (기법용 음색 포함)
  async prepareFor(timeline, parts) {
    const need = {};
    const add = (k, m) => { (need[k] = need[k] || []).push(m); };
    for (const n of timeline.notes) {
      const k = parts[n.part]?.key;
      if (!k || k === 'drums') continue;
      add(k, n.midi);
      if (n.fx?.slideTo != null) add(k, n.fx.slideTo);
      if (n.fx?.pm && isElectricGuitarKey(k)) add('electric_guitar_muted', n.midi);
      if (n.fx?.harm && isGuitarKey(k)) add('guitar_harmonics', n.midi);
    }
    await Promise.all(Object.entries(need).map(([k, ms]) => this.prepare(k, ms).catch(() => {})));
  }

  // parts: [{key, volume, muted, solo}]
  // opts: { loop: {startTick, endTick} | null, countIn: bool, onWrap: (n) => newTimeline | null }
  async play(timeline, parts, fromTick = 0, opts = {}) {
    this.stop(false);
    const gen = this.gen;
    // 소리 파일을 만드는 중이면 끝난 뒤에 시작
    if (this.renderP) { await this.renderP.catch(() => {}); if (gen !== this.gen) return; }
    const ctx = this.ensureCtx();
    await this.prepareFor(timeline, parts);
    // 기다리는 사이 정지·다른 재생 요청이 있었으면 그만둠
    if (gen !== this.gen) return;
    this.parts = parts;
    this.loop = opts.loop && opts.loop.endTick > opts.loop.startTick ? opts.loop : null;
    this.onWrap = opts.onWrap || null;
    this.loopCount = 0;
    if (this.loop && (fromTick < this.loop.startTick || fromTick >= this.loop.endTick)) fromTick = this.loop.startTick;
    let lead = 0.12;
    // 카운트인: 시작 마디 박자대로 한 마디 예비 박
    if (opts.countIn) {
      const seg = timeline.segAt(fromTick);
      const beatsN = seg?.beats || 4;
      const beatSec = (60 / timeline.bpmAt(fromTick)) * (4 / (seg?.beatType || 4));
      const startAt = ctx.currentTime + 0.12;
      for (let i = 0; i < beatsN; i++) {
        this.click(startAt + i * beatSec, i === 0, 1.2);
        const tm = setTimeout(() => this.onCount?.(i + 1, beatsN), (startAt - ctx.currentTime + i * beatSec) * 1000);
        (this.countTimers = this.countTimers || []).push(tm);
      }
      this.countTimers.push(setTimeout(() => this.onCount?.(0, beatsN), (startAt - ctx.currentTime + beatsN * beatSec) * 1000));
      lead = 0.12 + beatsN * beatSec;
    }
    this.setTimeline(timeline, ctx.currentTime + lead - timeline.tickToSec(fromTick), fromTick);
    this.shown = { timeline, t0: this.t0, from: 0 };
    this.playing = true;
    clearInterval(this.timer);
    this.timer = setInterval(() => this.schedule(), 40);
    this.schedule();
    const raf = () => {
      if (!this.playing || gen !== this.gen) return;
      // 화면 표시는 실제 소리 시점에 맞춰 타임라인 전환
      if (this.pendingShow && ctx.currentTime >= this.pendingShow.from) { this.shown = this.pendingShow; this.pendingShow = null; }
      const sh = this.shown;
      const s = ctx.currentTime - sh.t0;
      if (!this.loop && s >= sh.timeline.totalSec + 0.3) { this.stop(); this.onEnd?.(); return; }
      if (s >= 0) this.onTick?.(sh.timeline.secToTick(Math.max(0, s)), sh.timeline);
      requestAnimationFrame(raf);
    };
    requestAnimationFrame(raf);
  }

  setTimeline(tl, t0, fromTick) {
    this.timeline = tl;
    this.t0 = t0;
    const fromSec = tl.tickToSec(fromTick);
    this.noteIdx = tl.notes.findIndex((n) => n.t0 >= fromSec - 0.001);
    if (this.noteIdx < 0) this.noteIdx = tl.notes.length;
    this.beatIdx = tl.beats.findIndex((b) => b.t >= fromSec - 0.001);
    if (this.beatIdx < 0) this.beatIdx = tl.beats.length;
    // 시작점 앞에서 시작해 걸쳐 있는 음(붙임줄로 넘어온 음 등)은 남은 부분만 울림
    this.carry = [];
    for (let i = 0; i < this.noteIdx; i++) {
      const n = tl.notes[i];
      if (n.t1 > fromSec + 0.05 && !n.fx?.drum) this.carry.push({ n, from: fromSec });
    }
  }

  // 음 하나 예약 (음소거·솔로 확인 포함)
  playNote(n, when, dur, fx) {
    const p = this.parts[n.part];
    if (!p || p.muted || (this.parts.some((q) => q.solo) && !p.solo)) return;
    if (p.key === 'drums') this.drum(n.midi, when, n.vel, p.volume, n.part);
    else this.voice(p.key, n.midi, when, dur, n.vel, p.volume, fx, n.part);
  }

  schedule() {
    if (!this.playing) return;
    const ctx = this.ctx;
    const horizon = ctx.currentTime + (this.horizon || 0.25);
    for (let guard = 0; guard < 4; guard++) {
      const tl = this.timeline;
      const endSec = this.loop ? tl.tickToSec(this.loop.endTick) : Infinity;
      const soloAny = this.parts.some((p) => p.solo);
      const notes = tl.notes;
      for (const { n, from } of this.carry || []) {
        if (this.parts[n.part]?.key === 'drums') continue;
        const dur = Math.min(n.t1, endSec) - from;
        if (dur < 0.03) continue;
        const { bend, slideIn, legato, ...fx } = n.fx || {}; // 이어지는 부분: 처음 치는 효과는 빼고
        this.playNote(n, this.t0 + from, dur, fx);
      }
      this.carry = [];
      while (this.noteIdx < notes.length && this.t0 + notes[this.noteIdx].t0 < horizon && notes[this.noteIdx].t0 < endSec - 0.0005) {
        const n = notes[this.noteIdx++];
        const p = this.parts[n.part];
        if (!p || p.muted || (soloAny && !p.solo)) continue;
        let dur = Math.max(0.03, n.t1 - n.t0);
        if (this.loop) dur = Math.min(dur, Math.max(0.03, endSec - n.t0)); // 구간 끝에서 자름
        if (p.key === 'drums') this.drum(n.midi, this.t0 + n.t0, n.vel, p.volume, n.part);
        else this.voice(p.key, n.midi, this.t0 + n.t0, dur, n.vel, p.volume, n.fx, n.part);
      }
      const beats = tl.beats;
      while (this.beatIdx < beats.length && this.t0 + beats[this.beatIdx].t < horizon && beats[this.beatIdx].t < endSec - 0.0005) {
        const b = beats[this.beatIdx++];
        if (this.metronome) this.click(this.t0 + b.t, b.strong);
      }
      // 구간 반복: 끝에 닿으면 처음으로 (속도 트레이너는 새 타임라인을 줌)
      if (this.loop && this.t0 + endSec < horizon) {
        const wrapAt = this.t0 + endSec;
        this.loopCount++;
        const nt = this.onWrap?.(this.loopCount) || tl;
        if (nt !== tl) this.prepareFor(nt, this.parts);
        this.setTimeline(nt, wrapAt - nt.tickToSec(this.loop.startTick), this.loop.startTick);
        this.pendingShow = { timeline: nt, t0: this.t0, from: wrapAt };
        continue;
      }
      break;
    }
  }

  // 악보 전체를 소리 파일로 (실시간보다 빠르게 계산)
  async renderWav(timeline, parts, opts = {}) {
    // 실시간 연주와 오디오 장치를 같이 쓰면 소리가 깨지므로 먼저 멈춤
    this.stop();
    const p = this._renderWav(timeline, parts, opts);
    this.renderP = p;
    try { return await p; } finally { if (this.renderP === p) this.renderP = null; }
  }

  async _renderWav(timeline, parts, { sampleRate = 44100, onProgress } = {}) {
    if (this.renderP) await this.renderP.catch(() => {}); // 앞의 작업이 끝날 때까지
    this.ensureCtx();
    await this.prepareFor(timeline, parts);
    const dur = timeline.totalSec + 2.5;
    const off = new OfflineAudioContext(2, Math.ceil(dur * sampleRate), sampleRate);
    const saved = { ctx: this.ctx, master: this.master, chans: this.chans, rev: this._rev, noise: this._noise, parts: this.parts, active: this.active };
    try {
      this.ctx = off;
      this.master = off.createGain();
      this.master.gain.value = 0.9;
      const comp = off.createDynamicsCompressor();
      this.master.connect(comp); comp.connect(off.destination);
      this.chans = {}; this._rev = null; this._noise = null; this.parts = parts; this.active = []; this.rendering = true;
      const soloAny = parts.some((p) => p.solo);
      timeline.notes.forEach((n, i) => {
        const p = parts[n.part];
        if (!p || p.muted || (soloAny && !p.solo)) return;
        const when = 0.05 + n.t0;
        if (p.key === 'drums') this.drum(n.midi, when, n.vel, p.volume, n.part);
        else this.voice(p.key, n.midi, when, Math.max(0.03, n.t1 - n.t0), n.vel, p.volume, n.fx, n.part);
        if (onProgress && i % 200 === 0) onProgress(i / timeline.notes.length);
      });
      const buf = await off.startRendering();
      return encodeWav(buf);
    } finally {
      Object.assign(this, { ctx: saved.ctx, master: saved.master, chans: saved.chans, _rev: saved.rev, _noise: saved.noise, parts: saved.parts, active: saved.active, rendering: false });
    }
  }

  currentTick() {
    const sh = this.shown;
    if (!sh || !this.ctx) return 0;
    return sh.timeline.secToTick(Math.max(0, this.ctx.currentTime - sh.t0));
  }

  stop(hard = true) {
    this.gen = (this.gen || 0) + 1; // 준비 중인 play()는 이어 가지 않음
    this.playing = false;
    clearInterval(this.timer);
    this.timer = null;
    this.carry = [];
    for (const tm of this.countTimers || []) clearTimeout(tm);
    this.countTimers = [];
    this.pendingShow = null;
    const now = this.ctx?.currentTime || 0;
    for (const n of this.active) { try { n.stop(now + (hard ? 0.02 : 0.02)); } catch (e) { /* 이미 정지 */ } }
    this.active = [];
  }
}

// WAV (16비트 스테레오)
function encodeWav(buf) {
  const ch = buf.numberOfChannels; const len = buf.length; const sr = buf.sampleRate;
  const data = new DataView(new ArrayBuffer(44 + len * ch * 2));
  const w = (o, s) => { for (let i = 0; i < s.length; i++) data.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); data.setUint32(4, 36 + len * ch * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, ch, true);
  data.setUint32(24, sr, true); data.setUint32(28, sr * ch * 2, true); data.setUint16(32, ch * 2, true); data.setUint16(34, 16, true);
  w(36, 'data'); data.setUint32(40, len * ch * 2, true);
  const chans = Array.from({ length: ch }, (_, c) => buf.getChannelData(c));
  let o = 44;
  for (let i = 0; i < len; i++) for (let c = 0; c < ch; c++) { const v = Math.max(-1, Math.min(1, chans[c][i])); data.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true); o += 2; }
  return new Blob([data], { type: 'audio/wav' });
}

// ───────────────────────── MIDI 파일 ─────────────────────────

export function exportMidi(score, timeline, partKeys) {
  const bytes = [];
  const str = (s) => [...s].map((c) => c.charCodeAt(0));
  const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const u16 = (n) => [(n >>> 8) & 255, n & 255];
  const vlq = (n) => {
    n = Math.max(0, Math.round(n));
    const out = [n & 0x7f];
    while ((n >>= 7)) out.unshift((n & 0x7f) | 0x80);
    return out;
  };
  const tracks = [];
  {
    const ev = [];
    let last = 0;
    const title = unescape(encodeURIComponent(score.title || 'Score'));
    ev.push(0, 0xff, 0x03, ...vlq(title.length), ...str(title));
    for (const te of timeline.tempoEvents) {
      const us = Math.round(60000000 / te.bpm);
      ev.push(...vlq(te.tick - last), 0xff, 0x51, 0x03, (us >> 16) & 255, (us >> 8) & 255, us & 255);
      last = te.tick;
    }
    ev.push(0, 0xff, 0x2f, 0);
    tracks.push(ev);
  }
  // 채널: 드럼은 10번(0부터 9), 나머지는 9를 건너뛰고 차례로 (15개 넘으면 다시 처음부터)
  const PITCHED = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15];
  let nextCh = 0;
  const chOf = score.parts.map((part, pi) => {
    const drum = part.isDrum || timeline.notes.some((n) => n.part === pi && n.fx?.drum);
    return drum ? 9 : PITCHED[nextCh++ % PITCHED.length];
  });
  score.parts.forEach((part, pi) => {
    const ch = chOf[pi];
    const msgs = [];
    for (const n of timeline.notes) {
      if (n.part !== pi) continue;
      const v = Math.max(1, Math.min(127, Math.round(n.vel * 127)));
      msgs.push({ t: n.start, d: [0x90 | ch, n.midi, v], o: 1 });
      msgs.push({ t: n.end, d: [0x80 | ch, n.midi, 0], o: 0 });
    }
    msgs.sort((a, b) => a.t - b.t || a.o - b.o);
    const ev = [];
    const name = unescape(encodeURIComponent(part.name || `Part ${pi + 1}`));
    ev.push(0, 0xff, 0x03, ...vlq(name.length), ...str(name));
    ev.push(0, 0xc0 | ch, ch === 9 ? 0 : (partKeys?.[pi] ?? part.program ?? 0) & 127);
    let last = 0;
    for (const m of msgs) { ev.push(...vlq(m.t - last), ...m.d); last = m.t; }
    ev.push(0, 0xff, 0x2f, 0);
    tracks.push(ev);
  });
  bytes.push(...str('MThd'), ...u32(6), ...u16(1), ...u16(tracks.length), ...u16(TPQ));
  for (const t of tracks) bytes.push(...str('MTrk'), ...u32(t.length), ...t);
  return new Uint8Array(bytes);
}
