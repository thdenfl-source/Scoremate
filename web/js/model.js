// 스코어메이트 — 악보 데이터 모델
// MusicXML <-> 내부 모델 변환, 편집 연산, 전조(조옮김)
//
// 모든 길이는 tick 단위 (4분음표 = TPQ tick)
import { chordFromXML, chordToXML, transposeChord, parseChord } from './chords.js';

export const TPQ = 480;
export const STEPS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
export const STEP_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

export const TYPE_TICKS = {
  breve: TPQ * 8, whole: TPQ * 4, half: TPQ * 2, quarter: TPQ,
  eighth: TPQ / 2, '16th': TPQ / 4, '32nd': TPQ / 8, '64th': TPQ / 16,
};

// [ticks, type, dots] — 큰 값부터. 쉼표/음표 길이 분해에 사용
const STD_DURS = [];
for (const t of ['whole', 'half', 'quarter', 'eighth', '16th', '32nd', '64th']) {
  const b = TYPE_TICKS[t];
  STD_DURS.push([b * 1.75, t, 2], [b * 1.5, t, 1], [b, t, 0]);
}
STD_DURS.sort((a, b) => b[0] - a[0]);

const mod = (a, n) => ((a % n) + n) % n;
let _uid = 1;
export const uid = () => _uid++;

export function durTicks(type, dots = 0) {
  const b = TYPE_TICKS[type] || TPQ;
  let t = b, add = b;
  for (let i = 0; i < dots; i++) { add /= 2; t += add; }
  return t;
}

export function pitchToMidi(p) {
  return (p.octave + 1) * 12 + STEP_PC[p.step] + (p.alter || 0);
}

export function pitchName(p) {
  const acc = { '-2': '𝄫', '-1': '♭', 0: '', 1: '♯', 2: '𝄪' }[p.alter || 0] ?? '';
  return `${p.step}${acc}${p.octave}`;
}

// 조표에 따라 변화된 음 (예: G장조 → F는 +1)
export function keyAlter(step, fifths) {
  const sharps = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
  const flats = ['B', 'E', 'A', 'D', 'G', 'C', 'F'];
  if (fifths > 0 && sharps.slice(0, fifths).includes(step)) return 1;
  if (fifths < 0 && flats.slice(0, -fifths).includes(step)) return -1;
  return 0;
}

// MIDI 번호 → 조성에 맞는 철자
export function spellMidi(midi, fifths, preferUp = true) {
  const pc = mod(midi, 12);
  // 1) 조성 음계 안의 음이면 그 철자
  for (const s of STEPS) {
    const a = keyAlter(s, fifths);
    if (mod(STEP_PC[s] + a, 12) === pc) {
      const octave = Math.floor((midi - STEP_PC[s] - a) / 12) - 1;
      return { step: s, alter: a, octave };
    }
  }
  // 2) 아니면 샵/플랫 계열 선택
  const useSharp = fifths > 0 || (fifths === 0 && preferUp);
  const tableS = ['C', 'C', 'D', 'D', 'E', 'F', 'F', 'G', 'G', 'A', 'A', 'B'];
  const tableF = ['C', 'D', 'D', 'E', 'E', 'F', 'G', 'G', 'A', 'A', 'B', 'B'];
  const step = (useSharp ? tableS : tableF)[pc];
  const alter = mod(pc - STEP_PC[step] + 6, 12) - 6;
  const octave = Math.floor((midi - STEP_PC[step] - alter) / 12) - 1;
  return { step, alter, octave };
}

// 드럼(GM 타악기 번호) → 드럼 악보 위치·머리 모양
export const DRUM_MAP = {
  35: ['F', 4, 'normal', '베이스 드럼 2'], 36: ['F', 4, 'normal', '베이스 드럼'],
  37: ['C', 5, 'x', '사이드 스틱'], 38: ['C', 5, 'normal', '스네어'], 39: ['C', 5, 'x', '핸드 클랩'], 40: ['C', 5, 'normal', '스네어 2'],
  41: ['G', 4, 'normal', '로우 플로어 탐'], 43: ['A', 4, 'normal', '플로어 탐'], 45: ['B', 4, 'normal', '로우 탐'],
  47: ['D', 5, 'normal', '미드 탐'], 48: ['E', 5, 'normal', '하이 탐'], 50: ['E', 5, 'normal', '하이 탐 2'],
  42: ['G', 5, 'x', '하이햇 (닫힘)'], 44: ['D', 4, 'x', '하이햇 (페달)'], 46: ['G', 5, 'circle-x', '하이햇 (열림)'],
  49: ['A', 5, 'x', '크래시'], 57: ['A', 5, 'x', '크래시 2'], 52: ['B', 5, 'x', '차이나'], 55: ['B', 5, 'x', '스플래시'],
  51: ['F', 5, 'x', '라이드'], 59: ['F', 5, 'x', '라이드 2'], 53: ['F', 5, 'diamond', '라이드 벨'],
  54: ['B', 5, 'x', '탬버린'], 56: ['E', 5, 'triangle', '카우벨'],
};
export function drumNote(midi) {
  const d = DRUM_MAP[midi] || ['C', 5, 'x', `타악기 ${midi}`];
  return { step: d[0], alter: 0, octave: d[1], head: d[2], drum: midi, tieStart: false, tieStop: false, notationsXml: '' };
}
function drumFromDisplay(step, octave, head) {
  for (const [m, d] of Object.entries(DRUM_MAP)) if (d[0] === step && d[1] === octave && (d[2] === head || (!head && d[2] === 'normal'))) return Number(m);
  for (const [m, d] of Object.entries(DRUM_MAP)) if (d[0] === step && d[1] === octave) return Number(m);
  return 38;
}

export const KEY_NAMES_MAJOR = {
  '-7': 'C♭', '-6': 'G♭', '-5': 'D♭', '-4': 'A♭', '-3': 'E♭', '-2': 'B♭', '-1': 'F', 0: 'C',
  1: 'G', 2: 'D', 3: 'A', 4: 'E', 5: 'B', 6: 'F♯', 7: 'C♯',
};
export const KEY_NAMES_MINOR = {
  '-7': 'A♭', '-6': 'E♭', '-5': 'B♭', '-4': 'F', '-3': 'C', '-2': 'G', '-1': 'D', 0: 'A',
  1: 'E', 2: 'B', 3: 'F♯', 4: 'C♯', 5: 'G♯', 6: 'D♯', 7: 'A♯',
};
export function keyName(fifths, mode = 'major') {
  return mode === 'minor' ? `${KEY_NAMES_MINOR[fifths]} 단조` : `${KEY_NAMES_MAJOR[fifths]} 장조`;
}

// ───────────────────────── MusicXML 읽기 ─────────────────────────

const ser = new XMLSerializer();
const child = (el, name) => el && Array.from(el.children).find((c) => c.tagName === name);
const children = (el, name) => (el ? Array.from(el.children).filter((c) => c.tagName === name) : []);
const text = (el, name, def = null) => {
  const c = child(el, name);
  return c ? c.textContent.trim() : def;
};
const num = (el, name, def = null) => {
  const t = text(el, name);
  return t === null || t === '' ? def : Number(t);
};

