// 스코어메이트 — 타브(TAB) 관련: 조율, 자동 운지(줄/프렛 배정), Guitar Pro 가져오기
import * as M from './model.js';
import { parseChord } from './chords.js';

// 조율: 낮은 줄 → 높은 줄 순서의 MIDI 번호
export const TUNINGS = {
  guitar: [
    { key: 'standard', name: '표준 (E A D G B E)', notes: [40, 45, 50, 55, 59, 64] },
    { key: 'dropD', name: '드롭 D (D A D G B E)', notes: [38, 45, 50, 55, 59, 64] },
    { key: 'halfDown', name: '반음 내림 (E♭ A♭ D♭ G♭ B♭ E♭)', notes: [39, 44, 49, 54, 58, 63] },
    { key: 'dadgad', name: 'DADGAD', notes: [38, 45, 50, 55, 57, 62] },
    { key: 'openG', name: '오픈 G (D G D G B D)', notes: [38, 43, 50, 55, 59, 62] },
    { key: 'openD', name: '오픈 D (D A D F♯ A D)', notes: [38, 45, 50, 54, 57, 62] },
  ],
  bass: [
    { key: 'standard', name: '4현 표준 (E A D G)', notes: [28, 33, 38, 43] },
    { key: 'dropD', name: '4현 드롭 D (D A D G)', notes: [26, 33, 38, 43] },
    { key: 'five', name: '5현 (B E A D G)', notes: [23, 28, 33, 38, 43] },
  ],
  ukulele: [
    { key: 'standard', name: '표준 (G C E A, High-G)', notes: [67, 60, 64, 69] },
    { key: 'lowG', name: 'Low-G (G C E A)', notes: [55, 60, 64, 69] },
    { key: 'baritone', name: '바리톤 (D G B E)', notes: [50, 55, 59, 64] },
  ],
};

export const TAB_INSTRUMENTS = {
  guitar: { name: '기타', program: 24, clef: { sign: 'G', line: 2, octaveChange: -1 } },
  bass: { name: '베이스', program: 33, clef: { sign: 'F', line: 4, octaveChange: -1 } },
  ukulele: { name: '우쿨렐레', program: 24, clef: { sign: 'G', line: 2 } },
};

export function makeTab(instrument = 'guitar', tuningKey = 'standard', capo = 0, show = false) {
  const t = (TUNINGS[instrument] || TUNINGS.guitar).find((x) => x.key === tuningKey) || TUNINGS[instrument][0];
  return { instrument, tuningKey: t.key, tuning: [...t.notes], capo, show };
}

// 조율을 보고 악기 추정
export function guessInstrument(tuning) {
  const lo = Math.min(...tuning);
  if (tuning.length <= 5 && lo < 36) return 'bass';
  if (tuning.length === 4 && lo >= 48) return 'ukulele';
  return 'guitar';
}

const STRING_MAX_FRET = 24;

// 음 높이들 → 줄/프렛 자동 배정 (MusicXML 줄 번호: 1 = 가장 높은 줄)
// 손 위치가 크게 움직이지 않고, 한 화음 안에서 프렛 폭이 좁은 운지를 고름
export function assignFrets(score) {
  for (const part of score.parts) {
    if (!part.tab) continue;
    const tuning = part.tab.tuning; // 낮은 줄 → 높은 줄
    const capo = part.tab.capo || 0;
    const nStr = tuning.length;
    let hand = 0; // 직전 손 위치(프렛)
    for (const m of part.measures) {
      for (const list of Object.values(m.voices)) {
        for (const ev of list) {
          if (ev.rest || !ev.notes.length) continue;
          // 이미 유효한 줄/프렛이 있으면 유지
          const valid = ev.notes.every((n) => n.string >= 1 && n.string <= nStr && n.fret >= 0
            && tuning[nStr - n.string] + capo + n.fret === M.pitchToMidi(n));
          if (valid) {
            const fr = ev.notes.map((n) => n.fret).filter((f) => f > 0);
            if (fr.length) hand = Math.min(...fr);
            continue;
          }
          const best = bestFingering(ev.notes.map(M.pitchToMidi), tuning, capo, hand);
          ev.notes.forEach((n, i) => {
            const a = best?.[i];
            if (a) { n.string = nStr - a.s; n.fret = a.f; } else { delete n.string; delete n.fret; }
          });
          const fr = (best || []).filter(Boolean).map((a) => a.f).filter((f) => f > 0);
          if (fr.length) hand = Math.min(...fr);
        }
      }
    }
  }
}