export function parseMusicXML(xmlText) {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('MusicXML 형식이 올바르지 않습니다.');
  let root = doc.documentElement;
  if (root.tagName === 'score-timewise') throw new Error('score-timewise 형식은 지원하지 않습니다. (score-partwise로 저장해 주세요)');
  if (root.tagName !== 'score-partwise') throw new Error('MusicXML 악보 파일이 아닙니다.');

  const score = {
    title: text(child(root, 'work'), 'work-title') || text(root, 'movement-title') || '',
    composer: '',
    parts: [],
  };
  const ident = child(root, 'identification');
  for (const c of children(ident, 'creator')) {
    const ty = c.getAttribute('type') || 'composer';
    if (ty === 'composer') score.composer = c.textContent.trim();
    if (ty === 'lyricist') score.lyricist = c.textContent.trim();
    if (ty === 'arranger') score.arranger = c.textContent.trim();
  }
  const fromSM = /ScoreMate/.test(text(child(ident, 'encoding'), 'software') || '');
  if (fromSM && score.arranger && score.composer.endsWith(` · 편곡 ${score.arranger}`)) score.composer = score.composer.slice(0, -(` · 편곡 ${score.arranger}`).length);
  const mvt = text(root, 'movement-title');
  if (mvt && text(child(root, 'work'), 'work-title') && mvt !== score.title) score.subtitle = mvt;
  for (const nd of Array.from(root.childNodes)) {
    if (nd.nodeType === 7 && nd.target === 'scoremate-layout') { try { score.layout = JSON.parse(nd.data); } catch (e) { /* 무시 */ } }
  }
  if (!score.title) {
    // OMR 결과는 credit에만 제목이 있는 경우가 많음
    const credits = Array.from(root.querySelectorAll('credit > credit-words'));
    let best = null;
    for (const cw of credits) {
      const fs = parseFloat(cw.getAttribute('font-size') || '0');
      if (!best || fs > best.fs) best = { fs, t: cw.textContent.trim() };
    }
    if (best && best.t.length < 80) score.title = best.t;
  }

  // part-list
  const partInfo = {};
  for (const sp of root.querySelectorAll('part-list > score-part')) {
    const id = sp.getAttribute('id');
    const prog = num(sp.querySelector('midi-instrument'), 'midi-program', 1);
    partInfo[id] = {
      name: text(sp, 'part-name', '') || '',
      program: Math.max(0, (prog || 1) - 1),
      concert: Number(Array.from(sp.childNodes).find((nd) => nd.nodeType === 7 && nd.target === 'scoremate-concert')?.data || 0),
    };
  }

  for (const partEl of children(root, 'part')) {
    const id = partEl.getAttribute('id');
    const info = partInfo[id] || { name: '', program: 0 };
    const part = {
      id, name: info.name, program: info.program, staves: 1, transposeChromatic: 0,
      volume: 0.8, muted: false, measures: [],
    };
    if (info.concert) part.concertShift = info.concert;
    let divisions = 1;
    let curTime = { beats: 4, beatType: 4 };
    let endingOpen = null;

    for (const mEl of children(partEl, 'measure')) {
      const m = {
        number: mEl.getAttribute('number') || String(part.measures.length + 1),
        implicit: mEl.getAttribute('implicit') === 'yes',
        attrs: null, tempo: null, directions: [], harmonies: [], voices: {},
        repeatStart: false, repeatEnd: false, repeatTimes: 2, ending: null, endingStart: null, endingStop: false,
        barStyle: null,
      };
      let pos = 0; let maxPos = 0;
      let lastEvent = null;
      const voicePos = {}; // voice → 현재 끝 위치
      // 보표+성부 → 실제 성부 키. 다른 보표가 같은 성부 번호를 겹쳐 쓰면(<backup> 뒤 voice 1 재사용) 새 번호를 줌
      const vKey = {}; const vOwner = {};
      const voiceKey = (voice, staff, start) => {
        const sk = `${staff}:${voice}`;
        if (vKey[sk]) return vKey[sk];
        let key = voice;
        const taken = (k) => m.voices[k] && vOwner[k] !== sk && start < (voicePos[k] || 0);
        if (taken(key)) {
          let n = Number(voice) > 0 ? (staff - 1) * 4 + Number(voice) : 1;
          if (String(n) === voice) n += 4;
          while (m.voices[String(n)] || vOwner[String(n)]) n++;
          key = String(n);
        }
        vKey[sk] = key;
        if (!vOwner[key]) vOwner[key] = sk;
        return key;
      };
      const pushEvent = (voice, ev, start) => {
        const list = (m.voices[voice] = m.voices[voice] || []);
        const vp = voicePos[voice] || 0;
        if (start > vp) {
          // 빈 공간은 숨김 쉼표로 채움
          list.push(makeRest(start - vp, ev.staff, true));
        }
        list.push(ev);
        voicePos[voice] = Math.max(vp, start) + ev.dur;
      };

      for (const el of Array.from(mEl.children)) {
        switch (el.tagName) {
          case 'attributes': {
            const d = num(el, 'divisions');
            if (d) divisions = d;
            const staves = num(el, 'staves');
            if (staves) part.staves = Math.max(part.staves, staves);
            const a = m.attrs || (m.attrs = {});
            const k = child(el, 'key');
            if (k && child(k, 'fifths')) a.key = { fifths: num(k, 'fifths', 0), mode: text(k, 'mode', 'major') || 'major' };
            const t = child(el, 'time');
            if (t && child(t, 'beats')) {
              const beatsStr = text(t, 'beats');
              const beats = beatsStr.split('+').reduce((s, x) => s + Number(x), 0);
              a.time = { beats, beatType: num(t, 'beat-type', 4), symbol: t.getAttribute('symbol') || null };
              curTime = a.time;
            }
            for (const c of children(el, 'clef')) {
              a.clefs = a.clefs || [];
              a.clefs.push({
                staff: Number(c.getAttribute('number') || 1),
                sign: text(c, 'sign', 'G'), line: num(c, 'line', null),
                octaveChange: num(c, 'clef-octave-change', 0),
              });
            }
            const tr = child(el, 'transpose');
            if (tr) part.transposeChromatic = num(tr, 'chromatic', 0) + 12 * num(tr, 'octave-change', 0);
            // 타브 보표 정보 (줄 수, 조율, 카포)
            if (a.clefs?.some((c) => c.sign === 'TAB')) part.isTabPart = true;
            if (a.clefs?.some((c) => c.sign === 'percussion')) part.isDrum = true;
            const sd = child(el, 'staff-details');
            if (sd) {
              const tunings = children(sd, 'staff-tuning').map((t) => ({
                line: Number(t.getAttribute('line') || 0),
                midi: pitchToMidi({ step: text(t, 'tuning-step', 'E'), alter: num(t, 'tuning-alter', 0), octave: num(t, 'tuning-octave', 2) }),
              })).sort((x, y) => x.line - y.line);
              if (tunings.length >= 4) part.tabTuning = tunings.map((t) => t.midi);
              const capo = num(sd, 'capo', 0);
              if (capo) part.tabCapo = capo;
            }
            break;
          }
          case 'note': {
            const isChord = !!child(el, 'chord');
            const grace = !!child(el, 'grace');
            const durDiv = num(el, 'duration', 0);
            const dur = grace ? 0 : Math.round((durDiv * TPQ) / divisions);
            const voice = text(el, 'voice', '1');
            const staff = num(el, 'staff', 1);
            const restEl = child(el, 'rest');
            const pitchEl = child(el, 'pitch') || child(el, 'unpitched');
            const ties = children(el, 'tie').map((t) => t.getAttribute('type'));
            const notationsEl = child(el, 'notations');
            let notationsXml = '';
            let tiedStart = false; let tiedStop = false;
            let tabString = null; let tabFret = null;
            const tech = {};
            const nh = text(el, 'notehead');
            if (nh === 'x') tech.dead = true;
            // 스코어메이트가 저장한 기법 정보 (손실 없는 사본)
            let drumNo = null;
            let imgPos = null;
            for (const nd of Array.from(el.childNodes)) {
              if (nd.nodeType === 7 && nd.target === 'scoremate-tech') { try { Object.assign(tech, JSON.parse(nd.data)); } catch (e) { /* 무시 */ } }
              if (nd.nodeType === 7 && nd.target === 'scoremate-drum') drumNo = Number(nd.data);
              if (nd.nodeType === 7 && nd.target === 'scoremate-low') tech.__low = true;
              // 촬영한 원본 사진 속 위치 (x, y: 0~1, 쪽 번호) — 사진으로 연주할 때 씀
              if (nd.nodeType === 7 && nd.target === 'scoremate-img') {
                const v = nd.data.trim().split(/\s+/).map(Number);
                if (v.length >= 2 && v.every((x) => Number.isFinite(x))) imgPos = [v[0], v[1], v[2] || 0];
              }
            }
            const isUnpitched = !!child(el, 'unpitched');
            if (notationsEl) {
              for (const c of Array.from(notationsEl.children)) {
                if (c.tagName === 'tied') {
                  if (c.getAttribute('type') === 'start') tiedStart = true;
                  if (c.getAttribute('type') === 'stop') tiedStop = true;
                  continue;
                }
                if (c.tagName === 'technical') {
                  // 타브 줄/프렛·연주 기법은 따로 보관하고, 나머지만 남김
                  const tc = c.cloneNode(true);
                  const sEl = child(tc, 'string'); const fEl = child(tc, 'fret');
                  if (sEl && fEl) { tabString = Number(sEl.textContent); tabFret = Number(fEl.textContent); sEl.remove(); fEl.remove(); }
                  for (const k of Array.from(tc.children)) {
                    if (k.tagName === 'bend') {
                      const alt = num(k, 'bend-alter', 2);
                      if (!tech.bend) tech.bend = child(k, 'release') ? [[0, 0], [0.3, alt], [0.7, alt], [1, 0]] : [[0, 0], [0.35, alt], [1, alt]];
                      k.remove();
                    } else if (k.tagName === 'hammer-on' || k.tagName === 'pull-off') {
                      if (k.getAttribute('type') === 'start') tech.hpo = true;
                      if (k.getAttribute('type') === 'stop') tech.hpd = true;
                      k.remove();
                    } else if (k.tagName === 'harmonic') {
                      tech.harm = child(k, 'artificial') ? 'A' : 'N';
                      k.remove();
                    }
                  }
                  if (tc.children.length) notationsXml += ser.serializeToString(tc);
                  continue;
                }
                if (c.tagName === 'slide' || c.tagName === 'glissando') {
                  if (c.getAttribute('type') === 'start') tech.slide = tech.slide || 'legato';
                  continue;
                }
                if (c.tagName === 'ornaments' && child(c, 'wavy-line') && c.children.length === 1) { tech.vib = 1; continue; }
                notationsXml += ser.serializeToString(c);
              }
            }
            const note = pitchEl && !restEl ? {
              step: text(pitchEl, 'step') || text(pitchEl, 'display-step') || 'C',
              alter: Math.round(num(pitchEl, 'alter', 0)),
              octave: num(pitchEl, 'octave', null) ?? num(pitchEl, 'display-octave', 4),
              tieStart: ties.includes('start') || tiedStart,
              tieStop: ties.includes('stop') || tiedStop,
              notationsXml,
            } : null;
            if (note && tabString != null && !Number.isNaN(tabString)) { note.string = tabString; note.fret = tabFret; }
            if (tech.__low) { delete tech.__low; if (note) note.low = true; }
            if (note && Object.keys(tech).length) note.tech = tech;
            if (note && (isUnpitched || part.isDrum)) {
              // 드럼 음: 소리(GM 번호)와 머리 모양
              delete note.tech?.dead;
              note.head = nh || 'normal';
              note.drum = drumNo || drumFromDisplay(note.step, note.octave, nh);
              part.isDrum = true;
            }

            if (isChord && lastEvent && note && !lastEvent.rest) {
              lastEvent.notes.push(note);
              break;
            }
            const tm = child(el, 'time-modification');
            let type = text(el, 'type');
            const dots = children(el, 'dot').length;
            const ev = {
              id: uid(),
              rest: !note,
              hidden: el.getAttribute('print-object') === 'no',
              grace, dur, staff,
              type: type || null, dots,
              timeMod: tm ? { actual: num(tm, 'actual-notes', 3), normal: num(tm, 'normal-notes', 2) } : null,
              notes: note ? [note] : [],
              restNotationsXml: !note ? notationsXml : '',
              lyricsXml: children(el, 'lyric').map((l) => ser.serializeToString(l)).join(''),
              measureRest: restEl ? restEl.getAttribute('measure') === 'yes' : false,
            };
            if (imgPos) ev.img = imgPos;
            if (!ev.type) {
              const fit = STD_DURS.find((d) => d[0] <= dur);
              ev.type = fit ? fit[1] : 'quarter';
              ev.dots = fit ? fit[2] : 0;
              if (ev.measureRest) { ev.type = 'whole'; ev.dots = 0; }
            }
            pushEvent(voiceKey(voice, staff, pos), ev, pos);
            lastEvent = ev;
            pos += dur;
            maxPos = Math.max(maxPos, pos);
            break;
          }
          case 'backup':
            pos -= Math.round((num(el, 'duration', 0) * TPQ) / divisions);
            if (pos < 0) pos = 0;
            lastEvent = null;
            break;
          case 'forward':
            pos += Math.round((num(el, 'duration', 0) * TPQ) / divisions);
            maxPos = Math.max(maxPos, pos);
            lastEvent = null;
            break;
          case 'harmony': {
            const ch = chordFromXML(el);
            const off = Math.round((num(el, 'offset', 0) * TPQ) / divisions);
            if (ch) m.harmonies.push({ tick: Math.max(0, pos + off), staff: num(el, 'staff', 1), chord: ch });
            break;
          }
          case 'direction': {
            if ((el.getAttribute('id') || '').startsWith('sm-tech')) break;
            const snd = el.querySelector('sound[tempo]');
            if (snd) {
              const bpm = parseFloat(snd.getAttribute('tempo'));
              if (bpm > 0) { if (pos === 0 && m.tempo == null) { m.tempo = bpm; m.tempoSrc = 'dir'; } else m.directions.push({ tick: pos, tempo: bpm, xml: '' }); }
            }
            const clone = el.cloneNode(true);
            // 템포 표시는 그대로 두되 offset/voice 같은 위치 정보 제거
            for (const c of Array.from(clone.children)) if (c.tagName === 'offset' || c.tagName === 'voice') c.remove();
            m.directions.push({ tick: pos, xml: ser.serializeToString(clone), staff: num(el, 'staff', 1) });
            break;
          }
          case 'print':
            // 원본의 쪽·줄 바뀜 (원본 대조에서 위치 찾기용)
            if (el.getAttribute('new-page') === 'yes') { m.newPage = true; if (fromSM) m.breakPage = true; }
            if (el.getAttribute('new-system') === 'yes') { m.newSystem = true; if (fromSM) m.breakSystem = true; }
            break;
          case 'sound': {
            const bpm = parseFloat(el.getAttribute('tempo'));
            if (bpm > 0 && m.tempo == null) m.tempo = bpm;
            break;
          }
          case 'barline': {
            const rep = child(el, 'repeat');
            if (rep) {
              if (rep.getAttribute('direction') === 'forward') m.repeatStart = true;
              if (rep.getAttribute('direction') === 'backward') {
                m.repeatEnd = true;
                m.repeatTimes = Number(rep.getAttribute('times') || 2);
              }
            }
            const st = text(el, 'bar-style');
            if (st && (el.getAttribute('location') || 'right') === 'right') m.barStyle = st;
            const end = child(el, 'ending');
            if (end) {
              const nums = (end.getAttribute('number') || '1').split(/[,\s]+/).map(Number).filter((x) => x > 0);
              const type = end.getAttribute('type');
              if (type === 'start') { endingOpen = nums; m.endingStart = nums; }
              if (type === 'stop' || type === 'discontinue') { m.ending = m.ending || endingOpen || nums; m.endingStop = true; m.endingType = type; endingOpen = null; }
            }
            break;
          }
          default: break;
        }
      }
      if (endingOpen) m.ending = endingOpen;
      if (m.endingStart && !m.ending) m.ending = m.endingStart;
      m.time = curTime;
      part.measures.push(m);
    }
    score.parts.push(part);
  }
  mergeTabParts(score);
  normalizeScore(score);
  return score;
}

// 타브 전용 파트 처리: 바로 위 오선 파트와 같은 내용이면 합치고(타브 함께 보기),
// 타브만 있는 악보는 오선 파트로 바꿈
const TAB_CLEFS = {
  guitar: { sign: 'G', line: 2, octaveChange: -1 },
  bass: { sign: 'F', line: 4, octaveChange: -1 },
  ukulele: { sign: 'G', line: 2 },
};
function guessTabInstrument(tuning) {
  const lo = Math.min(...tuning);
  if (tuning.length <= 5 && lo < 36) return 'bass';
  if (tuning.length === 4 && lo >= 48) return 'ukulele';
  return 'guitar';
}
function firstPitches(part, n = 8) {
  const out = [];
  for (const m of part.measures) {
    for (const list of Object.values(m.voices)) for (const ev of list) if (!ev.rest) out.push(pitchToMidi(ev.notes[0]));
    if (out.length >= n) break;
  }
  return out.slice(0, n).sort((a, b) => a - b).join();
}
function mergeTabParts(score) {
  const out = [];
  for (const part of score.parts) {
    const tuning = part.tabTuning || [40, 45, 50, 55, 59, 64];
    if (!part.isTabPart) {
      if (part.tabTuning) part.tab = { instrument: guessTabInstrument(tuning), tuningKey: 'custom', tuning, capo: part.tabCapo || 0, show: false };
      delete part.tabTuning; delete part.tabCapo;
      out.push(part);
      continue;
    }
    const inst = guessTabInstrument(tuning);
    const prev = out[out.length - 1];
    if (prev && !prev.isTabPart && prev.staves === 1 && prev.measures.length === part.measures.length && firstPitches(prev) === firstPitches(part)) {
      // 오선 파트에 줄/프렛 정보 옮기기
      prev.tab = { instrument: inst, tuningKey: 'custom', tuning, capo: part.tabCapo || 0, show: true };
      prev.measures.forEach((m, mi) => {
        const tm = part.measures[mi];
        const byPos = new Map();
        for (const list of Object.values(tm.voices)) {
          let pos = 0;
          for (const ev of list) { for (const n of ev.notes) if (n.string) byPos.set(`${pos}|${pitchToMidi(n)}`, n); pos += ev.dur; }
        }
        for (const list of Object.values(m.voices)) {
          let pos = 0;
          for (const ev of list) { for (const n of ev.notes) { const t = byPos.get(`${pos}|${pitchToMidi(n)}`); if (t) { n.string = t.string; n.fret = t.fret; } } pos += ev.dur; }
        }
      });
      continue;
    }
    // 타브만 있는 파트 → 오선 파트로
    part.isTabPart = false;
    part.tab = { instrument: inst, tuningKey: 'custom', tuning, capo: part.tabCapo || 0, show: true };
    const first = part.measures[0];
    if (first?.attrs) first.attrs.clefs = [{ staff: 1, ...TAB_CLEFS[inst] }];
    if (!part.name || /^tab/i.test(part.name)) part.name = { guitar: '기타', bass: '베이스', ukulele: '우쿨렐레' }[inst];
    delete part.tabTuning; delete part.tabCapo;
    out.push(part);
  }
  score.parts = out;
}

// 누락된 속성 보완 (첫 마디 조표/박자/음자리표, 빈 마디 쉼표)
export function normalizeScore(score) {
  const nMeasures = Math.max(...score.parts.map((p) => p.measures.length));
  for (const part of score.parts) {
    while (part.measures.length < nMeasures) part.measures.push(emptyMeasure());
    const first = part.measures[0];
    first.attrs = first.attrs || {};
    if (!first.attrs.key) first.attrs.key = { fifths: 0, mode: 'major' };
    if (!first.attrs.time) first.attrs.time = { beats: 4, beatType: 4 };
    if (!first.attrs.clefs) {
      first.attrs.clefs = [];
      for (let s = 1; s <= part.staves; s++) first.attrs.clefs.push({ staff: s, sign: s === 1 ? 'G' : 'F', line: s === 1 ? 2 : 4 });
    }
    for (const m of part.measures) {
      if (!m.directions) m.directions = [];
      for (let s = 1; s <= part.staves; s++) {
        const has = Object.values(m.voices).some((list) => list.some((e) => e.staff === s));
        if (!has) {
          const v = String((s - 1) * 4 + 1);
          const cap = measureCapacity(score, score.parts.indexOf(part), part.measures.indexOf(m));
          m.voices[v] = [...(m.voices[v] || []), ...makeRests(cap, s)];
        }
      }
    }
  }
  refreshTimes(score);
}

function emptyMeasure() {
  return { number: '', attrs: null, tempo: null, directions: [], harmonies: [], voices: {}, repeatStart: false, repeatEnd: false, repeatTimes: 2, ending: null };
}