function bestFingering(midis, tuning, capo, hand) {
  const opts = midis.map((midi) => {
    const o = [];
    tuning.forEach((open, s) => {
      const f = midi - open - capo;
      if (f >= 0 && f <= STRING_MAX_FRET) o.push({ s, f });
    });
    return o;
  });
  let best = null; let bestCost = Infinity;
  const cur = [];
  const used = new Set();
  let count = 0;
  const rec = (i) => {
    if (count++ > 20000) return;
    if (i === midis.length) {
      const fr = cur.filter(Boolean).map((a) => a.f);
      const pressed = fr.filter((f) => f > 0);
      const span = pressed.length ? Math.max(...pressed) - Math.min(...pressed) : 0;
      const pos = pressed.length ? Math.min(...pressed) : hand;
      const missing = cur.filter((a) => !a).length;
      const cost = missing * 100 + (span > 4 ? (span - 4) * 20 : 0) + span * 2 + Math.abs(pos - hand) * 0.8 + pressed.reduce((s, f) => s + f, 0) * 0.15;
      if (cost < bestCost) { bestCost = cost; best = [...cur]; }
      return;
    }
    let any = false;
    for (const o of opts[i]) {
      if (used.has(o.s)) continue;
      any = true;
      used.add(o.s); cur.push(o);
      rec(i + 1);
      cur.pop(); used.delete(o.s);
    }
    if (!any || !opts[i].length) { cur.push(null); rec(i + 1); cur.pop(); }
  };
  rec(0);
  return best;
}

// ───────────────────────── Guitar Pro 가져오기 (alphaTab) ─────────────────────────

let alphaTabLoading = null;
export function loadAlphaTab() {
  if (window.alphaTab) return Promise.resolve(window.alphaTab);
  if (!alphaTabLoading) {
    alphaTabLoading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'vendor/alphaTab.min.js';
      s.onload = () => resolve(window.alphaTab);
      s.onerror = () => reject(new Error('Guitar Pro 읽기 모듈을 불러오지 못했습니다.'));
      document.head.appendChild(s);
    });
  }
  return alphaTabLoading;
}

const AT_TYPES = { '-4': 'breve', '-2': 'breve', 1: 'whole', 2: 'half', 4: 'quarter', 8: 'eighth', 16: '16th', 32: '32nd', 64: '64th', 128: '64th' };
const AT_CLEF = { 0: { sign: 'G', line: 2 }, 1: { sign: 'C', line: 3 }, 2: { sign: 'C', line: 4 }, 3: { sign: 'F', line: 4 }, 4: { sign: 'G', line: 2 } };

export async function readGuitarPro(buffer) {
  const at = await loadAlphaTab();
  try {
    return at.importer.ScoreLoader.loadScoreFromBytes(new Uint8Array(buffer), new at.Settings());
  } catch (e) {
    throw new Error('Guitar Pro 파일을 읽지 못했습니다. (지원: .gp, .gpx, .gp5, .gp4, .gp3)');
  }
}

// 트랙 목록 (트랙 골라 열기용)
export function guitarProTracks(sc) {
  return sc.tracks.map((t, i) => {
    const st = t.staves[0];
    const drum = t.staves.every((x) => x.isPercussion) || (t.playbackInfo?.primaryChannel === 9 && (t.percussionArticulations || []).length > 0);
    const strings = st?.tuning?.length || 0;
    const kind = drum ? '드럼' : strings ? (TAB_INSTRUMENTS[guessInstrument([...st.tuning].reverse())]?.name || '현악기') + ` ${strings}줄` : '악기';
    const notes = t.staves.reduce((n, x) => n + x.bars.reduce((m, b) => m + b.voices.reduce((k, v) => k + v.beats.filter((bt) => !bt.isRest && bt.notes.length).length, 0), 0), 0);
    return { index: i, name: t.name || t.shortName || `트랙 ${i + 1}`, kind, drum, notes };
  });
}