// 박자표 상속 정보 갱신
export function refreshTimes(score) {
  for (const part of score.parts) {
    let t = { beats: 4, beatType: 4 };
    let k = { fifths: 0, mode: 'major' };
    part.measures.forEach((m, i) => {
      if (m.attrs?.time) t = m.attrs.time;
      if (m.attrs?.key) k = m.attrs.key;
      m.time = t;
      m.key = k;
      m.number = m.implicit && i === 0 ? '0' : String(i + (part.measures[0]?.implicit ? 0 : 1));
    });
  }
}

export function timeTicks(time) {
  return Math.round((time.beats * 4 * TPQ) / time.beatType);
}

export function voiceLength(list) {
  return list.reduce((s, e) => s + e.dur, 0);
}

// 마디의 실제 길이 (못갖춘마디 고려)
export function measureLength(score, mi) {
  let len = 0;
  let sig = TPQ * 4;
  for (const p of score.parts) {
    const m = p.measures[mi];
    if (!m) continue;
    sig = timeTicks(m.time || { beats: 4, beatType: 4 });
    for (const list of Object.values(m.voices)) len = Math.max(len, voiceLength(list));
  }
  const m0 = score.parts[0]?.measures[mi];
  if (m0?.implicit && len > 0) return len;
  return Math.max(len, sig) || sig;
}

export function measureCapacity(score, pi, mi) {
  const m = score.parts[pi].measures[mi];
  const sig = timeTicks(m.time || m.attrs?.time || { beats: 4, beatType: 4 });
  if (m.implicit) {
    let len = 0;
    for (const list of Object.values(m.voices)) len = Math.max(len, voiceLength(list));
    return len || sig;
  }
  return sig;
}

export function makeRest(ticks, staff = 1, hidden = false) {
  const fit = STD_DURS.find((d) => d[0] <= ticks) || [ticks, 'quarter', 0];
  return { id: uid(), rest: true, hidden, grace: false, dur: ticks, staff, type: fit[1], dots: fit[2], timeMod: null, notes: [], lyricsXml: '', restNotationsXml: '' };
}

// ticks를 표준 길이 쉼표들로 분해
export function makeRests(ticks, staff = 1, hidden = false) {
  const out = [];
  let left = ticks;
  let guard = 0;
  while (left > 0 && guard++ < 64) {
    if (left % 30 !== 0) {
      const TRIP = [[320, 'quarter'], [160, 'eighth'], [80, '16th'], [40, '32nd']];
      const u = TRIP.find(([t]) => t <= left && (left - t) % 30 === 0) || TRIP.find(([t]) => t <= left);
      if (u) {
        const r = makeRest(u[0], staff, hidden);
        r.type = u[1]; r.dots = 0; r.timeMod = { actual: 3, normal: 2 };
        out.push(r);
        left -= u[0];
        continue;
      }
    }
    const fit = STD_DURS.find((d) => d[0] <= left);
    if (!fit) { // 표준 길이로 표현 불가한 자투리 (셋잇단 등)
      if (out.length) out[out.length - 1].dur += left; else out.push(makeRest(left, staff, hidden));
      break;
    }
    const r = makeRest(fit[0], staff, hidden);
    out.push(r);
    left -= fit[0];
  }
  return out;
}

// 페이지별로 인식한 악보들을 하나로 이어 붙이기 (파트 수가 같을 때)
export function mergeScores(scores) {
  const list = scores.filter(Boolean);
  if (!list.length) return null;
  const base = list[0];
  for (const s of list.slice(1)) {
    if (s.parts.length !== base.parts.length) return null;
  }
  for (const s of list.slice(1)) {
    s.parts.forEach((p, i) => {
      const bp = base.parts[i];
      bp.staves = Math.max(bp.staves, p.staves);
      const ms = p.measures.map((m, k) => (k === 0 ? { ...m, implicit: false } : m));
      // 앞 페이지와 같은 조표/박자/음자리표는 반복 표시하지 않음
      const last = bp.measures[bp.measures.length - 1];
      if (ms[0]?.attrs && last) {
        const a = { ...ms[0].attrs };
        if (a.key && last.key && a.key.fifths === last.key.fifths) delete a.key;
        if (a.time && last.time && a.time.beats === last.time.beats && a.time.beatType === last.time.beatType) delete a.time;
        delete a.clefs;
        ms[0] = { ...ms[0], attrs: Object.keys(a).length ? a : null };
      }
      if (last && last.barStyle === 'light-heavy') last.barStyle = null;
      bp.measures.push(...ms);
    });
  }
  normalizeScore(base);
  return base;
}

// ───────────────────────── 새 악보 ─────────────────────────

export const TEMPLATES = {
  piano: { name: '피아노', program: 0, staves: 2, clefs: [{ staff: 1, sign: 'G', line: 2 }, { staff: 2, sign: 'F', line: 4 }] },
  treble: { name: '멜로디', program: 0, staves: 1, clefs: [{ staff: 1, sign: 'G', line: 2 }] },
  bass: { name: '베이스', program: 32, staves: 1, clefs: [{ staff: 1, sign: 'F', line: 4 }] },
  violin: { name: '바이올린', program: 40, staves: 1, clefs: [{ staff: 1, sign: 'G', line: 2 }] },
  flute: { name: '플루트', program: 73, staves: 1, clefs: [{ staff: 1, sign: 'G', line: 2 }] },
  cello: { name: '첼로', program: 42, staves: 1, clefs: [{ staff: 1, sign: 'F', line: 4 }] },
  guitar: { name: '기타', program: 24, staves: 1, clefs: [{ staff: 1, sign: 'G', line: 2, octaveChange: -1 }], tab: 'guitar' },
  ebass: { name: '베이스 기타', program: 33, staves: 1, clefs: [{ staff: 1, sign: 'F', line: 4, octaveChange: -1 }], tab: 'bass' },
  ukulele: { name: '우쿨렐레', program: 24, staves: 1, clefs: [{ staff: 1, sign: 'G', line: 2 }], tab: 'ukulele' },
};
const TAB_DEFAULT = { guitar: [40, 45, 50, 55, 59, 64], bass: [28, 33, 38, 43], ukulele: [67, 60, 64, 69] };

export function newScore({ title = '새 악보', composer = '', template = 'piano', fifths = 0, beats = 4, beatType = 4, measures = 16, tempo = 100, extraParts = [], tabShow = false } = {}) {
  const score = { title, composer, parts: [] };
  const tpls = [template, ...extraParts];
  tpls.forEach((tk, i) => {
    const t = TEMPLATES[tk] || TEMPLATES.treble;
    const part = { id: `P${i + 1}`, name: t.name, program: t.program, staves: t.staves, transposeChromatic: 0, volume: 0.8, muted: false, measures: [] };
    if (t.tab) part.tab = { instrument: t.tab, tuningKey: 'standard', tuning: [...TAB_DEFAULT[t.tab]], capo: 0, show: !!tabShow };
    for (let mi = 0; mi < measures; mi++) {
      const m = emptyMeasure();
      if (mi === 0) {
        m.attrs = { key: { fifths, mode: 'major' }, time: { beats, beatType }, clefs: t.clefs.map((c) => ({ ...c })) };
        if (i === 0) m.tempo = tempo;
      }
      m.time = { beats, beatType };
      const cap = timeTicks({ beats, beatType });
      for (let s = 1; s <= t.staves; s++) {
        const r = makeRest(cap, s);
        r.measureRest = true;
        r.type = 'whole'; r.dots = 0;
        m.voices[String((s - 1) * 4 + 1)] = [r];
      }
      part.measures.push(m);
    }
    if (mi_last(part)) part.measures[part.measures.length - 1].barStyle = 'light-heavy';
    score.parts.push(part);
  });
  refreshTimes(score);
  return score;
}
const mi_last = (part) => part.measures.length > 0;

// ───────────────────────── MusicXML 쓰기 ─────────────────────────

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function exportMusicXML(score) {
  const out = [];
  out.push('<?xml version="1.0" encoding="UTF-8" standalone="no"?>');
  out.push('<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">');
  out.push('<score-partwise version="4.0">');
  out.push(`<work><work-title>${esc(score.title)}</work-title></work>`);
  if (score.subtitle) out.push(`<movement-title>${esc(score.subtitle)}</movement-title>`);
  out.push('<identification>');
  // 악보 엔진이 편곡자를 따로 그리지 않아서 작곡가 줄에 함께 적음
  const comp = [score.composer, score.arranger ? `편곡 ${score.arranger}` : ''].filter(Boolean).join(' · ');
  if (comp) out.push(`<creator type="composer">${esc(comp)}</creator>`);
  if (score.lyricist) out.push(`<creator type="lyricist">${esc(score.lyricist)}</creator>`);
  if (score.arranger) out.push(`<creator type="arranger">${esc(score.arranger)}</creator>`);
  out.push('<encoding><software>ScoreMate</software></encoding></identification>');
  out.push('<part-list>');
  for (const p of score.parts) {
    if (showsTab(p)) out.push(`<part-group type="start" number="${score.parts.indexOf(p) + 1}"><group-symbol>bracket</group-symbol></part-group>`);
    out.push(`<score-part id="${esc(p.id)}"><part-name>${esc(p.name)}</part-name>`);
    out.push(`<score-instrument id="${esc(p.id)}-I1"><instrument-name>${esc(p.name)}</instrument-name></score-instrument>`);
    out.push(`<midi-instrument id="${esc(p.id)}-I1"><midi-channel>${(score.parts.indexOf(p) % 15) + 1}</midi-channel><midi-program>${p.program + 1}</midi-program></midi-instrument>`);
    if (p.concertShift) out.push(`<?scoremate-concert ${p.concertShift}?>`);
    out.push('</score-part>');
    if (showsTab(p)) {
      out.push(`<score-part id="${esc(p.id)}T"><part-name print-object="no">TAB</part-name></score-part>`);
      out.push(`<part-group type="stop" number="${score.parts.indexOf(p) + 1}"/>`);
    }
  }
  out.push('</part-list>');

  if (score.layout && Object.keys(score.layout).length) out.push(`<?scoremate-layout ${JSON.stringify(score.layout).replace(/\?>/g, '? >')}?>`);
  const brk = layoutBreaks(score);
  score.parts.forEach((p) => {
    out.push(`<part id="${esc(p.id)}">`);
    writeMeasures(out, p, false, brk);
    out.push('</part>');
    if (showsTab(p)) {
      out.push(`<part id="${esc(p.id)}T">`);
      writeMeasures(out, p, true, brk);
      out.push('</part>');
    }
  });
  out.push('</score-partwise>');
  return out.join('\n');
}

// 이 파트를 타브와 함께 보여줄지
export function showsTab(p) {
  return !!(p.tab && p.tab.show && p.staves === 1 && p.tab.tuning?.length >= 4);
}

const STEP_OF_PC = ['C', 'C', 'D', 'D', 'E', 'F', 'F', 'G', 'G', 'A', 'A', 'B'];
function tuningXML(tuning) {
  return tuning.map((midi, i) => {
    const pc = ((midi % 12) + 12) % 12;
    const step = STEP_OF_PC[pc];
    const alter = pc - STEP_PC[step];
    return `<staff-tuning line="${i + 1}"><tuning-step>${step}</tuning-step>${alter ? `<tuning-alter>${alter}</tuning-alter>` : ''}<tuning-octave>${Math.floor(midi / 12) - 1}</tuning-octave></staff-tuning>`;
  }).join('');
}

function tabEventXML(ev, voice) {
  if (ev.rest || ev.hidden) {
    return `<forward><duration>${ev.dur}</duration><voice>${voice}</voice><staff>1</staff></forward>`;
  }
  const typeXml = `<type>${ev.type}</type>${'<dot/>'.repeat(ev.dots || 0)}`;
  const tmXml = ev.timeMod ? `<time-modification><actual-notes>${ev.timeMod.actual}</actual-notes><normal-notes>${ev.timeMod.normal}</normal-notes></time-modification>` : '';
  const notes = ev.notes.filter((n) => n.string >= 1 && n.fret >= 0);
  if (!notes.length) return ev.grace ? '' : `<forward><duration>${ev.dur}</duration><voice>${voice}</voice><staff>1</staff></forward>`;
  return notes.map((n, i) => {
    let s = '<note>';
    if (ev.grace) s += ev.graceSlash === false ? '<grace/>' : '<grace slash="yes"/>';
    if (i > 0) s += '<chord/>';
    s += `<pitch><step>${n.step}</step>${n.alter ? `<alter>${n.alter}</alter>` : ''}<octave>${n.octave}</octave></pitch>`;
    if (!ev.grace) s += `<duration>${ev.dur}</duration>`;
    const tx = techXML(n.tech, true);
    s += `<voice>${voice}</voice>${typeXml}${tmXml}<stem>none</stem>${tx.notehead ? `<notehead>${tx.notehead}</notehead>` : ''}<staff>1</staff>`;
    s += `<notations>${tx.other}<technical><string>${n.string}</string><fret>${n.fret}</fret>${tx.technical}</technical></notations></note>`;
    return s;
  }).join('');
}

// 팜뮤트·렛링·비브라토 표시 (연속 구간의 시작에만)
let techDirId = 0;
function techWords(ev, prev) {
  if (ev.rest || !ev.notes.length) return '';
  const has = (e, k) => !!e && !e.rest && e.notes.some((n) => n.tech && n.tech[k]);
  const w = [];
  if (has(ev, 'pm') && !has(prev, 'pm')) w.push('P.M.');
  if (has(ev, 'ring') && !has(prev, 'ring')) w.push('let ring');
  if (has(ev, 'vib')) w.push(ev.notes.some((n) => n.tech?.vib === 2) ? 'w/vib.' : 'vib.');
  return w.join(' ');
}

// 한 줄에 몇 마디: 정하지 않았으면 기본 4마디 (0 = 자동)
export function perLine(score) {
  const v = score?.layout?.measuresPerLine;
  return v == null ? 4 : (Number(v) || 0);
}

// 줄·쪽 바꿈: 직접 넣은 곳 + "한 줄에 N마디" 설정
export function layoutBreaks(score) {
  const ms = score.parts[0]?.measures || [];
  const per = perLine(score);
  const out = new Map(); // mi → 'system' | 'page'
  let count = 0;
  ms.forEach((m, mi) => {
    if (mi > 0 && m.breakPage) { out.set(mi, 'page'); count = 0; }
    else if (mi > 0 && m.breakSystem) { out.set(mi, 'system'); count = 0; }
    else if (mi > 0 && per && count >= per) { out.set(mi, 'system'); count = 0; }
    count++;
  });
  return out;
}

// 잇단음표 묶음 시작/끝 표시 (_tupStart/_tupStop)
// 길이(tick)로 셈: 모인 길이가 normal × 기본 음가에 닿으면 닫음. 쉼표도 셈, 섞인 음가(4분+8분)도 됨.
// 원본에서 <tuplet>을 이미 가진 묶음은 건드리지 않음. 시작한 묶음은 반드시 닫음.
function markTuplets(list) {
  const xmlOf = (ev) => (ev.rest ? ev.restNotationsXml || '' : ev.notes.map((n) => n.notationsXml || '').join(''));
  let explicit = 0; // 원본 <tuplet> 묶음 안인지 (겹침 수)
  let run = null; // { evs, acc, units, tm }
  const close = () => {
    if (run && run.evs.length > 1) { run.evs[0]._tupStart = true; run.evs[run.evs.length - 1]._tupStop = true; }
    run = null;
  };
  for (const ev of list) {
    ev._tupStart = false; ev._tupStop = false;
    if (ev.grace) continue;
    const x = xmlOf(ev);
    const st = (x.match(/<tuplet\b[^>]*type="start"/g) || []).length;
    const sp = (x.match(/<tuplet\b[^>]*type="stop"/g) || []).length;
    if (st || sp || explicit > 0) {
      close();
      explicit = Math.max(0, explicit + st - sp);
      continue;
    }
    const tm = ev.timeMod;
    if (!tm || (ev.rest && ev.hidden)) { close(); continue; }
    if (run && (run.tm.actual !== tm.actual || run.tm.normal !== tm.normal)) close();
    if (!run) run = { evs: [], acc: 0, units: [], tm };
    run.evs.push(ev);
    run.acc += ev.dur;
    run.units.push(TYPE_TICKS[ev.type] || ev.dur);
    const done = run.units.some((u) => Math.abs(run.acc - tm.normal * u) <= 1) || run.acc >= tm.normal * Math.max(...run.units) - 1;
    if (done) close();
  }
  close();
}