export async function importGuitarPro(buffer, { showTab = false, tracks = null } = {}) {
  return alphaTabScoreToModel(await readGuitarPro(buffer), { showTab, tracks });
}

export function alphaTabScoreToModel(sc, { showTab = false, tracks = null } = {}) {
  const score = { title: sc.title || '', composer: sc.music || sc.artist || '', parts: [] };
  const mbs = sc.masterBars;
  // 반복 / 다른 결말(volta) 정보
  const mInfo = mbs.map((mb, i) => {
    const endings = [];
    for (let b = 0; b < 8; b++) if (mb.alternateEndings & (1 << b)) endings.push(b + 1);
    return {
      ts: { beats: mb.timeSignatureNumerator, beatType: mb.timeSignatureDenominator },
      key: { fifths: mb.keySignature, mode: mb.keySignatureType === 1 ? 'minor' : 'major' },
      repeatStart: !!mb.isRepeatStart, repeatEnd: mb.repeatCount > 0, repeatTimes: mb.repeatCount || 2,
      ending: endings.length ? endings : null,
      tempo: (mb.tempoAutomations || (mb.tempoAutomation ? [mb.tempoAutomation] : []))[0]?.value ?? (i === 0 ? sc.tempo : null),
      anacrusis: !!mb.isAnacrusis,
    };
  });
  mInfo.forEach((x, i) => {
    const prev = mInfo[i - 1]; const next = mInfo[i + 1];
    const same = (a, b) => a && b && a.join() === b.join();
    x.endingStart = x.ending && !same(prev?.ending, x.ending) ? x.ending : null;
    x.endingStop = !!x.ending && !same(next?.ending, x.ending);
  });

  let pid = 1;
  for (const [ti, track] of sc.tracks.entries()) {
    if (tracks && !tracks.includes(ti)) continue; // 고르지 않은 트랙
    // 음이 하나도 없는 빈 보표는 건너뜀 (다른 보표에 음이 있을 때)
    const hasNotes = (st) => st.bars.some((b) => b.voices.some((v) => v.beats.some((bt) => !bt.isRest && bt.notes.length)));
    const noteStaves = track.staves.filter(hasNotes);
    // 드럼: 타악기 보표이거나, 표준 드럼 채널(10번) 트랙
    const isDrum = (noteStaves.length ? noteStaves : track.staves).every((s) => s.isPercussion) || (track.playbackInfo?.primaryChannel === 9 && (track.percussionArticulations || []).length > 0);
    let staves = isDrum ? (noteStaves.length ? noteStaves.slice(0, 1) : track.staves.slice(0, 1)) : track.staves.filter((s) => !s.isPercussion);
    const arts = track.percussionArticulations || [];
    if (staves.some(hasNotes)) staves = staves.filter(hasNotes);
    const first = staves[0];
    const stringed = !isDrum && first.tuning && first.tuning.length > 0 && !first.isPercussion;
    const part = {
      id: `P${pid++}`, name: track.name || track.shortName || '', program: track.playbackInfo?.program ?? 24,
      staves: staves.length, transposeChromatic: 0, volume: 0.8, muted: false, measures: [],
    };
    if (stringed && staves.length === 1) {
      const tuning = [...first.tuning].reverse(); // 낮은 줄 → 높은 줄
      const inst = guessInstrument(tuning);
      if (!part.name) part.name = TAB_INSTRUMENTS[inst].name;
      const preset = TUNINGS[inst].find((t) => t.notes.join() === tuning.join());
      part.tab = { instrument: inst, tuningKey: preset?.key || 'custom', tuning, capo: first.capo || 0, show: showTab };
    }
    if (isDrum) { part.isDrum = true; part.program = 0; if (!part.name) part.name = '드럼'; }
    if (!part.name) part.name = `파트 ${pid - 1}`;
    const tieMap = new Map();
    const atNotes = new Map(); // alphaTab 음 → 우리 음 (슬라이드·해머링 짝 맞추기)
    mbs.forEach((mb, mi) => {
      const info = mInfo[mi];
      const m = {
        number: String(mi + 1), implicit: info.anacrusis, attrs: null, tempo: null, directions: [], harmonies: [], voices: {},
        repeatStart: info.repeatStart, repeatEnd: info.repeatEnd, repeatTimes: info.repeatTimes,
        ending: info.ending, endingStart: info.endingStart, endingStop: info.endingStop, barStyle: null,
      };
      const prev = mInfo[mi - 1];
      const attrs = {};
      if (isDrum) { if (mi === 0) attrs.key = { fifths: 0, mode: 'major' }; } else if (mi === 0 || prev.key.fifths !== info.key.fifths || prev.key.mode !== info.key.mode) attrs.key = info.key;
      if (mi === 0 || prev.ts.beats !== info.ts.beats || prev.ts.beatType !== info.ts.beatType) attrs.time = info.ts;
      if (mi === 0) {
        attrs.clefs = staves.map((st, si) => {
          if (isDrum) return { staff: 1, sign: 'percussion', line: null };
          if (part.tab) return { staff: 1, ...TAB_INSTRUMENTS[part.tab.instrument].clef };
          const bar = st.bars[0];
          const c = AT_CLEF[bar?.clef ?? 4] || AT_CLEF[4];
          const ott = bar?.clefOttava;
          return { staff: si + 1, ...c, octaveChange: ott === 1 ? -1 : ott === 3 ? 1 : 0 };
        });
      }
      if (Object.keys(attrs).length) m.attrs = attrs;
      // 도약 기호 (세뇨·코다·Fine·D.C.·D.S.) — 첫 파트에만
      if (score.parts.length === 0 && mb.directions?.size) {
        const DIR = { 0: 'fine', 1: 'segno', 3: 'coda', 5: 'dc', 6: 'dcCoda', 8: 'dcFine', 9: 'ds', 10: 'dsCoda', 12: 'dsFine', 17: 'toCoda' };
        const barLen = Math.round((info.ts.beats * 4 * M.TPQ) / info.ts.beatType);
        for (const d of mb.directions) {
          const nm = M.NAV_MARKS[DIR[d]];
          if (nm) m.directions.push({ tick: nm.end ? barLen : 0, staff: 1, xml: nm.xml });
        }
      }
      if (info.tempo && (mi === 0 || info.tempo !== mInfo.slice(0, mi).map((x) => x.tempo).filter(Boolean).pop())) {
        if (score.parts.length === 0) m.tempo = info.tempo;
      }
      staves.forEach((st, si) => {
        const bar = st.bars[mi];
        if (!bar) return;
        bar.voices.forEach((voice, vi) => {
          if (voice.isEmpty || !voice.beats.length) return;
          const list = [];
          let vpos = 0;
          for (const bt of voice.beats) {
            if (bt.isEmpty) continue;
            const grace = (bt.graceType || 0) !== 0;
            const dur = grace ? 0 : Math.round(bt.playbackDuration / 2);
            // 코드 이름
            const chName = vi === 0 && !grace ? bt.chord?.name : null;
            const ch = chName ? parseChord(chName) : null;
            if (ch && !m.harmonies.some((h) => h.tick === vpos)) m.harmonies.push({ tick: vpos, staff: si + 1, chord: ch });
            vpos += dur;
            const ev = {
              id: M.uid(), rest: bt.isRest || !bt.notes.length, hidden: false, grace, dur, staff: si + 1,
              type: AT_TYPES[bt.duration] || 'quarter', dots: bt.dots || 0,
              timeMod: bt.hasTuplet || (bt.tupletNumerator > 1 && bt.tupletNumerator !== bt.tupletDenominator)
                ? { actual: bt.tupletNumerator, normal: bt.tupletDenominator } : null,
              notes: [], lyricsXml: '', restNotationsXml: '',
            };
            if (!ev.rest && isDrum) {
              // 드럼: 소리 번호 → 드럼 악보 위치
              for (const n of bt.notes) {
                const a = arts[n.percussionArticulation];
                const gm = a?.outputMidiNumber ?? (n.percussionArticulation >= 27 && n.percussionArticulation <= 87 ? n.percussionArticulation : (n.fret >= 27 ? n.fret : 38));
                if (!ev.notes.some((x) => x.drum === gm)) ev.notes.push(M.drumNote(gm));
              }
              ev.notes.sort((x, y) => M.pitchToMidi(x) - M.pitchToMidi(y));
              if (!ev.notes.length) ev.rest = true;
            } else if (!ev.rest) {
              const nStr = st.tuning?.length || 0;
              const notes = [...bt.notes].sort((a, b) => a.realValue - b.realValue);
              for (const n of notes) {
                const fifths = info.key.fifths;
                const p = M.spellMidi(n.realValue, fifths, true);
                const note = { ...p, tieStart: false, tieStop: false, notationsXml: '' };
                if (nStr && n.fret >= 0) { note.string = nStr - n.string + 1; note.fret = n.fret; }
                // 연주 기법
                const t = {};
                if (n.hasBend && n.bendPoints?.length) t.bend = n.bendPoints.map((q) => [q.offset / 60, q.value / 2]); // 1/4음 → 반음
                const so = n.slideOutType;
                if (so === 1) t.slide = 'shift'; else if (so === 2) t.slide = 'legato'; else if (so === 3 || so === 6) t.slide = 'outUp'; else if (so === 4 || so === 5) t.slide = 'outDown';
                if (n.slideInType === 1) t.slideIn = 'below'; else if (n.slideInType === 2) t.slideIn = 'above';
                if (n.isHammerPullOrigin) t.hpo = true;
                if (n.hammerPullOrigin) t.hpd = true;
                const vib = n.vibrato || bt.vibrato || 0;
                if (vib) t.vib = vib;
                if (n.isPalmMute) t.pm = true;
                if (n.isLetRing) t.ring = true;
                if (n.isDead) t.dead = true;
                if (n.isGhost) t.ghost = true;
                if (n.harmonicType) t.harm = n.harmonicType === 1 ? 'N' : 'A';
                if (Object.keys(t).length) note.tech = t;
                atNotes.set(n, note);
                if (n.isTieDestination && n.tieOrigin && tieMap.has(n.tieOrigin)) {
                  note.tieStop = true;
                  const o = tieMap.get(n.tieOrigin);
                  o.tieStart = true;
                  // 붙임줄로 이어진 음은 철자를 같게
                  Object.assign(note, { step: o.step, alter: o.alter, octave: o.octave });
                }
                tieMap.set(n, note);
                ev.notes.push(note);
              }
              if (!ev.notes.length) ev.rest = true;
            }
            // 가사 ("가-"처럼 끝에 -가 붙으면 다음 음절로 이어짐)
            if (!ev.rest && bt.lyrics?.length) {
              bt.lyrics.forEach((t, k) => {
                const txt = String(t || '').trim();
                if (!txt) return;
                const cont = txt.endsWith('-');
                M.setLyric(ev, k + 1, cont ? txt.replace(/-+$/, '') : txt, cont ? 'begin' : 'single');
              });
            }
            list.push(ev);
          }
          if (list.length) m.voices[String(si * 4 + vi + 1)] = list;
        });
      });
      part.measures.push(m);
    });
    // 슬라이드 도착음·해머링 방향 표시
    for (const [an, our] of atNotes) {
      if (an.slideTarget && atNotes.has(an.slideTarget)) {
        const tg = atNotes.get(an.slideTarget);
        tg.tech = { ...(tg.tech || {}), slideStop: true };
      }
      if (an.hammerPullOrigin && atNotes.has(an.hammerPullOrigin)) {
        const o = atNotes.get(an.hammerPullOrigin);
        if (o.tech) o.tech.hpUp = an.fret > an.hammerPullOrigin.fret;
      }
    }
    score.parts.push(part);
  }
  if (!score.parts.length) throw new Error('악보로 바꿀 수 있는 트랙이 없습니다. (드럼 트랙만 있음)');
  M.normalizeScore(score);
  score.parts.forEach((part, pi) => part.measures.forEach((m, mi) => {
    const cap = M.measureCapacity(score, pi, mi);
    for (const list of Object.values(m.voices)) {
      const len = M.voiceLength(list);
      if (len < cap && !m.implicit) list.push(...M.makeRests(cap - len, list[0]?.staff || 1));
    }
  }));
  // 첫 파트에 템포가 없으면 다른 정보로
  if (!score.parts[0].measures[0].tempo) score.parts[0].measures[0].tempo = sc.tempo || 100;
  score.parts.forEach((p) => p.measures.forEach((m, i) => { if (i === p.measures.length - 1 && !m.repeatEnd) m.barStyle = 'light-heavy'; }));
  assignFrets(score);
  return score;
}