function writeMeasures(out, p, tab, brk = new Map()) {
    p.measures.forEach((m, mi) => {
      out.push(`<measure number="${esc(m.number || mi + 1)}"${m.implicit ? ' implicit="yes"' : ''}>`);
      if (brk.get(mi) === 'page') out.push('<print new-page="yes"/>');
      else if (brk.get(mi) === 'system') out.push('<print new-system="yes"/>');
      if (m.repeatStart || m.endingStart) {
        out.push('<barline location="left">');
        if (m.endingStart) out.push(`<ending number="${m.endingStart.join(',')}" type="start">${m.endingStart.join(', ')}.</ending>`);
        if (m.repeatStart) out.push('<bar-style>heavy-light</bar-style><repeat direction="forward"/>');
        out.push('</barline>');
      }
      if (tab && (mi === 0 || m.attrs?.time)) {
        out.push('<attributes>');
        if (mi === 0) out.push(`<divisions>${TPQ}</divisions><key print-object="no"><fifths>0</fifths></key>`);
        const t = m.attrs?.time;
        if (t) out.push(`<time><beats>${t.beats}</beats><beat-type>${t.beatType}</beat-type></time>`);
        if (mi === 0) {
          out.push('<clef><sign>TAB</sign><line>5</line></clef>');
          out.push(`<staff-details><staff-lines>${p.tab.tuning.length}</staff-lines>${tuningXML(p.tab.tuning)}${p.tab.capo ? `<capo>${p.tab.capo}</capo>` : ''}</staff-details>`);
        }
        out.push('</attributes>');
      } else if (!tab && (mi === 0 || m.attrs)) {
        out.push('<attributes>');
        if (mi === 0) out.push(`<divisions>${TPQ}</divisions>`);
        const a = m.attrs || {};
        if (a.key) out.push(`<key><fifths>${a.key.fifths}</fifths><mode>${a.key.mode || 'major'}</mode></key>`);
        if (a.time) out.push(`<time${a.time.symbol ? ` symbol="${a.time.symbol}"` : ''}><beats>${a.time.beats}</beats><beat-type>${a.time.beatType}</beat-type></time>`);
        if (mi === 0 && p.staves > 1) out.push(`<staves>${p.staves}</staves>`);
        for (const c of a.clefs || []) {
          if (c.sign === 'percussion') { out.push(`<clef number="${c.staff}"><sign>percussion</sign></clef>`); continue; }
          out.push(`<clef number="${c.staff}"><sign>${c.sign}</sign>${c.line ? `<line>${c.line}</line>` : ''}${c.octaveChange ? `<clef-octave-change>${c.octaveChange}</clef-octave-change>` : ''}</clef>`);
        }
        if (mi === 0 && p.transposeChromatic) out.push(`<transpose><diatonic>0</diatonic><chromatic>${p.transposeChromatic}</chromatic></transpose>`);
        out.push('</attributes>');
      }
      if (!tab && m.tempo != null && m.tempoSrc !== 'dir') {
        out.push(`<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${Math.round(m.tempo)}</per-minute></metronome></direction-type><sound tempo="${m.tempo}"/></direction>`);
      }
      const voiceIds = Object.keys(m.voices).sort((a, b) => Number(a) - Number(b) || a.localeCompare(b));
      let dirs = tab ? [] : m.directions.filter((d) => d.xml).slice().sort((a, b) => a.tick - b.tick);
      const harms = tab ? [] : (m.harmonies || []).slice().sort((a, b) => a.tick - b.tick);
      let first = true;
      for (const v of voiceIds) {
        const list = m.voices[v];
        if (!first) {
          const back = voiceLength(m.voices[voiceIds[voiceIds.indexOf(v) - 1]]);
          if (back > 0) out.push(`<backup><duration>${back}</duration></backup>`);
        }
        let pos = 0;
        let prevEv = null;
        markTuplets(list);
        for (const ev of list) {
          if (first) {
            while (dirs.length && dirs[0].tick <= pos) out.push(dirs.shift().xml);
            while (harms.length && harms[0].tick <= pos) out.push(chordToXML(harms.shift().chord));
          }
          const words = techWords(ev, prevEv);
          if (words) out.push(`<direction placement="above" id="sm-tech-${++techDirId}"><direction-type><words font-size="8" font-style="italic">${words}</words></direction-type><voice>${v}</voice><staff>${tab ? 1 : ev.staff}</staff></direction>`);
          if (!ev.grace) prevEv = ev;
          out.push(tab ? tabEventXML(ev, v) : eventXML(ev, v));
          pos += ev.dur;
        }
        first = false;
      }
      for (const h of harms) out.push(chordToXML(h.chord));
      if (dirs.length) {
        // 남은 지시어는 마디 끝에 배치
        for (const d of dirs) out.push(d.xml);
      }
      const isLast = mi === p.measures.length - 1;
      if (m.repeatEnd || m.endingStop || m.barStyle || isLast) {
        out.push('<barline location="right">');
        if (m.repeatEnd) out.push('<bar-style>light-heavy</bar-style>');
        else if (m.barStyle) out.push(`<bar-style>${m.barStyle}</bar-style>`);
        else if (isLast) out.push('<bar-style>light-heavy</bar-style>');
        if (m.endingStop) out.push(`<ending number="${(m.ending || [1]).join(',')}" type="${m.endingType || 'stop'}"/>`);
        if (m.repeatEnd) out.push(`<repeat direction="backward"${m.repeatTimes && m.repeatTimes !== 2 ? ` times="${m.repeatTimes}"` : ''}/>`);
        out.push('</barline>');
      }
      out.push('</measure>');
    });
}

// 연주 기법 → MusicXML (악보에 보이는 표준 기호)
function techXML(t, forTab = false) {
  if (!t) return { technical: '', other: '', notehead: '' };
  let technical = '';
  let other = '';
  let notehead = '';
  if (t.bend && t.bend.length) {
    const mx = Math.max(...t.bend.map((p) => p[1]));
    const rel = t.bend[t.bend.length - 1][1] < mx - 0.1;
    if (mx > 0) technical += `<bend><bend-alter>${Math.round(mx * 2) / 2}</bend-alter>${rel ? '<release/>' : ''}</bend>`;
  }
  if (t.hpo) technical += `<hammer-on type="start">${t.hpUp === false ? 'P' : 'H'}</hammer-on>`;
  if (t.hpd) technical += '<hammer-on type="stop"/>';
  if (t.harm) technical += `<harmonic>${t.harm === 'N' ? '<natural/>' : '<artificial/>'}</harmonic>`;
  if (t.slide === 'legato' || t.slide === 'shift') other += '<slide type="start" line-type="solid"/>';
  if (t.slideStop) other += '<slide type="stop" line-type="solid"/>';
  if (t.dead) notehead = 'x';
  else if (t.harm && !forTab) notehead = 'diamond';
  return { technical, other, notehead };
}
function techPI(t) {
  if (!t || !Object.keys(t).length) return '';
  return `<?scoremate-tech ${JSON.stringify(t).replace(/\?>/g, '? >')}?>`;
}

function imgPI(ev) {
  return ev.img ? `<?scoremate-img ${ev.img.map((v) => +(+v).toFixed(4)).join(' ')}?>` : '';
}

function eventXML(ev, voice) {
  if (ev.hidden && ev.rest) {
    return `<forward><duration>${ev.dur}</duration><voice>${voice}</voice><staff>${ev.staff}</staff></forward>`;
  }
  const typeXml = `<type>${ev.type}</type>${'<dot/>'.repeat(ev.dots || 0)}`;
  const tmXml = ev.timeMod ? `<time-modification><actual-notes>${ev.timeMod.actual}</actual-notes><normal-notes>${ev.timeMod.normal}</normal-notes></time-modification>` : '';
  if (ev.rest) {
    const rn = (ev.restNotationsXml || '') + (ev._tupStart ? '<tuplet type="start" bracket="yes"/>' : '') + (ev._tupStop ? '<tuplet type="stop"/>' : '');
    return `<note><rest${ev.measureRest ? ' measure="yes"' : ''}/><duration>${ev.dur}</duration><voice>${voice}</voice>${ev.measureRest ? '' : typeXml}${tmXml}<staff>${ev.staff}</staff>${rn ? `<notations>${rn}</notations>` : ''}${imgPI(ev)}</note>`;
  }
  const parts = [];
  ev.notes.forEach((n, i) => {
    let s = '<note>';
    if (ev.grace) s += ev.graceSlash === false ? '<grace/>' : '<grace slash="yes"/>';
    if (i > 0) s += '<chord/>';
    if (n.drum != null) s += `<unpitched><display-step>${n.step}</display-step><display-octave>${n.octave}</display-octave></unpitched>`;
    else s += `<pitch><step>${n.step}</step>${n.alter ? `<alter>${n.alter}</alter>` : ''}<octave>${n.octave}</octave></pitch>`;
    if (!ev.grace) s += `<duration>${ev.dur}</duration>`;
    if (n.tieStop) s += '<tie type="stop"/>';
    if (n.tieStart) s += '<tie type="start"/>';
    const tx = techXML(n.tech);
    if (n.drum != null && n.head && n.head !== 'normal') tx.notehead = n.head;
    s += `<voice>${voice}</voice>${typeXml}${tmXml}${tx.notehead ? `<notehead>${tx.notehead}</notehead>` : ''}<staff>${ev.staff}</staff>`;
    let nots = '';
    if (n.tieStop) nots += '<tied type="stop"/>';
    if (n.tieStart) nots += '<tied type="start"/>';
    nots += n.notationsXml || '';
    nots += tx.other;
    if (i === 0 && ev._tupStart) nots += '<tuplet type="start" bracket="yes"/>';
    if (i === 0 && ev._tupStop) nots += '<tuplet type="stop"/>';
    if (tx.technical) nots += `<technical>${tx.technical}</technical>`;
    if (nots) s += `<notations>${nots}</notations>`;
    s += techPI(n.tech);
    if (n.drum != null) s += `<?scoremate-drum ${n.drum}?>`;
    if (n.low) s += '<?scoremate-low?>';
    if (i === 0) s += imgPI(ev);
    if (i === 0 && ev.lyricsXml) s += ev.lyricsXml;
    s += '</note>';
    parts.push(s);
  });
  return parts.join('');
}

// ───────────────────────── 전조 (조옮김) ─────────────────────────

export function mainKey(score) {
  return score.parts[0]?.measures[0]?.attrs?.key || { fifths: 0, mode: 'major' };
}

// semitones 만큼 이동할 때 조표 변화량(Δfifths)
export function fifthsDeltaForSemitones(fifths, semis) {
  const base = mod(7 * semis, 12);
  const cands = [base, base - 12];
  cands.sort((a, b) => Math.abs(fifths + a) - Math.abs(fifths + b) || (semis < 0 ? a - b : b - a));
  return cands[0];
}

// 목표 조성(fifths)으로 옮길 때 반음 수. direction: 'near' | 'up' | 'down'
export function semitonesForKey(fromFifths, toFifths, direction = 'near') {
  const d = toFifths - fromFifths;
  const s0 = mod(7 * d, 12);
  if (direction === 'up') return s0;
  if (direction === 'down') return s0 === 0 ? 0 : s0 - 12;
  return s0 <= 6 ? s0 : s0 - 12;
}

export function transposeScore(score, semis, deltaFifths = null) {
  if (!semis && !deltaFifths) return;
  const f0 = mainKey(score).fifths;
  const dF = deltaFifths ?? fifthsDeltaForSemitones(f0, semis);
  for (const part of score.parts) {
    if (part.isDrum) continue; // 드럼은 음 높이가 없음
    transposePartBy(part, semis, dF);
  }
  refreshTimes(score);
}

// 한 파트만 옮기기 (이조 악기·실음 보기)
export function transposePart(score, part, semis) {
  if (!semis || part.isDrum) return;
  const f0 = part.measures[0]?.attrs?.key?.fifths ?? 0;
  transposePartBy(part, semis, fifthsDeltaForSemitones(f0, semis));
  refreshTimes(score);
}

// 조표 변화 dF(5도 수)와 반음 수 semis에 맞는 음이름 단계 이동
// (dF 5도 = 4·dF 단계 / 7·dF 반음 — 옥타브를 빼서 semis에 맞춤. |dF| ≥ 7 도 맞게 셈)
function stepsForFifths(dF, semis) {
  if (mod(7 * dF - semis, 12)) return mod(4 * dF, 7) + 7 * Math.round((semis - mod(7 * dF, 12)) / 12); // 맞지 않는 조합: 예전 방식
  return 4 * dF - 7 * Math.round((7 * dF - semis) / 12);
}

function transposePartBy(part, semis, dF) {
  // 조바꿈 조표는 ±7 안으로 감싸므로, 마디마다 그 조표와 맞는 dF로 음이름을 정함
  let curDF = dF;
  let dSteps = stepsForFifths(curDF, semis);
  {
    for (const m of part.measures) {
      if (m.attrs?.key) {
        let nf = m.attrs.key.fifths + dF;
        while (nf > 7) nf -= 12;
        while (nf < -7) nf += 12;
        curDF = nf - m.attrs.key.fifths;
        dSteps = stepsForFifths(curDF, semis);
        m.attrs.key = { ...m.attrs.key, fifths: nf };
      }
      for (const h of m.harmonies || []) h.chord = transposeChord(h.chord, dSteps, semis);
      for (const list of Object.values(m.voices)) {
        for (const ev of list) {
          for (const n of ev.notes) {
            const midi = pitchToMidi(n) + semis;
            const la = STEPS.indexOf(n.step) + 7 * n.octave + dSteps;
            const step = STEPS[mod(la, 7)];
            const octave = Math.floor(la / 7);
            const natural = (octave + 1) * 12 + STEP_PC[step];
            let alter = midi - natural;
            if (Math.abs(alter) > 2) {
              const sp = spellMidi(midi, 0, semis >= 0);
              Object.assign(n, sp);
            } else {
              n.step = step; n.octave = octave; n.alter = alter;
            }
          }
        }
      }
    }
  }
}

// ───────────────────────── 편집 연산 ─────────────────────────
// sel = { p: 파트, m: 마디, v: 성부(voice id), i: 이벤트 인덱스, n: 화음 내 음 인덱스 }

export function getEvent(score, sel) {
  return score.parts[sel.p]?.measures[sel.m]?.voices[sel.v]?.[sel.i] || null;
}

export function eventOffset(score, sel) {
  const list = score.parts[sel.p].measures[sel.m].voices[sel.v];
  let pos = 0;
  for (let i = 0; i < sel.i; i++) pos += list[i].dur;
  return pos;
}

// 이벤트를 sel 위치에 덮어쓰기 (MuseScore 방식). 새 이벤트가 차지할 공간의 기존 이벤트를 잘라냄
export function overwriteEvent(score, sel, newEv) {
  const part = score.parts[sel.p];
  const m = part.measures[sel.m];
  const list = m.voices[sel.v];
  const cap = measureCapacity(score, sel.p, sel.m);
  const pos = eventOffset(score, sel);
  let d = newEv.dur;
  if (pos + d > cap) {
    // 마디를 넘으면 남은 길이에 맞춤
    const fit = STD_DURS.find((x) => x[0] <= cap - pos);
    if (!fit) return { ok: false };
    d = fit[0]; newEv.type = fit[1]; newEv.dots = fit[2];
    newEv.dur = d;
    newEv.clipped = true;
  }
  let remaining = d;
  let j = sel.i;
  let tail = [];
  while (remaining > 0 && j < list.length) {
    if (list[j].dur <= remaining) { remaining -= list[j].dur; j++; }
    else {
      const leftover = list[j].dur - remaining;
      tail = makeRests(leftover, newEv.staff);
      remaining = 0; j++;
    }
  }
  newEv.measureRest = false;
  if (!newEv.keepTuplet) newEv.timeMod = null;
  delete newEv.keepTuplet;
  list.splice(sel.i, j - sel.i, newEv, ...tail);
  // 성부 길이가 모자라면 쉼표로 채움 (숨김 아닌 일반 쉼표)
  const len = voiceLength(list);
  if (len < cap && !m.implicit) list.push(...makeRests(cap - len, newEv.staff));
  return { ok: true, clipped: !!newEv.clipped };
}

export function makeNoteEvent(pitch, type, dots, staff) {
  return { id: uid(), rest: false, hidden: false, grace: false, dur: durTicks(type, dots), staff, type, dots, timeMod: null, notes: [{ ...pitch, tieStart: false, tieStop: false, notationsXml: '' }], lyricsXml: '', restNotationsXml: '' };
}

export function makeRestEvent(type, dots, staff) {
  const r = makeRest(durTicks(type, dots), staff);
  r.type = type; r.dots = dots;
  return r;
}

// 다음/이전 이벤트 선택
export function nextSel(score, sel, dir = 1, appendIfEnd = false) {
  const part = score.parts[sel.p];
  let { m, i } = sel;
  const v = sel.v;
  i += dir;
  let guard = 0;
  while (guard++ < 10000) {
    const list = part.measures[m]?.voices[v];
    if (list && i >= 0 && i < list.length) {
      if (!list[i].hidden && !list[i].grace) return { ...sel, m, i, n: 0 };
      i += dir; continue;
    }
    m += dir;
    if (m < 0) return null;
    if (m >= part.measures.length) {
      if (!appendIfEnd) return null;
      appendMeasure(score);
    }
    let l2 = part.measures[m].voices[v];
    if (!l2) {
      // 해당 성부가 없는 마디 → 쉼표로 생성
      const staff = getEvent(score, sel)?.staff || 1;
      l2 = part.measures[m].voices[v] = makeRests(measureCapacity(score, sel.p, m), staff);
    }
    i = dir > 0 ? 0 : l2.length - 1;
  }
  return null;
}

export function appendMeasure(score) {
  insertMeasure(score, score.parts[0].measures.length);
}

export function insertMeasure(score, at) {
  for (const part of score.parts) {
    const ref = part.measures[Math.min(at, part.measures.length - 1)] || part.measures[part.measures.length - 1];
    const time = ref?.time || { beats: 4, beatType: 4 };
    const m = emptyMeasure();
    m.time = time;
    const cap = timeTicks(time);
    for (let s = 1; s <= part.staves; s++) {
      const r = makeRest(cap, s);
      r.measureRest = true; r.type = 'whole'; r.dots = 0;
      m.voices[String((s - 1) * 4 + 1)] = [r];
    }
    if (at === 0 && part.measures[0]) {
      // 맨 앞에 넣으면 첫 마디 속성을 이동
      m.attrs = part.measures[0].attrs; part.measures[0].attrs = null;
      m.tempo = part.measures[0].tempo; part.measures[0].tempo = null;
    }
    // 마지막 마디 뒤에 추가하면 끝세로줄 이동
    if (at >= part.measures.length && ref?.barStyle === 'light-heavy') { ref.barStyle = null; m.barStyle = 'light-heavy'; }
    part.measures.splice(at, 0, m);
  }
  refreshTimes(score);
}

export function deleteMeasure(score, at) {
  if (score.parts[0].measures.length <= 1) return false;
  for (const part of score.parts) {
    const [removed] = part.measures.splice(at, 1);
    if (removed?.attrs && part.measures[at]) {
      // 삭제되는 마디의 조표/박자/음자리표는 다음 마디로 넘김
      const nxt = part.measures[at];
      nxt.attrs = { ...removed.attrs, ...(nxt.attrs || {}) };
      if (removed.tempo != null && nxt.tempo == null) nxt.tempo = removed.tempo;
    }
  }
  refreshTimes(score);
  return true;
}

// 화음 자리(n)에 해당하는 음 반환
export function selectedNote(score, sel) {
  const ev = getEvent(score, sel);
  if (!ev || ev.rest) return null;
  return ev.notes[Math.min(sel.n || 0, ev.notes.length - 1)];
}

// ───── 도약 기호 (세뇨·코다·Fine·D.C.·D.S.) ─────
// 지시어 XML이 어떤 도약 기호인지 판별
export function navInfo(xml) {
  if (!xml) return null;
  const words = (xml.match(/<words[^>]*>([^<]*)<\/words>/g) || []).map((w) => w.replace(/<[^>]+>/g, '')).join(' ').trim();
  const w = words.toLowerCase().replace(/\s+/g, ' ');
  const snd = (a) => new RegExp(`<sound[^>]*\\s${a}="`).test(xml);
  const info = {};
  const dc = snd('dacapo') || /\bd\.?\s?c\.?(\s|$)|da capo/.test(w);
  const ds = snd('dalsegno') || /\bd\.?\s?s\.?(\s|$)|dal segno/.test(w);
  if (dc || ds) {
    info.jump = ds ? 'ds' : 'dc';
    info.al = /al fine/.test(w) ? 'fine' : /al coda/.test(w) ? 'coda' : null;
  } else if (snd('tocoda') || /to coda/.test(w)) info.toCoda = true;
  else if (snd('fine') || /^fine$/.test(w)) info.fine = true;
  else if (snd('coda') || /<coda[\s/>]/.test(xml)) info.coda = true;
  if (!info.jump && (snd('segno') || /<segno[\s/>]/.test(xml))) info.segno = true;
  return Object.keys(info).length ? info : null;
}

export const NAV_MARKS = {
  segno: { label: '𝄋 세뇨', end: false, xml: '<direction placement="above"><direction-type><segno/></direction-type><sound segno="segno"/></direction>' },
  coda: { label: '𝄌 코다', end: false, xml: '<direction placement="above"><direction-type><coda/></direction-type><sound coda="coda"/></direction>' },
  toCoda: { label: 'To Coda', end: true, xml: '<direction placement="above"><direction-type><words>To Coda</words></direction-type><direction-type><coda/></direction-type><sound tocoda="coda"/></direction>' },
  fine: { label: 'Fine', end: true, xml: '<direction placement="above"><direction-type><words font-style="italic" font-weight="bold">Fine</words></direction-type><sound fine="yes"/></direction>' },
  dc: { label: 'D.C.', end: true, xml: '<direction placement="above"><direction-type><words font-style="italic">D.C.</words></direction-type><sound dacapo="yes"/></direction>' },
  dcFine: { label: 'D.C. al Fine', end: true, xml: '<direction placement="above"><direction-type><words font-style="italic">D.C. al Fine</words></direction-type><sound dacapo="yes"/></direction>' },
  dcCoda: { label: 'D.C. al Coda', end: true, xml: '<direction placement="above"><direction-type><words font-style="italic">D.C. al Coda</words></direction-type><sound dacapo="yes"/></direction>' },
  ds: { label: 'D.S.', end: true, xml: '<direction placement="above"><direction-type><words font-style="italic">D.S.</words></direction-type><sound dalsegno="segno"/></direction>' },
  dsFine: { label: 'D.S. al Fine', end: true, xml: '<direction placement="above"><direction-type><words font-style="italic">D.S. al Fine</words></direction-type><sound dalsegno="segno"/></direction>' },
  dsCoda: { label: 'D.S. al Coda', end: true, xml: '<direction placement="above"><direction-type><words font-style="italic">D.S. al Coda</words></direction-type><sound dalsegno="segno"/></direction>' },
};

// 마디별 도약 기호 모음 (모든 파트를 합쳐서)
export function navMarks(score) {
  const n = score.parts[0]?.measures.length || 0;
  const marks = Array.from({ length: n }, () => ({}));
  const codaCands = [];
  for (let i = 0; i < n; i++) {
    for (const p of score.parts) {
      for (const d of p.measures[i]?.directions || []) {
        const inf = navInfo(d.xml);
        if (!inf) continue;
        if (inf.coda) { if (/<sound[^>]*\scoda="/.test(d.xml)) marks[i].codaExplicit = true; else codaCands.push(i); delete inf.coda; marks[i].codaSign = true; }
        Object.assign(marks[i], inf);
      }
    }
  }
  let codaIdx = marks.findIndex((x) => x.codaExplicit);
  const cands = [...new Set(codaCands)];
  if (codaIdx < 0 && cands.length) codaIdx = cands[cands.length - 1];
  if (!marks.some((x) => x.toCoda) && cands.length >= 2) marks[cands[0]].toCoda = true;
  return { marks, codaIdx, segnoIdx: marks.findIndex((x) => x.segno) };
}

// ───── 인식 결과의 글자 지시어 중 코드 이름은 코드 기호로 ─────
export function wordsToChords(score) {
  let n = 0;
  for (const p of score.parts) {
    for (const m of p.measures) {
      m.harmonies = m.harmonies || [];
      m.directions = (m.directions || []).filter((d) => {
        const mm = d.xml && d.xml.match(/^<direction[^>]*>\s*<direction-type>\s*<words[^>]*>([^<]{1,12})<\/words>\s*<\/direction-type>/);
        if (!mm || /<(dynamics|wedge|segno|coda|metronome)/.test(d.xml)) return true;
        const ch = parseChord(mm[1].trim());
        if (!ch || m.harmonies.some((h) => h.tick === d.tick)) return true;
        m.harmonies.push({ tick: d.tick, staff: d.staff || 1, chord: ch });
        n++;
        return false;
      });
    }
  }
  return n;
}

// ───── 큰 악보를 구간만 그리기 ─────
// from~to-1 마디만 담은 악보 (첫 마디에 그때의 조표·박자·음자리표·빠르기를 넣어 줌)
export function sliceScore(score, from, to) {
  const out = { ...score, parts: [] };
  score.parts.forEach((p, pi) => {
    const clefs = {};
    let tempo = null;
    for (let i = 0; i <= from && i < p.measures.length; i++) {
      const m = p.measures[i];
      for (const c of m.attrs?.clefs || []) clefs[c.staff] = c;
      if (m.tempo) tempo = m.tempo;
      if (i < from) for (const d of m.directions || []) if (d.tempo) tempo = d.tempo;
    }
    const ms = p.measures.slice(from, to).map((m) => ({ ...m }));
    if (from > 0 && ms.length) {
      const src = p.measures[from];
      const m0 = ms[0];
      m0.attrs = {
        ...(m0.attrs || {}),
        key: m0.attrs?.key || src.key || { fifths: 0, mode: 'major' },
        time: m0.attrs?.time || src.time || { beats: 4, beatType: 4 },
        clefs: Object.values(clefs).length ? Object.values(clefs) : m0.attrs?.clefs,
      };
      if (pi === 0 && m0.tempo == null && tempo) { m0.tempo = tempo; m0.tempoSrc = null; }
      m0.implicit = false;
    }
    out.parts.push({ ...p, measures: ms });
  });
  return out;
}

// ───── 박자가 안 맞는 마디 자동 고치기 ─────
// 모자라면 끝에 쉼표, 넘치면 넘친 만큼 잘라냄 (마지막 음은 남은 길이로 줄이기)
export function fixMeasure(score, pi, mi) {
  const m = score.parts[pi].measures[mi];
  if (!m || m.implicit) return false;
  const cap = measureCapacity(score, pi, mi);
  let changed = false;
  for (const [v, list] of Object.entries(m.voices)) {
    if (!list.some((e) => !e.hidden)) continue;
    const len = voiceLength(list);
    if (Math.abs(len - cap) <= 2) continue;
    const staff = list[0]?.staff || 1;
    if (len < cap) {
      list.push(...makeRests(cap - len, staff));
    } else {
      let acc = 0; const keep = [];
      for (const ev of list) {
        if (acc >= cap) break;
        if (acc + ev.dur <= cap) { keep.push(ev); acc += ev.dur; continue; }
        const left = cap - acc;
        const fit = STD_DURS.find((d) => d[0] <= left);
        if (fit && !ev.rest) {
          keep.push({ ...ev, dur: fit[0], type: fit[1], dots: fit[2], timeMod: null, notes: ev.notes.map((n) => ({ ...n, tieStart: false })) });
          acc += fit[0];
        }
        if (acc < cap) { keep.push(...makeRests(cap - acc, staff)); acc = cap; }
      }
      m.voices[v] = keep;
    }
    changed = true;
  }
  return changed;
}

// ───── 가사 ─────
export function getLyrics(ev) {
  if (!ev?.lyricsXml) return [];
  const doc = new DOMParser().parseFromString(`<r>${ev.lyricsXml}</r>`, 'application/xml');
  return children(doc.documentElement, 'lyric').map((l) => ({
    number: Number(l.getAttribute('number') || 1),
    text: children(l, 'text').map((t) => t.textContent).join(''),
    syllabic: text(l, 'syllabic', 'single') || 'single',
    extend: !!child(l, 'extend'),
  }));
}
export function getLyric(ev, number = 1) { return getLyrics(ev).find((l) => l.number === number) || null; }
export function setLyric(ev, number, txt, syllabic = 'single', extend = false) {
  const ls = getLyrics(ev).filter((l) => l.number !== number);
  if (txt) ls.push({ number, text: txt, syllabic, extend });
  ls.sort((a, b) => a.number - b.number);
  ev.lyricsXml = ls.map((l) => `<lyric number="${l.number}"><syllabic>${l.syllabic}</syllabic><text>${esc(l.text)}</text>${l.extend ? '<extend/>' : ''}</lyric>`).join('');
}

// ───── 아티큘레이션·늘임표·이음줄 (notationsXml) ─────
export function hasNotation(n, kind) {
  const x = n?.notationsXml || '';
  if (kind === 'fermata') return /<fermata[\s/>]/.test(x);
  if (kind === 'slurStart') return /<slur[^>]*type="start"/.test(x);
  if (kind === 'slurStop') return /<slur[^>]*type="stop"/.test(x);
  return new RegExp(`<articulations>[\\s\\S]*<${kind}[\\s/>]`).test(x);
}
export function setNotation(n, kind, on) {
  let x = n.notationsXml || '';
  if (kind === 'fermata') {
    x = x.replace(/<fermata[^>]*\/>|<fermata[^>]*>[\s\S]*?<\/fermata>/g, '');
    if (on) x += '<fermata type="upright"/>';
  } else if (kind === 'slurStart' || kind === 'slurStop') {
    const t = kind === 'slurStart' ? 'start' : 'stop';
    x = x.replace(new RegExp(`<slur[^>]*type="${t}"[^>]*/>`, 'g'), '');
    if (on) x += `<slur type="${t}" number="1"${t === 'start' ? ' placement="above"' : ''}/>`;
  } else {
    const mm = x.match(/<articulations>([\s\S]*?)<\/articulations>/);
    let inner = mm ? mm[1] : '';
    inner = inner.replace(new RegExp(`<${kind}(\\s[^>]*)?/>|<${kind}(\\s[^>]*)?>[\\s\\S]*?</${kind}>`, 'g'), '');
    if (on) inner += kind === 'strong-accent' ? '<strong-accent type="up"/>' : `<${kind}/>`;
    x = x.replace(/<articulations>[\s\S]*?<\/articulations>|<articulations\/>/g, '');
    if (inner.trim()) x = `<articulations>${inner}</articulations>${x}`;
  }
  n.notationsXml = x;
}

export function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}
