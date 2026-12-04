// 스코어메이트 — 메인 앱
import * as LA from './localapi.js'; // 휴대폰 앱: 서버 요청을 기기 안에서 처리 (가장 먼저)
import * as M from './model.js';
import { Player, INSTRUMENTS, instrumentForProgram, buildTimeline, exportMidi, loopTicks, ACCOMP_INST } from './player.js';
import * as T from './tab.js';
import * as S from './store.js';
import { Fretboard, positionFor } from './fretboard.js';
import { Tuner, noteInfo } from './tuner.js';
import * as C from './chords.js';
import * as TR from './transcribe.js';
import * as HM from './harmony.js';
import { detectClickLatency } from './latency.js';
import { icon as ICO, noteGlyph, applyIcons } from './icons.js';

const { OpenSheetMusicDisplay, PointF2D } = window.opensheetmusicdisplay;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));

const DUR_KEYS = { 1: '64th', 2: '32nd', 3: '16th', 4: 'eighth', 5: 'quarter', 6: 'half', 7: 'whole' };
const DUR_LABEL = { whole: '온음표', half: '2분음표', quarter: '4분음표', eighth: '8분음표', '16th': '16분음표', '32nd': '32분음표', '64th': '64분음표', breve: '겹온음표' };

const state = {
  score: null,
  history: [],
  future: [],
  sel: null,
  inputMode: false,
  dur: { type: 'quarter', dots: 0 },
  zoom: window.innerWidth < 600 ? 0.7 : 1,
  zoomFit: (() => { try { return localStorage.getItem('sm.zoomFit') !== '0'; } catch (e) { return true; } })(), // A4 한 쪽이 화면에 꽉 차게
  index: null,
  timeline: null,
  tempoScale: 1,
  pausedTick: null,
  rendering: false,
  serverOmr: null,
  fileName: '악보',
  pageFormat: (() => { try { return localStorage.getItem('sm.page') || 'A4_P'; } catch (e) { return 'A4_P'; } })(),
  accomp: (() => { try { return localStorage.getItem('sm.accomp') || 'off'; } catch (e) { return 'off'; } })(),
  chordStrip: (() => { try { return localStorage.getItem('sm.chordStrip') === '1'; } catch (e) { return false; } })(),
  tabDefaultShow: (() => { try { return localStorage.getItem('sm.tabView') === 'both'; } catch (e) { return false; } })(),
};

const player = new Player();
let osmd;

// ───────────────────────── 렌더링 ─────────────────────────

// 그리기 요청 모으기: 그리는 중에 또 고치면 끝난 뒤 한 번만 더 그림 (연달아 고칠 때 빠르게)
let renderBusy = null;
let renderPending = null;
async function render(opts = {}) {
  if (renderBusy) { renderPending = { ...(renderPending || {}), ...opts }; return renderBusy; }
  renderBusy = (async () => {
    try {
      await renderOnce(opts);
      while (renderPending) { const o = renderPending; renderPending = null; await renderOnce(o); }
    } finally { renderBusy = null; }
  })();
  return renderBusy;
}

async function renderOnce({ keepScroll = true } = {}) {
  const box = $('#score');
  if (state.zoomFit && !photo.on) {
    const z = fitZoom();
    if (z) { state.zoom = z; $('#zoomVal').textContent = `${Math.round(z * 100)}%`; }
  }
  const scrollTop = $('#scoreWrap').scrollTop;
  if (state.score.parts.some((p) => p.tab)) T.assignFrets(state.score); // 타브 줄/프렛 갱신
  // 큰 악보는 지금 보는 구간만 그림 (빠르게)
  let vr = viewRange();
  if (vr && state.sel && (state.sel.m < vr.from || state.sel.m >= vr.to)) { state.viewFrom = state.sel.m; vr = viewRange(); }
  state.vr = vr;
  state.viewOff = vr ? vr.from : 0;
  updateViewBar();
  const xml = M.exportMusicXML(vr ? M.sliceScore(state.score, vr.from, vr.to) : state.score);
  state.rendering = true;
  try {
    applyScoreFont();
    // 악보 내용이 그대로면(확대·용지만 바뀜) 다시 읽지 않고 그리기만
    if (xml !== state.lastXml || !osmd.GraphicSheet) { await osmd.load(xml); state.lastXml = xml; }
    osmd.zoom = state.zoom * (state.score.layout?.staffScale || 1);
    applyPageLayout();
    osmd.render();
    decoratePages();
  } catch (e) {
    console.error(e);
    toast('악보를 그리는 중 문제가 생겼습니다: ' + e.message, 'error');
  }
  state.rendering = false;
  state.timeline = null;
  buildIndex();
  highlightSelection();
  drawLoopOverlay();
  scheduleAutosave();
  if (keepScroll) $('#scoreWrap').scrollTop = scrollTop;
  box.classList.toggle('input-mode', state.inputMode);
  updatePanels();
  renderChordStrip();
  placeLyricBox();
  drawSuspects();
  drawLowNotes();
  updateProgressDecor();
}

// ───── 용지(쪽) 설정: 기본 A4 세로 ─────
const PAGE_WIDTH = { A4_P: 794, A4_L: 1123, Letter_P: 816, Letter_L: 1056 }; // 화면 100%일 때 쪽 너비(px)
function applyPageLayout() {
  const fmt = state.pageFormat || 'A4_P';
  const paged = fmt !== 'Endless';
  const el = $('#score');
  el.classList.toggle('paged', paged);
  // 쪽 너비를 고정해야 확대·축소해도 한 줄에 들어가는 마디 수가 종이처럼 그대로
  // 종이처럼: 확대하면 쪽 자체가 커지고(옆으로도 움직임) 한 줄 마디 수는 그대로
  const pagePx = paged ? `${Math.round((PAGE_WIDTH[fmt] || 794) * state.zoom)}px` : '';
  el.style.maxWidth = pagePx;
  el.style.width = pagePx;
  el.style.minWidth = pagePx;
  if (osmd.rules && osmd.__fmt !== fmt) { osmd.setOptions({ pageFormat: fmt }); osmd.__fmt = fmt; }
  // 한 줄에 N마디: 마디 폭을 고정해서 N마디가 꼭 들어가게 (줄 바꿈은 악보 파일에 함께 넣음)
  const r = osmd.EngravingRules;
  const per = M.perLine(state.score);
  if (r) {
    r.FixedMeasureWidth = per > 0;
    if (per > 0) {
      const widthPx = paged ? (PAGE_WIDTH[fmt] || 794) * state.zoom : el.clientWidth;
      const units = widthPx / (10 * osmd.zoom);
      r.FixedMeasureWidthFixedValue = Math.max(4, ((units - r.PageLeftMargin - r.PageRightMargin - 9) / per) * 0.86);
    }
  }
}
function setPageFormat(fmt) {
  state.pageFormat = fmt;
  try { localStorage.setItem('sm.page', fmt); } catch (e) { /* 저장 불가 */ }
  render({ keepScroll: false });
  toast(fmt === 'Endless' ? '끝없이 이어서 보기' : `${$('#pageFmt').selectedOptions[0]?.textContent || fmt} 용지로 보기`);
}

// 마디가 그려진 쪽의 SVG (A4 등 쪽 나눔이면 쪽마다 따로 그려짐)
function pageSvgOf(gm) {
  const svgs = $$('#score svg');
  if (svgs.length <= 1) return svgs[0];
  const pages = osmd.GraphicSheet?.MusicPages || [];
  const i = pages.indexOf(gm?.ParentMusicSystem?.Parent);
  return svgs[i >= 0 ? i : 0];
}

// 누른 곳에서 가장 가까운 음표 (누른 쪽 안에서만 찾음)
function nearestNoteAt(cx, cy) {
  const svgs = $$('#score svg');
  if (!svgs.length) return null;
  let pi = 0;
  svgs.forEach((s, i) => { const r = s.getBoundingClientRect(); if (cy >= r.top && cy <= r.bottom) pi = i; });
  const r = svgs[pi].getBoundingClientRect();
  const unit = 10 * osmd.zoom;
  const x = (cx - r.left) / unit; const y = (cy - r.top) / unit;
  const pages = osmd.GraphicSheet.MusicPages;
  const page = svgs.length > 1 ? pages[pi] : null;
  let best = null; let bestD = 7; // 7칸(줄 간격 약 7개)보다 멀면 빈 곳
  osmd.GraphicSheet.MeasureList.forEach((row, mi) => (row || []).forEach((gm, staffIdx) => {
    if (!gm || (page && gm.ParentMusicSystem?.Parent !== page)) return;
    for (const se of gm.staffEntries) for (const gve of se.graphicalVoiceEntries) for (const gn of gve.notes) {
      const p = gn.PositionAndShape?.AbsolutePosition;
      if (!p) continue;
      const d = Math.abs(p.x - x) + Math.abs(p.y - y);
      if (d < bestD) { bestD = d; best = { gn, mi, staffIdx }; }
    }
  }));
  return best;
}

const keyOf = (mi, staff, tick, pitch) => `${mi}|${staff}|${Math.round(tick)}|${pitch}`;

// OSMD 그래픽 음표 ↔ 모델 이벤트 대응표
function buildIndex() {
  const score = state.score;
  const modelMap = new Map(); // key → sel
  let staffBase = 0;
  score.parts.forEach((part, p) => {
    part.measures.forEach((m, mi) => {
      for (const [v, list] of Object.entries(m.voices)) {
        let pos = 0;
        list.forEach((ev, i) => {
          if (!ev.hidden && !ev.grace) {
            const st = staffBase + ev.staff - 1;
            if (ev.rest) modelMap.set(keyOf(mi, st, pos, 'r'), { p, m: mi, v, i, n: 0 });
            else {
              ev.notes.forEach((n, ni) => {
                modelMap.set(keyOf(mi, st, pos, M.pitchToMidi(n)), { p, m: mi, v, i, n: ni });
                // 타브 보표의 같은 음도 같은 음표로 연결
                if (M.showsTab(part)) modelMap.set(keyOf(mi, staffBase + part.staves, pos, M.pitchToMidi(n)), { p, m: mi, v, i, n: ni });
              });
            }
          }
          pos += ev.dur;
        });
      }
    });
    staffBase += part.staves + (M.showsTab(part) ? 1 : 0);
  });

  const gMap = new Map(); // key → [GraphicalNote]
  const gs = osmd.GraphicSheet;
  if (gs) {
    const off = state.viewOff || 0;
    gs.MeasureList.forEach((row, mi0) => {
      const mi = mi0 + off;
      (row || []).forEach((gm, staffIdx) => {
        if (!gm) return;
        for (const se of gm.staffEntries) {
          for (const gve of se.graphicalVoiceEntries) {
            for (const gn of gve.notes) {
              const k = gKey(gn, mi, staffIdx);
              if (!k) continue;
              if (!gMap.has(k)) gMap.set(k, []);
              gMap.get(k).push(gn);
            }
          }
        }
      });
    });
  }
  state.index = { modelMap, gMap };
}

function gKey(gn, mi, staffIdx) {
  const sn = gn.sourceNote;
  if (!sn || sn.ParentVoiceEntry?.IsGrace) return null;
  const ts = sn.ParentVoiceEntry?.Timestamp?.RealValue ?? 0;
  const tick = ts * 4 * M.TPQ;
  const pitch = sn.isRest() ? 'r' : sn.halfTone + 12;
  return keyOf(mi, staffIdx, tick, pitch);
}

function eventKeys(sel) {
  const score = state.score;
  const ev = M.getEvent(score, sel);
  if (!ev) return [];
  let staffBase = 0;
  for (let i = 0; i < sel.p; i++) staffBase += score.parts[i].staves + (M.showsTab(score.parts[i]) ? 1 : 0);
  const part = score.parts[sel.p];
  const pos = M.eventOffset(score, sel);
  const st = staffBase + ev.staff - 1;
  if (ev.rest) return [{ k: keyOf(sel.m, st, pos, 'r'), ni: 0 }];
  const out = ev.notes.map((n, ni) => ({ k: keyOf(sel.m, st, pos, M.pitchToMidi(n)), ni }));
  if (M.showsTab(part)) ev.notes.forEach((n, ni) => out.push({ k: keyOf(sel.m, staffBase + part.staves, pos, M.pitchToMidi(n)), ni }));
  return out;
}

function highlightSelection() {
  $$('.sel-note').forEach((el) => el.classList.remove('sel-note', 'sel-main'));
  try { drawSelMeasure(); } catch (e) { /* 그리는 중 */ }
  if (typeof fbShowSelection === 'function') fbShowSelection();
  if (!state.sel || !state.index) return;
  if (state.range) {
    for (const { sel } of rangeEvents()) {
      for (const { k } of eventKeys(sel)) for (const gn of state.index.gMap.get(k) || []) gn.getSVGGElement?.()?.classList.add('sel-note');
    }
  }
  const keys = eventKeys(state.sel);
  keys.forEach(({ k, ni }) => {
    for (const gn of state.index.gMap.get(k) || []) {
      const g = gn.getSVGGElement?.();
      if (g) {
        g.classList.add('sel-note');
        if (ni === (state.sel.n || 0)) g.classList.add('sel-main');
      }
    }
  });
}

// ───────────────────────── 선택 / 클릭 ─────────────────────────

function onScoreClick(e) {
  if (document.body.classList.contains('perform')) {
    const r = $('#scoreWrap').getBoundingClientRect();
    return turnPage(e.clientX < r.left + r.width * 0.35 ? -1 : 1);
  }
  if (state.rendering || !osmd.GraphicSheet) return;
  // 입력 모드: 음표가 아닌 오선 자리를 누르면 그 높이의 음을 넣음
  if (state.inputMode && !e.shiftKey) {
    const near = nearestNoteAt(e.clientX, e.clientY);
    // 음표 머리 바로 위를 누른 경우만 '음표 고르기' (기둥·빈 자리는 새 음 넣기)
    const onNote = near && (() => {
      const svgs = $$('#score svg'); const pg = near.gn.parentVoiceEntry?.parentStaffEntry?.parentMeasure;
      const sr = pageSvgOf(pg).getBoundingClientRect(); const u = 10 * osmd.zoom;
      const a = near.gn.PositionAndShape.AbsolutePosition;
      return svgs.length && Math.abs((e.clientX - sr.left) / u - a.x) < 0.9 && Math.abs((e.clientY - sr.top) / u - a.y) < 0.45;
    })();
    if (!onNote && staffClickInput(e.clientX, e.clientY)) return;
  }
  const hit = nearestNoteAt(e.clientX, e.clientY);
  if (!hit) { setSel(null); return; }
  const gn = hit.gn;
  let found = state.index.modelMap.get(gKey(gn, hit.mi + (state.viewOff || 0), hit.staffIdx));
  if (!found) {
    // 대체 경로: 마디 번호로 찾기
    const sm = gn.sourceNote?.SourceMeasure;
    const mi = sm ? osmd.Sheet.SourceMeasures.indexOf(sm) : -1;
    const staffIdx = gn.sourceNote?.ParentStaff?.idInMusicSheet ?? 0;
    if (mi >= 0) found = state.index.modelMap.get(gKey(gn, mi + (state.viewOff || 0), staffIdx));
  }
  if (found && e.shiftKey && setRange(found)) return;
  if (found) {
    state.range = null;
    setSel(found);
    if (!player.playing) previewSel();
    if (!player.playing) state.pausedTick = null;
  }
}

function setSel(sel) {
  state.sel = sel;
  if (sel) syncOriginal(sel.m);
  if (sel && state.vr && (sel.m < state.vr.from || sel.m >= state.vr.to)) { render(); return; }
  highlightSelection();
  updateStatus();
}

function previewSel() {
  const note = state.sel && M.selectedNote(state.score, state.sel);
  if (!note) return;
  const part = state.score.parts[state.sel.p];
  player.preview(partInstrument(part).key, M.pitchToMidi(note) + part.transposeChromatic).catch(() => {});
}

const DRUM_INST = { key: 'drums', name: '드럼 (합성음)', program: -1, group: '드럼' };
function partInstrument(part) {
  if (part.isDrum) return DRUM_INST;
  return INSTRUMENTS.find((i) => i.key === part.instrumentKey) || instrumentForProgram(part.program);
}

// ───────────────────────── 편집 ─────────────────────────

function commit(label) {
  if (state.sel) { const ev = M.getEvent(state.score, state.sel); ev?.notes?.forEach((n) => { if (n.low) delete n.low; }); }
  state.dirty = true;
  state.lastCommitAt = Date.now();
  state.history.push({ s: JSON.stringify({ score: state.score, sel: state.sel }), label: label || '', at: Date.now() });
  if (state.history.length > 200) state.history.shift();
  state.future = [];
  if (label) status(label);
}
function undo() {
  if (!state.history.length) return toast('되돌릴 작업이 없습니다.');
  const h = undoSteps(1);
  if (h?.label) status(`되돌림: ${h.label}`);
}
function redo() {
  if (!state.future.length) return toast('다시 실행할 작업이 없습니다.');
  const h = state.future.pop();
  state.history.push({ s: JSON.stringify({ score: state.score, sel: state.sel }), label: h.label, at: Date.now() });
  const s = JSON.parse(h.s);
  state.score = s.score; state.sel = s.sel;
  if (h.label) status(`다시 실행: ${h.label}`);
  render();
}

function requireSel() {
  if (!state.sel) { toast('먼저 악보에서 음표나 쉼표를 클릭해 선택해 주세요.'); return false; }
  return true;
}

function curKey(sel) {
  return state.score.parts[sel.p].measures[sel.m].key?.fifths ?? 0;
}

function clefCenter(sel) {
  const part = state.score.parts[sel.p];
  const ev = M.getEvent(state.score, sel);
  let sign = 'G';
  for (let mi = 0; mi <= sel.m; mi++) {
    const c = part.measures[mi].attrs?.clefs?.find((x) => x.staff === (ev?.staff || 1));
    if (c) sign = c.sign;
  }
  return sign === 'F' ? 50 : sign === 'C' ? 60 : 71;
}

// 기준음과 가장 가까운 옥타브에 음 이름 배치
function pitchFromLetter(step, sel) {
  const fifths = curKey(sel);
  const alter = M.keyAlter(step, fifths);
  // 기준: 바로 앞 음표 (없으면 음자리표 중심)
  let ref = null;
  let s = { ...sel };
  for (let k = 0; k < 64 && s; k++) {
    const ev = M.getEvent(state.score, s);
    if (ev && !ev.rest && k > 0) { ref = M.pitchToMidi(ev.notes[0]); break; }
    s = M.nextSel(state.score, s, -1);
  }
  if (ref == null) ref = clefCenter(sel);
  let best = null;
  for (let oct = 0; oct <= 8; oct++) {
    const p = { step, alter, octave: oct };
    const d = Math.abs(M.pitchToMidi(p) - ref);
    if (!best || d < best.d) best = { p, d };
  }
  return best.p;
}

function enterPitch(pitch, { chord = false } = {}) {
  if (!requireSel()) return;
  const score = state.score;
  if (chord && state.inputMode) {
    // 입력 모드의 화음 추가는 방금 입력한 음에 더함
    const prev = M.nextSel(score, state.sel, -1, false);
    const pev = prev && M.getEvent(score, prev);
    if (pev && !pev.rest) {
      commit();
      if (pitch.fromLetter) {
        const top = Math.max(...pev.notes.map(M.pitchToMidi));
        while (M.pitchToMidi(pitch) <= top) pitch.octave++;
        while (M.pitchToMidi(pitch) - 12 > top) pitch.octave--;
      }
      delete pitch.fromLetter;
      const same = pitch.string ? pev.notes.findIndex((n) => n.string === pitch.string) : -1;
      if (same >= 0) pev.notes[same] = { ...pev.notes[same], ...pitch };
      else if (!pev.notes.some((n) => M.pitchToMidi(n) === M.pitchToMidi(pitch))) {
        pev.notes.push({ ...pitch, tieStart: false, tieStop: false, notationsXml: '' });
      }
      pev.notes.sort((a, b) => M.pitchToMidi(a) - M.pitchToMidi(b));
      previewPitch(pitch, prev);
      render();
      return;
    }
  }
  const ev = M.getEvent(score, state.sel);
  if (!chord) delete pitch.fromLetter;
  commit();
  if (chord && ev && !ev.rest) {
    if (pitch.fromLetter) {
      // 화음 추가는 맨 위 음보다 높은 가장 가까운 옥타브로 (MuseScore 방식)
      const top = Math.max(...ev.notes.map(M.pitchToMidi));
      while (M.pitchToMidi(pitch) <= top) pitch.octave++;
      while (M.pitchToMidi(pitch) - 12 > top) pitch.octave--;
    }
    delete pitch.fromLetter;
    const same = pitch.string ? ev.notes.findIndex((n) => n.string === pitch.string) : -1;
    if (same >= 0) ev.notes[same] = { ...ev.notes[same], ...pitch };
    else if (!ev.notes.some((n) => M.pitchToMidi(n) === M.pitchToMidi(pitch))) {
      ev.notes.push({ ...pitch, tieStart: false, tieStop: false, notationsXml: '' });
    }
    ev.notes.sort((a, b) => M.pitchToMidi(a) - M.pitchToMidi(b));
    state.sel.n = ev.notes.findIndex((n) => M.pitchToMidi(n) === M.pitchToMidi(pitch));
  } else if (state.inputMode) {
    const ne = applyTuplet(M.makeNoteEvent(pitch, state.dur.type, state.dur.dots, ev.staff));
    const r = M.overwriteEvent(score, state.sel, ne);
    if (r.clipped) toast('마디에 남은 길이에 맞게 음표를 줄였습니다.');
    const prevSel = { ...state.sel };
    const nx = M.nextSel(score, state.sel, 1, true);
    state.sel = nx || prevSel;
    M.refreshTimes(score);
    previewPitch(pitch, prevSel);
    render();
    return;
  } else if (ev.rest) {
    ev.rest = false; ev.measureRest = false;
    if (ev.type === 'whole' && ev.dur !== M.TYPE_TICKS.whole) {
      const r = M.makeRests(ev.dur)[0]; ev.type = r.type; ev.dots = r.dots;
    }
    ev.notes = [{ ...pitch, tieStart: false, tieStop: false, notationsXml: '' }];
    state.sel.n = 0;
  } else {
    const idx = Math.min(state.sel.n || 0, ev.notes.length - 1);
    ev.notes[idx] = { ...ev.notes[idx], ...pitch };
  }
  previewPitch(pitch, state.sel);
  render();
}

function previewPitch(pitch, sel) {
  const part = state.score.parts[sel.p];
  player.preview(partInstrument(part).key, M.pitchToMidi(pitch) + part.transposeChromatic).catch(() => {});
}

function enterRest() {
  if (!requireSel()) return;
  const ev = M.getEvent(state.score, state.sel);
  commit();
  if (state.inputMode) {
    M.overwriteEvent(state.score, state.sel, applyTuplet(M.makeRestEvent(state.dur.type, state.dur.dots, ev.staff)));
    state.sel = M.nextSel(state.score, state.sel, 1, true) || state.sel;
  } else {
    ev.rest = true; ev.notes = [];
  }
  render();
}

function deleteSel() {
  if (!requireSel()) return;
  const ev = M.getEvent(state.score, state.sel);
  if (ev.rest) return;
  commit();
  if (ev.notes.length > 1) {
    ev.notes.splice(state.sel.n || 0, 1);
    state.sel.n = 0;
  } else {
    ev.rest = true; ev.notes = [];
  }
  render();
}

function shiftPitch(semis) {
  if (!requireSel()) return;
  const ev = M.getEvent(state.score, state.sel);
  if (!ev || ev.rest) return;
  commit();
  const fifths = curKey(state.sel);
  const targets = state.inputMode || ev.notes.length === 1 ? [state.sel.n || 0] : ev.notes.map((_, i) => i);
  for (const i of targets) {
    const n = ev.notes[i];
    if (Math.abs(semis) === 12) n.octave += Math.sign(semis);
    else Object.assign(n, M.spellMidi(M.pitchToMidi(n) + semis, fifths, semis > 0));
  }
  previewPitch(ev.notes[targets[0]], state.sel);
  render();
}

function setAccidental(alter) {
  if (!requireSel()) return;
  const ev = M.getEvent(state.score, state.sel);
  if (!ev || ev.rest) return;
  commit();
  const n = ev.notes[state.sel.n || 0];
  n.alter = alter;
  previewPitch(n, state.sel);
  render();
}

function setDuration(type, dots = state.dur.dots) {
  state.dur = { type, dots };
  updatePanels();
  if (!state.sel || state.inputMode) { updateStatus(); return; }
  const ev = M.getEvent(state.score, state.sel);
  if (!ev) return;
  commit();
  const ne = { ...M.clone(ev), id: M.uid(), dur: M.durTicks(type, dots), type, dots };
  const r = M.overwriteEvent(state.score, state.sel, ne);
  if (!r.ok) { state.history.pop(); return toast('이 위치에는 그 길이를 넣을 수 없습니다.'); }
  if (r.clipped) toast('마디에 남은 길이에 맞게 줄였습니다.');
  render();
}

function toggleDot() {
  const dots = state.dur.dots ? 0 : 1;
  if (state.sel && !state.inputMode) {
    const ev = M.getEvent(state.score, state.sel);
    if (ev) return setDuration(ev.type, ev.dots ? 0 : 1);
  }
  state.dur.dots = dots;
  updatePanels(); updateStatus();
}

function toggleTie() {
  if (!requireSel()) return;
  const score = state.score;
  if (state.inputMode) {
    // 입력 모드: 방금 입력한 음과 같은 음을 현재 자리에 넣고 붙임줄로 연결
    const prevSel = M.nextSel(score, state.sel, -1, false);
    const pev = prevSel && M.getEvent(score, prevSel);
    if (!pev || pev.rest) return toast('붙임줄을 이을 앞 음표가 없습니다.');
    commit();
    const cur = M.getEvent(score, state.sel);
    const ne = M.makeNoteEvent({ step: 'C', alter: 0, octave: 4 }, state.dur.type, state.dur.dots, cur.staff);
    ne.notes = pev.notes.map((n) => ({ step: n.step, alter: n.alter, octave: n.octave, tieStart: false, tieStop: true, notationsXml: '' }));
    pev.notes.forEach((n) => { n.tieStart = true; });
    M.overwriteEvent(score, state.sel, ne);
    state.sel = M.nextSel(score, state.sel, 1, true) || state.sel;
    render();
    return;
  }
  const ev = M.getEvent(score, state.sel);
  if (!ev || ev.rest) return;
  const nx = M.nextSel(score, state.sel, 1, false);
  const nev = nx && M.getEvent(score, nx);
  commit();
  const n = ev.notes[state.sel.n || 0];
  const midi = M.pitchToMidi(n);
  if (n.tieStart) {
    n.tieStart = false;
    const t = nev?.notes.find((x) => M.pitchToMidi(x) === midi);
    if (t) t.tieStop = false;
  } else {
    if (state.inputMode || !nev || nev.rest || !nev.notes.some((x) => M.pitchToMidi(x) === midi)) {
      // 다음 자리에 같은 음을 만들어 붙임줄 연결 (MuseScore 방식)
      if (!nx) { state.history.pop(); return toast('붙임줄을 이을 다음 음이 없습니다.'); }
      if (!nev || nev.rest || !nev.notes.some((x) => M.pitchToMidi(x) === midi)) {
        const ne = M.makeNoteEvent({ step: n.step, alter: n.alter, octave: n.octave }, state.inputMode ? state.dur.type : ev.type, state.inputMode ? state.dur.dots : ev.dots, ev.staff);
        M.overwriteEvent(score, nx, ne);
      }
    }
    const target = M.getEvent(score, nx).notes.find((x) => M.pitchToMidi(x) === midi);
    n.tieStart = true;
    if (target) target.tieStop = true;
    if (state.inputMode) state.sel = M.nextSel(score, nx, 1, true) || nx;
  }
  render();
}

function moveSel(dir) {
  if (!state.sel) {
    const v = Object.keys(state.score.parts[0].measures[0].voices)[0];
    return setSel({ p: 0, m: 0, v, i: 0, n: 0 });
  }
  const nx = M.nextSel(state.score, state.sel, dir, false);
  if (nx) { setSel(nx); if (!state.inputMode) previewSel(); }
}

function moveChordNote(dir) {
  if (!state.sel) return;
  const ev = M.getEvent(state.score, state.sel);
  if (!ev || ev.notes.length < 2) return;
  state.sel.n = Math.max(0, Math.min(ev.notes.length - 1, (state.sel.n || 0) + dir));
  highlightSelection(); updateStatus(); previewSel();
}

// 다른 보표/파트로 선택 이동
function moveStaff(dir) {
  if (!state.sel) return;
  const score = state.score;
  const flat = [];
  score.parts.forEach((part, p) => {
    const m = part.measures[state.sel.m];
    const byStaff = {};
    for (const v of Object.keys(m.voices)) {
      const st = m.voices[v][0]?.staff || 1;
      if (!byStaff[st]) byStaff[st] = v;
    }
    Object.keys(byStaff).sort().forEach((st) => flat.push({ p, v: byStaff[st] }));
  });
  const cur = flat.findIndex((x) => x.p === state.sel.p && x.v === state.sel.v);
  const nx = flat[cur + dir];
  if (!nx) return;
  const pos = M.eventOffset(score, state.sel);
  const list = score.parts[nx.p].measures[state.sel.m].voices[nx.v];
  let acc = 0; let i = 0;
  for (; i < list.length - 1; i++) { if (acc + list[i].dur > pos) break; acc += list[i].dur; }
  setSel({ p: nx.p, m: state.sel.m, v: nx.v, i, n: 0 });
}

// ───────────────────────── 마디 편집 ─────────────────────────

function selMeasure() { return state.sel ? state.sel.m : state.score.parts[0].measures.length - 1; }

function measureOp(op) {
  const score = state.score;
  commit();
  const mi = selMeasure();
  if (op === 'append') { M.appendMeasure(score); toast('마지막에 마디를 추가했습니다.'); }
  if (op === 'insert') { M.insertMeasure(score, state.sel ? mi : 0); if (state.sel) state.sel = null; toast(`${mi + 1}번째 마디 앞에 마디를 넣었습니다.`); }
  if (op === 'delete') {
    if (!state.sel) { state.history.pop(); return toast('지울 마디의 음표를 먼저 선택해 주세요.'); }
    if (!M.deleteMeasure(score, mi)) { state.history.pop(); return toast('마지막 남은 마디는 지울 수 없습니다.'); }
    state.sel = null;
  }
  if (op === 'volta1' || op === 'volta2' || op === 'voltaClear') { state.history.pop(); return setVolta(op === 'volta1' ? 1 : op === 'volta2' ? 2 : 0); }
  if (op === 'repeatStart') score.parts.forEach((p) => { p.measures[mi].repeatStart = !p.measures[mi].repeatStart; });
  if (op === 'repeatEnd') score.parts.forEach((p) => { p.measures[mi].repeatEnd = !p.measures[mi].repeatEnd; });
  if (op === 'clear') {
    score.parts.forEach((p) => {
      const m = p.measures[mi];
      const cap = M.measureCapacity(score, score.parts.indexOf(p), mi);
      const staffs = new Set(Object.values(m.voices).flatMap((l) => l.map((e) => e.staff)));
      m.voices = {};
      for (const s of [...staffs].sort()) m.voices[String((s - 1) * 4 + 1)] = M.makeRests(cap, s);
    });
    state.sel = null;
  }
  render();
}

function setMeasureAttr(kind) {
  const score = state.score;
  const mi = selMeasure();
  commit();
  if (kind === 'key') {
    const fifths = Number($('#mKey').value);
    score.parts.forEach((p) => { const m = p.measures[mi]; m.attrs = { ...(m.attrs || {}), key: { fifths, mode: $('#mKeyMode').value } }; });
    toast(`${mi + 1}마디부터 ${M.keyName(fifths, $('#mKeyMode').value)}(으)로 바꿨습니다. (음 높이는 그대로)`);
  }
  if (kind === 'time') {
    const [beats, beatType] = $('#mTime').value.split('/').map(Number);
    score.parts.forEach((p, pi) => {
      const m = p.measures[mi];
      m.attrs = { ...(m.attrs || {}), time: { beats, beatType } };
      M.refreshTimes(score);
      // 다음 박자표 변경 전까지 마디 내용을 새 길이에 맞춤
      for (let k = mi; k < p.measures.length; k++) {
        if (k > mi && p.measures[k].attrs?.time) break;
        const cap = M.timeTicks({ beats, beatType });
        const mm = p.measures[k];
        mm.implicit = false;
        for (const [v, list] of Object.entries(mm.voices)) {
          const staff = list[0]?.staff || 1;
          const allRest = list.every((e) => e.rest);
          if (allRest) { mm.voices[v] = M.makeRests(cap, staff); continue; }
          let acc = 0; const out = [];
          for (const e of list) {
            if (acc >= cap) break;
            if (acc + e.dur > cap) { out.push(...M.makeRests(cap - acc, staff)); acc = cap; break; }
            out.push(e); acc += e.dur;
          }
          if (acc < cap) out.push(...M.makeRests(cap - acc, staff));
          mm.voices[v] = out;
        }
      }
    });
    state.sel = null;
    toast(`${mi + 1}마디부터 ${beats}/${beatType} 박자로 바꿨습니다.`);
  }
  if (kind === 'tempo') {
    const bpm = Number($('#mTempo').value);
    if (!(bpm > 10 && bpm < 400)) { state.history.pop(); return toast('템포는 10~400 사이로 입력해 주세요.'); }
    score.parts[0].measures[mi].tempo = bpm;
    score.parts[0].measures[mi].tempoSrc = 'user';
    for (const p of score.parts) {
      const m = p.measures[mi];
      // 기존 메트로놈 표시/템포 정보 제거 (말로 된 빠르기표는 유지)
      m.directions = m.directions.filter((d) => !(d.tick === 0 && (/<metronome/.test(d.xml) || d.tempo)));
      for (const d of m.directions) if (d.tick === 0) d.xml = d.xml.replace(/\s+tempo="[^"]*"/g, '');
      if (p !== score.parts[0]) m.tempo = null;
    }
    toast(`${mi + 1}마디 템포를 ♩=${bpm}(으)로 설정했습니다.`);
  }
  M.refreshTimes(score);
  render();
}

// ───────────────────────── 전조 ─────────────────────────

function doTranspose(semis, deltaFifths = null) {
  if (player.playing) stopPlay();
  commit();
  M.transposeScore(state.score, semis, deltaFifths);
  const k = M.mainKey(state.score);
  toast(`${semis > 0 ? '+' : ''}${semis}반음 전조 → ${M.keyName(k.fifths, k.mode)}`);
  render();
}

function transposeToKey() {
  const from = M.mainKey(state.score).fifths;
  const to = Number($('#tKey').value);
  const dir = $('#tDir').value;
  const semis = M.semitonesForKey(from, to, dir);
  if (semis === 0 && from === to) return toast('이미 같은 조성입니다.');
  doTranspose(semis, to - from);
}

// ───────────────────────── 연주 ─────────────────────────

function getTimeline() {
  if (!state.timeline) state.timeline = buildTimeline(state.score, { tempoScale: state.tempoScale, accomp: state.accomp });
  return state.timeline;
}

function playParts() {
  const off = !!(sync.kind && sync.mute);
  const extra = state.accomp && state.accomp !== 'off' && !off ? [{ key: ACCOMP_INST[state.accomp], volume: 0.55, muted: false, solo: false, pan: 0.15, reverb: 0.25 }] : [];
  return [...state.score.parts.map((p) => ({ key: partInstrument(p).key, volume: p.volume ?? 0.8, muted: off || !!p.muted, solo: !!p.solo, pan: p.pan || 0, reverb: p.reverb ?? 0.15 })), ...extra];
}

// ───── 연습: 구간 반복 · 속도 트레이너 · 카운트인 ─────
const practice = state.practice = {
  a: null, b: null, // 악보 마디 번호(0부터)
  loopOn: false,
  countIn: false,
  trainer: { on: false, start: 60, target: 100, step: 5, every: 1 },
};
try { Object.assign(practice.trainer, JSON.parse(localStorage.getItem('sm.trainer') || '{}')); practice.countIn = localStorage.getItem('sm.countIn') === '1'; } catch (e) { /* 저장 불가 */ }

function loopRange(tl) {
  if (practice.loopOn && practice.a != null) {
    const a = Math.min(practice.a, practice.b ?? practice.a);
    const b = Math.max(practice.a, practice.b ?? practice.a);
    return loopTicks(tl, a, b);
  }
  if (practice.trainer.on) return { startTick: 0, endTick: tl.totalTicks }; // 구간이 없으면 곡 전체를 반복
  return null;
}

function trainerPct(n) {
  const t = practice.trainer;
  const pct = t.start + Math.floor(n / Math.max(1, t.every)) * t.step;
  return t.step >= 0 ? Math.min(t.target, pct) : Math.max(t.target, pct);
}

// 재생 차례 번호 — 소리를 불러오는 사이 정지·악보 바꾸기가 있으면 그 재생은 시작하지 않음
let playGen = 0;
let playLoading = false;
function cancelPendingPlay() {
  playGen++;
  if (!playLoading) return;
  playLoading = false;
  player.stop();
  $('#btnPlay').classList.remove('loading');
  setPlayBtn(false);
}
function setPlayBtn(on) {
  $('#btnPlay').innerHTML = on ? ICON.pause : ICON.play;
  $('#btnPlay').title = on ? '일시정지 (Space)' : '재생 (Space)';
  $('#btnPlay').setAttribute('aria-label', on ? '일시정지' : '재생');
}
async function togglePlay() {
  if (player.playing) { pausePlay(); return; }
  if (playLoading) { cancelPendingPlay(); status('재생 취소'); return; } // 불러오는 중에 한 번 더 누르면 취소
  if (photo.pending) { toast('아직 사진 속 음표를 읽고 있어요. 조금만 기다려 주세요.'); return; }
  if (practice.trainer.on && state.pausedTick == null) { state.tempoScale = trainerPct(0) / 100; state.timeline = null; syncTempoUI(); }
  const tl = getTimeline();
  let from = state.pausedTick ?? 0;
  if (state.pausedTick == null && state.sel) {
    const seg = tl.segs.find((s) => s.mi === state.sel.m);
    if (seg) from = seg.start + M.eventOffset(state.score, state.sel);
  }
  const loop = loopRange(tl);
  const gen = ++playGen;
  playLoading = true;
  $('#btnPlay').classList.add('loading');
  status('악기 소리를 불러오는 중…');
  try {
    player.horizon = state.vr ? 3 : 0.25; // 구간을 넘겨 다시 그리는 동안 소리가 끊기지 않게 미리 예약
    osmd.cursor.show();
    osmd.cursor.reset();
    await player.play(tl, playParts(), from, {
      loop,
      countIn: practice.countIn && state.pausedTick == null,
      onWrap: (n) => {
        if (!practice.trainer.on) return null;
        const pct = trainerPct(n);
        if (Math.round(state.tempoScale * 100) === pct) return null;
        state.tempoScale = pct / 100;
        state.timeline = buildTimeline(state.score, { tempoScale: state.tempoScale, accomp: state.accomp });
        setTimeout(() => { syncTempoUI(); toast(`속도 트레이너: ${pct}%${pct === practice.trainer.target ? ' (목표 도달! 🎉)' : ''}`); }, 0);
        return state.timeline;
      },
    });
    if (gen !== playGen) { if (player.playing) player.stop(); return; } // 그사이 정지·악보 바꾸기
    playLoading = false;
    setPlayBtn(true);
    state.playStatus = loop ? (practice.loopOn && practice.a != null ? `구간 반복 중 (${loopLabel()})` : '곡 전체 반복 중 (속도 트레이너)') : '연주 중';
    status(state.playStatus);
  } catch (e) {
    if (gen === playGen) toast(e.message, 'error');
  } finally {
    if (gen === playGen) { playLoading = false; $('#btnPlay').classList.remove('loading'); }
  }
}

function pausePlay() {
  if (rec.on) { rec.on = false; rec.mr?.stop(); $('#recBadge').hidden = true; }
  state.pausedTick = player.currentTick();
  cancelPendingPlay();
  player.stop();
  syncStop();
  setPlayBtn(false);
  $('#countBadge').hidden = true;
  status('일시정지');
}

function stopPlay() {
  if (rec.on) { rec.on = false; rec.mr?.stop(); $('#recBadge').hidden = true; }
  cancelPendingPlay();
  player.stop();
  syncStop();
  state.pausedTick = null;
  setPlayBtn(false);
  $('#countBadge').hidden = true;
  try { osmd.cursor.hide(); } catch (e) { /* */ }
  $('#progress').value = 0;
  setTimeout(fbShowSelection, 50);
  status('정지');
}

player.onEnd = () => stopPlay();
player.onTick = (tick, tlShown) => {
  const tl = tlShown || state.timeline;
  if (!tl) return;
  $('#progress').value = (tick / tl.totalTicks) * 1000;
  const sec = tl.tickToSec(tick);
  $('#time').textContent = `${fmt(sec)} / ${fmt(tl.totalSec)}`;
  if (photo.on) $('#pcTime').textContent = $('#time').textContent;
  let seg = tl.segs[0];
  for (const s of tl.segs) { if (s.start <= tick) seg = s; else break; }
  if (seg) { if (photo.on) photoTick(seg.mi, tick - seg.start); else cursorTo(seg.mi, tick - seg.start); }
  fbShowPlaying(tick, tl);
  syncTick(tick, tl);
};
player.onCount = (n, total) => {
  const b = $('#countBadge');
  if (!n) { b.hidden = true; status(state.playStatus || '연주 중'); return; }
  b.hidden = false;
  b.textContent = n;
  b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop');
  status(`카운트인 ${n}/${total}`);
};

const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function cursorTo(mi, offTicks) {
  if (state.vr) {
    if (state.rendering) return;
    if (mi < state.vr.from || mi >= state.vr.to) {
      // 다음 구간으로 넘김
      state.viewFrom = mi;
      const sel = state.sel; state.sel = null;
      render({ keepScroll: false }).then(() => { state.sel = sel; if (player.playing) { try { osmd.cursor.show(); } catch (e) { /* */ } } $('#scoreWrap').scrollTop = 0; });
      return;
    }
    mi -= state.vr.from;
  }
  const c = osmd.cursor;
  const sms = osmd.Sheet.SourceMeasures;
  const posOf = (it) => {
    const m = it.CurrentMeasureIndex;
    const abs = sms[m]?.AbsoluteTimestamp?.RealValue ?? 0;
    return [m, (it.currentTimeStamp.RealValue - abs) * 4 * M.TPQ];
  };
  const cmp = (a, b) => (a[0] - b[0]) || (a[1] - b[1]);
  const target = [mi, offTicks + 1];
  if (cmp(posOf(c.iterator), target) > 0) c.reset();
  for (let guard = 0; guard < 400; guard++) {
    const nx = c.iterator.clone();
    nx.moveToNext();
    if (nx.EndReached || cmp(posOf(nx), target) > 0) break;
    c.next();
  }
}

function seek(frac) {
  const tl = getTimeline();
  const tick = tl.totalTicks * frac;
  if (player.playing) { player.play(tl, playParts(), tick, { loop: loopRange(tl) }); } else { state.pausedTick = tick; osmd.cursor.show(); player.onTick(tick); }
}

function syncTempoUI() {
  $('#tempo').value = Math.round(state.tempoScale * 100);
  $('#tempoVal').textContent = `${Math.round(state.tempoScale * 100)}%`;
  updateStatus();
}

function setTempoScale(v) {
  state.tempoScale = v;
  $('#tempoVal').textContent = `${Math.round(v * 100)}%`;
  const wasPlaying = player.playing;
  const tick = wasPlaying ? player.currentTick() : state.pausedTick;
  state.timeline = null;
  if (wasPlaying) { const tl = getTimeline(); player.play(tl, playParts(), tick, { loop: loopRange(tl) }); }
  updateStatus();
}

// 구간 표시
function loopLabel() {
  if (practice.a == null) return '구간 없음';
  const a = Math.min(practice.a, practice.b ?? practice.a) + 1;
  const b = Math.max(practice.a, practice.b ?? practice.a) + 1;
  return a === b ? `${a}마디` : `${a}~${b}마디`;
}

function setLoopPoint(which) {
  if (!state.sel) return toast('먼저 악보에서 반복할 마디의 음표를 클릭하세요.');
  if (which === 'a') { practice.a = state.sel.m; if (practice.b == null || practice.b < practice.a) practice.b = state.sel.m; }
  else { practice.b = state.sel.m; if (practice.a == null || practice.a > practice.b) practice.a = state.sel.m; }
  practice.loopOn = true;
  updatePractice();
  restartIfPlaying();
  toast(`구간 반복: ${loopLabel()}`);
}

function clearLoop() {
  practice.a = null;
  practice.b = null;
  practice.loopOn = false;
  updatePractice();
  restartIfPlaying();
}

function updatePractice() {
  $('#loopInfo').textContent = loopLabel();
  const on = practice.loopOn && practice.a != null;
  $('#loopOn').checked = on;
  $('#btnLoopQuick').classList.toggle('active', on);
  setTimeout(updateProgressDecor, 0);
  $('#btnLoopQuick .lbl').textContent = on ? `구간 반복 ${loopLabel()}` : '구간 반복';
  $('#countInOn').checked = practice.countIn;
  $('#btnCountQuick').classList.toggle('active', practice.countIn);
  const t = practice.trainer;
  $('#trOn').checked = t.on;
  $('#trStart').value = t.start; $('#trTarget').value = t.target; $('#trStep').value = t.step; $('#trEvery').value = t.every;
  $('#btnTrainerQuick').classList.toggle('active', t.on);
  try { localStorage.setItem('sm.trainer', JSON.stringify(t)); localStorage.setItem('sm.countIn', practice.countIn ? '1' : '0'); } catch (e) { /* 저장 불가 */ }
  drawLoopOverlay();
}

// 구간을 악보 위에 반투명 띠로 표시
function drawLoopOverlay() {
  for (const el of $$('.loop-band')) el.parentNode.removeChild(el);
  if (!(practice.loopOn && practice.a != null) || !osmd?.GraphicSheet) return;
  const a = Math.min(practice.a, practice.b ?? practice.a);
  const b = Math.max(practice.a, practice.b ?? practice.a);
  if (!$('#score svg')) return;
  const box = $('#score').getBoundingClientRect();
  const unit = 10 * osmd.zoom;
  const rows = osmd.GraphicSheet.MeasureList;
  const off = state.viewOff || 0;
  for (let mi = Math.max(a, off); mi <= b && mi - off < rows.length; mi++) {
    const row = (rows[mi - off] || []).filter(Boolean);
    if (!row.length) continue;
    const sb = pageSvgOf(row[0]).getBoundingClientRect();
    const first = row[0].PositionAndShape; const last = row[row.length - 1].PositionAndShape;
    const x = first.AbsolutePosition.x + first.BorderLeft;
    const w = first.BorderRight - first.BorderLeft;
    // 보표 맨 윗줄(y)~맨 아래 보표의 아랫줄(+4) 기준으로 일정하게
    const y = first.AbsolutePosition.y - 1.5;
    const h = (last.AbsolutePosition.y + 4 + 1.5) - y;
    const d = document.createElement('div');
    d.className = 'loop-band';
    d.style.left = `${sb.left - box.left + x * unit}px`;
    d.style.top = `${sb.top - box.top + y * unit}px`;
    d.style.width = `${w * unit}px`;
    d.style.height = `${h * unit}px`;
    $('#score').appendChild(d);
  }
}

// ───────────────────────── 파일 ─────────────────────────

async function loadXmlText(xml, name = '악보', opts = {}) {
  const score = M.parseMusicXML(xml);
  if (opts.tab) {
    // 타브 인식 결과: 선택한 악기/조율/보기 방식 적용
    for (const p of score.parts) if (p.staves === 1) p.tab = { ...(p.tab || {}), ...opts.tab };
  }
  if (opts?.scan) { M.wordsToChords(score); if (!opts.tab) markSuspiciousNotes(score); }
  return loadScoreObject(score, name, { replace: !!opts.replace });
}

async function loadScoreObject(score, name = '악보', { replace = false } = {}) {
  stopPlay();
  if (photo.on && !photo.pending) setPhotoMode(false);
  if (replace && state.score) commit();
  else beginNewDoc(); // 지금 악보는 '열린 악보'에 그대로 두고 새로 열기
  state.dirty = true;
  state.docId = `doc-${Date.now()}`; // 새 문서 (보관함용 번호)
  hideStart(true);
  state.score = score;
  state.sel = null;
  state.viewFrom = 0;
  // 원본 사진: 바로 연주(사진을 먼저 띄움)나 같은 악보 바꾸기일 때만 이어 쓰고, 새 악보는 비워 둠 (전 악보 사진은 그 탭 것)
  const keepOrig = replace || (state.fromScan && photo.pending);
  state.suspectOn = !!state.fromScan;
  state.fromScan = false;
  if (!keepOrig) { state.orig = null; $('#btnOrig').hidden = true; toggleOriginal(false); }
  state.fileName = name.replace(/\.(musicxml|xml|mxl|pdf|png|jpe?g|tiff?|gp|gpx|gp3|gp4|gp5)$/i, '');
  if (!score.title) score.title = state.fileName;
  await render({ keepScroll: false });
  $('#scoreWrap').scrollTop = 0;
  updatePhotoBtn();
  loadPhotos();
  renderTabs();
}

async function readMxl(buf) {
  const zip = await window.JSZip.loadAsync(buf);
  let path = null;
  const cont = zip.file('META-INF/container.xml');
  if (cont) {
    const c = await cont.async('string');
    const mm = c.match(/full-path="([^"]+)"/);
    if (mm) path = mm[1];
  }
  if (!path) path = Object.keys(zip.files).find((f) => /\.(xml|musicxml)$/i.test(f) && !f.startsWith('META-INF'));
  if (!path) throw new Error('MXL 파일 안에서 악보를 찾지 못했습니다.');
  return zip.file(path).async('string');
}

// ═════════════════════ 2차: 지판 · 타브 입력 · 기법 · 잇단음표 · 범위 선택 ═════════════════════

const DEFAULT_TUNING = [40, 45, 50, 55, 59, 64];
let fb = null;

// 지판에 보여줄 파트: 선택한 파트가 현악기면 그 파트, 아니면 첫 현악기 파트
function fbPartIndex() {
  const parts = state.score.parts;
  if (state.sel && parts[state.sel.p]?.tab) return state.sel.p;
  const i = parts.findIndex((p) => p.tab);
  return i >= 0 ? i : (state.sel ? state.sel.p : 0);
}
function fbTuning(pi) {
  const part = state.score.parts[pi];
  return { tuning: part?.tab?.tuning || DEFAULT_TUNING, capo: part?.tab?.capo || 0 };
}
function fbVisible() { return document.body.classList.contains('show-fb'); }

function fbShowSelection() {
  if (!fb || !fbVisible() || player.playing) return;
  const pi = fbPartIndex();
  const { tuning, capo } = fbTuning(pi);
  fb.setTuning(tuning, capo);
  const marks = [];
  const add = (ev, kind) => {
    if (!ev || ev.rest) return;
    for (const n of ev.notes) {
      const pos = n.string && n.fret != null ? { string: n.string, fret: n.fret } : positionFor(M.pitchToMidi(n), tuning, capo);
      if (pos) marks.push({ ...pos, kind });
    }
  };
  if (state.sel && state.sel.p === pi) add(M.getEvent(state.score, state.sel), 'sel');
  fb.show(marks);
  fb.setCursor(state.tabInput.on ? state.tabInput.string : null);
}

function fbShowPlaying(tick, tl) {
  if (!fb || !fbVisible() || !tl) return;
  const pi = fbPartIndex();
  const { tuning, capo } = fbTuning(pi);
  fb.setTuning(tuning, capo);
  const part = state.score.parts[pi];
  const marks = [];
  for (const n of tl.notes) {
    if (n.start > tick) break;
    if (n.part !== pi || n.end <= tick) continue;
    const pos = n.string && n.fret != null ? { string: n.string, fret: n.fret } : positionFor(n.midi - (part?.transposeChromatic || 0), tuning, capo);
    if (pos) marks.push({ ...pos, kind: 'play' });
  }
  fb.show(marks);
}

function toggleFretboard(force) {
  const on = force ?? !fbVisible();
  document.body.classList.toggle('show-fb', on);
  $('#btnFb').classList.toggle('active', on);
  if (on) { document.body.classList.add('no-kb'); $('#btnKb').classList.remove('active'); fbShowSelection(); }
  try { localStorage.setItem('sm.fb', on ? '1' : '0'); } catch (e) { /* 저장 불가 */ }
}

// 지판을 눌러 입력: 그 줄·프렛의 음
function fretPick(s, f, shift) {
  const pi = fbPartIndex();
  const { tuning, capo } = fbTuning(pi);
  const midi = tuning[tuning.length - s] + capo + f;
  const part = state.score.parts[pi];
  if (!state.sel) { player.preview(partInstrument(part).key, midi).catch(() => {}); return; }
  if (state.tabInput.on) { state.tabInput.string = s; }
  const pitch = { ...M.spellMidi(midi, curKey(state.sel), true), string: s, fret: f };
  enterPitch(pitch, { chord: shift });
}

// ───── 타브 입력: 숫자 = 프렛, ↑↓ = 줄 ─────
state.tabInput = { on: false, string: 1, buf: '', timer: null };

function toggleTabInput(force) {
  const on = force ?? !state.tabInput.on;
  if (on) {
    if (!requireSel()) return;
    const part = state.score.parts[state.sel.p];
    if (part.staves !== 1) return toast('타브 입력은 한 줄 보표 파트(기타·베이스 등)에서 쓸 수 있어요.');
    if (!part.tab) { commit(); part.tab = T.makeTab(part.program >= 32 && part.program <= 39 ? 'bass' : 'guitar', 'standard', 0, true); render(); }
    else if (!part.tab.show) { part.tab.show = true; render(); }
    if (!fbVisible()) toggleFretboard(true);
  }
  state.tabInput.on = on;
  $('#btnTabInput').classList.toggle('active', on);
  fbShowSelection();
  updateStatus();
  toast(on ? 'TAB 입력: 숫자 = 프렛 번호, ↑↓ = 줄 고르기, Alt+1~7 = 음표 길이' : 'TAB 입력 끔');
}

function tabDigit(d, chord) {
  const ti = state.tabInput;
  clearTimeout(ti.timer);
  ti.buf += d;
  const commitFret = () => {
    const fret = Number(ti.buf);
    ti.buf = '';
    if (!state.sel) return;
    const part = state.score.parts[state.sel.p];
    const tuning = part.tab?.tuning || DEFAULT_TUNING;
    const capo = part.tab?.capo || 0;
    const s = Math.min(ti.string, tuning.length);
    const midi = tuning[tuning.length - s] + capo + fret;
    enterPitch({ ...M.spellMidi(midi, curKey(state.sel), true), string: s, fret }, { chord });
  };
  // 1·2로 시작하면 두 자리(10~24)일 수 있어 잠깐 기다림
  if (ti.buf.length >= 2 || !['1', '2'].includes(ti.buf)) commitFret();
  else ti.timer = setTimeout(commitFret, 650);
}

function moveTabString(dir) {
  const part = state.sel && state.score.parts[state.sel.p];
  const n = part?.tab?.tuning.length || 6;
  state.tabInput.string = Math.max(1, Math.min(n, state.tabInput.string + dir));
  fbShowSelection();
  updateStatus();
}

// ───── 연주 기법 넣기/빼기 ─────
function techTargets() {
  if (state.range) return rangeEvents().map((x) => x.sel);
  return state.sel ? [state.sel] : [];
}

function toggleTech(kind) {
  const sels = techTargets().filter((s) => { const ev = M.getEvent(state.score, s); return ev && !ev.rest; });
  if (!sels.length) return toast('먼저 음표를 선택해 주세요.');
  commit();
  const score = state.score;
  const first = M.getEvent(score, sels[0]).notes[0];
  const t0 = first.tech || {};
  const turnOn = {
    bend: !(t0.bend && Math.max(...t0.bend.map((p) => p[1])) >= 1.9),
    bendHalf: !(t0.bend && Math.abs(Math.max(...t0.bend.map((p) => p[1])) - 1) < 0.1),
    hp: !t0.hpo, slide: !t0.slide, vib: !t0.vib, pm: !t0.pm, ring: !t0.ring, harm: !t0.harm, dead: !t0.dead, ghost: !t0.ghost,
  }[kind];
  for (const sel of sels) {
    const ev = M.getEvent(score, sel);
    const nx = M.nextSel(score, sel, 1, false);
    const nev = nx && M.getEvent(score, nx);
    for (const n of ev.notes) {
      const t = n.tech = n.tech || {};
      const partner = nev && !nev.rest ? (nev.notes.find((x) => x.string && x.string === n.string) || nev.notes[0]) : null;
      switch (kind) {
        case 'bend': if (turnOn) t.bend = [[0, 0], [0.35, 2], [1, 2]]; else delete t.bend; break;
        case 'bendHalf': if (turnOn) t.bend = [[0, 0], [0.35, 1], [1, 1]]; else delete t.bend; break;
        case 'hp':
          if (turnOn) {
            if (!partner) break;
            t.hpo = true; t.hpUp = M.pitchToMidi(partner) > M.pitchToMidi(n);
            partner.tech = { ...(partner.tech || {}), hpd: true };
          } else { delete t.hpo; delete t.hpUp; if (partner?.tech) delete partner.tech.hpd; }
          break;
        case 'slide':
          if (turnOn) { t.slide = partner ? 'legato' : 'outDown'; if (partner) partner.tech = { ...(partner.tech || {}), slideStop: true }; }
          else { delete t.slide; if (partner?.tech) delete partner.tech.slideStop; }
          break;
        case 'harm': if (turnOn) t.harm = 'N'; else delete t.harm; break;
        case 'vib': if (turnOn) t.vib = 1; else delete t.vib; break;
        default: if (turnOn) t[kind] = true; else delete t[kind];
      }
      if (!Object.keys(t).length) delete n.tech;
      if (partner?.tech && !Object.keys(partner.tech).length) delete partner.tech;
    }
  }
  const names = { bend: '벤딩', bendHalf: '반음 벤딩', hp: '해머링/풀링', slide: '슬라이드', vib: '비브라토', pm: '팜뮤트', ring: '렛링', harm: '하모닉스', dead: '데드노트', ghost: '고스트노트' };
  toast(`${names[kind]} ${turnOn ? '넣음' : '뺌'} (${sels.length}개 음표)`);
  render();
}

// ───── 잇단음표 · 꾸밈음 · 2성부 ─────
const SMALLER = { whole: 'half', half: 'quarter', quarter: 'eighth', eighth: '16th', '16th': '32nd', '32nd': '64th' };
function applyTuplet(ev) {
  if (!state.tuplet) return ev;
  ev.dur = Math.round((ev.dur * 2) / 3);
  ev.timeMod = { actual: 3, normal: 2 };
  ev.keepTuplet = true;
  return ev;
}

function toggleTriplet() {
  if (state.inputMode) {
    state.tuplet = state.tuplet ? null : 3;
    $('#btnTriplet').classList.toggle('active', !!state.tuplet);
    toast(state.tuplet ? `셋잇단 입력: 지금 길이(${DUR_LABEL[state.dur.type]})로 3개를 넣으면 한 묶음이 돼요.` : '셋잇단 입력 끔');
    return;
  }
  if (!requireSel()) return;
  const ev = M.getEvent(state.score, state.sel);
  const small = SMALLER[ev.type];
  if (!small || ev.timeMod || ev.dur % 3) return toast('이 음표는 셋잇단으로 나눌 수 없어요.');
  commit();
  const each = ev.dur / 3;
  const mk = (keep) => ({ ...M.clone(ev), id: M.uid(), dur: each, type: small, dots: 0, timeMod: { actual: 3, normal: 2 }, rest: keep ? ev.rest : true, notes: keep ? M.clone(ev.notes) : [], measureRest: false });
  const list = state.score.parts[state.sel.p].measures[state.sel.m].voices[state.sel.v];
  list.splice(state.sel.i, 1, mk(true), mk(false), mk(false));
  toast('셋잇단음표로 나눴어요. 나머지 두 자리에 음을 넣어 주세요.');
  render();
}

function toggleGrace() {
  if (!requireSel()) return;
  const list = state.score.parts[state.sel.p].measures[state.sel.m].voices[state.sel.v];
  const ev = list[state.sel.i];
  if (!ev || ev.rest) return toast('꾸밈음은 음표 앞에 붙일 수 있어요.');
  commit();
  const prev = list[state.sel.i - 1];
  if (prev && prev.grace) {
    list.splice(state.sel.i - 1, 1);
    state.sel.i -= 1;
    toast('꾸밈음을 뺐어요.');
  } else {
    const n0 = ev.notes[0];
    const p = M.spellMidi(M.pitchToMidi(n0) + 2, curKey(state.sel), true);
    const g = { ...M.makeNoteEvent(p, 'eighth', 0, ev.staff), grace: true, dur: 0, graceSlash: true };
    list.splice(state.sel.i, 0, g);
    state.sel.i += 1;
    toast('꾸밈음(한 음 위)을 넣었어요. 음 높이는 저장 후 MusicXML에서 바꾸거나, 지우고 다시 넣을 수 있어요.');
  }
  render();
}

function toggleVoice2() {
  if (!requireSel()) return;
  const score = state.score;
  const m = score.parts[state.sel.p].measures[state.sel.m];
  const ev = M.getEvent(score, state.sel);
  const staff = ev.staff || 1;
  const v1 = String((staff - 1) * 4 + 1);
  const v2 = String((staff - 1) * 4 + 2);
  const target = state.sel.v === v2 ? v1 : v2;
  const pos = M.eventOffset(score, state.sel);
  if (!m.voices[target]) {
    commit();
    m.voices[target] = M.makeRests(M.measureCapacity(score, state.sel.p, state.sel.m), staff);
  }
  const list = m.voices[target];
  let acc = 0; let i = 0;
  for (; i < list.length - 1; i++) { if (acc + list[i].dur > pos) break; acc += list[i].dur; }
  state.sel = { ...state.sel, v: target, i, n: 0 };
  $('#btnVoice2').classList.toggle('active', target === v2);
  toast(target === v2 ? '2성부 입력: 아래 성부(기둥 아래)에 음을 넣어요.' : '1성부로 돌아왔어요.');
  render();
}

// ───── 범위 선택 · 복사 · 붙여넣기 ─────
state.range = null;
state.clip = null;

function rangeEvents() {
  const r = state.range;
  if (!r) return [];
  const part = state.score.parts[r.p];
  let [a, b] = [r.a, r.b];
  if (a.m > b.m || (a.m === b.m && a.i > b.i)) [a, b] = [b, a];
  const out = [];
  for (let m = a.m; m <= b.m; m++) {
    const list = part.measures[m]?.voices[r.v] || [];
    const i0 = m === a.m ? a.i : 0;
    const i1 = m === b.m ? b.i : list.length - 1;
    for (let i = i0; i <= i1 && i < list.length; i++) {
      if (list[i].hidden || list[i].grace) continue;
      out.push({ sel: { p: r.p, m, v: r.v, i, n: 0 }, ev: list[i] });
    }
  }
  return out;
}

function setRange(toSel) {
  if (!state.sel || !toSel || toSel.p !== state.sel.p || toSel.v !== state.sel.v) return false;
  state.range = { p: state.sel.p, v: state.sel.v, a: { m: state.sel.m, i: state.sel.i }, b: { m: toSel.m, i: toSel.i } };
  highlightSelection(); updateStatus();
  return true;
}

function extendRange(dir) {
  if (!state.sel) return;
  const from = state.range ? { ...state.sel, m: state.range.b.m, i: state.range.b.i } : state.sel;
  const nx = M.nextSel(state.score, from, dir, false);
  if (nx) setRange(nx);
}

function clearRange() { if (state.range) { state.range = null; highlightSelection(); updateStatus(); } }

function copyRange(cut = false) {
  const items = state.range ? rangeEvents() : (state.sel ? [{ sel: state.sel, ev: M.getEvent(state.score, state.sel) }] : []);
  if (!items.length) return toast('복사할 음표를 선택해 주세요. (Shift+클릭으로 범위 선택)');
  state.clip = items.map((x) => M.clone(x.ev));
  if (cut) {
    commit();
    for (const { ev } of items) { ev.rest = true; ev.notes = []; }
    render();
  }
  toast(`${items.length}개 ${cut ? '잘라냄' : '복사함'} — 붙여넣을 자리의 음표를 클릭하고 Ctrl+V`);
}

function pasteClip() {
  if (!state.clip?.length) return toast('먼저 복사(Ctrl+C)해 주세요.');
  if (!requireSel()) return;
  commit();
  const score = state.score;
  let cur = { ...state.sel };
  const staff = M.getEvent(score, cur)?.staff || 1;
  let clipped = 0;
  for (const src of state.clip) {
    const ev = { ...M.clone(src), id: M.uid(), staff, keepTuplet: !!src.timeMod };
    const r = M.overwriteEvent(score, cur, ev);
    if (!r.ok) { clipped++; continue; }
    if (r.clipped) clipped++;
    const nx = M.nextSel(score, cur, 1, true);
    if (!nx) break;
    cur = nx;
  }
  state.range = null;
  state.sel = cur;
  M.refreshTimes(score);
  toast(`${state.clip.length}개 붙여넣음${clipped ? ` (마디에 맞게 ${clipped}개 조정)` : ''}`);
  render();
}

function deleteRange() {
  commit();
  for (const { ev } of rangeEvents()) { ev.rest = true; ev.notes = []; }
  render();
}

function shiftRange(semis) {
  commit();
  for (const { sel, ev } of rangeEvents()) {
    if (ev.rest) continue;
    for (const n of ev.notes) {
      if (Math.abs(semis) === 12) n.octave += Math.sign(semis);
      else Object.assign(n, M.spellMidi(M.pitchToMidi(n) + semis, curKey(sel), semis > 0));
    }
  }
  render();
}


// ═════════════════════ 3차: 튜너 · 보관함 · 내보내기 · MIDI ═════════════════════

// ───── 튜너 ─────
let tuner = null;
async function openTuner() {
  showModal('#tunerDlg');
  const pi = fbPartIndex();
  const { tuning } = fbTuning(pi);
  const names = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
  $('#tnStrings').innerHTML = [...tuning].reverse().map((m, i) => `<span data-m="${m}">${i + 1}번 ${names[m % 12]}${Math.floor(m / 12) - 1}</span>`).join('');
  $('#tnNote').textContent = '…';
  $('#tnInfo').textContent = '마이크 권한을 허용해 주세요';
  try {
    tuner = new Tuner({
      onUpdate: (f) => {
        if (!f) { $('#tnInfo').textContent = '소리를 내 주세요 (줄 하나씩)'; return; }
        const a4 = Number($('#tnA4').value) || 440;
        const ni = noteInfo(f, a4);
        $('#tnNote').textContent = `${ni.name}${ni.octave}`;
        $('#tnInfo').textContent = `${f.toFixed(1)} Hz · ${ni.cents > 0 ? '+' : ''}${ni.cents} 센트${Math.abs(ni.cents) <= 5 ? ' · 딱 맞아요 ✓' : ni.cents < 0 ? ' · 조금 낮아요 (조이세요)' : ' · 조금 높아요 (푸세요)'}`;
        const needle = $('#tnNeedle');
        needle.style.left = `${50 + Math.max(-50, Math.min(50, ni.cents))}%`;
        needle.classList.toggle('ok', Math.abs(ni.cents) <= 5);
        $$('#tnStrings span').forEach((el) => el.classList.toggle('on', Number(el.dataset.m) === ni.midi));
      },
    });
    await tuner.start();
  } catch (e) {
    $('#tnInfo').textContent = `마이크를 쓸 수 없어요: ${e.message || e.name}. Safari 설정 → 웹사이트 → 마이크에서 localhost를 허용해 주세요.`;
  }
}
function stopTuner() { if (tuner) { tuner.stop(); tuner = null; } }

// ───── 보관함 ─────
async function openLibrary() {
  showModal('#libDlg');
  await renderLibrary();
}
async function renderLibrary() {
  const list = await S.libList();
  const qv = ($('#libSearch').value || '').trim().toLowerCase();
  $('#libWhere').textContent = LA.STANDALONE ? '이 기기 안에 저장돼요. 컴퓨터로 옮기려면 더 보기 → 컴퓨터로 보내기.' : S.libWhere === 'server' ? '이 컴퓨터에 저장돼요.' : '지금은 이 브라우저 안에만 저장돼요. (스코어메이트가 켜지면 자동으로 옮겨져요)';
  const items = list.filter((x) => !qv || `${x.title} ${x.parts}`.toLowerCase().includes(qv));
  const box = $('#libList');
  if (!items.length) { box.innerHTML = `<p class="muted">${list.length ? '찾는 악보가 없어요.' : '아직 보관한 악보가 없어요. 편집하면 자동으로 여기에 기록돼요.'}</p>`; return; }
  const fmtD = (t) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  box.innerHTML = items.map((x) => `<div class="lib-item" data-id="${x.id}">
      <div class="lib-main"><b>${escHtml(x.title)}</b><span class="muted small">${escHtml(x.parts || '')} · ${x.measures}마디 · ${fmtD(x.updatedAt)}</span></div>
      <button class="chip" data-act="open">열기</button><button class="chip danger" data-act="del">삭제</button></div>`).join('');
  box.querySelectorAll('.lib-item').forEach((row) => {
    const id = row.dataset.id;
    row.querySelector('[data-act=open]').onclick = async () => {
      const item = await S.libGet(id);
      if (!item) return;
      closeModal();
      await openStoredDoc(item.score, item.title, id);
    };
    row.querySelector('[data-act=del]').onclick = async () => {
      if (!confirm(`"${row.querySelector('b').textContent}"을(를) 보관함에서 지울까요?`)) return;
      await S.libDel(id); renderLibrary();
    };
  });
}

// ───── 내보내기 ─────
function openExport() {
  $('#exParts').innerHTML = state.score.parts.map((p, i) => `<label class="check"><input type="checkbox" value="${i}" checked> ${escHtml(p.name || `파트 ${i + 1}`)}</label>`).join('');
  showModal('#exportDlg');
}
async function exportWav() {
  closeModal();
  stopPlay();
  await showBusy('소리 파일(WAV) 만드는 중…', '악기 소리 준비', '곡 길이에 따라 몇 초~1분 정도 걸려요.');
  try {
    const tl = buildTimeline(state.score, { tempoScale: state.tempoScale });
    await busyStep(`소리 계산 중 (${fmt(tl.totalSec)} 분량)`);
    const blob = await player.renderWav(tl, playParts());
    download(`${safeName()}.wav`, blob);
    toast(`WAV 파일을 만들었어요 (${(blob.size / 1048576).toFixed(1)}MB). 음악 앱·휴대폰에서 바로 들을 수 있어요.`, 'ok');
  } catch (e) { toast(`소리 파일을 만들지 못했어요: ${e.message}`, 'error'); } finally { hideBusy(); }
}
async function exportGp() {
  closeModal();
  await showBusy('Guitar Pro 파일 만드는 중…', '변환 중');
  try {
    const { exportGuitarPro } = await import('./gpexport.js');
    const bytes = await exportGuitarPro(state.score);
    download(`${safeName()}.gp`, new Blob([bytes], { type: 'application/octet-stream' }));
    toast('Guitar Pro(.gp) 파일로 저장했어요. (각 보표의 첫 성부만 들어가요)', 'ok');
  } catch (e) { toast(e.message, 'error'); } finally { hideBusy(); }
}
// 고른 파트만 인쇄 (나머지는 잠시 숨김)
async function printParts() {
  const pick = $$('#exParts input:checked').map((c) => Number(c.value));
  if (!pick.length) return toast('인쇄할 파트를 골라 주세요.');
  closeModal();
  const full = state.score;
  const sel = state.sel;
  const wasAll = state.viewAll;
  state.printing = true; // 인쇄용으로 일부 파트만 그리는 동안 자동 저장 멈춤
  clearTimeout(autosaveTimer);
  if (state.vr) { state.viewAll = true; await showBusy('인쇄용으로 악보 전체를 그리는 중…', '큰 악보라 잠시 걸려요'); }
  if (pick.length < full.parts.length) {
    state.score = { ...full, parts: pick.map((i) => full.parts[i]) };
    state.sel = null;
  }
  if (state.score !== full || state.viewAll !== wasAll) await render({ keepScroll: false });
  hideBusy();
  let restored = false;
  const restore = async () => {
    if (restored) return;
    restored = true;
    window.removeEventListener('afterprint', restore);
    const need = state.score !== full || state.viewAll !== wasAll;
    state.score = full; state.sel = sel; state.viewAll = wasAll;
    state.printing = false;
    if (need) await render();
  };
  window.addEventListener('afterprint', restore);
  setTimeout(() => window.print(), 300);
  setTimeout(restore, 60000); // afterprint가 오지 않는 경우 대비
}

// ───── MIDI 불러오기 ─────
async function openMidiFile(file) {
  await showBusy(`"${file.name}" 여는 중…`, 'MIDI 분석 중', '박자를 16분음표(또는 셋잇단) 단위로 맞춰 악보로 바꿔요.');
  try {
    const { importMidi } = await import('./midiimport.js');
    const score = importMidi(await file.arrayBuffer(), file.name.replace(/\.midi?$/i, ''));
    await busyStep(`악보 그리는 중 (${score.parts.length}개 파트 · ${score.parts[0].measures.length}마디)`);
    await loadScoreObject(score, file.name);
    toast(`MIDI를 악보로 바꿨어요. (${score.parts.length}개 파트) 박자가 어긋난 곳은 고쳐 주세요.`, 'ok');
  } catch (e) { toast(e.message, 'error'); } finally { hideBusy(); }
}

// ───── 트랙 고르기 (Guitar Pro) ─────
function chooseTracks(tracks, name) {
  return new Promise((resolve) => {
    const box = $('#trackList');
    box.innerHTML = tracks.map((t) => `<label class="track ${t.drum ? 'drum' : ''}"><input type="checkbox" value="${t.index}" ${!t.notes ? '' : 'checked'}>
      <span class="tname">${escHtml(t.name)}</span><span class="tkind">${t.kind} · 음 ${t.notes}개</span></label>`).join('');
    $('#trackFile').textContent = name;
    showModal('#trackDlg');
    modalCloseHook = () => resolve(null); // X·Esc·바깥 눌러 닫아도 '취소'로
    const done = (v) => { modalCloseHook = null; closeModal(); resolve(v); };
    $('#trackAll').onclick = () => $$('#trackList input').forEach((c) => { c.checked = true; });
    $('#trackNone').onclick = () => $$('#trackList input').forEach((c) => { c.checked = false; });
    $('#trackCancel').onclick = () => done(null);
    $('#trackOk').onclick = () => {
      const pick = $$('#trackList input:checked').map((c) => Number(c.value));
      if (!pick.length) return toast('열 트랙을 하나 이상 골라 주세요.');
      done(pick);
    };
  });
}
const escHtml = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ───── 자동 저장 · 복구 ─────
let autosaveTimer = null;
// 마지막으로 저장한 내용의 지문 (악보마다) — 바뀐 게 없으면 다시 쓰지 않음
const savedSig = new Map();
function scoreSig(score = state.score) {
  let str; try { str = JSON.stringify(score) + '|' + (state.fileName || ''); } catch (e) { return null; }
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return `${str.length}:${h >>> 0}`;
}
const needsSave = () => !!state.score && savedSig.get(state.docId || '') !== scoreSig();
let autosaveFailAt = 0;
function markDirty() { state.dirty = true; scheduleAutosave(); }
function scheduleAutosave() {
  if (!state.dirty) return;
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(runAutosave, 1200);
}
async function runAutosave() {
  if (!state.dirty || !state.score || state.printing) return;
  const doc = state.docId || '';
  const sig = scoreSig();
  if (sig && savedSig.get(doc) === sig) return; // 바뀐 게 없음
  const ok = await S.kvSet('autosave', { score: state.score, fileName: state.fileName, docId: state.docId, savedAt: Date.now() });
  const libOk = state.docId ? await saveToLibrary(true) : true;
  persistTabs();
  if (ok && libOk) {
    if (sig) savedSig.set(doc, sig);
    autosaveFailAt = 0;
    $('#saveInfo').textContent = `자동 저장됨 ${new Date().toTimeString().slice(0, 5)}`;
  } else {
    $('#saveInfo').textContent = '자동 저장 못 함';
    if (Date.now() - autosaveFailAt > 60000) {
      autosaveFailAt = Date.now();
      toast('자동 저장을 하지 못했어요. 기기 저장 공간이 부족한지 확인하고, 중요한 악보는 [저장]으로 내보내 두세요.', 'error', 7000);
    }
  }
}

// ───── 창을 내려놓았다 돌아와도 그대로 ─────
// 브라우저가 메모리를 아끼려고 뒤에 있는 탭을 다시 불러오는 경우가 있음 →
// 같은 탭이면 묻지 않고 직전 화면(악보·위치·확대·선택)을 그대로 되살림
function saveUiState() {
  try {
    sessionStorage.setItem('sm.ui', JSON.stringify({
      docId: state.docId, zoom: state.zoom, viewFrom: state.vr?.from ?? state.viewFrom ?? 0, tempoScale: state.tempoScale,
      sel: state.sel, scrollTop: $('#scoreWrap').scrollTop, savedAt: Date.now(),
    }));
  } catch (e) { /* 저장 불가 */ }
}
async function flushAutosave() {
  clearTimeout(autosaveTimer);
  persistTabs(true);
  if (!state.dirty || !state.score || state.printing) return;
  await S.kvSet('autosave', { score: state.score, fileName: state.fileName, docId: state.docId, savedAt: Date.now() });
}

// ═════════ 열린 악보: 여러 악보를 열어 두고 자유롭게 오가기 ═════════
// 새로 열거나 만들면 지금 악보는 그대로 두고 새 악보가 열려요. 악보마다 고친 내용·되돌리기·보던 위치·원본 사진을 따로 기억.
// tabs.list의 지금 악보(tabs.cur)는 snap = null (내용은 state에 있음)
const TAB_MAX = 10;
const TAB_KEYS = ['score', 'history', 'future', 'sel', 'range', 'docId', 'fileName', 'dirty', 'viewFrom', 'viewAll', 'orig', 'suspectOn', 'omrResults', 'lastCommitAt'];
const tabs = { list: [], cur: null, seq: 0 };
const tabTitle = (t) => (t?.score?.title || t?.fileName || '악보');
function tabSnap() {
  const s = {};
  for (const k of TAB_KEYS) s[k] = state[k];
  s.viewFrom = state.vr?.from ?? state.viewFrom ?? 0;
  s.scrollTop = $('#scoreWrap').scrollTop;
  s.pausedTick = state.pausedTick;
  s.loop = { a: practice.a, b: practice.b, on: practice.loopOn };
  return s;
}
// 악보를 바꿀 때: 구간 반복은 악보마다 따로, 연결한 음원은 그 악보에만 맞으니 끊기
function applyTabPractice(lp) {
  practice.a = lp?.a ?? null; practice.b = lp?.b ?? null;
  practice.loopOn = !!lp?.on && practice.a != null;
  updatePractice();
}
function dropDocMedia() {
  if (typeof sync === 'undefined' || !sync.kind) return;
  const n = sync.name;
  syncDisconnect();
  if (n) toast(`연결했던 음원 "${n}"은(는) 전 악보용이라 연결을 끊었어요.`);
}
function curTab() { return tabs.list.find((t) => t.key === tabs.cur) || null; }
function tabInfo(t) { return t.key === tabs.cur ? { score: state.score, fileName: state.fileName, docId: state.docId, dirty: state.dirty } : t.snap; }
// 지금 악보를 목록에 보관 (고친 게 있으면 보관함에도 바로)
function stashCurrent() {
  const t = curTab();
  if (!t || !state.score || !state.docId) return;
  clearTimeout(autosaveTimer);
  if (state.dirty && needsSave()) saveToLibrary(true).catch(() => {});
  t.snap = tabSnap();
  t.at = Date.now();
}
// 새 악보를 열기 직전: 지금 악보는 그대로 두고 새 자리 만들기
function beginNewDoc() {
  if (curTab() && state.docId) stashCurrent();
  else if (curTab()) tabs.list = tabs.list.filter((t) => t.key !== tabs.cur); // 빈 자리(시작 화면 예제 등)는 버림
  const t = { key: ++tabs.seq, snap: null, at: Date.now() };
  tabs.list.push(t);
  tabs.cur = t.key;
  state.history = []; state.future = []; state.range = null; state.pausedTick = null; state.omrResults = null;
  applyTabPractice(null);
  dropDocMedia();
  // 너무 많으면 가장 오래 안 본 악보부터 닫기 (보관함에는 남아 있음)
  while (tabs.list.length > TAB_MAX) {
    const old = tabs.list.filter((x) => x.key !== tabs.cur).sort((a, b) => a.at - b.at)[0];
    tabs.list = tabs.list.filter((x) => x !== old);
  }
  if (tabs.list.length === 2 || (tabs.list.length > 2 && tabHintCount() < 3)) {
    const prev = tabs.list.filter((x) => x.key !== tabs.cur).sort((a, b) => b.at - a.at)[0];
    setTimeout(() => toast(`전에 보던 "${tabTitle(prev?.snap)}"도 그대로 열려 있어요. 위쪽 [열린 악보 ${tabs.list.length}]을 눌러 언제든 오갈 수 있어요.`, 'ok', 5000), 900);
    tabHintCount(1);
  }
}
function tabHintCount(add = 0) {
  let n = 0;
  try { n = Number(localStorage.getItem('sm.tabHint')) || 0; if (add) localStorage.setItem('sm.tabHint', String(n + add)); } catch (e) { /* */ }
  return n;
}
async function switchTab(key) {
  const t = tabs.list.find((x) => x.key === key);
  if (!t) return;
  if (key === tabs.cur) { hideStart(); renderTabs(); return; }
  if (photo.pending) { toast('아직 사진 속 음표를 읽고 있어요. 다 읽은 뒤에 바꿔 주세요.'); return; }
  stopPlay();
  if (photo.on) setPhotoMode(false);
  stashCurrent();
  await restoreTab(t);
  renderTabs();
  saveUiState();
  persistTabs();
  haptic('light');
  status(`"${tabTitle(state)}" 악보로 바꿨어요.`);
}
// 보관해 둔 악보를 지금 악보로 (상태 바꾸기는 기다림 없이 한 번에 → 중간에 다른 동작이 끼어도 안 섞임)
async function restoreTab(t) {
  const s = t.snap;
  for (const k of TAB_KEYS) state[k] = s[k];
  state.pausedTick = s.pausedTick ?? null;
  state.history = state.history || []; state.future = state.future || [];
  state.inputMode = false;
  t.snap = null; t.at = Date.now();
  tabs.cur = t.key;
  applyTabPractice(s.loop);
  dropDocMedia();
  if (state.sel && !M.getEvent(state.score, state.sel)) state.sel = null;
  toggleOriginal(false);
  $('#btnOrig').hidden = !state.orig;
  hideStart(true);
  fxEnter($('#score'));
  await render({ keepScroll: false });
  if (tabs.cur !== t.key) return; // 그리는 사이 다른 악보로 바뀜
  $('#scoreWrap').scrollTop = s.scrollTop || 0;
  updatePhotoBtn();
  if (!state.orig) loadPhotos();
  else if (LA.STANDALONE && state.score.view !== 'score' && scoreHasPhotoPos()) setPhotoMode(true);
}
// 닫기 — 고친 내용은 보관함에 남아요
async function closeTab(key) {
  const t = tabs.list.find((x) => x.key === key);
  if (!t) return;
  if (key !== tabs.cur) {
    tabs.list = tabs.list.filter((x) => x !== t);
    renderTabs(); persistTabs();
    toast(`"${tabTitle(t.snap)}"을(를) 닫았어요. 보관함에 남아 있어요.`);
    return;
  }
  if (photo.pending) { toast('아직 사진 속 음표를 읽고 있어요. 다 읽은 뒤에 닫아 주세요.'); return; }
  const title = tabTitle(state);
  stopPlay();
  if (photo.on) setPhotoMode(false);
  clearTimeout(autosaveTimer);
  const closedDoc = state.docId;
  // 저장할 내용은 지금 바로 떠 두고(기다리지 않음), 화면은 곧바로 다음 악보로 → 저장하는 사이 탭을 눌러도 안 꼬임
  const saving = (state.dirty && state.docId && needsSave()) ? saveToLibrary(true).catch(() => false) : Promise.resolve(true);
  tabs.list = tabs.list.filter((x) => x !== t);
  const next = tabs.list.slice().sort((x, y) => y.at - x.at)[0];
  tabs.cur = null; // 닫은 악보는 다시 보관하지 않음
  if (next) {
    await restoreTab(next);
    if (tabs.cur === next.key) toast(`"${title}"을(를) 닫았어요 (보관함에 있어요). 지금은 "${tabTitle(state)}".`);
  } else {
    // 마지막 악보 → 시작 화면
    state.docId = null; state.dirty = false; state.history = []; state.future = []; state.sel = null; state.range = null;
    state.orig = null; $('#btnOrig').hidden = true; toggleOriginal(false);
    applyTabPractice(null); dropDocMedia();
    state.score = demoScore();
    showStart();
    toast(`"${title}"을(를) 닫았어요. 보관함에 남아 있어요.`);
  }
  renderTabs(); persistTabs(); saveUiState();
  // 닫은 악보의 '이어서 하기' 기록 정리 (저장이 끝난 뒤, 그 악보 것일 때만)
  const ok = await saving;
  if (!ok) toast(`"${title}"을(를) 보관함에 저장하지 못했어요. 기기 저장 공간을 확인해 주세요.`, 'error', 6000);
  const a = await S.kvGet('autosave');
  if (ok && closedDoc && a?.docId === closedDoc && state.docId !== closedDoc) await S.kvDel('autosave');
}
// 보관함·최근 목록·이어서 하기로 열 때: 이미 열려 있으면 그 악보로 바꾸기만
async function openStoredDoc(score, title, docId, { busy } = {}) {
  const open = docId && tabs.list.find((t) => tabInfo(t)?.docId === docId);
  if (open) { await switchTab(open.key); hideStart(); return; }
  await showBusy(busy || `"${title}" 여는 중…`, '악보 그리는 중');
  try { await loadScoreObject(score, title); if (docId) state.docId = docId; } finally { hideBusy(); }
  persistTabs();
}
// 열린 악보 목록을 기기에 기억 (앱을 다시 켜도 그대로)
let persistTimer = null;
function persistTabs(now = false) {
  clearTimeout(persistTimer);
  const go = () => {
    const list = tabs.list.map((t) => tabInfo(t)).filter((i) => i?.score && i.docId).map((i) => ({ docId: i.docId, fileName: i.fileName, score: i.score }));
    return S.kvSet('openTabs', { cur: state.docId, list, savedAt: Date.now() });
  };
  if (now) return go();
  persistTimer = setTimeout(go, 400);
  return null;
}
async function restoreTabs() {
  const saved = await S.kvGet('openTabs');
  if (!saved?.list?.length || !state.docId) return;
  if (!curTab()) beginNewDoc();
  const cur = curTab();
  const out = [];
  const have = (id) => out.some((t) => tabInfo(t)?.docId === id);
  let at = Date.now() - saved.list.length * 1000;
  for (const it of saved.list) {
    if (!it?.score || !it.docId) continue;
    if (it.docId === state.docId) { if (!out.includes(cur)) out.push(cur); continue; }
    const ex = tabs.list.find((t) => t !== cur && tabInfo(t)?.docId === it.docId);
    if (ex) { if (!out.includes(ex)) out.push(ex); continue; }
    if (have(it.docId)) continue;
    out.push({ key: ++tabs.seq, at: at++, snap: { score: it.score, fileName: it.fileName, docId: it.docId, history: [], future: [], sel: null, range: null, dirty: false, viewFrom: 0, viewAll: false, orig: null, suspectOn: false, omrResults: null, scrollTop: 0 } });
  }
  for (const t of tabs.list) if (!out.includes(t)) out.push(t);
  tabs.list = out.slice(-TAB_MAX);
  if (!tabs.list.includes(cur)) tabs.list.push(cur);
  renderTabs();
}
function renderTabs() {
  const n = tabs.list.length;
  for (const b of [$('#docBtn'), $('#photoDocBtn')]) {
    if (!b) continue;
    b.hidden = n < 2;
    const c = b.querySelector('.doc-count'); if (c) c.textContent = n;
  }
  const t = $('#docBtn .doc-btn-t');
  if (t) t.textContent = n >= 2 ? '열린 악보' : '';
  $('#docBtn').title = `열린 악보 ${n}개 — 지금: "${tabTitle(state)}". 눌러서 다른 악보로 (Alt+← →)`;
  if (!$('#docsDlg').hidden) renderDocsList();
  renderStartOpen();
}
function tabMeta(i) {
  const s = i?.score;
  if (!s) return '';
  const ms = s.parts?.[0]?.measures?.length || 0;
  const parts = (s.parts || []).map((p) => p.name).filter(Boolean).slice(0, 3).join(', ');
  return `${parts ? `${parts} · ` : ''}${ms}마디${i.dirty ? ' · 고친 내용 있음' : ''}`;
}
function renderDocsList() {
  const order = tabs.list.slice();
  $('#docsList').innerHTML = order.map((t) => {
    const i = tabInfo(t);
    const cur = t.key === tabs.cur;
    return `<div class="doc-row${cur ? ' cur' : ''}" data-key="${t.key}">
      <button type="button" class="doc-go"><span class="si">${ICO(i?.score?.photoKey ? 'camera' : 'layout', 20)}</span><span><b>${escHtml(tabTitle(i))}</b><small>${cur ? '<em>지금 보는 악보</em> · ' : ''}${escHtml(tabMeta(i))}</small></span></button>
      <button type="button" class="doc-x" title="이 악보 닫기 (보관함에는 남아요)" aria-label="닫기">${ICO('x', 18)}</button>
    </div>`;
  }).join('');
  $$('#docsList .doc-row').forEach((r) => {
    const key = Number(r.dataset.key);
    r.querySelector('.doc-go').onclick = async () => { closeModal(); await switchTab(key); };
    r.querySelector('.doc-x').onclick = async (e) => { e.stopPropagation(); await closeTab(key); if (tabs.list.length < 2) closeModal(); };
  });
}
function openDocs() {
  if (tabs.list.length < 2 && !document.body.classList.contains('at-start')) { showStart(); return; }
  renderDocsList();
  for (const x of $$('#toasts .toast-item')) x.style.display = 'none'; // 알림이 목록을 가리지 않게
  showModal('#docsDlg');
}
function renderStartOpen() {
  const box = $('#startOpenBox');
  if (!box) return;
  const list = tabs.list.filter((t) => tabInfo(t)?.score && tabInfo(t)?.docId).sort((a, b) => (b.key === tabs.cur) - (a.key === tabs.cur) || b.at - a.at);
  box.hidden = !list.length;
  $('#startOpen').innerHTML = list.map((t) => {
    const i = tabInfo(t);
    return `<div class="recent open-doc${t.key === tabs.cur ? ' cur' : ''}" data-key="${t.key}"><button type="button" class="doc-go"><span class="si">${ICO(i.score.photoKey ? 'camera' : 'layout', 20)}</span><span><b>${escHtml(tabTitle(i))}</b><small>${t.key === tabs.cur ? '방금 보던 악보 · ' : ''}${escHtml(tabMeta(i))}</small></span></button><button type="button" class="doc-x" title="닫기 (보관함에는 남아요)" aria-label="닫기">${ICO('x', 16)}</button></div>`;
  }).join('');
  $$('#startOpen .open-doc').forEach((r) => {
    const key = Number(r.dataset.key);
    r.querySelector('.doc-go').onclick = () => switchTab(key);
    r.querySelector('.doc-x').onclick = (e) => { e.stopPropagation(); closeTab(key); };
  });
}
// 바로 옆 악보로 (Alt+← →, 키보드)
function stepTab(d) {
  if (tabs.list.length < 2) return;
  const i = tabs.list.findIndex((t) => t.key === tabs.cur);
  const n = tabs.list[(i + d + tabs.list.length) % tabs.list.length];
  switchTab(n.key);
}
function setupTabs() {
  $('#docBtn').onclick = openDocs;
  $('#photoDocBtn').onclick = openDocs;
  $('#docsNew').onclick = () => { closeModal(); showStart(); };
  document.addEventListener('keydown', (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    if (e.target.closest('input, textarea, select, [contenteditable]') || $$('.modal').some((m) => !m.hidden) || !$('#overlay').hidden) return;
    e.preventDefault();
    stepTab(e.key === 'ArrowLeft' ? -1 : 1);
  });
}
async function tryResume() {
  let ui = null;
  try { ui = JSON.parse(sessionStorage.getItem('sm.ui') || 'null'); } catch (e) { ui = null; }
  if (!ui || !ui.docId) return false;
  const a = await S.kvGet('autosave');
  if (!a?.score || a.docId !== ui.docId) return false;
  state.score = a.score;
  state.fileName = a.fileName || a.score.title || '악보';
  state.docId = a.docId;
  state.dirty = true;
  setTimeout(loadPhotos, 0);
  state.zoom = ui.zoom || state.zoom;
  $('#zoomVal').textContent = `${Math.round(state.zoom * 100)}%`;
  state.viewFrom = ui.viewFrom || 0;
  if (ui.tempoScale) { state.tempoScale = ui.tempoScale; syncTempoUI(); }
  state.sel = ui.sel && M.getEvent(state.score, ui.sel) ? ui.sel : null;
  beginNewDoc();
  await render({ keepScroll: false });
  $('#scoreWrap').scrollTop = ui.scrollTop || 0;
  await restoreTabs();
  status('작업하던 화면을 그대로 이어서 보여 드려요.');
  return true;
}
function keepAliveHooks() {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { saveUiState(); flushAutosave(); }
    else {
      // 돌아오면 바로 서버 확인 (꺼졌다 다시 켜졌으면 표시 갱신)
      fetch('api/ping', { method: 'POST' }).then((r) => { if (r.ok) checkServer(); }).catch(() => {});
    }
  });
  window.addEventListener('pagehide', (e) => {
    saveUiState(); flushAutosave();
    if (!e.persisted && navigator.sendBeacon && !LA.STANDALONE) navigator.sendBeacon('api/bye'); // 정말 닫을 때만
  });
}

async function offerRestore() {
  const a = await S.kvGet('autosave');
  if (!a || !a.score) return;
  const mins = Math.round((Date.now() - a.savedAt) / 60000);
  const when = mins < 1 ? '방금' : mins < 60 ? `${mins}분 전` : mins < 1440 ? `${Math.round(mins / 60)}시간 전` : `${Math.round(mins / 1440)}일 전`;
  $('#restoreText').textContent = `지난번 작업하던 "${a.score.title || a.fileName || '악보'}" (${when} 자동 저장)이 있어요.`;
  $('#restoreBar').hidden = false;
  $('#restoreYes').onclick = async () => {
    $('#restoreBar').hidden = true;
    await openStoredDoc(a.score, a.fileName || a.score.title, a.docId, { busy: '이전 작업 불러오는 중…' });
    await restoreTabs();
    toast('이전 작업을 이어서 할 수 있어요.', 'ok');
  };
  $('#restoreNo').onclick = async () => { $('#restoreBar').hidden = true; await S.kvDel('autosave'); };
}

// 보관함 기록 (자동 저장할 때 최근 작업 목록에도 남김)
async function saveToLibrary(quiet = false) {
  if (!state.docId) state.docId = `doc-${Date.now()}`;
  const parts = state.score.parts.map((p) => p.name).filter(Boolean).join(', ');
  const ok = await S.libPut({ id: state.docId, title: state.score.title || state.fileName || '악보', parts, measures: state.score.parts[0]?.measures.length || 0, updatedAt: Date.now(), score: state.score });
  if (!quiet && ok) toast('보관함에 저장했어요.', 'ok');
  if (!quiet && !ok) toast('보관함에 저장하지 못했어요. 기기 저장 공간을 확인해 주세요.', 'error');
  return !!ok;
}


// ═════════ 애플 감성: 움직임 · 햅틱 (5.2) ═════════
const reduceMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const HIDDEN_PROP = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'hidden');
// 휴대폰 진동 피드백 (앱에서만) — light·medium·select·success·error
function haptic(kind = 'light') {
  try {
    const h = LA.plugin?.('Haptics');
    if (!h) return;
    const r = (kind === 'success' || kind === 'error' || kind === 'warning') ? h.notification({ type: kind.toUpperCase() })
      : h.impact({ style: kind === 'medium' ? 'MEDIUM' : kind === 'heavy' ? 'HEAVY' : 'LIGHT' });
    r?.catch?.(() => {});
  } catch (e) { /* 진동 없음 */ }
}
// el.hidden = true 를 하면 바로 사라지지 않고 '나가는 움직임'(.fx-out) 뒤에 숨김
function animateHidden(el, outMs = 240) {
  if (!el || el._fxHidden) return;
  el._fxHidden = true;
  let want = HIDDEN_PROP.get.call(el);
  Object.defineProperty(el, 'hidden', {
    configurable: true,
    get() { return want; },
    set(v) {
      v = !!v;
      if (v === want) {
        // 나가는 중인데 '지금 바로' 숨기라면 바로 끝냄
        if (v && el._fxNow && el.classList.contains('fx-out')) { clearTimeout(el._fxT); el.classList.remove('fx-out'); HIDDEN_PROP.set.call(el, true); }
        return;
      }
      want = v;
      clearTimeout(el._fxT);
      if (!v) { el.classList.remove('fx-out'); HIDDEN_PROP.set.call(el, false); el._fxShownAt = Date.now(); return; }
      // 보이지 않는 곳이거나, 막 나타난 참이거나, 움직임 줄이기면 바로 숨김
      if (el._fxNow || reduceMotion() || !el.isConnected || !el.getClientRects().length || Date.now() - (el._fxShownAt || 0) < 140) {
        el.classList.remove('fx-out'); HIDDEN_PROP.set.call(el, true); return;
      }
      el.classList.add('fx-out');
      el._fxT = setTimeout(() => { el.classList.remove('fx-out'); HIDDEN_PROP.set.call(el, true); }, outMs);
    },
  });
}
// 움직임 없이 바로 숨기기·보이기
function hideNow(el) {
  if (!el) return;
  el._fxNow = true;
  try { el.hidden = true; } finally { el._fxNow = false; }
}
// 화면이 새로 들어올 때 살짝 자리 잡는 움직임
function fxEnter(el) {
  if (!el || reduceMotion()) return;
  el.classList.remove('fx-enter'); void el.offsetWidth; el.classList.add('fx-enter');
  clearTimeout(el._fxE); el._fxE = setTimeout(() => el.classList.remove('fx-enter'), 650);
}
// iOS 모양 스피너 (살 12개)
function iosSpinner(el) {
  if (!el || el.classList.contains('ios-spin')) return;
  el.classList.add('ios-spin');
  el.innerHTML = Array.from({ length: 12 }, (_, i) => `<i style="transform:rotate(${-i * 30}deg);opacity:${(1 - i * 0.065).toFixed(2)}"></i>`).join('');
}
// 숫자가 부드럽게 올라가게 (0% → 37%)
function tweenPct(el, to) {
  if (!el) return;
  const from = el._pct ?? (parseFloat(el.textContent) || 0);
  el._pct = to;
  cancelAnimationFrame(el._raf);
  if (reduceMotion() || Math.abs(to - from) < 1) { el.textContent = `${Math.round(to)}%`; return; }
  const t0 = performance.now(); const D = 600;
  const step = (t) => {
    const k = Math.min(1, (t - t0) / D); const e = 1 - Math.pow(1 - k, 3);
    el.textContent = `${Math.round(from + (to - from) * e)}%`;
    if (k < 1) el._raf = requestAnimationFrame(step);
  };
  el._raf = requestAnimationFrame(step);
}
// 휴대폰: 아래 시트를 끌어내려 닫기
function setupSheetDrag() {
  for (const m of $$('.modal')) {
    let d = null;
    m.addEventListener('touchstart', (e) => {
      if (window.innerWidth > 640 || e.touches.length !== 1) { d = null; return; }
      if (e.target.closest('input, textarea, select, canvas, video, .no-drag')) { d = null; return; }
      const t = e.touches[0];
      d = { x: t.clientX, y: t.clientY, t: Date.now(), top: m.scrollTop, on: false, dy: 0 };
    }, { passive: true });
    m.addEventListener('touchmove', (e) => {
      if (!d) return;
      const t = e.touches[0];
      const dy = t.clientY - d.y; const dx = t.clientX - d.x;
      if (!d.on) {
        if (d.top > 0 || m.scrollTop > 0 || dy < 10 || Math.abs(dy) < Math.abs(dx) * 1.2) { if (Math.abs(dy) > 10 || Math.abs(dx) > 10) d = d.on ? d : null; return; }
        d.on = true; d.y = t.clientY; m.classList.add('dragging');
      }
      e.preventDefault();
      d.dy = Math.max(0, t.clientY - d.y);
      m.style.transform = `translateY(${d.dy}px)`;
      $('#modalBg').style.backgroundColor = `rgba(8,10,16,${Math.max(0.05, 0.34 - d.dy / 900)})`;
    }, { passive: false });
    const end = () => {
      if (!d?.on) { d = null; return; }
      const v = d.dy / Math.max(1, Date.now() - d.t);
      m.classList.remove('dragging');
      $('#modalBg').style.backgroundColor = '';
      if (d.dy > Math.min(160, m.offsetHeight * 0.3) || (v > 0.6 && d.dy > 40)) {
        haptic('light');
        closeModal();
        setTimeout(() => { m.style.transform = ''; }, 400);
      } else {
        m.style.transition = 'transform .45s var(--ease-ios)';
        m.style.transform = '';
        setTimeout(() => { m.style.transition = ''; }, 460);
      }
      d = null;
    };
    m.addEventListener('touchend', end);
    m.addEventListener('touchcancel', end);
  }
}
function setupMotion() {
  animateHidden($('#modalBg'), 300);
  $$('.modal').forEach((m) => animateHidden(m, window.innerWidth <= 640 ? 330 : 220));
  animateHidden($('#overlay'), 280);
  animateHidden($('#startScreen'), 320);
  animateHidden($('#photoProg'), 300);
  animateHidden($('#photoCtrl'), 300);
  animateHidden($('#photoInfo'), 250);
  animateHidden($('#suspBar'), 220);
  animateHidden($('#restoreBar'), 250);
  animateHidden($('#recBadge'), 200);
  $$('.spinner, .photo-prog .spin').forEach(iosSpinner);
  setupSheetDrag();
  // 눌렀을 때 손끝 느낌 (앱에서만)
  document.addEventListener('click', (e) => {
    const b = e.target.closest?.('button');
    if (!b || b.disabled) return;
    if (b.matches('#btnPlay, #photoFab, .tile')) haptic('medium');
    else if (b.matches('.menu-btn, .pc-small, .chip, .toggle, [aria-pressed], .side-tabs button, .modal-bg .primary')) haptic('light');
  }, true);
}

// ───── 처리 중 표시 (파일 열기 등) ─────
const paint = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));
function showBusy(title, step = '', note = '') {
  $('#ovTitle').textContent = title;
  $('#ovNote').textContent = note;
  state.busyStep = step;
  state.busyT0 = Date.now();
  const tick = () => { $('#ovTime').textContent = `${state.busyStep ? `${state.busyStep} · ` : ''}${Math.round((Date.now() - state.busyT0) / 1000)}초 경과`; };
  tick();
  clearInterval(state.busyTimer);
  state.busyTimer = setInterval(tick, 500);
  $('#overlay').hidden = false;
  return paint(); // 화면에 먼저 그려지도록 잠깐 양보
}
async function busyStep(step) { state.busyStep = step; $('#ovTime').textContent = `${step} · ${Math.round((Date.now() - state.busyT0) / 1000)}초 경과`; await paint(); }
function hideBusy() { clearInterval(state.busyTimer); $('#overlay').hidden = true; $('#ovBar').hidden = true; }
function busyProgress(p) { const b = $('#ovBar'); b.hidden = false; $('i', b).style.width = `${Math.round(Math.max(0, Math.min(1, p)) * 100)}%`; }

async function openFile(file) {
  const lower = file.name.toLowerCase();
  if (/\.(pdf|png|jpe?g|tiff?|bmp|gif|webp)$/.test(lower)) return recognize(file);
  if (/\.(mid|midi)$/.test(lower)) return openMidiFile(file);
  const isGp = /\.(gp|gpx|gp3|gp4|gp5)$/.test(lower);
  const big = file.size > 200 * 1024;
  await showBusy(`"${file.name}" 여는 중…`, '파일 읽는 중', isGp ? 'Guitar Pro 파일을 오선 악보로 바꾸고 있어요. 곡이 길거나 트랙이 많으면 시간이 조금 걸려요.' : (big ? '큰 악보는 그리는 데 시간이 조금 걸려요.' : ''));
  try {
    if (isGp) {
      const buf = await file.arrayBuffer();
      if (!window.alphaTab) await busyStep('Guitar Pro 읽기 모듈 불러오는 중');
      await T.loadAlphaTab();
      await busyStep('파일 분석 중');
      const sc = await T.readGuitarPro(buf);
      const tracks = T.guitarProTracks(sc);
      let pick = null;
      if (tracks.length > 1) {
        // 트랙 골라 열기
        hideBusy();
        pick = await chooseTracks(tracks, file.name);
        if (!pick) return;
        await showBusy(`"${file.name}" 여는 중…`, '음표 변환 중', `${pick.length}개 트랙을 오선 악보로 바꾸고 있어요.`);
      }
      await busyStep('음표 변환 중');
      const score = T.alphaTabScoreToModel(sc, { showTab: state.tabDefaultShow, tracks: pick });
      const nm = score.parts[0]?.measures.length || 0;
      await busyStep(`악보 그리는 중 (${score.parts.length}개 파트 · ${nm}마디)`);
      await loadScoreObject(score, file.name);
      toast(`Guitar Pro 파일을 오선 악보로 바꿨어요. (${score.parts.length}개 파트 · ${nm}마디)`, 'ok');
      return;
    }
    let xml;
    const buf = await file.arrayBuffer();
    const head = new Uint8Array(buf.slice(0, 2));
    if (lower.endsWith('.mxl') || (head[0] === 0x50 && head[1] === 0x4b)) xml = await readMxl(buf);
    else xml = new TextDecoder().decode(buf);
    await busyStep('악보 그리는 중');
    await loadXmlText(xml, file.name);
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    hideBusy();
  }
}

async function recognize(file, { url = 'api/omr', fields = {}, loadOpts = {}, kind = '악보', more = [], photoPlay = false } = {}) {
  const isTab = url === 'api/tab';
  if (!state.serverOnline || (!isTab && !state.serverOmr)) await checkServer();
  if (isTab && !state.serverOnline && !LA.STANDALONE) {
    toast('타브 인식은 스코어메이트 서버가 실행 중일 때만 쓸 수 있어요. Dock 아이콘(또는 run 스크립트)으로 실행해 주세요.', 'error');
    return;
  }
  if (!isTab && !state.serverOmr) {
    showModal('#omrHelp');
    return;
  }
  const ov = $('#overlay');
  $('#ovNote').textContent = '오선·음표·조표를 분석해서 편집 가능한 악보로 바꾸고 있어요.';
  if (!photoPlay) ov.hidden = false; // 찍어서 바로 연주: 큰 창 대신 사진 위에 진행 표시
  const t0 = Date.now();
  $('#ovTitle').textContent = more.length ? `사진 ${more.length + 1}장 ${kind} 인식 중…` : `"${file.name}" ${kind} 인식 중…`;
  const timer = setInterval(() => {
    const s = Math.round((Date.now() - t0) / 1000);
    $('#ovTime').textContent = LA.STANDALONE && !isTab
      ? `${s}초 경과 · 이 기기 안에서 인식해요. 한 쪽에 보통 1~3분 걸려요${s > 150 ? ' (여러 쪽이면 더 걸려요)' : ''}`
      : `${s}초 경과 · 한 페이지에 보통 20초~1분 걸립니다${s > 90 ? ' (처음 실행이나 여러 페이지는 더 걸려요)' : ''}`;
    if (photoPlay) photoProgress($('#ovTitle').textContent, s);
  }, 500);
  const netErr = (e) => (e instanceof TypeError ? new Error('스코어메이트 서버와 연결이 끊겼어요. Dock 아이콘을 다시 눌러 실행한 뒤 다시 시도해 주세요.') : e);
  try {
    // 1) 파일 올리고 작업 번호 받기
    const fd = new FormData();
    fd.append('file', file);
    for (const f of more) fd.append('more', f);
    for (const [k, v] of Object.entries(fields)) fd.append(k, String(v));
    let r;
    try { r = await fetch(url, { method: 'POST', body: fd }); } catch (e) { throw netErr(e); }
    const start = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(start.detail || `인식 실패 (HTTP ${r.status})`);
    if (start.looks_like_tab && photoPlay) { finishPhotoPlay(false); toast('타브 악보 같아요. 찍어서 바로 연주는 오선 악보에서만 돼요. 인식 → 카메라로 찍어서 인식에서 "타브 악보"를 골라 주세요.', 'error'); return; }
    if (start.looks_like_tab) {
      // 일반 악보 인식에 타브 악보를 넣은 경우 → 타브 인식 권유
      state.pendingTabFile = file;
      state.pendingTabMore = more;
      const lay = start.layout || {};
      $('#tabSuggestInfo').textContent = `타브 보표 ${(lay.tab6 || 0) + (lay.tab4 || 0)}개${lay.staff5 ? `, 일반 오선 ${lay.staff5}개` : ''}를 찾았어요.`;
      $('#tabSuggestGo').onclick = () => {
        const f = $('#tabForm');
        if ((lay.tab4 || 0) > (lay.tab6 || 0) && f.instrument.value === 'guitar') { f.instrument.value = 'bass'; f.instrument.dispatchEvent(new Event('change')); }
        showModal('#tabDlg');
        $('#tabFileName').textContent = `파일: ${file.name}`;
      };
      $('#tabSuggestForce').onclick = () => { state.pendingTabFile = null; closeModal(); recognize(file, { fields: { force: '1' }, more }); };
      showModal('#tabSuggest');
      return;
    }
    // 2) 끝날 때까지 2초마다 진행 상황 확인
    let data;
    let fails = 0;
    let lastSeen = ''; let lastMove = Date.now();
    const STALL_MS = 8 * 60 * 1000; // 8분 동안 진행이 전혀 없으면 멈춘 것으로 보고 끝냄
    for (;;) {
      await new Promise((res) => setTimeout(res, LA.STANDALONE ? 400 : 2000)); // 앱(기기 안 인식)은 끝나자마자 알아채게
      let s;
      try {
        const q = await fetch(`api/omr/${start.job}`, { cache: 'no-store' });
        s = await q.json().catch(() => ({}));
        if (!q.ok) throw new Error(s.detail || `인식 실패 (HTTP ${q.status})`);
        fails = 0;
      } catch (e) {
        if (e instanceof TypeError && ++fails < 4) continue; // 잠깐의 연결 끊김은 다시 시도
        throw netErr(e);
      }
      const seen = `${s.state}|${s.progress || ''}`;
      if (seen !== lastSeen) { lastSeen = seen; lastMove = Date.now(); }
      else if (s.state !== 'queued' && Date.now() - lastMove > STALL_MS) throw new Error('인식이 오래 멈춰 있어서 그만두었어요. 앱을 다시 켜고, 사진 수를 줄이거나 더 밝게 찍어서 다시 해 보세요.');
      if (s.state === 'queued') $('#ovTime').textContent = '앞의 인식 작업이 끝나기를 기다리는 중…';
      if (s.progress) $('#ovTitle').textContent = s.progress;
      if (s.state === 'done') { data = s; break; }
      if (s.state === 'error') {
        if (s.log) console.warn('[Audiveris]', s.log);
        throw new Error(s.error);
      }
    }
    if (!data.files?.length) throw new Error('악보를 찾지 못했습니다. 더 선명한 스캔본(300dpi 이상)으로 다시 시도해 주세요.');
    state.omrResults = data.files;
    let merged = null;
    if (data.files.length > 1) {
      // 페이지별·악장별로 나뉜 결과를 한 악보로 이어 붙이기
      const scores = data.files.map((f) => { try { return M.parseMusicXML(f.xml); } catch (e) { return null; } });
      // 음표의 사진 위치에 쪽 번호 붙이기 (사진으로 연주용)
      scores.forEach((s, fi) => s?.parts.forEach((p) => p.measures.forEach((m) => Object.values(m.voices).forEach((v) => v.forEach((ev) => { if (ev.img) ev.img[2] = fi; })))));
      // 쪽(사진)이 바뀌는 곳 표시 → 원본 대조에서 같은 쪽을 보여줌
      if (data.by_page) scores.forEach((s) => s?.parts.forEach((p) => p.measures.forEach((m, k) => { m.newPage = k === 0; })));
      merged = M.mergeScores(scores);
    }
    state.fromScan = true;
    loadOpts = { ...loadOpts, scan: true };
    if (merged) markSuspiciousNotes(merged);
    if (merged) M.wordsToChords(merged);
    if (merged) await loadScoreObject(merged, more.length ? `사진 ${more.length + 1}장` : file.name);
    else await loadXmlText(data.files[0].xml, file.name, loadOpts);
    if (photoPlay) { await finishPhotoPlay(true, data.timing, Math.round((Date.now() - t0) / 1000)); return; }
    await setOriginal([file, ...more]);
    const sel = $('#mvtSelect');
    sel.innerHTML = data.files.map((f, i) => `<option value="${i}">${i + 1}. ${f.name}</option>`).join('');
    $('#mvtBox').hidden = data.files.length < 2 || !!merged;
    const secs = Math.round((Date.now() - t0) / 1000);
    if (isTab && data.stats) {
      const st = data.stats;
      toast(`타브 인식 완료! ${st.measures}마디 · ${st.notes}음 · ${st.time} 박자 · 리듬: ${st.rhythm === 'staff' ? '위 오선 음표를 읽음' : st.rhythm === 'notation' ? '리듬 표시를 읽음' : '숫자 간격으로 추정'} (${secs}초). 틀린 부분은 클릭해서 고쳐 주세요.`, 'ok');
    } else {
      const fp = data.failed_pages || [];
      if (fp.length) toast(`인식 완료 (${secs}초) — 단, ${fp.join(', ')}쪽은 인식하지 못해 빠졌어요. 그 쪽은 직접 입력하거나 더 선명한 스캔으로 다시 시도해 주세요.`, 'error');
      else toast(`인식 완료! (${secs}초)${merged ? ` 나뉘어 인식된 ${data.files.length}${data.by_page ? '쪽' : '개 부분'}을 하나로 이어 붙였어요.` : ''} 틀린 음은 클릭해서 고칠 수 있어요.${!$('#btnPhoto').hidden ? ' 📷 [사진으로 연주]를 누르면 찍은 사진 그대로 보며 연주해요.' : ''}`, 'ok');
      if (data.timing) status(`인식 ${secs}초 — ${data.timing}`);
    }
  } catch (e) {
    state.fromScan = false;
    toast(e.message, 'error');
    if (photoPlay) await finishPhotoPlay(false);
  } finally {
    clearInterval(timer);
    ov.hidden = true;
  }
}

function showVersion(v) {
  if (!v) return;
  $('#verTag').textContent = `v${v}`;
  $('#verTag').hidden = false;
  $('#menuVer').textContent = `버전 ${v}`;
  $('#startVerLabel').textContent = `버전 ${v}`;
  document.title = `스코어메이트 ${v}`;
}
async function checkServer() {
  try {
    const r = await fetch('api/status', { cache: 'no-store' });
    if (!r.ok) throw new Error();
    const s = await r.json();
    showVersion(s.appVersion || s.version);
    state.serverOnline = true;
    state.serverOmr = !!s.omr;
    if (s.standalone) {
      $('#engine').textContent = '앱 단독 실행';
      $('#engine').className = 'pill';
      return;
    }
    $('#engine').textContent = s.omr ? `인식 엔진: ${s.engine} 준비됨` : '인식 엔진 미설치';
    $('#engine').className = s.omr ? 'pill ok' : 'pill warn';
  } catch (e) {
    state.serverOnline = false;
    state.serverOmr = false;
    $('#engine').textContent = '오프라인 모드 (인식 서버 없음)';
    $('#engine').className = 'pill warn';
  }
}

// ───── 앱: 만든 파일을 어디에 둘지 고르기 (사진첩 · 내 파일 · 다른 앱으로) ─────
let saveJob = null;
async function offerSave(files) {
  if (!files?.length) return;
  // 처리 중 창이 닫힌 뒤에 띄움
  for (let i = 0; i < 50 && !$('#overlay').hidden; i++) await new Promise((r) => setTimeout(r, 100));
  // 아이폰: 사진첩·파일 저장은 공유 창 안에 있어서, 공유 + 컴퓨터로 보내기만
  const dev = LA.canSaveToDevice();
  const allImg = files.every((f) => /^image\//.test(f.blob.type || '') || /\.(png|jpe?g|webp)$/i.test(f.name));
  saveJob = files;
  $('#saveGallery').hidden = !dev || !allImg;
  $('#saveFiles').hidden = !dev;
  $('#saveShare').querySelector('b').textContent = dev ? '다른 앱으로 보내기' : '저장하거나 다른 앱으로 보내기';
  $('#saveWhat').textContent = files.length > 1 ? `${files[0].name} 외 ${files.length - 1}개` : files[0].name;
  showModal('#saveDlg');
}
async function saveTo(where) {
  const files = saveJob;
  if (!files) return;
  saveJob = null;
  closeModal();
  if (where === 'share') return shareOut(files);
  if (where === 'pc') return openPcSend(files);
  try {
    await LA.saveToDevice(files, where);
    const place = where === 'gallery' ? '사진첩의 ScoreMate 앨범' : '내 파일 › 다운로드 › ScoreMate 폴더';
    toast(`${place}에 저장했어요${files.length > 1 ? ` (${files.length}개)` : ''}.`, 'ok');
    haptic('success');
  } catch (e) {
    toast(`저장하지 못했어요: ${e.message || e}`, 'error');
  }
}
async function shareOut(files) {
  try {
    const ok = files.length > 1 ? await LA.saveFilesNative(files) : await LA.saveFileNative(files[0].name, files[0].blob);
    if (!ok) toast('이 기기에서는 파일을 저장할 수 없어요.', 'error');
  } catch (e) {
    if (!/cancel/i.test(String(e?.message || e))) toast(`보내기 실패: ${e.message || e}`, 'error');
  }
}

function download(name, data, type) {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  if (LA.IS_NATIVE) { offerSave([{ name, blob }]); return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

function safeName() { return (state.score.title || state.fileName || '악보').replace(/[\\/:*?"<>|]/g, '_'); }

function saveXml() {
  download(`${safeName()}.musicxml`, M.exportMusicXML(state.score), 'application/vnd.recordare.musicxml+xml');
  toast('MusicXML로 저장했습니다. MuseScore 등 다른 프로그램에서도 열 수 있어요.', 'ok');
}

function saveMidi() {
  const tl = buildTimeline(state.score, { tempoScale: 1 });
  const keys = state.score.parts.map((p) => partInstrument(p).program);
  download(`${safeName()}.mid`, exportMidi(state.score, tl, keys), 'audio/midi');
}

// ───────────────────────── 새 악보 ─────────────────────────

function createNew() {
  const f = $('#newForm');
  const [beats, beatType] = f.time.value.split('/').map(Number);
  const extra = $$('input[name="extra"]:checked', f).map((x) => x.value);
  const score = M.newScore({
    title: f.title.value.trim() || '새 악보', composer: f.composer.value.trim(), template: f.template.value,
    fifths: Number(f.key.value), beats, beatType, measures: Math.max(1, Math.min(400, Number(f.measures.value) || 16)), tempo: Number(f.tempo.value) || 100, extraParts: extra, tabShow: f.tabShow.checked,
  });
  stopPlay();
  if (photo.on && !photo.pending) setPhotoMode(false);
  beginNewDoc();
  hideStart(true);
  state.dirty = true;
  state.docId = `doc-${Date.now()}`;
  state.fileName = score.title || '새 악보';
  state.orig = null; $('#btnOrig').hidden = true; toggleOriginal(false);
  state.score = score;
  state.sel = { p: 0, m: 0, v: '1', i: 0, n: 0 };
  state.inputMode = true;
  closeModal();
  render({ keepScroll: false });
  renderTabs();
  toast('새 악보를 만들었습니다. 음 이름(C D E F G A B)을 누르면 바로 입력돼요.', 'ok');
}

// ───────────────────────── UI ─────────────────────────

const ICON = { play: ICO('play', 22), pause: ICO('pause', 22), stop: ICO('stop', 20) };

function status(msg) { $('#statusMsg').textContent = msg; }

let toastTimer;
function toast(msg, kind = '', ms = 0) {
  $('#toast').textContent = msg; // (기록용)
  const box = $('#toasts');
  // 같은 알림이 떠 있으면 새로 쌓지 않음
  for (const el of box.children) if (el.dataset.msg === msg) el.remove();
  const el = document.createElement('div');
  el.className = `toast-item ${kind}`;
  el.dataset.msg = msg;
  const undoable = kind !== 'error' && state.lastCommitAt && Date.now() - state.lastCommitAt < 1500 && state.history.length > 0;
  if (undoable) { const h = state.history[state.history.length - 1]; if (h && !h.label) h.label = msg.replace(/\s*[—(].*$/, '').slice(0, 40); }
  el.innerHTML = `<span class="tmsg"></span>${undoable ? `<button class="t-undo">${ICO('undo', 15)}되돌리기</button>` : ''}<button class="t-x" aria-label="닫기">${ICO('x', 14)}</button>`;
  $('.tmsg', el).textContent = msg;
  const drop = () => { el.classList.add('leaving'); setTimeout(() => el.remove(), 240); };
  if (undoable) $('.t-undo', el).onclick = () => { drop(); undo(); };
  $('.t-x', el).onclick = drop;
  box.appendChild(el);
  while (box.children.length > 3) box.firstChild.remove();
  requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('show')));
  if (kind === 'error') haptic('error');
  setTimeout(drop, ms || (kind === 'error' ? 7000 : undoable ? 5000 : 3400));
  clearTimeout(toastTimer);
}

// 창을 닫을 때(확인·X·Esc·바깥 누르기 모두) 한 번 불리는 정리 함수
let modalCloseHook = null;
let modalReturnFocus = null;
function runModalCloseHook() { const h = modalCloseHook; modalCloseHook = null; if (h) { try { h(); } catch (e) { console.error(e); } } }
function showModal(id) {
  const m = $(id);
  if (modalCloseHook && m.hidden) runModalCloseHook();
  if ($('#modalBg').hidden) modalReturnFocus = document.activeElement;
  $$('.modal').forEach((x) => { if (x !== m) hideNow(x); });
  // 화면 읽기 프로그램용: 대화상자 표시와 제목 연결, 초점은 창 안으로
  m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true');
  if (!m.hasAttribute('tabindex')) m.setAttribute('tabindex', '-1');
  const h = m.querySelector('h2, h3');
  if (h) { if (!h.id) h.id = `${m.id}Title`; m.setAttribute('aria-labelledby', h.id); }
  m.hidden = false; $('#modalBg').hidden = false;
  setTimeout(() => { if (!m.hidden && !m.contains(document.activeElement)) { try { m.focus({ preventScroll: true }); } catch (e) { /* */ } } }, 30);
}
function closeModal() {
  runModalCloseHook();
  stopTuner(); stopPcsScan(); stopInbox(); amtStopMic(); if (ytCap.on) ytCapAbort();
  if (!player.playing && typeof mediaPlaying === 'function' && sync.kind && mediaPlaying()) { mediaPause(); $('#syncPrev').textContent = '▶ 음원 듣기'; }
  const wasOpen = !$('#modalBg').hidden;
  $$('.modal').forEach((m) => { m.hidden = true; }); $('#modalBg').hidden = true;
  if (wasOpen && modalReturnFocus?.isConnected && (document.activeElement === document.body || document.activeElement?.closest?.('.modal'))) { try { modalReturnFocus.focus({ preventScroll: true }); } catch (e) { /* */ } }
  modalReturnFocus = null;
}

function updateStatus() {
  const s = state.sel;
  let info = '선택 없음 — 음표를 클릭하세요';
  if (s) {
    const ev = M.getEvent(state.score, s);
    const part = state.score.parts[s.p];
    if (ev) {
      const what = ev.rest ? `${DUR_LABEL[ev.type] || ev.type}${ev.dots ? ' (점)' : ''} 쉼표` : `${ev.notes.map(M.pitchName).join(' + ')} · ${DUR_LABEL[ev.type] || ev.type}${ev.dots ? ' (점)' : ''}`;
      const beatTicks = (M.TPQ * 4) / (part.measures[s.m].time?.beatType || 4);
      const beat = Math.floor(M.eventOffset(state.score, s) / beatTicks) + 1;
      info = `${part.name || `파트 ${s.p + 1}`} · ${s.m + 1}마디 ${beat}박 · ${what}`;
    }
  }
  if (state.range) {
    const n = rangeEvents().length;
    info = `범위 선택 ${n}개 — Ctrl+C 복사 · Ctrl+X 잘라내기 · Delete 지우기 · ↑↓ 옮기기`;
  }
  if (state.tabInput?.on) info = `TAB 입력 · ${state.tabInput.string}번 줄 · ` + info;
  $('#selInfo').textContent = info;
  $('#modeInfo').textContent = state.inputMode ? `입력 모드 · ${DUR_LABEL[state.dur.type]}${state.dur.dots ? ' (점)' : ''}` : '선택 모드';
  $('#modeInfo').classList.toggle('on', state.inputMode);
  const k = M.mainKey(state.score);
  $('#keyInfo').textContent = M.keyName(k.fifths, k.mode);
  const tl = state.timeline || getTimeline();
  $('#time').textContent = `${fmt(player.playing ? tl.tickToSec(player.currentTick()) : 0)} / ${fmt(tl.totalSec)}`;
  $('#bpmInfo').textContent = `♩=${Math.round((tl.tempoEvents[0]?.bpm || 100) * state.tempoScale)}`;
}

function tuningOptions(tab) {
  const groups = Object.entries(T.TUNINGS).map(([instr, list]) => `<optgroup label="${T.TAB_INSTRUMENTS[instr].name}">${list.map((t) => `<option value="${instr}:${t.key}" ${tab.instrument === instr && tab.tuningKey === t.key ? 'selected' : ''}>${T.TAB_INSTRUMENTS[instr].name} · ${t.name}</option>`).join('')}</optgroup>`);
  const custom = tab.tuningKey === 'custom' ? `<option value="custom" selected>악보의 조율 (${tab.tuning.length}줄)</option>` : '';
  return custom + groups.join('');
}

// 조율/카포가 바뀌면 줄·프렛을 다시 계산하도록 지움
function clearFrets(part) {
  for (const m of part.measures) for (const list of Object.values(m.voices)) for (const ev of list) for (const n of ev.notes) { delete n.string; delete n.fret; }
}

function updatePanels() {
  const score = state.score;
  $('#title').value = score.title || '';
  updateLayoutPanel();
  $('#btnHist').hidden = false;
  $('#composer').value = score.composer || '';
  $$('[data-dur]').forEach((b) => b.classList.toggle('active', b.dataset.dur === state.dur.type));
  $('#btnDot').classList.toggle('active', !!state.dur.dots);
  $('#btnInput').classList.toggle('active', state.inputMode);
  $('#btnInput').setAttribute('aria-pressed', state.inputMode);
  // 파트 목록
  const box = $('#parts');
  box.innerHTML = '';
  score.parts.forEach((p, pi) => {
    const inst = partInstrument(p);
    const row = document.createElement('div');
    row.className = 'part';
    row.innerHTML = `
      <div class="part-head"><input class="part-name" value="${(p.name || `파트 ${pi + 1}`).replace(/"/g, '&quot;')}" aria-label="파트 이름">
        <button class="mini ${p.muted ? 'on' : ''}" data-act="mute" title="음소거">M</button>
        <button class="mini ${p.solo ? 'on solo' : ''}" data-act="solo" title="이 파트만 듣기">S</button></div>
      <select class="part-inst" aria-label="악기">${[...new Set(INSTRUMENTS.map((i) => i.group))].map((g) => `<optgroup label="${g}">${INSTRUMENTS.filter((i) => i.group === g).map((i) => `<option value="${i.key}" ${i.key === inst.key ? 'selected' : ''}>${i.name}</option>`).join('')}</optgroup>`).join('')}</select>
      ${p.isDrum ? '' : `<label class="vol">이조 <select class="part-transp" aria-label="이조 악기">${TRANSP.map((t) => `<option value="${t.v}" ${t.v === partTransp(p) ? 'selected' : ''}>${t.name}</option>`).join('')}${TRANSP.some((t) => t.v === partTransp(p)) ? '' : `<option value="${partTransp(p)}" selected>${partTransp(p)}반음</option>`}</select></label>`}
      <label class="vol">음량 <input class="mx-vol" type="range" min="0" max="1" step="0.05" value="${p.volume ?? 0.8}"></label>
      <div class="mix"><label class="vol">좌 <input class="mx-pan" type="range" min="-1" max="1" step="0.1" value="${p.pan || 0}" title="좌우 위치"> 우</label>
      <label class="vol">울림 <input class="mx-rev" type="range" min="0" max="1" step="0.05" value="${p.reverb ?? 0.15}" title="리버브 (공간 울림)"></label></div>
      ${p.staves === 1 && !p.isDrum ? `
      <div class="tabopt">
        <label class="vol">보기 <select class="part-view" aria-label="보기 방식"><option value="staff">오선만</option><option value="both" ${M.showsTab(p) ? 'selected' : ''}>오선 + 타브</option></select></label>
        ${M.showsTab(p) ? `<div class="row">
          <select class="part-tuning" aria-label="조율">${tuningOptions(p.tab)}</select>
          <label class="vol capo">카포 <input class="part-capo" type="number" min="0" max="12" value="${p.tab.capo || 0}"></label>
        </div>` : ''}
      </div>` : ''}`;
    $('.part-name', row).onchange = (e) => { commit(); p.name = e.target.value; render(); };
    const viewSel = $('.part-view', row);
    if (viewSel) {
      viewSel.onchange = (e) => {
        commit();
        if (e.target.value === 'both') {
          if (!p.tab) p.tab = T.makeTab(p.program >= 32 && p.program <= 39 ? 'bass' : 'guitar');
          p.tab.show = true;
        } else if (p.tab) p.tab.show = false;
        render();
      };
    }
    const tunSel = $('.part-tuning', row);
    if (tunSel) {
      tunSel.onchange = (e) => {
        if (e.target.value === 'custom') return;
        commit();
        const [instr, key] = e.target.value.split(':');
        p.tab = { ...T.makeTab(instr, key, p.tab.capo || 0, true) };
        clearFrets(p);
        render();
      };
      $('.part-capo', row).onchange = (e) => {
        commit();
        p.tab.capo = Math.max(0, Math.min(12, Number(e.target.value) || 0));
        clearFrets(p);
        render();
      };
    }
    $('.part-inst', row).onchange = (e) => {
      const ins = INSTRUMENTS.find((i) => i.key === e.target.value);
      p.instrumentKey = ins.key; p.program = ins.program;
      player.loadRaw(ins.key).catch(() => {});
      restartIfPlaying();
      const std = INST_TRANSP[ins.key];
      toast(`${p.name || '파트'} → ${ins.name}${std && partTransp(p) !== std ? ` · 이 악기용 악보가 필요하면 “이조”에서 ${TRANSP.find((t) => t.v === std).name.split(' ')[0]}을 고르세요` : ''}`, '', std ? 6500 : 0);
    };
    const trSel = $('.part-transp', row);
    if (trSel) trSel.onchange = (e) => setPartTransposition(p, Number(e.target.value));
    $('.mx-vol', row).oninput = (e) => { p.volume = Number(e.target.value); };
    $('.mx-vol', row).onchange = () => restartIfPlaying();
    $('.mx-pan', row).oninput = (e) => { p.pan = Number(e.target.value); player.channelIn?.(pi); };
    $('.mx-rev', row).oninput = (e) => { p.reverb = Number(e.target.value); player.channelIn?.(pi); };
    $('.mx-pan', row).ondblclick = (e) => { p.pan = 0; e.target.value = 0; player.channelIn?.(pi); };
    $('[data-act=mute]', row).onclick = () => { p.muted = !p.muted; updatePanels(); restartIfPlaying(); };
    $('[data-act=solo]', row).onclick = () => { p.solo = !p.solo; updatePanels(); restartIfPlaying(); };
    box.appendChild(row);
  });
  // 전조 대상 조성 목록
  const k = M.mainKey(score);
  const names = k.mode === 'minor' ? M.KEY_NAMES_MINOR : M.KEY_NAMES_MAJOR;
  const tKey = $('#tKey');
  tKey.innerHTML = '';
  for (let f = -7; f <= 7; f++) {
    const o = document.createElement('option');
    o.value = f; o.textContent = `${names[f]} ${k.mode === 'minor' ? '단조' : '장조'} (${f > 0 ? `♯${f}` : f < 0 ? `♭${-f}` : '조표 없음'})`;
    if (f === k.fifths) o.selected = true;
    tKey.appendChild(o);
  }
  // 마디 속성 현재값
  const mi = selMeasure();
  const m0 = score.parts[0].measures[mi];
  if (m0) {
    $('#mKey').value = m0.key?.fifths ?? 0;
    $('#mKeyMode').value = m0.key?.mode === 'minor' ? 'minor' : 'major';
    const tv = `${m0.time?.beats}/${m0.time?.beatType}`;
    if ([...$('#mTime').options].some((o) => o.value === tv)) $('#mTime').value = tv;
    $('#mLabel').textContent = state.sel ? `${mi + 1}마디` : `마지막 마디(${mi + 1})`;
  }
  $('#concertToggle').checked = score.parts.some((p) => p.concertShift);
  updateStatusChips();
  document.body.classList.toggle('has-tab', score.parts.some((p) => p.tab || /guitar|bass|ukulele/.test(partInstrument(p).key || '')));
  updateChordPanel();
  updateStatus();
}

function restartIfPlaying() {
  if (player.playing) { const tl = getTimeline(); player.play(tl, playParts(), player.currentTick(), { loop: loopRange(tl) }); }
}

function setupKeyFields() {
  const mk = $('#mKey');
  for (let f = -7; f <= 7; f++) {
    const o = document.createElement('option');
    o.value = f; o.textContent = `${f > 0 ? `♯${f}` : f < 0 ? `♭${-f}` : '없음'} (${M.KEY_NAMES_MAJOR[f]}장조/${M.KEY_NAMES_MINOR[f]}단조)`;
    mk.appendChild(o);
  }
  mk.value = 0;
  const nk = $('#newForm').key;
  for (let f = -7; f <= 7; f++) {
    const o = document.createElement('option');
    o.value = f; o.textContent = `${M.KEY_NAMES_MAJOR[f]} 장조 / ${M.KEY_NAMES_MINOR[f]} 단조 (${f > 0 ? `♯${f}` : f < 0 ? `♭${-f}` : '조표 없음'})`;
    nk.appendChild(o);
  }
  nk.value = 0;
}

// 화면 건반
function buildKeyboard() {
  const kb = $('#keyboard');
  const white = [0, 2, 4, 5, 7, 9, 11];
  let html = '';
  for (let midi = 36; midi <= 96; midi++) {
    const pc = midi % 12;
    const isWhite = white.includes(pc);
    const label = pc === 0 ? `C${midi / 12 - 1}` : '';
    html += `<button class="k ${isWhite ? 'w' : 'b'}" data-midi="${midi}" tabindex="-1" aria-label="MIDI ${midi}">${label ? `<span>${label}</span>` : ''}</button>`;
  }
  kb.innerHTML = html;
  kb.addEventListener('pointerdown', (e) => {
    const b = e.target.closest('.k');
    if (!b) return;
    e.preventDefault();
    const midi = Number(b.dataset.midi);
    b.classList.add('down');
    setTimeout(() => b.classList.remove('down'), 180);
    if (!state.sel) {
      const part = state.score.parts[0];
      player.preview(partInstrument(part).key, midi).catch(() => {});
      return;
    }
    const pitch = M.spellMidi(midi, curKey(state.sel), true);
    enterPitch(pitch, { chord: e.shiftKey });
  });
  // 가운데 C 근처로 스크롤
  requestAnimationFrame(() => {
    const c4 = $('.k[data-midi="60"]', kb);
    if (c4) kb.scrollLeft = c4.offsetLeft - kb.clientWidth / 2 + 80;
  });
}

function onKey(e) {
  if (!$('#overlay').hidden) { if (!['Tab', 'Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) e.preventDefault(); return; } // 처리 중에는 단축키 막기
  if (e.target.closest('input, select, textarea') || !$('#modalBg').hidden) {
    if (e.key === 'Escape') closeModal();
    return;
  }
  const k = e.key;
  const ctrl = e.ctrlKey || e.metaKey;
  if (ctrl && (k === 'z' || k === 'Z')) { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
  if (ctrl && (k === 'y' || k === 'Y')) { e.preventDefault(); return redo(); }
  if (ctrl && (k === 's' || k === 'S')) { e.preventDefault(); return saveXml(); }
  if (ctrl && (k === 'o' || k === 'O')) { e.preventDefault(); return $('#fileInput').click(); }
  if (ctrl && (k === 'p' || k === 'P')) { e.preventDefault(); return openExport(); }
  if (k === ' ') { e.preventDefault(); return togglePlay(); }
  // 페이지 넘김 (블루투스 페달은 보통 PageDown/PageUp 또는 방향키를 보냄)
  const pageKey = k === 'PageDown' || k === 'PageUp' || (!state.sel && !state.range && /^Arrow(Up|Down|Left|Right)$/.test(k) && !ctrl && !e.shiftKey);
  if (pageKey) { e.preventDefault(); return turnPage(k === 'PageDown' || k === 'ArrowDown' || k === 'ArrowRight' ? 1 : -1); }
  // 범위·복사·붙여넣기
  if (ctrl && (k === 'c' || k === 'C')) { e.preventDefault(); return copyRange(false); }
  if (ctrl && (k === 'x' || k === 'X')) { e.preventDefault(); return copyRange(true); }
  if (ctrl && (k === 'v' || k === 'V')) { e.preventDefault(); return pasteClip(); }
  if (e.shiftKey && (k === 'ArrowLeft' || k === 'ArrowRight')) { e.preventDefault(); return extendRange(k === 'ArrowRight' ? 1 : -1); }
  if (state.range) {
    if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); return deleteRange(); }
    if (k === 'ArrowUp' || k === 'ArrowDown') { e.preventDefault(); const d = k === 'ArrowUp' ? 1 : -1; return shiftRange(ctrl ? 12 * d : d); }
    if (k === 'Escape') { return clearRange(); }
  }
  // 타브 입력: 숫자 = 프렛, ↑↓ = 줄, Alt+1~7 = 길이
  if (state.tabInput.on && !ctrl) {
    const dm = (e.code || '').match(/^(Digit|Numpad)(\d)$/);
    if (dm && e.altKey && /^[1-7]$/.test(dm[2])) { e.preventDefault(); return setDuration(DUR_KEYS[dm[2]], 0); }
    if (dm && !e.altKey) { e.preventDefault(); return tabDigit(dm[2], e.shiftKey); }
    if ((k === 'ArrowUp' || k === 'ArrowDown') && !e.altKey && !e.shiftKey) { e.preventDefault(); return moveTabString(k === 'ArrowUp' ? -1 : 1); }
  }
  if (k === 'Escape' && document.body.classList.contains('perform')) return togglePerform(false);
  if (k === 'Escape') { if (state.inputMode) { state.inputMode = false; render(); } else setSel(null); return; }
  if (/^[a-gA-G]$/.test(k) && !ctrl && !e.altKey) {
    e.preventDefault();
    if (!state.sel) return requireSel();
    return enterPitch({ ...pitchFromLetter(k.toUpperCase(), state.sel), fromLetter: true }, { chord: e.shiftKey });
  }
  if (/^[1-7]$/.test(k) && !ctrl) { e.preventDefault(); return setDuration(DUR_KEYS[k], 0); }
  if (k === '.') { e.preventDefault(); return toggleDot(); }
  if (k === '0') { e.preventDefault(); return enterRest(); }
  if (ctrl && (k === 'l' || k === 'L')) { e.preventDefault(); return openLyric(); }
  if ((k === 'k' || k === 'K') && !ctrl) { e.preventDefault(); if (!requireSel()) return; setSideTab('marks', { open: true }); $('#chordIn').focus(); return; }
  if (k === 'n' || k === 'N') { e.preventDefault(); return toggleInput(); }
  if (k === 't' || k === 'T') { e.preventDefault(); return toggleTie(); }
  if (k === 'l' || k === 'L') { e.preventDefault(); return $('#btnLoopQuick').click(); }
  if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); return deleteSel(); }
  if (k === 'ArrowUp' || k === 'ArrowDown') {
    e.preventDefault();
    const d = k === 'ArrowUp' ? 1 : -1;
    if (e.altKey) return moveChordNote(d);
    if (e.shiftKey && !ctrl) return moveStaff(-d);
    return shiftPitch(ctrl ? 12 * d : d);
  }
  if (k === 'ArrowLeft' || k === 'ArrowRight') { e.preventDefault(); return moveSel(k === 'ArrowRight' ? 1 : -1); }
  if (k === '+' || k === '=') { e.preventDefault(); return zoom(1.15); }
  if (k === '-') { e.preventDefault(); return zoom(1 / 1.15); }
  if (k === '?' ) { return showModal('#help'); }
}

function toggleInput() {
  state.inputMode = !state.inputMode;
  if (state.inputMode && !state.sel) {
    const v = Object.keys(state.score.parts[0].measures[0].voices).sort()[0];
    state.sel = { p: 0, m: 0, v, i: 0, n: 0 };
  }
  $('#score').classList.toggle('input-mode', state.inputMode);
  highlightSelection();
  updatePanels();
  toast(state.inputMode ? '입력 모드: 음 이름 키(C~B)나 화면 건반으로 입력하세요. 숫자 1~7은 음표 길이.' : '선택 모드');
}

function zoom(f) {
  setFitMode(false);
  state.zoom = clampZoom(state.zoom * f);
  $('#zoomVal').textContent = `${Math.round(state.zoom * 100)}%`;
  render();
}

function demoScore() {
  // 예제: 작은 별 (Twinkle Twinkle Little Star, 전래 동요)
  const s = M.newScore({ title: '작은 별', composer: '프랑스 민요', template: 'piano', fifths: 0, measures: 8, tempo: 96 });
  const mel = 'C4q C4q G4q G4q|A4q A4q G4h|F4q F4q E4q E4q|D4q D4q C4h|G4q G4q F4q F4q|E4q E4q D4h|G4q G4q F4q F4q|E4q E4q D4h';
  const bass = 'C3h E3h|F3h C3h|D3h C3h|G2h C3h|E3h D3h|C3h G2h|E3h D3h|C3h G2h';
  const fill = (str, voice, staff) => str.split('|').forEach((bar, mi) => {
    s.parts[0].measures[mi].voices[voice] = bar.trim().split(/\s+/).map((tok) => {
      const mm = tok.match(/^([A-G])([#b]?)(\d)([whqe])$/);
      const type = { w: 'whole', h: 'half', q: 'quarter', e: 'eighth' }[mm[4]];
      return M.makeNoteEvent({ step: mm[1], alter: mm[2] === '#' ? 1 : mm[2] === 'b' ? -1 : 0, octave: Number(mm[3]) }, type, 0, staff);
    });
  });
  fill(mel, '1', 1);
  fill(bass, '5', 2);
  s.parts[0].measures[7].barStyle = 'light-heavy';
  return s;
}

// ───────────────────────── 코드 · 가사 · 기호 · 도약 · 이조 ─────────────────────────

const selTick = (sel) => M.eventOffset(state.score, sel);

// ───── 코드 기호 ─────
function harmonyAt(sel) {
  const m = state.score.parts[sel.p]?.measures[sel.m];
  const t = selTick(sel);
  return (m?.harmonies || []).find((h) => h.tick === t) || null;
}

function applyChord(txt, { advance = true } = {}) {
  if (!requireSel()) return;
  const raw = String(txt ?? $('#chordIn').value).trim();
  const ch = raw ? C.parseChord(raw) : null;
  if (raw && !ch) return toast(`'${raw}'은(는) 코드 이름으로 읽지 못했어요. 예: C, Am7, F#m, Bb/D, Gsus4`, 'error');
  commit();
  const sel = state.sel;
  const m = state.score.parts[sel.p].measures[sel.m];
  const t = selTick(sel);
  m.harmonies = (m.harmonies || []).filter((h) => h.tick !== t);
  if (ch) m.harmonies.push({ tick: t, staff: M.getEvent(state.score, sel)?.staff || 1, chord: ch });
  if (advance && ch) { const nx = M.nextSel(state.score, sel, 1, false); if (nx) state.sel = nx; }
  $('#chordIn').value = '';
  toast(ch ? `코드 ${C.chordName(ch)} 넣음` : '코드를 지웠습니다.');
  render();
}

function updateChordPanel() {
  const box = $('#diaChords');
  if (!box) return;
  const sel = state.sel;
  const mk = sel ? state.score.parts[sel.p].measures[sel.m].key : M.mainKey(state.score);
  const list = C.diatonicChords(mk?.fifths ?? 0, mk?.mode === 'minor');
  const sig = list.join(',');
  if (box.dataset.sig !== sig) {
    box.dataset.sig = sig;
    box.innerHTML = list.map((c) => `<button data-chord="${c}">${C.chordName(C.parseChord(c))}</button>`).join('');
    $$('[data-chord]', box).forEach((b) => { b.onclick = () => applyChord(b.dataset.chord); });
  }
  const h = sel && harmonyAt(sel);
  $('#chordIn').placeholder = h ? `지금: ${C.chordName(h.chord)} (새 코드로 바꾸기)` : '코드 (예: Am7, G/B)';
  $('#btnChordStrip').classList.toggle('active', !!state.chordStrip);
}

// 악보에 쓰인 코드의 기타 운지표
function renderChordStrip() {
  const box = $('#chordStrip');
  if (!box) return;
  if (!state.chordStrip) { box.hidden = true; return; }
  const seen = new Map();
  const nM = state.score.parts[0].measures.length;
  for (let mi = 0; mi < nM; mi++) {
    for (const p of state.score.parts) {
      for (const h of (p.measures[mi]?.harmonies || []).slice().sort((a, b) => a.tick - b.tick)) {
        const nm = C.chordName(h.chord);
        if (!seen.has(nm)) seen.set(nm, h.chord);
      }
    }
  }
  const capoPart = state.score.parts.find((p) => p.tab?.capo && p.tab.instrument === 'guitar');
  const capo = capoPart?.tab.capo || state.score.layout?.chordCapo || 0;
  if (!seen.size) {
    box.innerHTML = '<span class="muted small">아직 코드가 없어요. 음표를 고르고 오른쪽 “코드 · 가사”에서 넣어 보세요.</span>';
  } else {
    const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
    box.innerHTML = (capo ? `<span class="cd-capo">카포 ${capo} · 운지 모양</span>` : '') + [...seen.entries()].map(([nm, ch]) => {
      const shapeCh = capo ? { ...ch, alter: ch.alter - capo } : ch;
      const frets = C.chordShape(shapeCh);
      const pc = ((M.STEP_PC[ch.root] + ch.alter - capo) % 12 + 12) % 12;
      const label = capo ? `${nm} (${NAMES[pc]}${ch.suffix})` : nm;
      return `<div class="cd-item">${C.chordSVG(label, frets, { w: capo ? 78 : 64, h: 84 })}</div>`;
    }).join('');
  }
  box.hidden = false;
}

// ───── 가사 ─────
const lyr = { on: false, verse: 1, busy: false };

function isLyricTarget(ev) {
  return ev && !ev.rest && !ev.grace && !ev.hidden && !ev.notes.every((n) => n.tieStop);
}
function stepLyricSel(sel, dir) {
  let s = sel;
  for (let k = 0; k < 2000; k++) {
    s = M.nextSel(state.score, s, dir, false);
    if (!s) return null;
    if (isLyricTarget(M.getEvent(state.score, s))) return s;
  }
  return null;
}

function openLyric() {
  if (!requireSel()) return;
  let s = { ...state.sel, n: 0 };
  if (!isLyricTarget(M.getEvent(state.score, s))) s = stepLyricSel(s, 1);
  if (!s) return toast('가사를 넣을 음표가 없어요.');
  state.range = null;
  commit();
  lyr.on = true;
  lyr.verse = Number($('#lyricVerse').value) || 1;
  lyr.sel = s;
  state.sel = s;
  highlightSelection();
  const box = $('#lyricBox');
  box.value = M.getLyric(M.getEvent(state.score, s), lyr.verse)?.text || '';
  placeLyricBox();
  box.focus();
  box.select();
  status('가사 입력 중 — 띄어쓰기: 다음 음표, -: 음절 잇기, Enter: 끝');
}

function placeLyricBox() {
  const box = $('#lyricBox');
  if (!box) return;
  if (!lyr.on || !lyr.sel || !state.index) { box.hidden = true; return; }
  let gn = null;
  for (const { k } of eventKeys(lyr.sel)) { gn = state.index.gMap.get(k)?.[0]; if (gn) break; }
  const wrap = $('#scoreWrap');
  box.hidden = false;
  if (!gn || !$('#score svg')) return;
  const g = gn.getSVGGElement?.();
  const wr = wrap.getBoundingClientRect();
  const unit = 10 * osmd.zoom;
  const gm = gn.parentVoiceEntry?.parentStaffEntry?.parentMeasure;
  const sb = pageSvgOf(gm).getBoundingClientRect();
  const staffTop = gm?.PositionAndShape?.AbsolutePosition?.y ?? 0;
  const x = g ? g.getBoundingClientRect().left : sb.left;
  box.style.left = `${Math.max(0, x - wr.left + wrap.scrollLeft - 8)}px`;
  box.style.top = `${sb.top - wr.top + wrap.scrollTop + (staffTop + 4.6 + (lyr.verse - 1) * 2.4) * unit}px`;
  // 화면 밖이면 스크롤
  const br = box.getBoundingClientRect();
  if (br.bottom > wr.bottom - 10 || br.top < wr.top + 10) wrap.scrollTop += br.top - wr.top - wr.height / 2;
}

// 지금 음표에 가사 저장 (syllabic는 앞 음절에 맞춰 자동)
function saveLyricAt(sel, txt, hyphen) {
  const ev = M.getEvent(state.score, sel);
  if (!ev) return;
  const t = String(txt || '').trim();
  if (!t) { M.setLyric(ev, lyr.verse, ''); return; }
  const prevSel = stepLyricSel(sel, -1);
  const prev = prevSel && M.getLyric(M.getEvent(state.score, prevSel), lyr.verse);
  const cont = prev && (prev.syllabic === 'begin' || prev.syllabic === 'middle');
  M.setLyric(ev, lyr.verse, t, hyphen ? (cont ? 'middle' : 'begin') : (cont ? 'end' : 'single'));
}

let lyricRenderTimer = null;
function lyricAdvance(text, hyphen, dir = 1, carry = '') {
  saveLyricAt(lyr.sel, text, hyphen);
  const nx = stepLyricSel(lyr.sel, dir);
  const box = $('#lyricBox');
  if (!nx) {
    finishLyric(false);
    return toast('마지막 음표까지 가사를 넣었어요.');
  }
  lyr.sel = nx;
  state.sel = nx;
  highlightSelection();
  box.value = carry || M.getLyric(M.getEvent(state.score, nx), lyr.verse)?.text || '';
  if (!carry) box.select();
  placeLyricBox();
  // 빠르게 칠 때는 잠깐 모아서 한 번에 다시 그림
  clearTimeout(lyricRenderTimer);
  lyricRenderTimer = setTimeout(() => render(), 280);
  if (carry) checkLyricBox();
}

// 띄어쓰기·하이픈이 들어오면 다음 음표로 (한글 입력기와도 잘 맞도록 입력값으로 판단)
function checkLyricBox() {
  const box = $('#lyricBox');
  const m = box.value.match(/^([^ -]*)([ -])([\s\S]*)$/);
  if (!m) return;
  if (m[2] === '-' && !m[1]) { box.value = m[3]; return; }
  lyricAdvance(m[1], m[2] === '-', 1, m[3].replace(/^ +/, ''));
}

function finishLyric(save = true) {
  if (!lyr.on) return;
  const box = $('#lyricBox');
  clearTimeout(lyricRenderTimer);
  if (save && lyr.sel) saveLyricAt(lyr.sel, box.value, false);
  lyr.on = false;
  lyr.sel = null;
  box.hidden = true;
  box.blur();
  status('');
  render();
}

function lyricKey(e) {
  if (e.isComposing || e.keyCode === 229) return;
  const box = e.target;
  if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); return finishLyric(true); }
  if (e.key === 'Tab') { e.preventDefault(); return lyricAdvance(box.value, false, e.shiftKey ? -1 : 1); }
  if (e.key === 'ArrowLeft' && box.selectionStart === 0 && box.selectionEnd === 0) { e.preventDefault(); return lyricAdvance(box.value, false, -1); }
  if (e.key === 'ArrowRight' && box.selectionStart === box.value.length) { e.preventDefault(); return lyricAdvance(box.value, false, 1); }
}

// 가사 한꺼번에
function lyricTokens(text, perChar) {
  const out = [];
  const isLetter = (ch) => /[\p{L}\p{N}]/u.test(ch);
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    if (/^_+$/.test(word)) { for (let i = 0; i < word.length; i++) out.push(null); continue; }
    if (perChar && /[가-힣]/.test(word)) {
      for (const ch of [...word]) {
        if (!isLetter(ch) && out.length && out[out.length - 1]) out[out.length - 1].text += ch;
        else out.push({ text: ch, syll: 'single' });
      }
      continue;
    }
    const parts = word.split('-').filter(Boolean);
    parts.forEach((p, i) => out.push({ text: p, syll: parts.length === 1 ? 'single' : i === 0 ? 'begin' : i === parts.length - 1 ? 'end' : 'middle' }));
  }
  return out;
}

function firstNoteSel(p = 0) {
  const part = state.score.parts[p];
  for (let mi = 0; mi < part.measures.length; mi++) {
    const v = Object.keys(part.measures[mi].voices).sort((a, b) => Number(a) - Number(b))[0];
    const list = part.measures[mi].voices[v] || [];
    const i = list.findIndex(isLyricTarget);
    if (i >= 0) return { p, m: mi, v, i, n: 0 };
  }
  return null;
}

function applyBulkLyrics() {
  const toks = lyricTokens($('#lyricText').value, $('#lyricKo').checked);
  if (!toks.length) return toast('가사를 입력해 주세요.');
  let s = state.sel ? { ...state.sel, n: 0 } : firstNoteSel(0);
  if (s && !isLyricTarget(M.getEvent(state.score, s))) s = stepLyricSel(s, 1);
  if (!s) return toast('가사를 넣을 음표가 없어요.');
  const verse = Number($('#lyricVerse').value) || 1;
  commit();
  let n = 0;
  for (const t of toks) {
    if (!s) break;
    if (t) { M.setLyric(M.getEvent(state.score, s), verse, t.text, t.syll); n++; }
    s = stepLyricSel(s, 1);
  }
  closeModal();
  toast(`${verse}절 가사 ${n}개를 넣었어요.${n < toks.filter(Boolean).length ? ' (음표가 모자라 일부는 남았어요)' : ''}`);
  render();
}

function clearVerse() {
  const verse = Number($('#lyricVerse').value) || 1;
  const p = state.sel?.p ?? 0;
  commit();
  for (const m of state.score.parts[p].measures) for (const list of Object.values(m.voices)) for (const ev of list) if (ev.lyricsXml) M.setLyric(ev, verse, '');
  closeModal();
  toast(`${verse}절 가사를 지웠어요.`);
  render();
}

// ───── 셈여림 · 헤어핀 · 아티큘레이션 · 이음줄 ─────
const DYN_SOUND = { pp: 36, p: 54, mp: 71, mf: 89, f: 106, ff: 124, fff: 141, sfz: 112, fp: 96 };

function applyDynamic(d) {
  if (!requireSel()) return;
  const sel = state.range ? rangeEvents()[0].sel : state.sel;
  const ev = M.getEvent(state.score, sel);
  const t = selTick(sel);
  const m = state.score.parts[sel.p].measures[sel.m];
  const staff = ev?.staff || 1;
  const existing = m.directions.find((x) => x.tick === t && /<dynamics/.test(x.xml || '') && (x.staff || 1) === staff);
  commit();
  m.directions = m.directions.filter((x) => x !== existing);
  const same = existing && existing.xml.includes(`<${d}/>`);
  if (!same) m.directions.push({ tick: t, staff, xml: `<direction placement="below"><direction-type><dynamics><${d}/></dynamics></direction-type><staff>${staff}</staff><sound dynamics="${DYN_SOUND[d] || 89}"/></direction>` });
  toast(same ? '셈여림을 지웠어요.' : `셈여림 ${d} 넣음`);
  render();
}

function applyWedge(type) {
  if (!requireSel()) return;
  const evs = state.range ? rangeEvents() : [{ sel: state.sel }];
  const a = evs[0].sel; const b = evs[evs.length - 1].sel;
  const part = state.score.parts[a.p];
  const staff = M.getEvent(state.score, a)?.staff || 1;
  const ta = selTick(a);
  const tb = evs.length === 1 ? M.measureLength(state.score, a.m) : selTick(b) + (M.getEvent(state.score, b)?.dur || 0);
  const isWedge = (x, k) => new RegExp(`<wedge[^>]*type="${k}"`).test(x.xml || '');
  commit();
  const ma = part.measures[a.m];
  const old = ma.directions.find((x) => x.tick === ta && (isWedge(x, 'crescendo') || isWedge(x, 'diminuendo')));
  if (old) {
    ma.directions = ma.directions.filter((x) => x !== old);
    for (let mi = a.m; mi < part.measures.length; mi++) {
      const mm = part.measures[mi];
      const idx = mm.directions.findIndex((x) => isWedge(x, 'stop') && (mi > a.m || x.tick >= ta));
      if (idx >= 0) { mm.directions.splice(idx, 1); break; }
    }
    if (old.xml.includes(type)) { toast('헤어핀을 지웠어요.'); return render(); }
  }
  ma.directions.push({ tick: ta, staff, xml: `<direction placement="below"><direction-type><wedge type="${type}" number="1"/></direction-type><staff>${staff}</staff></direction>` });
  part.measures[b.m].directions.push({ tick: tb, staff, xml: `<direction placement="below"><direction-type><wedge type="stop" number="1"/></direction-type><staff>${staff}</staff></direction>` });
  toast(type === 'crescendo' ? '크레셴도 넣음' : '디크레셴도 넣음');
  render();
}

function toggleArt(kind) {
  const sels = techTargets().filter((s) => { const ev = M.getEvent(state.score, s); return ev && !ev.rest; });
  if (!sels.length) return toast('먼저 음표를 선택해 주세요.');
  const score = state.score;
  const names = { staccato: '스타카토', accent: '악센트', tenuto: '테누토', 'strong-accent': '마르카토', staccatissimo: '스타카티시모', fermata: '늘임표', slur: '이음줄' };
  if (kind === 'slur') {
    const a = M.getEvent(score, sels[0]).notes[0];
    if (M.hasNotation(a, 'slurStart')) {
      commit();
      M.setNotation(a, 'slurStart', false);
      let s = sels[0];
      for (let k = 0; k < 400 && s; k++) {
        s = M.nextSel(score, s, 1, false);
        const ev = s && M.getEvent(score, s);
        if (ev && !ev.rest && M.hasNotation(ev.notes[0], 'slurStop')) { M.setNotation(ev.notes[0], 'slurStop', false); break; }
      }
      toast('이음줄을 지웠어요.');
      return render();
    }
    let last = sels[sels.length - 1];
    if (sels.length < 2) {
      last = null;
      let s = sels[0];
      for (let k = 0; k < 50 && s; k++) { s = M.nextSel(score, s, 1, false); const ev = s && M.getEvent(score, s); if (ev && !ev.rest && !ev.grace) { last = s; break; } }
      if (!last) return toast('이음줄을 이을 다음 음표가 없어요. 두 음 이상을 Shift로 골라 주세요.');
    }
    commit();
    M.setNotation(a, 'slurStart', true);
    M.setNotation(M.getEvent(score, last).notes[0], 'slurStop', true);
    toast('이음줄 넣음');
    return render();
  }
  commit();
  const on = !M.hasNotation(M.getEvent(score, sels[0]).notes[0], kind);
  for (const s of sels) M.setNotation(M.getEvent(score, s).notes[0], kind, on);
  toast(`${names[kind]} ${on ? '넣음' : '뺌'} (${sels.length}개 음표)`);
  render();
}

// ───── 도약 기호 · 다른 결말(괄호) ─────
function fillNavSelect() {
  const sel = $('#navMark');
  if (!sel || sel.options.length) return;
  sel.innerHTML = Object.entries(M.NAV_MARKS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('');
}

function toggleNav(key) {
  const def = M.NAV_MARKS[key];
  if (!def) return;
  const mi = selMeasure();
  const score = state.score;
  const want = JSON.stringify(M.navInfo(def.xml));
  const isSame = (d) => JSON.stringify(M.navInfo(d.xml)) === want;
  const has = score.parts.some((p) => (p.measures[mi]?.directions || []).some(isSame));
  commit();
  for (const p of score.parts) {
    const m = p.measures[mi];
    // 한 마디에 도약(D.C./D.S.)은 하나만
    m.directions = m.directions.filter((d) => !isSame(d) && !(def.xml.includes('dacapo') || def.xml.includes('dalsegno') ? M.navInfo(d.xml)?.jump : false));
  }
  if (!has) score.parts[0].measures[mi].directions.push({ tick: def.end ? M.measureLength(score, mi) : 0, staff: 1, xml: def.xml });
  toast(`${mi + 1}마디: ${def.label} ${has ? '뺌' : '넣음'}${!has && /D\.[CS]/.test(def.label) ? ' — 재생할 때 그대로 따라가요' : ''}`);
  render();
}

function measureSpan() {
  if (state.range) { const a = state.range.a.m; const b = state.range.b.m; return [Math.min(a, b), Math.max(a, b)]; }
  const mi = selMeasure();
  return [mi, mi];
}

function setVolta(num) {
  const [m0, m1] = measureSpan();
  commit();
  for (const p of state.score.parts) {
    const ms = p.measures;
    if (!num) {
      let a = m0; let b = m1;
      while (a > 0 && ms[a - 1].ending && !ms[a - 1].endingStop && ms[a].ending) a--;
      while (b < ms.length - 1 && ms[b].ending && !ms[b].endingStop) b++;
      for (let k = a; k <= b; k++) Object.assign(ms[k], { ending: null, endingStart: null, endingStop: false, endingType: undefined });
    } else {
      for (let k = m0; k <= m1; k++) Object.assign(ms[k], { ending: [num], endingStart: k === m0 ? [num] : null, endingStop: k === m1, endingType: num === 1 ? 'stop' : 'discontinue' });
      if (num === 1 && !ms[m1].repeatEnd) ms[m1].repeatEnd = true;
    }
  }
  toast(num ? `${m0 + 1}${m1 > m0 ? `~${m1 + 1}` : ''}마디: ${num}번 괄호${num === 1 ? ' (끝에 도돌이표도 넣었어요)' : ''}` : '괄호를 지웠어요.');
  render();
}

// ───── 이조 악기 ─────
const TRANSP = [
  { v: 0, name: '실음 (C 악기)' },
  { v: -2, name: 'B♭ (클라리넷·트럼펫·소프라노색소폰)' },
  { v: -9, name: 'E♭ (알토 색소폰)' },
  { v: -14, name: 'B♭ 테너 (테너 색소폰)' },
  { v: -21, name: 'E♭ 바리톤 (바리톤 색소폰)' },
  { v: -7, name: 'F (호른·잉글리시호른)' },
  { v: -3, name: 'A (A 클라리넷)' },
  { v: 3, name: 'E♭ 소프라노 (E♭ 클라리넷)' },
  { v: -5, name: 'G (알토 플루트)' },
  { v: -12, name: '옥타브 아래로 소리 (기타·베이스)' },
  { v: 12, name: '옥타브 위로 소리 (피콜로)' },
];
const INST_TRANSP = { trumpet: -2, clarinet: -2, alto_sax: -9 };
const partTransp = (p) => (p.concertShift ?? p.transposeChromatic) || 0;

function setPartTransposition(p, v) {
  const old = partTransp(p);
  if (old === v) return;
  commit();
  if (p.concertShift != null) p.concertShift = v || undefined; // 실음 보기 중: 보이는 음은 그대로
  else {
    M.transposePart(state.score, p, old - v); // 소리는 그대로, 적는 음만 바뀜
    p.transposeChromatic = v;
  }
  if (!p.concertShift) delete p.concertShift;
  const nm = TRANSP.find((x) => x.v === v)?.name || `${v}반음`;
  toast(`${p.name || '파트'}: ${nm} 악보로 바꿨어요. (소리는 그대로)`);
  render();
}

function toggleConcert(on) {
  const parts = state.score.parts.filter((p) => (on ? p.transposeChromatic : p.concertShift));
  if (!parts.length) {
    $('#concertToggle').checked = false;
    if (on) toast('이조 악기 파트가 없어요. 파트 · 악기에서 “이조”를 골라 보세요.');
    return;
  }
  commit();
  for (const p of parts) {
    if (on) { const tc = p.transposeChromatic; M.transposePart(state.score, p, tc); p.concertShift = tc; p.transposeChromatic = 0; }
    else { const tc = p.concertShift; M.transposePart(state.score, p, -tc); p.transposeChromatic = tc; delete p.concertShift; }
  }
  toast(on ? '실음(콘서트 피치)으로 보여줘요.' : '각 악기의 기보음으로 보여줘요.');
  render();
}

// 한 화면씩 넘기기 — 끝에 닿으면 다음 구간
function turnPage(dir) {
  const w = $('#scoreWrap');
  const atEnd = dir > 0 ? w.scrollTop + w.clientHeight >= w.scrollHeight - 4 : w.scrollTop <= 2;
  if (atEnd && state.vr) {
    if (dir > 0 && state.vr.to < state.vr.n) return viewPage(1);
    if (dir < 0 && state.vr.from > 0) {
      state.viewFrom = state.vr.from - state.vr.size; state.sel = null;
      return render({ keepScroll: false }).then(() => { w.scrollTop = w.scrollHeight; });
    }
  }
  w.scrollBy({ top: dir * w.clientHeight * 0.85, behavior: 'smooth' });
}

// ───── 큰 악보: 구간 보기 ─────
function staffCount() { return state.score.parts.reduce((a, p) => a + p.staves + (M.showsTab(p) ? 1 : 0), 0); }
function viewRange() {
  const s = state.score;
  const n = s.parts[0]?.measures.length || 0;
  const sc = staffCount();
  if (state.viewAll || n * sc <= 480) return null;
  const size = Math.max(8, Math.floor(240 / sc / 4) * 4);
  if (n <= size + 4) return null;
  let from = Math.max(0, Math.min(n - 1, state.viewFrom || 0));
  from = Math.floor(from / size) * size;
  return { from, to: Math.min(n, from + size), size, n };
}
function updateViewBar() {
  const bar = $('#viewBar');
  if (!bar) return;
  const n = state.score.parts[0]?.measures.length || 0;
  const big = n * staffCount() > 480;
  bar.hidden = !big;
  if (!big) return;
  const vr = state.vr;
  $('#viewInfo').textContent = vr ? `${vr.from + 1}–${vr.to}마디 / 전체 ${n}마디` : `전체 ${n}마디를 모두 그림`;
  $('#viewPrev').disabled = !vr || vr.from === 0;
  $('#viewNext').disabled = !vr || vr.to >= n;
  $('#viewAll').textContent = vr ? '전체 보기 (느림)' : '구간 보기 (빠름)';
}
function viewPage(dir) {
  const vr = state.vr;
  if (!vr) return;
  state.viewFrom = Math.max(0, vr.from + dir * vr.size);
  state.sel = null;
  render({ keepScroll: false }).then(() => { $('#scoreWrap').scrollTop = 0; });
}

// ───────────────────────── 촬영 · 원본 대조 · 확인할 마디 ─────────────────────────

// ───── 카메라로 여러 장 찍기 ─────
const cam = { items: [], kind: 'staff' }; // items: { file, url, rot }

// kind: 'play'(사진 위에서 바로 연주) · 'staff'(오선 악보로) · 'tab'(타브 악보로)
function setCamKind(kind) {
  if (kind === 'play' && !LA.STANDALONE) kind = 'staff';
  const r = $(`#camForm input[name="kind"][value="${kind}"]`);
  if (r) r.checked = true;
  cam.play = kind === 'play';
  $('#camTitle').textContent = '악보 촬영';
  $('#camKindNote').innerHTML = kind === 'play' ? '찍은 사진 위에서 <b>바로 연주</b>해요. 고치고 싶으면 나중에 [악보로 옮기기]를 누르면 돼요.'
    : kind === 'tab' ? '기타·베이스·우쿨렐레 <b>타브 악보</b>를 읽어 편집할 수 있는 악보로 옮겨요.'
      : '<b>오선 악보</b>를 읽어 편집할 수 있는 악보로 옮겨요. 여러 쪽이면 순서대로 찍어 주세요.';
  renderCamList();
}
function openCamera(kind = 'staff') {
  if (kind === true) kind = 'play';
  if (kind === false) kind = 'staff';
  cam.autoGo = false;
  $('#camKindPlay').hidden = !LA.STANDALONE;
  setCamKind(kind);
  showModal('#camDlg');
}

// ───── 파일 열기 하나로: 악보 파일은 바로 열고, 사진·PDF는 무엇을 할지 물어봄 ─────
const isScoreImage = (f) => /\.(pdf|png|jpe?g|tiff?|bmp|gif|webp|heic)$/i.test(f.name) || /^image\//.test(f.type || '') || f.type === 'application/pdf';
let whatJob = null;
function openFiles(fs) {
  if (!fs.length) return;
  const imgs = fs.filter(isScoreImage);
  if (!imgs.length) return openFile(fs[0]);
  whatJob = imgs;
  $('#whatPlay').hidden = !LA.STANDALONE;
  $('#whatWhat').textContent = imgs.length > 1 ? `${imgs[0].name} 외 ${imgs.length - 1}개` : imgs[0].name;
  showModal('#whatDlg');
}
async function runWhat(kind) {
  const files = whatJob;
  if (!files) return;
  whatJob = null;
  closeModal();
  const [first, ...more] = files;
  if (kind === 'staff') { if (LA.STANDALONE) LA.warmOmr(); return recognize(first, { more }); }
  if (kind === 'tab') {
    state.pendingTabFile = first; state.pendingTabMore = more;
    $('#tabFileName').textContent = files.length > 1 ? `${files.length}개 파일` : first.name;
    return showModal('#tabDlg');
  }
  // 바로 연주: PDF는 쪽마다 사진으로 바꿔서
  LA.warmOmr();
  cam.items.forEach((it) => URL.revokeObjectURL(it.url));
  cam.items = []; cam.autoGo = false;
  setCamKind('play');
  await addCamFiles(files);
  if (!cam.items.length) return toast('열 수 있는 사진·PDF가 없어요.', 'error');
  camRecognize();
}

async function addCamFiles(files) {
  for (const f of files) {
    if (/\.pdf$/i.test(f.name) || f.type === 'application/pdf') {
      // PDF는 쪽마다 사진처럼 바꿔서 넣음
      try {
        $('#camGo').disabled = true; $('#camGo').textContent = 'PDF 여는 중…';
        const blobs = await LA.pdfToImages(await f.arrayBuffer(), { scale: 2.2, type: 'image/jpeg' });
        blobs.forEach((b, i) => { const pf = new File([b], `${f.name.replace(/\.pdf$/i, '')} ${i + 1}쪽.jpg`, { type: 'image/jpeg' }); cam.items.push({ file: pf, url: URL.createObjectURL(pf), rot: 0 }); });
      } catch (e) { toast(`PDF를 열지 못했어요: ${e.message}`, 'error'); }
      continue;
    }
    if (!/^image\//.test(f.type) && !/\.(jpe?g|png|heic|tiff?)$/i.test(f.name)) continue;
    cam.items.push({ file: f, url: URL.createObjectURL(f), rot: 0 });
  }
  renderCamList();
  // '사진·PDF 고르기'로 들어왔으면 고르자마자 바로 시작 (한 번 덜 누르게)
  if (cam.autoGo && cam.play && cam.items.length) { cam.autoGo = false; camRecognize(); }
}

function renderCamList() {
  const box = $('#camList');
  if (!cam.items.length) {
    box.innerHTML = '<p class="muted small cam-empty">아직 사진이 없어요. 📷 찍기 또는 사진 고르기를 눌러 주세요.<br>악보가 화면에 꽉 차게, 그림자 없이, 반듯하게 찍으면 잘 읽혀요.</p>';
  } else {
    box.innerHTML = cam.items.map((it, i) => `
      <div class="cam-item">
        <div class="cam-thumb"><img src="${it.url}" style="transform: rotate(${it.rot}deg)" alt="${i + 1}번째 사진"></div>
        <div class="cam-tools"><b>${i + 1}</b>
          <button class="mini" data-cam="left" data-i="${i}" title="앞으로" ${i === 0 ? 'disabled' : ''}>◀</button>
          <button class="mini" data-cam="right" data-i="${i}" title="뒤로" ${i === cam.items.length - 1 ? 'disabled' : ''}>▶</button>
          <button class="mini" data-cam="rot" data-i="${i}" title="돌리기">⟳</button>
          <button class="mini" data-cam="del" data-i="${i}" title="빼기">✕</button></div>
      </div>`).join('');
    $$('[data-cam]', box).forEach((b) => {
      b.onclick = () => {
        const i = Number(b.dataset.i);
        const it = cam.items[i];
        if (b.dataset.cam === 'left') [cam.items[i - 1], cam.items[i]] = [cam.items[i], cam.items[i - 1]];
        if (b.dataset.cam === 'right') [cam.items[i + 1], cam.items[i]] = [cam.items[i], cam.items[i + 1]];
        if (b.dataset.cam === 'rot') it.rot = (it.rot + 90) % 360;
        if (b.dataset.cam === 'del') { URL.revokeObjectURL(it.url); cam.items.splice(i, 1); }
        renderCamList();
      };
    });
  }
  $('#camGo').disabled = !cam.items.length;
  $('#camGo').textContent = cam.play ? (cam.items.length ? `▶ ${cam.items.length}장 바로 연주` : '▶ 바로 연주') : (cam.items.length ? `${cam.items.length}장 인식하기` : '인식하기');
}

// 사진 방향(EXIF)·회전을 바로잡고 너무 크면 줄임 (긴 변 3200px)
function prepPhoto(it, i) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const sc = Math.min(1, 3200 / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.round(img.naturalWidth * sc); const h = Math.round(img.naturalHeight * sc);
      const turn = it.rot === 90 || it.rot === 270;
      const cv = document.createElement('canvas');
      cv.width = turn ? h : w; cv.height = turn ? w : h;
      const g = cv.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
      g.translate(cv.width / 2, cv.height / 2);
      g.rotate((it.rot * Math.PI) / 180);
      g.drawImage(img, -w / 2, -h / 2, w, h);
      cv.toBlob((b) => (b ? resolve(new File([b], `photo${String(i + 1).padStart(2, '0')}.jpg`, { type: 'image/jpeg' })) : reject(new Error('사진을 바꾸지 못했어요.'))), 'image/jpeg', 0.92);
    };
    img.onerror = () => reject(new Error(`${i + 1}번째 사진을 열지 못했어요. (아이폰 HEIC 사진이면 설정 → 카메라 → 포맷 → '높은 호환성'으로 찍어 주세요)`));
    img.src = it.url;
  });
}

async function camRecognize() {
  if (!cam.items.length) return;
  let files;
  try { files = await Promise.all(cam.items.map(prepPhoto)); } catch (e) { return toast(e.message, 'error'); }
  const kind = $('#camForm').kind.value;
  cam.play = kind === 'play';
  closeModal();
  cam.items.forEach((it) => URL.revokeObjectURL(it.url));
  cam.items = [];
  if (cam.play) { startPhotoPlay(files); return; }
  const [first, ...more] = files;
  if (kind === 'tab') {
    state.pendingTabFile = first; state.pendingTabMore = more;
    $('#tabFileName').textContent = `사진 ${files.length}장`;
    showModal('#tabDlg');
  } else recognize(first, { more });
}

// ───── 원본 대조 ─────
async function setOriginal(files, isPdf) {
  const pages = [];
  try {
    for (const f of files) {
      if (/\.pdf$/i.test(f.name) || f.type === 'application/pdf') {
        const fd = new FormData(); fd.append('file', f);
        const r = await fetch('api/pages', { method: 'POST', body: fd });
        const js = await r.json().catch(() => ({}));
        if (r.ok && js.pages) pages.push(...js.pages);
      } else pages.push(URL.createObjectURL(f));
    }
  } catch (e) { console.warn('원본 페이지 준비 실패', e); }
  if (!pages.length) return;
  revokeOrig(state.orig);
  state.orig = { pages, zoom: state.orig?.zoom || 1 };
  $('#btnOrig').hidden = false;
  renderOriginal();
  updatePhotoBtn();
  savePhotos();
}

function renderOriginal() {
  const body = $('#origBody');
  if (!state.orig) { body.innerHTML = '<p class="muted small">PDF·사진으로 인식한 악보는 여기서 원본과 나란히 볼 수 있어요.</p>'; return; }
  body.innerHTML = state.orig.pages.map((u, i) => `<div class="orig-page" data-page="${i}"><span class="orig-no">${i + 1}쪽</span><img src="${u}" alt="원본 ${i + 1}쪽" style="width:${Math.round(state.orig.zoom * 100)}%"></div>`).join('');
}

function toggleOriginal(on = !document.body.classList.contains('orig-open')) {
  document.body.classList.toggle('orig-open', on);
  $('#btnOrig').classList.toggle('active', on);
  if (on) { renderOriginal(); updateSuspectInfo(); if (state.sel) syncOriginal(state.sel.m); }
  setTimeout(() => { if (state.score) render(); }, 30); // 악보 폭이 바뀌니 다시 그림
}

// 고른 마디가 원본의 어느 쪽·어느 줄쯤인지 따라가기 (쪽 나눔·줄 바꿈 정보 이용)
function syncOriginal(mi) {
  if (!state.orig || !document.body.classList.contains('orig-open')) return;
  const ms = state.score.parts[0].measures;
  const nPages = state.orig.pages.length;
  let page = 0; let sys = 0;
  const pageOf = []; const sysOf = []; const sysCount = [];
  ms.forEach((m, i) => {
    if (i > 0 && m.newPage) { page++; sys = 0; } else if (i > 0 && m.newSystem) sys++;
    pageOf[i] = page; sysOf[i] = sys; sysCount[page] = Math.max(sysCount[page] || 0, sys + 1);
  });
  let pg; let frac;
  if (page + 1 === nPages && nPages > 1) { pg = pageOf[mi]; frac = sysCount[pg] > 1 ? sysOf[mi] / sysCount[pg] : 0; }
  else { const f = mi / Math.max(1, ms.length); pg = Math.min(nPages - 1, Math.floor(f * nPages)); frac = f * nPages - pg; }
  const el = $(`#origBody .orig-page[data-page="${pg}"]`);
  if (!el) return;
  const body = $('#origBody');
  const img = $('img', el);
  body.scrollTo({ top: el.offsetTop - body.offsetTop + (img?.clientHeight || 0) * Math.max(0, frac * 0.92) - 30, behavior: 'smooth' });
  $$('#origBody .orig-page').forEach((x) => x.classList.toggle('cur', x === el));
}

// ───── 확인할 마디 (박자 길이가 맞지 않는 마디) ─────
function suspectMeasures() {
  const s = state.score; const out = new Set();
  s.parts.forEach((p, pi) => p.measures.forEach((m, mi) => {
    if (m.implicit || out.has(mi)) return;
    const cap = M.measureCapacity(s, pi, mi);
    for (const list of Object.values(m.voices)) {
      if (!list.some((e) => !e.hidden)) continue;
      if (Math.abs(M.voiceLength(list) - cap) > 2) { out.add(mi); break; }
    }
  }));
  // 마지막 마디는 못갖춘마디로 끝날 수 있으니 제외
  out.delete(s.parts[0].measures.length - 1);
  return [...out].sort((a, b) => a - b);
}

function drawSuspects() {
  for (const el of $$('.suspect-band')) el.parentNode.removeChild(el);
  if (!state.suspectOn || !osmd?.GraphicSheet) return;
  if (!$('#score svg')) return;
  const box = $('#score').getBoundingClientRect();
  const unit = 10 * osmd.zoom;
  const rows = osmd.GraphicSheet.MeasureList;
  const off = state.viewOff || 0;
  for (const mi of suspectMeasures()) {
    const row = (rows[mi - off] || []).filter(Boolean);
    if (!row.length) continue;
    const sb = pageSvgOf(row[0]).getBoundingClientRect();
    const first = row[0].PositionAndShape; const last = row[row.length - 1].PositionAndShape;
    const d = document.createElement('div');
    d.className = 'suspect-band';
    d.title = `${mi + 1}마디: 박자 길이가 맞지 않아요 — 원본과 비교해 확인해 주세요`;
    d.style.left = `${sb.left - box.left + (first.AbsolutePosition.x + first.BorderLeft) * unit}px`;
    d.style.top = `${sb.top - box.top + (first.AbsolutePosition.y - 1.5) * unit}px`;
    d.style.width = `${(first.BorderRight - first.BorderLeft) * unit}px`;
    d.style.height = `${(last.AbsolutePosition.y + 4 + 3 - first.AbsolutePosition.y) * unit}px`;
    d.dataset.m = mi;
    $('#score').appendChild(d);
  }
  updateSuspectInfo();
}

function updateSuspectInfo() {
  const el = $('#suspInfo');
  if (!el) return;
  const list = state.suspectOn ? suspectMeasures() : [];
  const lows = state.suspectOn ? lowNotes().length : 0;
  el.textContent = state.suspectOn ? (list.length || lows ? `확인할 마디 ${list.length}곳${lows ? ` · 확인할 음 ${lows}개` : ''}` : '확인할 곳 없음 👍') : '';
  $('#suspNext').hidden = !list.length && !lows;
  $('#suspToggle').checked = !!state.suspectOn;
  // 악보 화면 위 안내 막대: 빨간 표시가 무엇인지, 고치기·끄기
  const bar = $('#suspBar');
  if (bar) {
    bar.hidden = !state.suspectOn || (!list.length && !lows);
    $('#suspBarTitle').textContent = `확인할 마디 ${list.length}곳${lows ? ` · 확인할 음 ${lows}개` : ''}`;
    $('#suspBarFix').hidden = !list.length;
  }
}

function nextSuspect() {
  const list = [...new Set([...suspectMeasures(), ...lowNotes().map((x) => x.m)])].sort((a, b) => a - b);
  if (!list.length) return toast('박자가 어긋난 마디가 없어요.');
  const cur = state.sel ? state.sel.m : -1;
  const mi = list.find((x) => x > cur) ?? list[0];
  const part = state.score.parts[0];
  const v = Object.keys(part.measures[mi].voices).sort((a, b) => Number(a) - Number(b))[0];
  state.range = null;
  setSel({ p: 0, m: mi, v, i: 0, n: 0 });
  syncOriginal(mi);
  setTimeout(() => {
    const band = $(`.suspect-band[data-m="${mi}"]`);
    if (band) band.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, 80);
  toast(`${mi + 1}마디 — 원본과 비교해서 음 길이·쉼표를 맞춰 주세요.`);
}

// ───────────────────────── 음원·유튜브 맞춰 듣기 · 연주 화면 · 다른 기기 ─────────────────────────

const sync = { kind: null, audio: null, yt: null, name: '', offset: 0, recBpm: 0, mute: false, lastCheck: 0 };

const scoreBpm0 = () => (getTimeline().tempoEvents[0]?.bpm || 100);
const syncK = () => (sync.recBpm > 0 ? scoreBpm0() / sync.recBpm : 1);
const mediaTime = () => (sync.kind === 'yt' ? (sync.yt?.getCurrentTime?.() || 0) : (sync.audio?.currentTime || 0));
const mediaPlaying = () => (sync.kind === 'yt' ? sync.yt?.getPlayerState?.() === 1 : sync.audio && !sync.audio.paused);
function mediaSeek(t) { if (sync.kind === 'yt') sync.yt?.seekTo?.(Math.max(0, t), true); else if (sync.audio) sync.audio.currentTime = Math.max(0, t); }
function mediaPlay() { if (sync.kind === 'yt') sync.yt?.playVideo?.(); else sync.audio?.play().catch(() => {}); }
function mediaPause() { if (sync.kind === 'yt') sync.yt?.pauseVideo?.(); else sync.audio?.pause(); }
function mediaRate(r) {
  if (sync.kind === 'yt') {
    const ok = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
    const near = ok.reduce((a, b) => (Math.abs(b - r) < Math.abs(a - r) ? b : a), 1);
    if (sync.yt?.getPlaybackRate?.() !== near) sync.yt?.setPlaybackRate?.(near);
  } else if (sync.audio && Math.abs(sync.audio.playbackRate - r) > 0.001) {
    sync.audio.playbackRate = r;
    sync.audio.preservesPitch = true;
  }
}

// 연주 위치(tick)에 맞는 음원 시각
function syncTick(tick, tl) {
  if (!sync.kind || !player.playing || tick < 0) return;
  const now = performance.now();
  if (now - sync.lastCheck < 250) return;
  sync.lastCheck = now;
  const rate = syncK() * state.tempoScale;
  const want = sync.offset + rate * tl.tickToSec(tick);
  mediaRate(rate);
  if (want < 0) { if (mediaPlaying()) mediaPause(); return; }
  if (!mediaPlaying()) { mediaSeek(want); mediaPlay(); return; }
  if (Math.abs(mediaTime() - want) > 0.2) mediaSeek(want); // 구간 반복·위치 이동 따라가기
}
function syncStop() { if (sync.kind) mediaPause(); }

function ytId(url) {
  const m = String(url).match(/(?:youtu\.be\/|v=|shorts\/|embed\/)([\w-]{11})/);
  return m ? m[1] : (/^[\w-]{11}$/.test(url.trim()) ? url.trim() : null);
}
function loadYouTubeApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  return new Promise((resolve, reject) => {
    window.onYouTubeIframeAPIReady = () => resolve(window.YT);
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => reject(new Error('유튜브에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.'));
    document.head.appendChild(s);
  });
}

function syncDisconnect() {
  mediaPause();
  if (sync.audio) { URL.revokeObjectURL(sync.audio.src); sync.audio = null; }
  if (sync.yt) { try { sync.yt.destroy(); } catch (e) { /* */ } sync.yt = null; }
  $('#syncVideo').hidden = true;
  sync.kind = null; sync.name = ''; sync.take = null;
  updateSyncUI();
}

async function syncUseFile(file) {
  syncDisconnect();
  sync.audio = new Audio(URL.createObjectURL(file));
  sync.audio.preload = 'auto';
  sync.kind = 'audio'; sync.name = file.name;
  updateSyncUI();
  toast(`음원 연결: ${file.name} — 첫 박 위치를 맞춰 주세요.`);
}

async function syncUseYouTube(url) {
  const id = ytId(url);
  if (!id) return toast('유튜브 주소를 확인해 주세요. (예: https://youtu.be/…)', 'error');
  syncDisconnect();
  try {
    const YT = await loadYouTubeApi();
    $('#syncVideo').hidden = false;
    $('#syncVideo').innerHTML = '<div id="ytBox"></div>';
    await new Promise((resolve) => {
      sync.yt = new YT.Player('ytBox', { width: 320, height: 180, videoId: id, playerVars: { playsinline: 1, rel: 0 }, events: { onReady: resolve } });
    });
    sync.kind = 'yt'; sync.name = `유튜브 ${id}`;
    updateSyncUI();
    toast('유튜브 영상을 연결했어요. 첫 박 위치를 맞춰 주세요.');
  } catch (e) { toast(e.message, 'error'); }
}

function updateSyncUI() {
  $('#syncName').textContent = sync.kind ? `연결됨: ${sync.name}` : '연결된 음원이 없어요.';
  $('#syncSetup').hidden = !sync.kind;
  $('#btnSync').classList.toggle('active', !!sync.kind);
  $('#syncOffset').value = sync.offset.toFixed(2);
}

// 미리 듣기: 음원을 틀어 놓고 첫 박에서 '지금!'을 누름
function syncPreview() {
  if (!sync.kind) return;
  if (mediaPlaying()) { mediaPause(); $('#syncPrev').textContent = '▶ 음원 듣기'; return; }
  mediaRate(1); mediaPlay(); $('#syncPrev').textContent = '⏸ 멈춤';
}
function syncTapNow() {
  if (!sync.kind) return;
  sync.offset = Math.max(0, mediaTime() - 0.08); // 누르는 반응 시간 보정
  updateSyncUI();
  toast(`첫 박 = ${sync.offset.toFixed(2)}초로 맞췄어요. 이제 ▶ 재생하면 함께 나와요.`);
}

// ───── 연주 화면 (보면대 모드) ─────
function togglePerform(on = !document.body.classList.contains('perform')) {
  document.body.classList.toggle('perform', on);
  $('#btnPerform').classList.toggle('active', on);
  if (on) { setSel(null); toast('연주 화면: 화면 오른쪽을 누르면 다음, 왼쪽은 이전 · 페달(PageDown/↓)도 돼요. Esc로 나가기', '', 5000); }
  setTimeout(() => render(), 30);
}

// ───── 휴대폰에서 파일 받기 (컴퓨터 화면에 QR → 휴대폰으로 찍어서 보내기) ─────
let qrLoading = null;
function loadQr() {
  if (window.qrcode) return Promise.resolve(window.qrcode);
  if (!qrLoading) {
    qrLoading = new Promise((resolve, reject) => {
      const sc = document.createElement('script');
      sc.src = 'vendor/qrcode.js';
      sc.onload = () => resolve(window.qrcode);
      sc.onerror = () => reject(new Error('QR 코드 도구를 불러오지 못했어요.'));
      document.head.appendChild(sc);
    });
  }
  return qrLoading;
}
async function qrSvg(text) {
  const qrcode = await loadQr();
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  return q.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
}

const inbox = { timer: null, seen: null, url: '' };
const OPENABLE = /\.(musicxml|xml|mxl|gp|gpx|gp3|gp4|gp5|mid|midi|pdf|png|jpe?g|tiff?|bmp|gif|webp|heic)$/i;
const fileKind = (n) => (/\.(png|jpe?g|tiff?|bmp|gif|webp|heic)$/i.test(n) ? '🖼️' : /\.pdf$/i.test(n) ? '📄' : /\.(mp3|m4a|wav|aac|ogg|flac)$/i.test(n) ? '🎵' : /\.(musicxml|xml|mxl|gp\w*|midi?)$/i.test(n) ? '🎼' : '📎');
const sizeTxt = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`);

async function openInbox() {
  showModal('#devDlg');
  const box = $('#devBody');
  clearInterval(inbox.timer);
  box.innerHTML = '<p class="muted">받기 창구를 여는 중…</p>';
  let j;
  try {
    const r = await fetch('api/inbox/open', { method: 'POST' });
    j = await r.json();
    if (!r.ok) throw new Error(j.detail || `HTTP ${r.status}`);
  } catch (e) { box.innerHTML = `<p>받기 창구를 열지 못했어요: ${escHtml(e.message)}<br><span class="muted small">스코어메이트를 다시 실행해 보세요.</span></p>`; return; }
  if (!j.url) { box.innerHTML = '<p>이 컴퓨터가 Wi‑Fi(공유기)에 연결되어 있지 않은 것 같아요. 휴대폰과 같은 Wi‑Fi에 연결한 뒤 다시 눌러 주세요.</p>'; return; }
  inbox.url = j.url;
  let svg = '';
  try { svg = await qrSvg(j.url); } catch (e) { svg = `<p>${escHtml(e.message)}</p>`; }
  box.innerHTML = `<div class="dev-qr">
      <div class="qr">${svg}</div>
      <div class="dev-steps">
        <div class="step"><span class="no">1</span><div><b>휴대폰 카메라로 QR 코드를 찍어요</b><small>뜨는 알림을 누르면 보내기 화면이 열려요. 스코어메이트 앱에서는 <b>더 보기 → 컴퓨터로 보내기</b>로 찍어요.</small></div></div>
        <div class="step"><span class="no">2</span><div><b>보낼 파일을 골라요</b><small>악보 사진·PDF·MusicXML·Guitar Pro·MIDI·녹음 등 무엇이든 돼요.</small></div></div>
        <div class="step"><span class="no">3</span><div><b>여기에 바로 나타나요</b><small>[열기]를 누르면 바로 열려요.</small></div></div>
      </div>
    </div>
    <h4 class="sub">받은 파일</h4>
    <div id="rxList" class="rx-list"></div>
    <p class="muted small rx-foot">📁 받은 파일은 <span class="mono">${escHtml(j.folder)}</span> 폴더에도 저장돼요.<br>🔒 같은 Wi‑Fi에서 이 QR 코드를 찍은 기기만 보낼 수 있어요. 이 창을 닫으면 받기가 꺼지고, 다음엔 새 QR 코드가 나와요.</p>`;
  if (!inbox.seen) inbox.seen = new Set(j.files.map((f) => f.id));
  renderInbox(j);
  inbox.timer = setInterval(pollInbox, 1500);
}
async function pollInbox() {
  if ($('#devDlg').hidden) { stopInbox(); return; }
  let j;
  try { j = await (await fetch('api/inbox', { cache: 'no-store' })).json(); } catch (e) { return; }
  if ($('#devDlg').hidden) return;
  if (!j.on) {
    clearInterval(inbox.timer);
    const q = $('#devBody .dev-qr');
    if (q) q.outerHTML = `<div class="dev-off"><p><b>받기가 쉬고 있어요.</b><br><span class="muted small">${Math.round(j.idle / 60)}분 동안 아무것도 오지 않아서 꺼 두었어요.</span></p><button id="rxAgain" class="primary">새 QR 코드로 다시 받기</button></div>`;
    if ($('#rxAgain')) $('#rxAgain').onclick = openInbox;
  }
  renderInbox(j);
}
function stopInbox() {
  if (!inbox.timer) return;
  clearInterval(inbox.timer);
  inbox.timer = null;
  fetch('api/inbox/close', { method: 'POST', keepalive: true }).catch(() => {});
}
function renderInbox(j) {
  const box = $('#rxList');
  if (!box) return;
  const files = [...j.files].reverse();
  const fresh = files.filter((f) => !inbox.seen.has(f.id));
  if (fresh.length) {
    fresh.forEach((f) => inbox.seen.add(f.id));
    toast(fresh.length > 1 ? `📲 휴대폰에서 ${fresh.length}개 파일을 받았어요.` : `📲 "${fresh[0].name}"을(를) 받았어요.`, 'ok');
    haptic('success');
  }
  if (!files.length) { box.innerHTML = '<p class="muted small rx-empty">아직 받은 파일이 없어요. 휴대폰에서 보내면 여기에 바로 나타나요.</p>'; return; }
  const t = (x) => { const d = new Date(x * 1000); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  const freshIds = new Set(fresh.map((f) => f.id));
  box.innerHTML = files.map((f) => `<div class="rx-item${freshIds.has(f.id) ? ' new' : ''}" data-id="${f.id}">
      <span class="rx-ic">${fileKind(f.name)}</span>
      <div class="rx-main"><b></b><span class="muted small">${sizeTxt(f.size)} · ${t(f.at)}</span></div>
      ${OPENABLE.test(f.name) ? '<button class="chip primary" data-act="open">열기</button>' : '<span class="muted small">폴더에 저장됨</span>'}
    </div>`).join('');
  $$('.rx-item', box).forEach((row, i) => {
    $('b', row).textContent = files[i].name;
    const b = $('[data-act=open]', row);
    if (b) b.onclick = () => openInboxFile(files[i]);
  });
}
async function openInboxFile(f) {
  try {
    const r = await fetch(`api/inbox/${f.id}`);
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || `HTTP ${r.status}`);
    const blob = await r.blob();
    const type = /\.pdf$/i.test(f.name) ? 'application/pdf' : /\.(png|jpe?g|webp|gif|bmp|tiff?|heic)$/i.test(f.name) ? `image/${f.name.split('.').pop().toLowerCase().replace('jpg', 'jpeg')}` : blob.type;
    closeModal();
    openFiles([new File([blob], f.name, { type })]);
  } catch (e) { toast(`열지 못했어요: ${e.message}`, 'error'); }
}

// ───────────────────────── 화면 정리: 메뉴 · 패널 탭 · 시작 화면 · 터치 도구 · 알림 ─────────────────────────

// ───── 묶음 메뉴 (인식 ▾ · 연습 ▾ · 보기 ▾ · 더보기 ▾) ─────
// 펼친 메뉴는 화면 맨 위 층(menu-portal)으로 옮겨서 띄움 —
// 폰에서는 연습·음원·보기 줄이 옆으로 밀리는 칸이라, 그 안에 두면 펼친 목록이 칸에 잘려 아예 안 보였음
let menuPortal = null;
function portalFor() {
  if (!menuPortal) { menuPortal = document.createElement('div'); menuPortal.className = 'menu-portal'; document.body.appendChild(menuPortal); }
  return menuPortal;
}
function closeMenus(except = null) {
  for (const m of $$('.menu.open')) if (m !== except) closeMenu(m);
}
function closeMenu(m) {
  if (!m.classList.contains('open')) return;
  m.classList.remove('open');
  $('.menu-btn', m)?.setAttribute('aria-expanded', 'false');
  const pop = m._pop;
  // 목록마다 따로 열림·닫힘 표시 (한 메뉴가 닫히는 동안 다른 메뉴가 열려도 서로 건드리지 않게)
  const back = () => { pop.classList.remove('pop-open', 'pop-closing'); if (!m.classList.contains('open') && pop.parentElement !== m) m.appendChild(pop); };
  pop.classList.remove('pop-open');
  clearTimeout(m._fxT);
  if (reduceMotion()) { back(); return; }
  m.classList.add('closing'); pop.classList.add('pop-closing');
  m._fxT = setTimeout(() => { m.classList.remove('closing'); back(); }, 190);
}
function openMenu(m) {
  const portal = portalFor();
  const pop = m._pop;
  clearTimeout(m._fxT); m.classList.remove('closing'); pop.classList.remove('pop-closing');
  portal.appendChild(pop);
  // 단추가 있는 줄의 확대 비율(글씨 크기 설정) 그대로
  const btn = $('.menu-btn', m);
  const z = btn.offsetHeight ? btn.getBoundingClientRect().height / btn.offsetHeight : 1;
  portal.style.zoom = Math.abs(z - 1) > 0.01 ? String(z) : '';
  m.classList.add('open'); pop.classList.add('pop-open');
  btn.setAttribute('aria-expanded', 'true');
  placeMenu(m);
}
function setupMenus() {
  for (const m of $$('.menu')) {
    m._pop = $('.menu-pop', m);
    const btn = $('.menu-btn', m);
    btn.insertAdjacentHTML('beforeend', `<span class="chev">${ICO('chevron', 14)}</span><span class="menu-dot" aria-hidden="true"></span>`);
    btn.setAttribute('aria-haspopup', 'true');
    btn.setAttribute('aria-expanded', 'false');
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = !m.classList.contains('open');
      closeMenus(m);
      if (open) openMenu(m); else closeMenu(m);
    });
    // 메뉴 안 항목을 누르면 닫기
    m._pop.addEventListener('click', () => setTimeout(() => { closeMenu(m); updateMenuDots(); }, 0));
  }
  document.addEventListener('click', (e) => { if (!e.target.closest('.menu, .menu-portal')) closeMenus(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenus(); });
  // 메뉴 안에 켜진 기능이 있으면 버튼에 점 표시
  new MutationObserver(updateMenuDots).observe(document.querySelector('.transport'), { subtree: true, attributes: true, attributeFilter: ['class'] });
  new MutationObserver(updateMenuDots).observe(portalFor(), { subtree: true, attributes: true, attributeFilter: ['class'] });
  updateMenuDots();
}
// 메뉴는 화면 기준으로 띄움 (가로로 밀리는 도구 막대 안에서도 잘리지 않게)
function placeMenu(m) {
  const pop = m._pop;
  const z = Number(portalFor().style.zoom) || 1; // 확대된 층에서는 위치를 그 비율로 나눠서
  const r = $('.menu-btn', m).getBoundingClientRect();
  const w = Math.max(pop.offsetWidth, 230) * z;
  let left = pop.classList.contains('right') ? r.right - w : r.left;
  left = Math.max(8, Math.min(window.innerWidth - w - 8, left));
  pop.style.left = `${left / z}px`;
  pop.style.top = `${(r.bottom + 6) / z}px`;
  pop.style.transformOrigin = `${Math.round((r.left + r.width / 2 - left) / z)}px 0`; // 단추에서 피어나듯
  pop.style.maxHeight = `${(window.innerHeight - r.bottom - 20) / z}px`;
  pop.style.overflowY = 'auto';
}
window.addEventListener('resize', () => closeMenus());
function updateMenuDots() {
  for (const m of $$('.menu')) {
    if (!m._pop) continue;
    const on = $$('.active', m._pop).some((b) => b.id !== 'btnKb'); // 기본으로 켜진 화면 건반은 제외
    const btn = $('.menu-btn', m);
    if (btn.classList.contains('has-on') !== on) btn.classList.toggle('has-on', on);
  }
}

// ───── 오른쪽 패널: 폰·좁은 화면에서는 악보 위에 겹쳐 뜨는 창 ─────
const SIDE_OVERLAY = window.matchMedia('(max-width: 900px), (max-height: 520px) and (orientation: landscape)');
function sideIsOverlayOpen() { return SIDE_OVERLAY.matches && document.body.classList.contains('side-open'); }
function closeSide() {
  if (!document.body.classList.contains('side-open')) return false;
  document.body.classList.remove('side-open');
  return true;
}
function setupSideOverlay() {
  const side = $('.side');
  $('#sideScrim').addEventListener('click', closeSide);
  $('#sideClose').onclick = closeSide;
  // 오른쪽으로 밀어서 닫기 (손가락을 따라 움직임)
  let x0 = 0; let y0 = 0; let dx = 0; let t0 = 0; let drag = null;
  side.addEventListener('touchstart', (e) => {
    if (!sideIsOverlayOpen() || e.touches.length !== 1) { drag = null; return; }
    if (e.target.closest('input[type=range], textarea, .fretboard, canvas')) { drag = null; return; }
    x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; dx = 0; t0 = performance.now(); drag = 'maybe';
  }, { passive: true });
  side.addEventListener('touchmove', (e) => {
    if (!drag) return;
    const mx = e.touches[0].clientX - x0; const my = e.touches[0].clientY - y0;
    if (drag === 'maybe') {
      if (Math.abs(mx) < 10 && Math.abs(my) < 10) return;
      drag = mx > 0 && Math.abs(mx) > Math.abs(my) * 1.3 ? 'x' : null;
      if (!drag) return;
      side.style.transition = 'none';
    }
    dx = Math.max(0, mx);
    side.style.transform = `translateX(${dx}px)`;
  }, { passive: true });
  const end = () => {
    if (drag !== 'x') { drag = null; return; }
    drag = null;
    const fast = dx / Math.max(1, performance.now() - t0) > 0.5;
    side.style.transition = '';
    side.style.transform = '';
    if (dx > Math.min(110, side.offsetWidth * 0.3) || (fast && dx > 30)) { closeSide(); haptic('light'); }
  };
  side.addEventListener('touchend', end);
  side.addEventListener('touchcancel', end);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && sideIsOverlayOpen() && !$$('.modal').some((m) => !m.hidden)) closeSide(); });
}

// ───── 오른쪽 패널 탭 ─────
function setSideTab(t, { open = false } = {}) {
  const side = $('.side');
  side.dataset.tab = t;
  $$('.side-tabs [data-side]').forEach((b) => { b.classList.toggle('active', b.dataset.side === t); b.setAttribute('aria-selected', b.dataset.side === t); });
  try { localStorage.setItem('sm.sideTab', t); } catch (e) { /* 저장 불가 */ }
  if (open) document.body.classList.add('side-open');
  side.scrollTop = 0;
}

// ───── 음표 길이 버튼을 악보 기호로 ─────
function setupGlyphs() {
  for (const b of $$('[data-dur]')) {
    const k = b.querySelector('kbd');
    b.innerHTML = noteGlyph(b.dataset.dur) + (k ? k.outerHTML : '');
  }
  const dot = $('#btnDot'); const rest = $('#btnRest');
  dot.innerHTML = `${noteGlyph('quarter', { dot: true })}<kbd>.</kbd>`;
  rest.innerHTML = `${noteGlyph(null, { rest: true })}<kbd>0</kbd>`;
  for (const b of $$('.tb-dot')) b.innerHTML = noteGlyph('quarter', { dot: true });
  for (const b of $$('.tb-rest')) b.innerHTML = noteGlyph(null, { rest: true });
}

// ───── 시작 화면 ─────
async function showStart() {
  document.body.classList.add('at-start');
  $('#startScreen').hidden = false;
  $('#startBack').hidden = !state.docId;
  renderStartOpen();
  // 이어서 하기
  const a = await S.kvGet('autosave');
  const box = $('#startResume');
  if (a?.score && a.docId !== state.docId) {
    const mins = Math.round((Date.now() - a.savedAt) / 60000);
    const when = mins < 1 ? '방금' : mins < 60 ? `${mins}분 전` : mins < 1440 ? `${Math.round(mins / 60)}시간 전` : `${Math.round(mins / 1440)}일 전`;
    box.innerHTML = `<span class="si">${ICO('undo', 22)}</span><div><b>이어서 하기</b><span class="muted small">"${escHtml(a.score.title || a.fileName || '악보')}" · ${when} 자동 저장</span></div><button class="primary" id="startResumeGo">이어서 하기</button>`;
    box.hidden = false;
    $('#startResumeGo').onclick = async () => {
      await openStoredDoc(a.score, a.fileName || a.score.title, a.docId, { busy: '이전 작업 불러오는 중…' });
      await restoreTabs();
    };
  } else box.hidden = true;
  // 최근 악보
  const list = (await S.libList()).slice(0, 6);
  const fmtD = (t) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  $('#startRecent').innerHTML = list.length ? list.map((x) => `<button class="recent" data-id="${x.id}"><span class="si">${ICO('layout', 20)}</span><span><b>${escHtml(x.title)}</b><small>${escHtml(x.parts || '')} · ${x.measures}마디 · ${fmtD(x.updatedAt)}</small></span></button>`).join('')
    : '<p class="muted small">아직 없어요. 악보를 열거나 만들면 여기에 쌓여요.</p>';
  $$('#startRecent .recent').forEach((b) => {
    b.onclick = async () => {
      const item = await S.libGet(b.dataset.id);
      if (!item) return;
      await openStoredDoc(item.score, item.title, b.dataset.id);
    };
  });
  $('#restoreBar').hidden = true;
  $('#startFontLabel').textContent = $('#fontLabel')?.textContent || '';
  $('#startThemeLabel').textContent = ($('#themeLabel')?.textContent || '').replace(/\s*\(.*\)$/, '');
}
function hideStart(noRender = false) {
  if (!document.body.classList.contains('at-start')) return;
  document.body.classList.remove('at-start');
  $('#startScreen').hidden = true;
  fxEnter($('#score'));
  if (!noRender) setTimeout(() => render(), 0); // 숨겨져 있던 동안의 폭으로 다시 그림
}
function startAction(act) {
  const go = {
    play: () => openCamera('play'), playpick: () => { openCamera('play'); cam.autoGo = true; $('#camPick').click(); },
    cam: () => openCamera(LA.STANDALONE ? 'play' : 'staff'), open: () => $('#fileInput').click(), amt: () => openAmt(), new: () => $('#btnNew').click(),
    tuner: () => openTuner(), lib: () => $('#btnLib').click(), qr: () => openInbox(), pcsend: () => openPcSend(), scan: () => $('#btnScan').click(), tab: () => $('#btnTab').click(),
    tour: () => $('#btnTour').click(), help: () => $('#btnHelp').click(), about: () => openAbout(),
    font: () => { cycleFont(); $('#startFontLabel').textContent = $('#fontLabel')?.textContent || ''; },
    theme: () => { cycleTheme(); $('#startThemeLabel').textContent = ($('#themeLabel')?.textContent || '').replace(/\s*\(.*\)$/, ''); },
  };
  if (act === 'demo') { loadScoreObject(demoScore(), '작은 별'); return; }
  go[act]?.();
}

// ───── 터치 도구 막대 (아이패드) ─────
function setTouchBar(on) {
  document.body.classList.toggle('touchbar-on', on);
  $('#btnTouchBar').classList.toggle('active', on);
  try { localStorage.setItem('sm.touchbar', on ? '1' : '0'); } catch (e) { /* 저장 불가 */ }
}
function setupTouchBar() {
  let on;
  try { on = localStorage.getItem('sm.touchbar'); } catch (e) { on = null; }
  setTouchBar(on == null ? matchMedia('(pointer: coarse)').matches : on === '1');
  $('#btnTouchBar').onclick = () => setTouchBar(!document.body.classList.contains('touchbar-on'));
  for (const b of $$('#touchBar [data-click]')) b.onclick = () => $(`#${b.dataset.click}`).click();
  $('#touchBar [data-tb="chord"]').onclick = () => { if (!requireSel()) return; setSideTab('marks', { open: true }); setTimeout(() => $('#chordIn').focus(), 220); };
  $('#touchBar [data-tb="lyric"]').onclick = () => openLyric();
  // 입력 모드 상태 표시
  new MutationObserver(() => $('#touchBar .tb-input').classList.toggle('active', $('#btnInput').classList.contains('active')))
    .observe($('#btnInput'), { attributes: true, attributeFilter: ['class'] });
}

// ───── 선택한 마디 옅게 칠하기 ─────
function drawSelMeasure() {
  for (const el of $$('.selm-band')) el.parentNode.removeChild(el);
  if (!state.sel || !osmd?.GraphicSheet || lyr.on) return;
  const off = state.viewOff || 0;
  const row = (osmd.GraphicSheet.MeasureList[state.sel.m - off] || []);
  // 고른 파트의 보표들만
  let base = 0;
  for (let i = 0; i < state.sel.p; i++) base += state.score.parts[i].staves + (M.showsTab(state.score.parts[i]) ? 1 : 0);
  const part = state.score.parts[state.sel.p];
  const gms = row.slice(base, base + part.staves + (M.showsTab(part) ? 1 : 0)).filter(Boolean);
  if (!gms.length) return;
  const box = $('#score').getBoundingClientRect();
  const sb = pageSvgOf(gms[0]).getBoundingClientRect();
  const unit = 10 * osmd.zoom;
  const first = gms[0].PositionAndShape; const last = gms[gms.length - 1].PositionAndShape;
  const d = document.createElement('div');
  d.className = 'selm-band';
  d.style.left = `${sb.left - box.left + (first.AbsolutePosition.x + first.BorderLeft) * unit}px`;
  d.style.top = `${sb.top - box.top + (first.AbsolutePosition.y - 1) * unit}px`;
  d.style.width = `${(first.BorderRight - first.BorderLeft) * unit}px`;
  d.style.height = `${(last.AbsolutePosition.y + 4 + 2 - first.AbsolutePosition.y) * unit}px`;
  $('#score').appendChild(d);
}

// ───────────────────────── 악보 꾸미기 · PDF · 박자 자동 고치기 · 되돌리기 목록 ─────────────────────────

const lay = () => (state.score.layout = state.score.layout || {});

// 쪽 번호·머리말·꼬리말 (화면·인쇄용으로 쪽마다 얹음)
function decoratePages() {
  const pages = $$('#score > div[id^="osmdCanvasPage"]');
  const L = state.score.layout || {};
  const show = pages.length && state.pageFormat !== 'Endless' && !state.vr;
  pages.forEach((pg, i) => {
    $$('.pg-deco', pg).forEach((el) => el.parentNode.removeChild(el));
    if (!show) return;
    const d = document.createElement('div');
    d.className = 'pg-deco';
    const z = state.zoom;
    d.style.setProperty('--z', z);
    d.innerHTML = `${L.header && i > 0 ? `<span class="pg-head"></span>` : ''}${L.pageNumbers !== false ? `<span class="pg-no">${i + 1} / ${pages.length}</span>` : ''}${L.footer ? '<span class="pg-foot"></span>' : ''}`;
    if ($('.pg-head', d)) $('.pg-head', d).textContent = L.header;
    if ($('.pg-foot', d)) $('.pg-foot', d).textContent = L.footer;
    pg.appendChild(d);
  });
}

function updateLayoutPanel() {
  const s = state.score; const L = s.layout || {};
  $('#subtitle').value = s.subtitle || '';
  $('#lyricist').value = s.lyricist || '';
  $('#arranger').value = s.arranger || '';
  $('#lyPerLine').value = String(M.perLine(state.score));
  $('#lyFont').value = L.font || 'serif';
  $('#lyScale').value = L.staffScale || 1;
  $('#lyScaleVal').textContent = `${Math.round((L.staffScale || 1) * 100)}%`;
  $('#lyPageNo').checked = L.pageNumbers !== false;
  $('#lyHeader').value = L.header || '';
  $('#lyFooter').value = L.footer || '';
  const m = state.sel ? s.parts[0].measures[state.sel.m] : null;
  $('#btnBreakSys').classList.toggle('active', !!m?.breakSystem);
  $('#btnBreakPage').classList.toggle('active', !!m?.breakPage);
}

function setLayout(key, val, label) {
  commit(label);
  lay()[key] = val;
  render();
}

function toggleBreak(kind) {
  if (!state.sel) return toast('줄(쪽)을 바꿀 마디의 음표를 먼저 골라 주세요. 그 마디부터 새 줄(쪽)이 시작돼요.');
  const mi = state.sel.m;
  if (mi === 0) return toast('첫 마디는 이미 맨 앞이에요.');
  const key = kind === 'page' ? 'breakPage' : 'breakSystem';
  const on = !state.score.parts[0].measures[mi][key];
  commit();
  for (const p of state.score.parts) { p.measures[mi][key] = on; if (on) p.measures[mi][kind === 'page' ? 'breakSystem' : 'breakPage'] = false; }
  toast(`${mi + 1}마디부터 ${kind === 'page' ? '새 쪽' : '새 줄'}${on ? '' : ' — 지웠어요'}`);
  render();
}

function clearBreaks() {
  commit();
  for (const p of state.score.parts) for (const m of p.measures) { m.breakSystem = false; m.breakPage = false; }
  state.score.layout = { ...(state.score.layout || {}), measuresPerLine: 0 };
  toast('줄·쪽 바꿈을 모두 지우고 자동 배치로 돌렸어요.');
  render();
}

// ───── PDF 바로 내보내기 (A4 쪽 그대로) ─────
function pageSvgText(svg, i, n) {
  const c = svg.cloneNode(true);
  c.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  c.querySelectorAll('.sel-note').forEach((g) => g.classList.remove('sel-note', 'sel-main'));
  const W = Number(c.getAttribute('width')) || svg.getBoundingClientRect().width;
  const H = Number(c.getAttribute('height')) || svg.getBoundingClientRect().height;
  const L = state.score.layout || {};
  const z = W / 794;
  const add = (x, y, txt, anchor = 'middle', size = 11) => {
    const t = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    t.setAttribute('x', x); t.setAttribute('y', y); t.setAttribute('text-anchor', anchor);
    t.setAttribute('font-size', size * z); t.setAttribute('font-family', 'Helvetica, Arial, sans-serif'); t.setAttribute('fill', '#444');
    t.textContent = txt;
    c.appendChild(t);
  };
  if (L.pageNumbers !== false && n > 1) add(W / 2, H - 22 * z, `${i + 1} / ${n}`);
  if (L.footer) add(40 * z, H - 22 * z, L.footer, 'start', 10);
  if (L.header && i > 0) add(W - 40 * z, 30 * z, L.header, 'end', 10);
  return new XMLSerializer().serializeToString(c);
}

async function exportPdf() {
  closeModal();
  if (!state.serverOnline) await checkServer();
  if (!state.serverOnline) { toast('PDF 만들기는 스코어메이트 서버가 켜져 있을 때 돼요. 대신 인쇄 창에서 "PDF로 저장"을 골라 주세요.', 'error'); return; }
  const keep = { viewAll: state.viewAll, sel: state.sel, fmt: state.pageFormat, scroll: $('#scoreWrap').scrollTop };
  await showBusy('PDF 만드는 중…', '쪽 그리는 중', 'A4 쪽 배치 그대로 PDF 파일로 만들어요.');
  try {
    state.viewAll = true; state.sel = null;
    if (state.pageFormat === 'Endless') state.pageFormat = 'A4_P';
    await render({ keepScroll: true });
    busyProgress(0.55);
    await busyStep('PDF로 묶는 중');
    const svgs = $$('#score svg');
    const pages = svgs.map((s, i) => pageSvgText(s, i, svgs.length));
    const r = await fetch('api/pdf', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pages, format: state.pageFormat, title: state.score.title || '' }) });
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.detail || `HTTP ${r.status}`); }
    const blob = await r.blob();
    busyProgress(1);
    download(`${(state.score.title || state.fileName || '악보').replace(/[\\/:*?"<>|]/g, '_')}.pdf`, blob, 'application/pdf');
    toast(`PDF를 만들었어요 (${pages.length}쪽).`, 'ok');
  } catch (e) {
    toast(`PDF를 만들지 못했어요: ${e.message} — 인쇄 창에서 "PDF로 저장"을 써 주세요.`, 'error');
  } finally {
    state.viewAll = keep.viewAll; state.sel = keep.sel; state.pageFormat = keep.fmt;
    await render({ keepScroll: true });
    $('#scoreWrap').scrollTop = keep.scroll;
    hideBusy();
  }
}

// ───── 그림 파일(PNG)로 내보내기: 쪽마다 한 장 ─────
function svgToPng(svgText, targetW = 1654) { // A4 폭 약 200dpi
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(new Blob([svgText], { type: 'image/svg+xml' }));
    img.onload = () => {
      const sc = targetW / img.width;
      const cv = document.createElement('canvas');
      cv.width = Math.round(img.width * sc); cv.height = Math.round(img.height * sc);
      const g = cv.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
      g.drawImage(img, 0, 0, cv.width, cv.height);
      URL.revokeObjectURL(url);
      cv.toBlob((b) => (b ? resolve(b) : reject(new Error('그림을 만들지 못했어요.'))), 'image/png');
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('쪽 그림을 만들지 못했어요.')); };
    img.src = url;
  });
}

async function exportImages() {
  closeModal();
  const keep = { viewAll: state.viewAll, sel: state.sel, fmt: state.pageFormat, scroll: $('#scoreWrap').scrollTop, zoom: state.zoom, fit: state.zoomFit };
  await showBusy('그림 파일 만드는 중…', '쪽 그리는 중', '쪽마다 PNG 그림 한 장씩 만들어요.');
  try {
    state.viewAll = true; state.sel = null;
    if (state.pageFormat === 'Endless') state.pageFormat = 'A4_P';
    await render({ keepScroll: true });
    const svgs = $$('#score svg');
    const base = (state.score.title || state.fileName || '악보').replace(/[\\/:*?"<>|]/g, '_');
    const files = [];
    for (let i = 0; i < svgs.length; i++) {
      busyProgress(0.2 + (0.7 * i) / svgs.length);
      await busyStep(`${i + 1}/${svgs.length}쪽 그림 만드는 중`);
      const blob = await svgToPng(pageSvgText(svgs[i], i, svgs.length));
      files.push({ name: svgs.length > 1 ? `${base} ${i + 1}쪽.png` : `${base}.png`, blob });
    }
    busyProgress(1);
    if (LA.IS_NATIVE) {
      // 앱: 처리 중 창이 닫힌 뒤 '어디에 저장할까요?' (사진첩 · 내 파일 · 다른 앱으로)
      setTimeout(() => offerSave(files), 0);
    } else {
      for (const f of files) { download(f.name, f.blob, 'image/png'); await new Promise((r) => setTimeout(r, 350)); }
      toast(`그림 파일을 만들었어요 (${files.length}장).`, 'ok');
    }
  } catch (e) {
    if (!/cancel/i.test(String(e?.message || e))) toast(`그림 파일을 만들지 못했어요: ${e.message || e}`, 'error');
  } finally {
    state.viewAll = keep.viewAll; state.sel = keep.sel; state.pageFormat = keep.fmt;
    await render({ keepScroll: true });
    $('#scoreWrap').scrollTop = keep.scroll;
    hideBusy();
  }
}

// ───── 박자가 안 맞는 마디 자동 고치기 ─────
function fixSuspects(onlySel = false) {
  const list = onlySel ? (state.sel ? [state.sel.m] : []) : suspectMeasures();
  if (!list.length) return toast(onlySel ? '먼저 고칠 마디의 음표를 골라 주세요.' : '박자가 어긋난 마디가 없어요. 👍');
  commit();
  let n = 0;
  for (const mi of list) {
    let changed = false;
    state.score.parts.forEach((p, pi) => { if (M.fixMeasure(state.score, pi, mi)) changed = true; });
    if (changed) n++;
  }
  if (!n) { state.history.pop(); return toast('이 마디는 박자가 맞아요.'); }
  M.refreshTimes(state.score);
  toast(`${n}개 마디의 박자를 맞췄어요 (모자란 곳은 쉼표, 넘친 곳은 잘라냄). 원본과 한 번 비교해 보세요.`);
  render();
}

// ───── 되돌리기 목록 ─────
function snapshot() { return JSON.stringify({ score: state.score, sel: state.sel }); }
function undoSteps(n) {
  n = Math.min(n, state.history.length);
  if (!n) return toast('되돌릴 작업이 없습니다.');
  let cur = snapshot();
  let last = null;
  for (let k = 0; k < n; k++) {
    const h = state.history.pop();
    state.future.push({ s: cur, label: h.label, at: Date.now() });
    cur = h.s; last = h;
  }
  const s = JSON.parse(cur);
  state.score = s.score; state.sel = s.sel;
  render();
  return last;
}
function openHistory() {
  const box = $('#histList');
  const ago = (t) => { const s = Math.round((Date.now() - t) / 1000); return s < 60 ? `${s}초 전` : s < 3600 ? `${Math.round(s / 60)}분 전` : `${Math.round(s / 3600)}시간 전`; };
  const items = state.history.map((h, i) => ({ ...h, steps: state.history.length - i })).reverse().slice(0, 30);
  box.innerHTML = items.length ? items.map((h) => `<button class="hist-item" data-steps="${h.steps}"><span class="si">${ICO('undo', 16)}</span><span><b></b><small>${ago(h.at)} · ${h.steps}단계 전으로</small></span></button>`).join('') : '<p class="muted">되돌릴 작업이 없어요.</p>';
  $$('.hist-item', box).forEach((b, i) => { $('b', b).textContent = items[i].label || '편집'; b.onclick = () => { closeModal(); const n = Number(b.dataset.steps); undoSteps(n); toast(`${n}단계 되돌렸어요.`); }; });
  $('#histRedo').textContent = state.future.length ? `다시 실행 (${state.future.length})` : '다시 실행';
  $('#histRedo').disabled = !state.future.length;
  showModal('#histDlg');
}

// ───────────────────────── 입력 장치 · 반주 · 녹음 · 확인할 음 · 프로그램 정보 ─────────────────────────

// ───── 오선을 눌러서 음 넣기 (마우스·애플펜슬) ─────
const CLEF_TOP = { G: 2, F: 4, C: 3 }; // 기본 줄 번호
function clefAt(part, mi, staff) {
  let c = null;
  for (let i = 0; i <= mi; i++) for (const x of part.measures[i]?.attrs?.clefs || []) if (x.staff === staff) c = x;
  return c || { sign: staff === 1 ? 'G' : 'F', line: staff === 1 ? 2 : 4 };
}
// 맨 윗줄에서 반 칸씩 내려간 수 → 음 이름
function pitchFromStaffStep(clef, step, fifths) {
  const base = { G: ['G', 4], F: ['F', 3], C: ['C', 4] }[clef.sign] || ['G', 4];
  const line = clef.line || CLEF_TOP[clef.sign] || 2;
  const baseIdx = M.STEPS.indexOf(base[0]) + 7 * base[1] + 7 * (clef.octaveChange || 0);
  const topIdx = baseIdx + 2 * (5 - line);
  const idx = topIdx - step;
  const st = M.STEPS[((idx % 7) + 7) % 7];
  return { step: st, octave: Math.floor(idx / 7), alter: M.keyAlter(st, fifths) };
}
// 입력 모드에서 오선을 누르면: 누른 박 위치의 음표(쉼표)를 그 높이의 음으로
function staffClickInput(cx, cy) {
  const h = staffHit(cx, cy);
  if (!h) return false;
  state.range = null;
  state.sel = h.sel;
  enterPitch(h.pitch);
  return true;
}

// ───── MIDI 건반 · 마이크로 입력 ─────
const midiIn = { access: null, on: false, lastAt: 0 };
async function toggleMidiInput() {
  if (midiIn.on) { midiIn.on = false; for (const i of midiIn.access?.inputs.values() || []) i.onmidimessage = null; $('#btnMidiIn').classList.remove('active'); return toast('MIDI 건반 입력을 껐어요.'); }
  if (!navigator.requestMIDIAccess) return toast('이 브라우저는 MIDI 건반을 지원하지 않아요. (Chrome·Edge에서 돼요. Safari는 아직 지원하지 않아요)', 'error');
  try { midiIn.access = await navigator.requestMIDIAccess(); } catch (e) { return toast('MIDI 건반에 연결하지 못했어요. 권한을 허용해 주세요.', 'error'); }
  const ins = [...midiIn.access.inputs.values()];
  if (!ins.length) return toast('연결된 MIDI 건반이 없어요. USB·블루투스로 연결한 뒤 다시 눌러 주세요.', 'error');
  for (const i of ins) i.onmidimessage = onMidiMessage;
  midiIn.access.onstatechange = () => { for (const i of midiIn.access.inputs.values()) if (midiIn.on) i.onmidimessage = onMidiMessage; };
  midiIn.on = true;
  $('#btnMidiIn').classList.add('active');
  toast(`MIDI 건반 연결: ${ins.map((i) => i.name).join(', ')} — 입력 모드(N)에서 건반을 치면 음이 들어가요. 동시에 누르면 화음.`, 'ok', 6000);
}
function onMidiMessage(e) {
  const [st, note, vel] = e.data;
  if ((st & 0xf0) !== 0x90 || !vel) return;
  const now = performance.now();
  const chord = now - midiIn.lastAt < 70; // 거의 동시에 누른 건 화음
  midiIn.lastAt = now;
  if (!state.inputMode || !state.sel) {
    const part = state.score.parts[state.sel?.p || 0];
    player.preview(partInstrument(part).key, note).catch(() => {});
    return;
  }
  const fifths = curKey(state.sel);
  enterPitch({ ...M.spellMidi(note, fifths, true) }, { chord });
}

const micIn = { tuner: null, on: false, cur: null, since: 0, last: null };
async function toggleMicInput() {
  if (micIn.on) { micIn.on = false; micIn.tuner?.stop(); $('#btnMicIn').classList.remove('active'); return toast('마이크 입력을 껐어요.'); }
  if (!state.inputMode) toggleInput();
  try {
    micIn.tuner = new Tuner({ onUpdate: (f) => onMicPitch(f) });
    await micIn.tuner.start();
  } catch (e) { return toast('마이크를 쓸 수 없어요. 브라우저에서 마이크 권한을 허용해 주세요.', 'error'); }
  micIn.on = true; micIn.cur = null; micIn.last = null;
  $('#btnMicIn').classList.add('active');
  toast('마이크 입력: 한 음씩 또렷하게 부르거나 연주하세요. 음이 바뀔 때마다 지금 길이로 들어가요.', 'ok', 6000);
}
function onMicPitch(freq) {
  if (!micIn.on) return;
  const midi = freq ? Math.round(69 + 12 * Math.log2(freq / 440)) : null;
  const now = performance.now();
  if (midi !== micIn.cur) { micIn.cur = midi; micIn.since = now; return; }
  // 같은 음이 0.18초 이상 이어지면 한 음으로 인정 (끊겼다 다시 나면 새 음)
  if (midi != null && now - micIn.since > 180 && micIn.last !== midi) {
    micIn.last = midi;
    if (state.sel) enterPitch({ ...M.spellMidi(midi, curKey(state.sel), true) });
  }
  if (midi == null && now - micIn.since > 150) micIn.last = null;
}

// ───── 확인할 음 (자신 없게 인식한 음) ─────
function markSuspiciousNotes(score) {
  // 악보 인식 결과에서: 앞뒤 음과 너무 멀리 떨어진 음, 홀로 튀는 아주 짧은 음
  let n = 0;
  for (const p of score.parts) {
    if (p.isDrum) continue;
    const durs = [];
    for (const m of p.measures) for (const l of Object.values(m.voices)) for (const ev of l) if (!ev.rest && !ev.grace) durs.push(ev.dur);
    durs.sort((a, b) => a - b);
    const med = durs[Math.floor(durs.length / 2)] || M.TPQ;
    for (const m of p.measures) {
      for (const list of Object.values(m.voices)) {
        const evs = list.filter((e) => !e.rest && !e.hidden && !e.grace);
        evs.forEach((ev, i) => {
          const top = (e) => Math.max(...e.notes.map(M.pitchToMidi));
          const a = evs[i - 1]; const b = evs[i + 1];
          const t = top(ev);
          const leap = a && b && Math.abs(t - top(a)) > 14 && Math.abs(t - top(b)) > 14;
          const tiny = ev.dur <= med / 8 && ev.dur <= M.TPQ / 8 && !ev.timeMod;
          if (leap || tiny) { ev.notes.forEach((x) => { x.low = true; }); n++; }
        });
      }
    }
  }
  return n;
}
function lowNotes() {
  const out = [];
  state.score.parts.forEach((p, pi) => p.measures.forEach((m, mi) => {
    for (const [v, list] of Object.entries(m.voices)) list.forEach((ev, i) => { if (!ev.rest && ev.notes.some((n) => n.low)) out.push({ p: pi, m: mi, v, i, n: 0 }); });
  }));
  return out;
}
function drawLowNotes() {
  $$('.low-note').forEach((el) => el.classList.remove('low-note'));
  if (!state.suspectOn || !state.index) return;
  for (const sel of lowNotes()) for (const { k } of eventKeys(sel)) for (const gn of state.index.gMap.get(k) || []) gn.getSVGGElement?.()?.classList.add('low-note');
}

// ───── 코드 반주 ─────
function setAccomp(v) {
  state.accomp = v;
  try { localStorage.setItem('sm.accomp', v); } catch (e) { /* 저장 불가 */ }
  state.timeline = null;
  $('#accompSel').value = v;
  const has = state.score.parts.some((p) => p.measures.some((m) => m.harmonies?.length));
  if (v !== 'off' && !has) toast('악보에 코드 기호가 없어요. "기호·가사" 탭에서 코드를 넣으면 반주가 나와요.');
  restartIfPlaying();
}

// ───── 내 연주 녹음 · 비교 ─────
const rec = { mr: null, chunks: [], takes: [], startSec1: 0, scale: 1, stream: null, startPerf: 0, delay: 0 };
// 녹음 지연 보정(초): 기기마다 소리가 나오고 마이크로 들어오기까지 걸리는 시간 (블루투스 이어폰은 0.2초 넘기도)
function recLatency() { try { const v = Number(localStorage.getItem('sm.recLatency')); return Number.isFinite(v) ? Math.max(-0.2, Math.min(0.8, v)) : 0; } catch (e) { return 0; } }
function setRecLatency(v) {
  v = Math.max(-0.2, Math.min(0.8, Math.round(v * 1000) / 1000));
  try { localStorage.setItem('sm.recLatency', String(v)); } catch (e) { /* */ }
  const box = $('#recLat'); if (box && document.activeElement !== box) box.value = Math.round(v * 1000);
  return v;
}
function openRecorder() { renderTakes(); $('#recLat').value = Math.round(recLatency() * 1000); $('#recLatInfo').textContent = ''; showModal('#recDlg'); }
// 오디오 시계(AudioContext) 시각 → performance.now() 시각 (스피커에서 실제로 소리가 나는 때)
function ctxToPerf(ctx, t) {
  const ts = ctx.getOutputTimestamp?.();
  if (ts && ts.performanceTime > 0 && ts.contextTime > 0) return ts.performanceTime + (t - ts.contextTime) * 1000;
  return performance.now() + (t - ctx.currentTime + (ctx.outputLatency || ctx.baseLatency || 0)) * 1000;
}
// 자동으로 재기: 스피커로 딸깍 8번 → 마이크 녹음에서 찾아 늦어진 시간을 잼
async function measureRecLatency() {
  if (player.playing) pausePlay();
  const btn = $('#recLatAuto'); const info = $('#recLatInfo');
  if (btn.disabled) return;
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } }); } catch (e) { return toast('마이크를 쓸 수 없어요. 마이크 권한을 허용해 주세요.', 'error'); }
  btn.disabled = true; info.textContent = '딸깍 소리 8번을 들려 드릴게요. 조용히 기다려 주세요…';
  const stopAll = () => stream.getTracks().forEach((t) => t.stop());
  try {
    const ctx = player.ensureCtx();
    if (ctx.state !== 'running') await ctx.resume();
    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((t) => window.MediaRecorder?.isTypeSupported?.(t)) || '';
    const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks = [];
    mr.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    let startPerf = 0;
    const started = new Promise((res) => { mr.onstart = () => { startPerf = performance.now(); res(); }; });
    const stopped = new Promise((res) => { mr.onstop = res; });
    mr.start();
    await Promise.race([started, new Promise((r) => setTimeout(r, 1500))]);
    if (!startPerf) startPerf = performance.now();
    await new Promise((r) => setTimeout(r, 400));
    const N = 8; const gap = 0.6; const c0 = ctx.currentTime + 0.3;
    const expectedPerf = [];
    for (let i = 0; i < N; i++) { player.click(c0 + i * gap, i % 4 === 0, 2); expectedPerf.push(ctxToPerf(ctx, c0 + i * gap)); }
    await new Promise((r) => setTimeout(r, (0.3 + N * gap + 0.9) * 1000));
    mr.stop();
    await stopped;
    const blob = new Blob(chunks, { type: mr.mimeType || 'audio/webm' });
    const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
    const ch = buf.getChannelData(0);
    const r = detectClickLatency(ch, buf.sampleRate, expectedPerf.map((p) => (p - startPerf) / 1000));
    if (!r.ok) {
      info.textContent = r.reason === 'silent' || r.reason === 'few'
        ? '딸깍 소리가 잘 녹음되지 않았어요. 이어폰을 빼고, 소리를 키운 뒤 조용한 곳에서 다시 해 주세요. (블루투스 이어폰은 함께 들으면서 ±로 맞춰 주세요)'
        : '주변 소리 때문에 정확히 재지 못했어요. 조용한 곳에서 다시 해 주세요.';
      haptic('error');
      return;
    }
    const v = setRecLatency(r.latency);
    info.textContent = `이 기기의 녹음 지연은 약 ${Math.round(v * 1000)}ms예요. 다음 녹음부터 자동으로 맞춰요.`;
    haptic('success');
  } catch (e) {
    info.textContent = `재지 못했어요: ${e.message}`;
  } finally { stopAll(); btn.disabled = false; }
}
async function startRecording() {
  try {
    rec.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  } catch (e) { return toast('마이크를 쓸 수 없어요. 브라우저에서 마이크 권한을 허용해 주세요.', 'error'); }
  const mime = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find((t) => window.MediaRecorder?.isTypeSupported?.(t)) || '';
  try { rec.mr = new MediaRecorder(rec.stream, mime ? { mimeType: mime } : undefined); } catch (e) { rec.stream.getTracks().forEach((t) => t.stop()); rec.stream = null; return toast(`이 기기에서는 녹음을 시작하지 못했어요: ${e.message}`, 'error'); }
  rec.chunks = [];
  rec.startPerf = 0; rec.delay = 0;
  rec.mr.onstart = () => { rec.startPerf = performance.now(); };
  rec.mr.ondataavailable = (e) => { if (e.data.size) rec.chunks.push(e.data); };
  rec.mr.onstop = () => {
    const blob = new Blob(rec.chunks, { type: rec.mr.mimeType || 'audio/webm' });
    rec.takes.unshift({ blob, at: new Date(), startSec1: rec.startSec1, scale: rec.scale, delay: rec.delay, ext: /mp4/.test(blob.type) ? 'm4a' : 'webm' });
    rec.takes = rec.takes.slice(0, 6);
    rec.stream.getTracks().forEach((t) => t.stop());
    renderTakes();
    $('#recGo').textContent = '● 녹음하며 연주';
    toast('녹음했어요. "악보와 함께 듣기"로 비교해 보세요.', 'ok');
  };
  const muteScore = $('#recMute').checked;
  const prevMute = sync.mute; const prevKind = sync.kind;
  if (muteScore) { sync.mute = true; sync.kind = sync.kind || 'none'; }
  // 녹음 시작 위치 = 재생 시작 위치
  const tl = getTimeline();
  let from = state.pausedTick ?? 0;
  if (state.pausedTick == null && state.sel) { const seg = tl.segs.find((s) => s.mi === state.sel.m); if (seg) from = seg.start + M.eventOffset(state.score, state.sel); }
  rec.scale = state.tempoScale;
  rec.startSec1 = tl.tickToSec(from) * state.tempoScale; // 빠르기 100% 기준 초
  closeModal();
  const callPerf = performance.now();
  rec.mr.start();
  rec.on = true;
  $('#recBadge').hidden = false;
  if (!player.playing) await togglePlay();
  if (muteScore) { sync.mute = prevMute; if (!prevKind) sync.kind = null; }
  // 녹음이 시작된 뒤 악보의 시작 음이 실제로 스피커에서 나기까지 걸린 시간 (악기 소리 불러오기·카운트인 포함)
  if (player.playing && player.ctx && player.timeline) {
    const firstAt = ctxToPerf(player.ctx, player.t0 + player.timeline.tickToSec(from));
    rec.delay = Math.max(0, (firstAt - (rec.startPerf || callPerf)) / 1000);
  }
}
function stopRecording() {
  if (!rec.mr || rec.mr.state === 'inactive') return;
  rec.on = false;
  rec.mr.stop();
  $('#recBadge').hidden = true;
  if (player.playing) pausePlay();
}
function renderTakes() {
  const box = $('#recTakes');
  if (!rec.takes.length) { box.innerHTML = '<p class="muted small">아직 녹음이 없어요.</p>'; return; }
  box.innerHTML = rec.takes.map((t, i) => `<div class="take"><b>${i + 1}. ${t.at.toTimeString().slice(0, 5)}</b><span class="muted small">빠르기 ${Math.round(t.scale * 100)}%</span><span class="spacer"></span>
    <button class="chip" data-take="with" data-i="${i}">악보와 함께 듣기</button><button class="chip" data-take="solo" data-i="${i}">내 연주만</button><button class="chip" data-take="save" data-i="${i}">저장</button></div>`).join('');
  $$('[data-take]', box).forEach((b) => {
    b.onclick = async () => {
      const t = rec.takes[Number(b.dataset.i)];
      if (b.dataset.take === 'save') return download(`내연주-${t.at.toTimeString().slice(0, 8).replace(/:/g, '')}.${t.ext}`, t.blob, t.blob.type);
      // 녹음을 '음원'으로 연결해서 악보 커서와 맞춰 재생
      syncDisconnect();
      sync.audio = new Audio(URL.createObjectURL(t.blob)); sync.kind = 'audio'; sync.name = `내 연주 ${t.at.toTimeString().slice(0, 5)}`;
      sync.offset = -t.startSec1 / t.scale + (t.delay || 0) + recLatency();
      sync.take = t; sync.takeLat = recLatency();
      sync.recBpm = scoreBpm0() * t.scale;
      sync.mute = b.dataset.take === 'solo';
      $('#syncMute').checked = sync.mute;
      updateSyncUI();
      closeModal();
      stopPlay();
      toast(b.dataset.take === 'solo' ? '내 연주를 악보 커서와 함께 들려 드려요.' : '악보 소리와 내 연주를 함께 들려 드려요. (끄려면 🎧 음원 → 연결 끊기)');
      await togglePlay();
    };
  });
}

// ───── 프로그램 정보 · 업데이트 ─────
async function openAbout() {
  showModal('#aboutDlg');
  const box = $('#aboutInfo');
  box.innerHTML = '확인 중…';
  try {
    const s = await (await fetch('api/status', { cache: 'no-store' })).json();
    const row = (k, v) => `<tr><th>${k}</th><td>${v}</td></tr>`;
    if (s.standalone) {
      box.innerHTML = `<table class="about">${[
        row('버전', `<b>${escHtml(s.appVersion || '?')}</b> <span class="muted small">(${escHtml(LA.PLATFORM === 'ios' ? 'iPhone·iPad 앱' : LA.PLATFORM === 'android' ? '안드로이드 앱' : '단독 실행')})</span>`),
        row('이 기기에서 바로', '오선 악보·타브 인식 · 음악 듣고 자동 채보 · 편집 · 연주 · PDF·MIDI 저장'),
        row('오선 악보 사진 인식', '이 기기 안 (homr 인공지능 인식)'),
        row('보관함', '이 기기 안'),
        row('컴퓨터로 옮기기', '더 보기 → 컴퓨터로 보내기 (컴퓨터 화면의 QR 찍기)'),
      ].join('')}</table>`;
      const log = LA.getOmrLog();
      if (log.length) box.innerHTML += `<h4 class="sub">최근 악보 인식 기록</h4><pre class="omr-log">${escHtml(log.join('\n'))}</pre><p class="muted small">문제가 있을 때 이 화면을 캡처해서 보내 주시면 원인을 찾기 쉬워요.</p>`;
      return;
    }
    box.innerHTML = `<table class="about">${[
      row('버전', `<b>${escHtml(s.version || '?')}</b>`),
      row('악보 인식 엔진', s.omr ? `준비됨 <span class="muted small">${escHtml(s.path || '')}</span>` : '<span class="warn">설치 안 됨</span> — README의 Audiveris 설치 안내를 따라 주세요'),
      row('가사·코드 글자 인식', escHtml(s.ocr === 'eng+kor' ? '영어 + 한국어' : s.ocr === 'eng' ? '영어 (한국어 데이터 없음)' : s.ocr || '')),
      row('보관함 위치', `<span class="mono small">${escHtml(s.library || '')}</span>`),
      row('휴대폰에서 받은 파일', `<span class="mono small">${escHtml(s.inbox || '')}</span>`),
      row('유튜브 도구 (yt-dlp)', s.yt ? escHtml(s.yt) : '<span class="warn">설치 안 됨</span> — 음악 → 악보에서 [유튜브 도구 설치]'),
      row('프로그램 위치', `<span class="mono small">${escHtml(s.root || '')}</span>`),
    ].join('')}</table>`;
  } catch (e) { box.textContent = '서버에 연결하지 못했어요. Dock 아이콘으로 다시 실행해 주세요.'; }
}
// ───── 오픈소스 라이선스 · 소스 코드 (AGPL: 소스 공개 주소와 부품 고지) ─────
let licData = null;
async function openLicenses() {
  showModal('#licDlg');
  $('#licView').hidden = true; $('#licMain').hidden = false;
  const src = (await fetch('licenses/source.txt', { cache: 'no-store' }).then((r) => (r.ok ? r.text() : '')).catch(() => '')).trim();
  $('#licSrc').innerHTML = /^https:\/\/\S+$/.test(src) && !src.includes('<')
    ? `<a href="${escHtml(src)}" target="_blank" rel="noopener">${escHtml(src.replace(/^https:\/\//, ''))}</a>`
    : '<span class="muted">공개 주소를 준비하고 있어요</span>';
  if (!licData?.length) licData = await fetch('licenses/components.json').then((r) => (r.ok ? r.json() : [])).then((j) => (Array.isArray(j) ? j : [])).catch(() => []);
  if (!licData.length) { $('#licList').innerHTML = '<li class="muted">목록을 불러오지 못했어요. 창을 닫았다가 다시 열어 주세요.</li>'; return; }
  const link = (u) => (/^https:\/\/[^\s<"]+$/.test(u || '') ? `<div class="small"><a href="${escHtml(u)}" target="_blank" rel="noopener">${escHtml(u.replace(/^https:\/\//, ''))}</a></div>` : '');
  $('#licList').innerHTML = licData.map((c) => `<li>
    <div class="lic-h"><b>${escHtml(c.name || '')}</b> <span class="lic-tag">${c.file ? `<button type="button" class="linklike" data-lic="${escHtml(c.file)}">${escHtml(c.license || '')}</button>` : escHtml(c.license || '')}</span></div>
    <div class="muted small">${escHtml(c.use || '')} · ${escHtml(c.copyright || '')}</div>
    ${c.note ? `<div class="small lic-note">${escHtml(c.note)}</div>` : ''}
    ${link(c.url)}
  </li>`).join('');
}
async function showLicenseText(file) {
  if (!/^[\w.-]+\.txt$/.test(file)) return;
  $('#licMain').hidden = true; $('#licView').hidden = false;
  $('#licText').textContent = '불러오는 중…';
  $('#licText').textContent = await fetch(`licenses/${file}`).then((r) => (r.ok ? r.text() : '전문을 불러오지 못했어요.')).catch(() => '전문을 불러오지 못했어요.');
  $('#licDlg').scrollTop = 0; $('#licText').scrollTop = 0;
}
function setupLicenses() {
  $('#aboutLic').onclick = openLicenses;
  $('#licToAbout').onclick = openAbout;
  $('#licBack').onclick = () => { $('#licView').hidden = true; $('#licMain').hidden = false; };
  $('#licDlg').addEventListener('click', (e) => { const b = e.target.closest('[data-lic]'); if (b) showLicenseText(b.dataset.lic); });
}

async function uploadUpdate(file) {
  if (!/\.zip$/i.test(file.name)) return toast('받은 scoremate.zip 파일을 골라 주세요.', 'error');
  await flushAutosave();
  await showBusy('업데이트 중…', '파일 바꾸는 중', '끝나면 스코어메이트가 저절로 다시 시작돼요. 작업 중인 악보는 저장해 두었어요.');
  try {
    const fd = new FormData(); fd.append('file', file);
    const r = await fetch('api/update', { method: 'POST', body: fd });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.detail || `HTTP ${r.status}`);
    busyProgress(0.6);
    await busyStep(`새 버전 ${j.version} 설치 — 다시 시작하는 중`);
    // 서버가 다시 켜질 때까지 기다렸다가 새로 고침
    await new Promise((res) => setTimeout(res, 2500));
    for (let i = 0; i < 240; i++) {
      try { const q = await fetch('api/status', { cache: 'no-store' }); if (q.ok) { const s = await q.json(); if (s.version === j.version) break; } } catch (e) { /* 아직 */ }
      await new Promise((res) => setTimeout(res, 1000));
    }
    saveUiState();
    location.reload();
  } catch (e) {
    hideBusy();
    toast(`업데이트하지 못했어요: ${e.message}`, 'error');
  }
}

// ───────────────────────── 음악 듣고 자동 채보 ─────────────────────────
const amt = { file: null, name: '', samples: null, duration: 0, raw: null, notes: null, est: null, mr: null, chunks: [], stream: null };

function openAmt() {
  $('#amtTakes').hidden = !rec.takes.length;
  $('#amtStep2').hidden = !amt.raw;
  amtSourceLabel();
  showModal('#amtDlg');
}
function amtSourceLabel() {
  $('#amtSrc').textContent = amt.file ? `고른 음원: ${amt.name}` : '아직 고른 음원이 없어요.';
  $('#amtGo').disabled = !amt.file;
}
function amtSetSource(blob, name) {
  amt.file = blob; amt.name = name; amt.raw = null; amt.notes = null;
  $('#amtStep2').hidden = true;
  amtSourceLabel();
}

// 유튜브 주소 → 소리 받아서 채보 (컴퓨터 스코어메이트가 yt-dlp로 받아 줌)
let ytBusy = false;
async function amtFromYoutube() {
  if (ytBusy) return;
  const url = $('#amtYt').value.trim();
  if (!/^https?:\/\/([\w-]+\.)?(youtube\.com|youtu\.be|youtube-nocookie\.com)\/\S+/i.test(url)) {
    toast('유튜브 영상 주소를 붙여 넣어 주세요. (예: https://youtu.be/… 또는 https://www.youtube.com/watch?v=…)', 'error');
    $('#amtYt').focus();
    return;
  }
  if (LA.STANDALONE) return ytCapture(url); // 앱: 앱 안에서 틀면서 그 소리를 받아 적기
  const bar = $('#amtProg');
  const setP = (p, txt) => { bar.querySelector('i').style.width = `${Math.round(p * 100)}%`; bar.querySelector('span').textContent = txt; };
  ytBusy = true;
  $('#amtYtGo').disabled = true;
  $('#amtYtFix').hidden = true;
  bar.hidden = false;
  setP(0.02, '유튜브에 연결하는 중…');
  try {
    let r = await fetch('api/yt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) });
    let j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.detail || `HTTP ${r.status}`); e.update = r.status === 501; throw e; }
    const id = j.job;
    for (;;) {
      await new Promise((res) => setTimeout(res, 700));
      if ($('#amtDlg').hidden) throw new Error('창을 닫아서 멈췄어요.');
      j = await (await fetch(`api/yt/${id}`, { cache: 'no-store' })).json();
      if (j.state === 'error') { const e = new Error(j.error); e.update = !!j.update; throw e; }
      setP(0.02 + 0.96 * (j.pct || 0), `${j.title ? `"${j.title}" ` : ''}${j.progress || ''}`);
      if (j.state === 'done') break;
    }
    const blob = await (await fetch(`api/yt/${id}/audio`)).blob();
    const mm = j.duration ? ` (${Math.floor(j.duration / 60)}:${String(j.duration % 60).padStart(2, '0')})` : '';
    amtSetSource(blob, j.title || '유튜브 영상');
    $('#amtSrc').textContent = `고른 음원: 유튜브 · ${j.title || '영상'}${mm}`;
    setP(1, '소리를 받았어요! ② 음악 종류를 고르고 [채보 시작]을 눌러 주세요.');
    haptic('success');
    toast(`유튜브에서 "${j.title || '영상'}" 소리를 받았어요.`, 'ok');
  } catch (e) {
    bar.hidden = true;
    setP(0, '');
    toast(e.message || String(e), 'error');
    if (e.update) $('#amtYtFix').hidden = false;
    if (e.update) $('#amtYtTool').textContent = /설치되어 있지 않/.test(e.message) ? '유튜브 도구 설치' : '유튜브 도구 업데이트';
  } finally { ytBusy = false; $('#amtYtGo').disabled = false; }
}
// ───── 앱: 유튜브 틀면서 받아 적기 ─────
// 앱 안의 정식 유튜브 플레이어로 영상을 틀고, 그 소리를 안드로이드 '재생 소리 받기'(AudioCapture 플러그인)로
// 디지털 그대로 받아 WAV로 → 자동 채보. 영상 길이만큼 걸려요. (안드로이드 10 이상)
const YT_CAP_MAX = 600;
var ytCap = { on: false, silentWarned: false, phase: '', player: null, P: null, sub: null, timer: null, title: '', dur: 0, capSec: 0, capAt: 0, contentAt: null, maxRms: 0, playAt: 0, nudge: false, done: null };
const mmss = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
function ytCapMsg(html, kind = '') { const m = $('#ytCapMsg'); m.innerHTML = html; m.className = `small ytcap-msg ${kind}`; }
function ytEmbedError(code) {
  if (code === 101 || code === 150 || code === 152 || code === 153) return '영상 주인이 다른 앱에서 재생하는 걸 막아 둔 영상이에요. 다른 영상(같은 곡의 다른 연주 등)으로 해 보세요.';
  if (code === 100) return '볼 수 없는 영상이에요 (삭제·비공개 등). 주소를 확인해 주세요.';
  if (code === 2) return '유튜브 영상 주소를 확인해 주세요.';
  return `유튜브 영상을 재생하지 못했어요 (${code}). 잠시 뒤 다시 해 보세요.`;
}
function ytCapCleanup() {
  clearInterval(ytCap.timer); ytCap.timer = null;
  try { ytCap.sub?.remove(); } catch (e) { /* */ }
  ytCap.sub = null;
  try { ytCap.player?.destroy(); } catch (e) { /* */ }
  ytCap.player = null;
  $('#ytCapBox').innerHTML = '';
  ytCap.on = false; ytCap.phase = '';
  ytBusy = false; $('#amtYtGo').disabled = false;
  $('#ytCapStop').disabled = true;
}
// 창을 닫거나 [그만두기]: 받던 소리를 버림
async function ytCapAbort(why) {
  if (!ytCap.on) return;
  const P = ytCap.P;
  ytCapCleanup();
  $('#amtYtCap').hidden = true;
  $('#amtProg').hidden = true;
  try { await P?.cancel(); } catch (e) { /* */ }
  if (why) toast(why, 'error', 7000);
}
function ytCapFail(msg) { haptic('error'); ytCapAbort(msg); }

async function ytCapture(url) {
  if (ytBusy) return;
  const id = ytId(url);
  if (!id) { toast('유튜브 영상 주소를 확인해 주세요. (예: https://youtu.be/…)', 'error'); return; }
  if (!LA.canCaptureAudio()) {
    toast('유튜브 틀면서 받아 적기는 안드로이드(10 이상) 앱에서 돼요. 컴퓨터의 스코어메이트에서는 주소만 넣으면 바로 받아요.', 'error', 7000);
    return;
  }
  Object.assign(ytCap, { on: true, silentWarned: false, phase: 'load', P: LA.plugin('AudioCapture'), title: '', dur: 0, capSec: 0, capAt: 0, contentAt: null, maxRms: 0, playAt: 0, nudge: false });
  ytBusy = true;
  $('#amtYtGo').disabled = true;
  $('#amtYtFix').hidden = true;
  $('#amtYtCap').hidden = false;
  $('#ytCapStop').disabled = true;
  setTimeout(() => $('#amtYtCap').scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 60);
  $('#ytCapTime').textContent = '0:00';
  $('#ytCapLvl').style.width = '0%';
  const bar = $('#amtProg');
  const setP = (p, txt) => { bar.querySelector('i').style.width = `${Math.round(p * 100)}%`; bar.querySelector('span').textContent = txt; };
  bar.hidden = false;
  setP(0.01, '유튜브 영상을 불러오는 중…');
  ytCapMsg('유튜브 영상을 불러오는 중…');
  try {
    const YT = await loadYouTubeApi();
    if (!ytCap.on) return;
    $('#ytCapBox').innerHTML = '<div id="ytCapPlayer"></div>';
    await new Promise((resolve, reject) => {
      const to = setTimeout(() => reject(new Error('유튜브 영상을 불러오지 못했어요. 인터넷 연결을 확인해 주세요.')), 25000);
      ytCap.player = new YT.Player('ytCapPlayer', {
        videoId: id, width: '100%', height: '100%',
        playerVars: { playsinline: 1, rel: 0, modestbranding: 1, controls: 1, fs: 0, iv_load_policy: 3 },
        events: {
          onReady: () => { clearTimeout(to); resolve(); },
          onError: (e) => {
            clearTimeout(to);
            if (ytCap.phase === 'load') reject(new Error(ytEmbedError(e.data)));
            else if (ytCap.on) ytCapFail(ytEmbedError(e.data));
          },
          onStateChange: (e) => ytCapState(e.data),
        },
      });
    });
    if (!ytCap.on) return;
    const pl = ytCap.player;
    ytCap.title = pl.getVideoData?.()?.title || '유튜브 영상';
    ytCap.dur = Math.round(pl.getDuration?.() || 0);
    if (ytCap.dur > YT_CAP_MAX) throw new Error(`${Math.floor(ytCap.dur / 60)}분 ${ytCap.dur % 60}초짜리 영상이에요. 채보는 ${YT_CAP_MAX / 60}분까지 돼요 — 짧은 영상(한 곡)으로 해 주세요.`);
    if (pl.getVideoData?.()?.isLive) throw new Error('실시간 방송은 받아 적을 수 없어요.');
    // 녹화·녹음 허락 (안드로이드 규칙: 매번 확인 창이 떠요)
    ytCap.phase = 'consent';
    setP(0.02, `"${ytCap.title}" — 허락 창에서 [지금 시작]을 눌러 주세요`);
    ytCapMsg('📱 <b>녹화·녹음 허락 창</b>이 뜨면 <b>[지금 시작]</b>을 눌러 주세요. 스코어메이트 안에서 나는 소리만 받아요. (화면은 저장하지 않아요)');
    await ytCap.P.start();
    if (!ytCap.on) { try { await ytCap.P.cancel(); } catch (e) { /* */ } return; }
    ytCap.capAt = performance.now();
    ytCap.sub = await ytCap.P.addListener('level', (d) => {
      ytCap.capSec = d.sec; ytCap.capAt = performance.now();
      if (ytCap.contentAt != null) ytCap.maxRms = Math.max(ytCap.maxRms, d.rms);
      $('#ytCapLvl').style.width = `${Math.min(100, Math.round(Math.sqrt(d.rms) * 160))}%`;
    });
    ytCap.phase = 'rec';
    $('#ytCapStop').disabled = false;
    ytCapMsg('🎧 소리를 받는 중이에요. <b>화면을 켠 채로</b> 영상이 끝날 때까지 기다려 주세요. 끝나면 저절로 채보 준비가 돼요. (광고가 나오면 그 부분은 빼고 받아요)');
    ytCap.playAt = performance.now();
    try { pl.seekTo(0, true); pl.playVideo(); } catch (e) { /* */ }
    ytCap.timer = setInterval(() => ytCapTick(setP), 250);
  } catch (e) {
    if (!ytCap.on) return;
    ytCapFail(e?.message || String(e));
  }
}
function ytCapNow() { return ytCap.capSec + (performance.now() - ytCap.capAt) / 1000; }
function ytCapState(st) {
  if (!ytCap.on || ytCap.phase !== 'rec') return;
  if (st === 0) ytCapFinish(); // 끝까지 들었어요
}
function ytCapTick(setP) {
  const pl = ytCap.player;
  if (!ytCap.on || ytCap.phase !== 'rec' || !pl) return;
  const st = pl.getPlayerState?.();
  const ct = pl.getCurrentTime?.() || 0;
  if (!ytCap.dur) ytCap.dur = Math.round(pl.getDuration?.() || 0);
  // 본 영상이 시작된 때(광고·로딩 뒤) — 받은 소리에서 여기 앞은 잘라냄
  if (st === 1 && ct > 0.25 && ytCap.contentAt == null) ytCap.contentAt = Math.max(0, ytCapNow() - ct);
  if (ytCap.dur > YT_CAP_MAX) { ytCapFail(`${Math.floor(ytCap.dur / 60)}분이 넘는 영상이에요. 채보는 ${YT_CAP_MAX / 60}분까지 돼요.`); return; }
  $('#ytCapTime').textContent = ytCap.dur ? `${mmss(ct)} / ${mmss(ytCap.dur)}` : mmss(ct);
  const p = ytCap.dur ? Math.min(1, ct / ytCap.dur) : 0;
  setP(0.03 + 0.95 * p, `"${ytCap.title}" 받는 중… ${ytCap.dur ? `${Math.round(p * 100)}% · 남은 시간 ${mmss(Math.max(0, ytCap.dur - ct))}` : mmss(ct)}`);
  if (st !== 1 && !ytCap.nudge && performance.now() - ytCap.playAt > 4000 && ytCap.contentAt == null && st !== 3) {
    ytCap.nudge = true;
    ytCapMsg('▶ 영상이 시작되지 않았어요. <b>영상의 ▶ 버튼</b>을 눌러 주세요.', 'warn');
  }
  if (st === 1 && ytCap.nudge && ytCap.contentAt != null) {
    ytCap.nudge = false;
    ytCapMsg('🎧 소리를 받는 중이에요. <b>화면을 켠 채로</b> 영상이 끝날 때까지 기다려 주세요.');
  }
  // 영상이 나오는데 소리가 안 들어옴
  if (ytCap.contentAt != null && ct > 8 && ytCap.maxRms < 0.0015 && !ytCap.silentWarned) {
    ytCap.silentWarned = true;
    ytCapMsg('🔇 소리가 들어오지 않아요. 영상이 <b>음소거</b>(스피커 표시)되어 있지 않은지 확인해 주세요.', 'warn');
  }
  if (ct >= YT_CAP_MAX) ytCapFinish();
}
// 끝까지 들었거나 [여기까지 받기]: 받은 소리를 채보 음원으로
async function ytCapFinish() {
  if (!ytCap.on || ytCap.phase !== 'rec') return;
  ytCap.phase = 'save';
  clearInterval(ytCap.timer); ytCap.timer = null;
  $('#ytCapStop').disabled = true;
  try { ytCap.player?.pauseVideo(); } catch (e) { /* */ }
  const bar = $('#amtProg');
  bar.querySelector('span').textContent = '받은 소리를 정리하는 중…';
  ytCapMsg('받은 소리를 정리하는 중…');
  const title = ytCap.title;
  const trim = ytCap.contentAt == null ? 0 : Math.max(0, ytCap.contentAt - 0.3);
  try {
    const r = await ytCap.P.stop({ trimStart: trim });
    const P = ytCap.P;
    ytCapCleanup();
    ytCap.P = P;
    if (!r?.path) throw new Error('받은 소리가 없어요.');
    if ((r.seconds || 0) < 2) throw new Error('받은 소리가 너무 짧아요. 영상을 조금 더 들려준 뒤 [여기까지 받기]를 눌러 주세요.');
    if ((r.peak || 0) < 0.003) throw new Error('소리가 들어오지 않았어요. 영상이 음소거되어 있지 않은지 확인하고 다시 해 주세요.');
    const src = window.Capacitor?.convertFileSrc ? window.Capacitor.convertFileSrc(`file://${r.path}`) : `file://${r.path}`;
    const blob = await (await fetch(src)).blob();
    amtSetSource(new Blob([blob], { type: 'audio/wav' }), title);
    $('#amtSrc').textContent = `고른 음원: 유튜브 · ${title} (${mmss(r.seconds)})`;
    $('#amtYtCap').hidden = true;
    bar.querySelector('i').style.width = '100%';
    bar.querySelector('span').textContent = '소리를 받았어요! ② 음악 종류를 고르고 [채보 시작]을 눌러 주세요.';
    haptic('success');
    toast(`유튜브에서 "${title}" 소리를 받았어요 (${mmss(r.seconds)}).`, 'ok');
  } catch (e) {
    ytCapCleanup();
    $('#amtYtCap').hidden = true;
    bar.hidden = true;
    haptic('error');
    toast(e?.message || String(e), 'error', 7000);
  }
}

async function amtYtTool() {
  const b = $('#amtYtTool');
  const label = b.textContent;
  b.disabled = true; b.textContent = '받는 중… (1분쯤)';
  try {
    const r = await fetch('api/yt-tool', { method: 'POST' });
    const j = await r.json();
    if (!r.ok) throw new Error(j.detail || `HTTP ${r.status}`);
    toast(`유튜브 도구를 ${j.before && j.before !== j.version ? `${j.before} → ` : ''}${j.version}(으)로 준비했어요. 다시 가져와 보세요.`, 'ok');
    $('#amtYtFix').hidden = true;
  } catch (e) { toast(e.message, 'error'); } finally { b.disabled = false; b.textContent = label; }
}

// 그 자리에서 녹음해서 채보
// 창을 닫으면 녹음도 멈추고 마이크를 끔 (녹음한 것은 버림)
function amtStopMic() {
  if (typeof amt === 'undefined') return;
  if (amt.mr && amt.mr.state === 'recording') { amt.discard = true; try { amt.mr.stop(); } catch (e) { /* */ } }
  amt.stream?.getTracks().forEach((t) => t.stop());
  amt.stream = null;
}
async function amtToggleRecord() {
  if (amt.mr && amt.mr.state === 'recording') { amt.mr.stop(); return; }
  try { amt.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } }); } catch (e) { return toast('마이크를 쓸 수 없어요. 브라우저에서 마이크 권한을 허용해 주세요.', 'error'); }
  if ($('#amtDlg')?.hidden) { amtStopMic(); return; } // 권한을 묻는 사이 창을 닫음
  const mime = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find((t) => window.MediaRecorder?.isTypeSupported?.(t)) || '';
  try { amt.mr = new MediaRecorder(amt.stream, mime ? { mimeType: mime } : undefined); } catch (e) { amtStopMic(); return toast(`이 기기에서는 녹음을 시작하지 못했어요: ${e.message}`, 'error'); }
  amt.chunks = []; amt.discard = false;
  const stream = amt.stream;
  amt.mr.ondataavailable = (e) => { if (e.data.size) amt.chunks.push(e.data); };
  amt.mr.onstop = () => {
    stream.getTracks().forEach((t) => t.stop());
    if (amt.stream === stream) amt.stream = null;
    $('#amtRec').textContent = '🎤 지금 녹음하기';
    $('#amtRec').classList.remove('active');
    if (amt.discard) { amt.discard = false; amt.chunks = []; return; }
    const blob = new Blob(amt.chunks, { type: amt.mr.mimeType || 'audio/webm' });
    amtSetSource(blob, `녹음 ${new Date().toTimeString().slice(0, 5)}`);
    $('#amtRec').textContent = '🎤 지금 녹음하기';
    $('#amtRec').classList.remove('active');
  };
  amt.mr.start();
  $('#amtRec').textContent = '■ 녹음 멈추기';
  $('#amtRec').classList.add('active');
}

// 1단계: 음원 읽고 인공지능으로 음 찾기
async function amtAnalyze() {
  if (!amt.file) return;
  const bar = $('#amtProg');
  bar.hidden = false; $('#amtGo').disabled = true;
  const setP = (p, txt) => { bar.querySelector('i').style.width = `${Math.round(p * 100)}%`; bar.querySelector('span').textContent = txt; };
  try {
    setP(0.02, '음원 읽는 중…');
    const dec = await TR.decodeAudio(await amt.file.arrayBuffer());
    if (dec.duration > 600) throw new Error('10분보다 긴 음원은 너무 오래 걸려요. 필요한 부분만 잘라서 넣어 주세요.');
    amt.samples = dec.samples; amt.duration = dec.duration;
    setP(0.05, '채보 모델 준비 중… (처음 한 번은 조금 걸려요)');
    await TR.loadModel();
    const t0 = performance.now();
    amt.raw = await TR.analyze(amt.samples, (p) => {
      const el = (performance.now() - t0) / 1000;
      const left = p > 0.05 ? Math.round((el / p) * (1 - p)) : null;
      setP(0.08 + 0.9 * p, `음 찾는 중… ${Math.round(p * 100)}%${left != null ? ` (약 ${left}초 남음)` : ''}${/일반/.test(TR.backendName?.() || '') ? ' · 이 기기는 그래픽 가속 대신 일반 계산으로 해서 조금 더 걸려요' : ''}`);
    });
    setP(1, '끝! 아래에서 빠르기·박자를 확인하고 악보를 만드세요.');
    await amtExtract(true);
    $('#amtStep2').hidden = false;
  } catch (e) {
    setP(0, '');
    bar.hidden = true;
    toast(e.message || String(e), 'error');
  } finally { $('#amtGo').disabled = !amt.file; }
}

// 2단계: 감도·악기에 맞춰 음 고르고 빠르기 추정 (빠름)
async function amtExtract(estimate = false) {
  const kind = $('#amtForm').kind.value;
  amt.notes = await TR.extractNotes(amt.raw, {
    sensitivity: Number($('#amtSens').value),
    minNote: $('#amtShort').checked ? 0.11 : 0.06,
    melody: kind === 'melody',
    lowest: kind === 'guitar' ? 40 : 21,
  });
  if (estimate || !amt.est) {
    amt.est = TR.estimateTempo(amt.notes);
    $('#amtBpm').value = amt.est.bpm;
    amt.shift = 0;
  }
  amtSummary();
}
function amtPhase() {
  const bpm = Number($('#amtBpm').value) || amt.est.bpm;
  return Math.max(0, amt.est.phase + (amt.shift || 0) * (60 / bpm));
}
function amtSummary() {
  const n = amt.notes?.length || 0;
  const bpm = Number($('#amtBpm').value) || 0;
  const [beats, bt] = $('#amtTs').value.split('/').map(Number);
  const measures = bpm ? Math.ceil(((amt.duration - amtPhase()) * bpm) / 60 / (beats * 4 / bt)) : 0;
  const key = n ? TR.estimateKey(amt.notes) : null;
  const names = key?.minor ? M.KEY_NAMES_MINOR : M.KEY_NAMES_MAJOR;
  $('#amtInfo').textContent = n ? `찾은 음 ${n}개 · 약 ${measures}마디 · ${key ? `${names[key.fifths]} ${key.minor ? '단조' : '장조'}` : ''} · 첫 박 ${amtPhase().toFixed(2)}초` : '음을 찾지 못했어요. 감도를 높여 보세요.';
}

// 3단계: 악보 만들기
async function amtMakeScore() {
  if (!amt.notes?.length) return toast('찾은 음이 없어요. 감도를 높여 보세요.', 'error');
  const kind = $('#amtForm').kind.value;
  const [beats, beatType] = $('#amtTs').value.split('/').map(Number);
  const bpm = Math.max(20, Math.min(300, Number($('#amtBpm').value) || amt.est.bpm));
  const phase = amtPhase();
  try {
    const title = (amt.name || '자동 채보').replace(/\.[a-z0-9]+$/i, '');
    const score = TR.notesToScore(amt.notes, { bpm, phase, beats, beatType, kind, title, grid: $('#amtGrid').value });
    if (kind === 'guitar') {
      const p = score.parts[0];
      p.tab = { ...T.makeTab('guitar'), show: true };
      p.instrumentKey = 'acoustic_guitar_steel';
    }
    score.composer = '자동 채보';
    closeModal();
    state.fromScan = true; // 확인할 마디·음 표시
    await loadScoreObject(score, title);
    markSuspiciousNotes(state.score);
    if ($('#amtChords').checked) autoChords({ quiet: true, mode: 'auto' });
    // 원곡을 '음원'으로 연결해서 악보와 함께 들으며 고칠 수 있게
    syncDisconnect();
    sync.audio = new Audio(URL.createObjectURL(amt.file)); sync.kind = 'audio'; sync.name = `원곡: ${amt.name}`;
    sync.offset = phase; sync.recBpm = 0; sync.mute = false;
    updateSyncUI();
    render();
    state.lastCommitAt = 0; // (이 알림에는 되돌리기 버튼을 달지 않음)
    toast(`채보했어요! ♩=${bpm} · ${beats}/${beatType}. ▶ 재생하면 원곡과 함께 들려요(🎧 음원에서 끌 수 있어요). 틀린 음은 클릭해서 고쳐 주세요.`, 'ok', 8000);
  } catch (e) { toast(e.message, 'error'); }
}

// ───── 기타 코드 자동 추천 ─────
function autoChords({ quiet = false, mode = $('#chordAutoMode').value } = {}) {
  const score = state.score;
  let from = 0; let to = score.parts[0].measures.length - 1;
  if (state.range) { from = Math.min(state.range.a.m, state.range.b.m); to = Math.max(state.range.a.m, state.range.b.m); }
  const had = score.parts.some((p) => p.measures.slice(from, to + 1).some((m) => m.harmonies?.length));
  if (had && !quiet && !confirm(`${from + 1}~${to + 1}마디에 이미 적힌 코드를 지우고 새로 추천할까요?`)) return null;
  const { chords, capo } = HM.suggestChords(score, { mode, from, to });
  if (!chords.length) { if (!quiet) toast('코드를 붙일 음이 없어요.'); return null; }
  commit('코드 자동 추천');
  HM.applyChords(score, chords, { from, to });
  score.layout = score.layout || {};
  if (capo.capo) score.layout.chordCapo = capo.capo; else delete score.layout.chordCapo;
  // 코드표(운지)를 함께 보여 줌
  state.chordStrip = true;
  try { localStorage.setItem('sm.chordStrip', '1'); } catch (e) { /* 저장 불가 */ }
  state.timeline = null;
  const names = [...new Set(chords.map((c) => c.name))];
  const capoMsg = capo.capo ? ` · 💡 카포 ${capo.capo}을 끼우면 ${capo.shapes.slice(0, 5).join('·')} 모양으로 더 쉽게 칠 수 있어요 (코드표에 표시)` : '';
  toast(`코드 ${chords.length}곳을 적었어요: ${names.slice(0, 8).join(' ')}${names.length > 8 ? ' …' : ''}${capoMsg}`, 'ok', capo.capo ? 9000 : 6000);
  render();
  return { chords, capo };
}

// ───────────────────────── 디자인 다듬기 ─────────────────────────

// ───── 창(대화상자) 머리글 통일: 선 아이콘 + 제목 + 닫기 ─────
const MODAL_ICON = { docsDlg: 'layout', whatDlg: 'scan', saveDlg: 'save', newDlg: 'new', tabDlg: 'tab', exportDlg: 'export', camDlg: 'camera', syncDlg: 'audio', devDlg: 'qr', amtDlg: 'wave', recDlg: 'mic', aboutDlg: 'info', licDlg: 'info', histDlg: 'undo', lyricDlg: 'lyric', libDlg: 'library', tunerDlg: 'tuner', trackDlg: 'layout', tabSuggest: 'tab', omrHelp: 'scan', help: 'help', tourDlg: 'info', pcSendDlg: 'devices' };
function setupModals() {
  for (const m of $$('.modal')) {
    const h2 = $(':scope > h2', m);
    if (!h2 || $('.modal-head', m)) continue;
    const title = h2.textContent.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]️?/gu, '').trim();
    const head = document.createElement('div');
    head.className = 'modal-head';
    head.innerHTML = `<span class="mh-ic">${ICO(MODAL_ICON[m.id] || 'info', 20)}</span><h2></h2><button type="button" class="mh-x" data-close aria-label="닫기">${ICO('x', 18)}</button>`;
    $('h2', head).textContent = title;
    if (h2.id) $('h2', head).id = h2.id; // 제목을 나중에 바꾸는 창(카메라 등)
    h2.replaceWith(head);
  }
}

// ───── 진행 막대: 마디 눈금 · 구간 반복 범위 ─────
function updateProgressDecor() {
  const ticksEl = $('#progTicks');
  if (!ticksEl || !state.score) return;
  const tl = getTimeline();
  const total = tl.totalTicks || 1;
  const segs = tl.segs;
  const every = segs.length > 64 ? 8 : segs.length > 24 ? 4 : segs.length > 10 ? 2 : 1;
  ticksEl.innerHTML = segs.map((sg, i) => {
    const left = (sg.start / total) * 100;
    const big = i % every === 0;
    return `<i class="${big ? 'big' : ''}" style="left:${left}%">${big && i > 0 ? `<b>${sg.mi + 1}</b>` : ''}</i>`;
  }).join('');
  const lp = $('#progLoop');
  const lr = loopRange(tl);
  if (lr && practice.loopOn && practice.a != null) {
    lp.hidden = false;
    lp.style.left = `${(lr.startTick / total) * 100}%`;
    lp.style.width = `${((lr.endTick - lr.startTick) / total) * 100}%`;
  } else lp.hidden = true;
}

// ───── 아래 상태 줄: 조성·박자·빠르기 칩 (눌러서 바꾸기) ─────
function updateStatusChips() {
  if (!$('#sbKey') || !state.score) return;
  const sel = state.sel;
  const m = state.score.parts[sel?.p || 0]?.measures[sel?.m || 0];
  const k = m?.key || M.mainKey(state.score);
  $('#sbKey').textContent = M.keyName(k.fifths ?? 0, k.mode || 'major');
  const t = m?.time || { beats: 4, beatType: 4 };
  $('#sbTime').textContent = `${t.beats}/${t.beatType}`;
  const tl = state.timeline;
  const bpm = tl ? Math.round((tl.tempoEvents[0]?.bpm || 100) * state.tempoScale) : Math.round(state.score.parts[0].measures[0].tempo || 100);
  $('#sbTempo').textContent = `♩=${bpm}${state.tempoScale !== 1 ? ` (${Math.round(state.tempoScale * 100)}%)` : ''}`;
}
function flash(el) {
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
}

// ───── 입력 미리보기: 입력 모드에서 마우스·펜슬을 올리면 들어갈 음을 반투명하게 ─────
const SOLFA = { C: '도', D: '레', E: '미', F: '파', G: '솔', A: '라', B: '시' };
function staffHit(cx, cy) {
  if (!osmd?.GraphicSheet || !state.index) return null;
  const svgs = $$('#score svg');
  let pi = 0;
  svgs.forEach((s, i) => { const r = s.getBoundingClientRect(); if (cy >= r.top && cy <= r.bottom) pi = i; });
  const r = svgs[pi]?.getBoundingClientRect();
  if (!r) return null;
  const unit = 10 * osmd.zoom;
  const x = (cx - r.left) / unit; const y = (cy - r.top) / unit;
  const page = svgs.length > 1 ? osmd.GraphicSheet.MusicPages[pi] : null;
  const off = state.viewOff || 0;
  let hit = null;
  osmd.GraphicSheet.MeasureList.forEach((row, mi0) => (row || []).forEach((gm, staffIdx) => {
    if (hit || !gm || (page && gm.ParentMusicSystem?.Parent !== page)) return;
    const ps = gm.PositionAndShape; const a = ps.AbsolutePosition;
    if (x >= a.x + ps.BorderLeft && x <= a.x + ps.BorderRight && y >= a.y - 3.5 && y <= a.y + 7.5) hit = { gm, mi: mi0 + off, staffIdx, top: a.y };
  }));
  if (!hit) return null;
  let base = 0; let part = null; let pIdx = -1; let staff = 1;
  for (const [i, p] of state.score.parts.entries()) {
    const n = p.staves + (M.showsTab(p) ? 1 : 0);
    if (hit.staffIdx < base + n) { part = p; pIdx = i; staff = hit.staffIdx - base + 1; break; }
    base += n;
  }
  if (!part || part.isDrum || staff > part.staves) return null;
  let best = null; let bd = 1e9;
  for (const se of hit.gm.staffEntries) for (const gve of se.graphicalVoiceEntries) for (const gn of gve.notes) {
    const d = Math.abs(gn.PositionAndShape.AbsolutePosition.x - x);
    if (d < bd) { bd = d; best = gn; }
  }
  if (!best) return null;
  const sel = state.index.modelMap.get(gKey(best, hit.mi, hit.staffIdx));
  if (!sel) return null;
  const step = Math.round((y - hit.top) * 2);
  const pitch = pitchFromStaffStep(clefAt(part, hit.mi, staff), step, part.measures[hit.mi].key?.fifths ?? 0);
  const box = $('#score').getBoundingClientRect();
  return {
    sel: { ...sel, p: pIdx }, pitch,
    left: r.left - box.left + best.PositionAndShape.AbsolutePosition.x * unit,
    top: r.top - box.top + (hit.top + step / 2) * unit,
    unit, staffTop: r.top - box.top + hit.top * unit, step,
  };
}
let ghostRaf = 0;
function updateGhost(e) {
  let g = $('#ghostNote');
  if (!g) {
    g = document.createElement('div');
    g.id = 'ghostNote'; g.className = 'ghost-note'; g.hidden = true;
    g.innerHTML = '<div class="gh-ledgers"></div><span class="gh-head"></span><span class="gh-label"></span>';
    $('#score').appendChild(g);
  }
  if (!state.inputMode || state.rendering || document.body.classList.contains('perform') || e.target.closest?.('.lyric-box')) { g.hidden = true; return; }
  cancelAnimationFrame(ghostRaf);
  ghostRaf = requestAnimationFrame(() => {
    const h = staffHit(e.clientX, e.clientY);
    if (!h) { g.hidden = true; return; }
    const u = h.unit;
    const acc = h.pitch.alter > 0 ? '♯' : h.pitch.alter < 0 ? '♭' : '';
    g.hidden = false;
    g.style.left = `${h.left}px`;
    g.style.top = `${h.top}px`;
    g.style.setProperty('--u', `${u}px`);
    // 덧줄: 오선 밖이면 짧은 줄을 그려 줌
    const ledgers = [];
    if (h.step < 0) for (let s = -2; s >= h.step; s -= 2) ledgers.push(s);
    if (h.step > 8) for (let s = 10; s <= h.step; s += 2) ledgers.push(s);
    $('.gh-ledgers', g).innerHTML = ledgers.map((s) => `<i style="top:${((s - h.step) / 2) * u}px"></i>`).join('');
    $('.gh-label', g).textContent = `${SOLFA[h.pitch.step]}${acc} ${h.pitch.step}${acc}${h.pitch.octave}`;
  });
}

// ───── 아티큘레이션 버튼을 악보 기호로 ─────
const ART_GLYPH = {
  staccato: '<circle cx="12" cy="13" r="2.6" fill="currentColor"/>',
  accent: '<path d="M6 8l12 4.5L6 17" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>',
  tenuto: '<path d="M5 12.5h14" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/>',
  'strong-accent': '<path d="M7 18L12 6l5 12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>',
  staccatissimo: '<path d="M12 18L9 7h6z" fill="currentColor"/>',
  fermata: '<path d="M4 16a8 8 0 0 1 16 0" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><circle cx="12" cy="15" r="1.9" fill="currentColor"/>',
  slur: '<path d="M4 15c4-6 12-6 16 0" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>',
};
function setupArtGlyphs() {
  for (const b of $$('[data-art]')) {
    const label = b.textContent.replace(/^[^가-힣]+/, '').trim();
    b.innerHTML = `<svg class="art-g" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">${ART_GLYPH[b.dataset.art] || ''}</svg><small>${label}</small>`;
  }
}

// ───── 접는 묶음: 열고 닫은 상태 기억 ─────
function setupFolds() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('sm.folds') || '{}'); } catch (e) { saved = {}; }
  for (const d of $$('details.fold')) {
    const k = d.dataset.fold;
    if (k in saved) d.open = !!saved[k];
    d.addEventListener('toggle', () => { saved[k] = d.open; try { localStorage.setItem('sm.folds', JSON.stringify(saved)); } catch (e) { /* */ } });
  }
}

// ───── 화면 밝기: 자동 → 밝게 → 어둡게 ─────
const THEME_NAMES = { auto: '자동 (기기 설정 따라)', light: '밝게', dark: '어둡게' };
function applyTheme(t) {
  if (t === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
  $('#themeLabel').textContent = THEME_NAMES[t];
  const dark = t === 'dark' || (t === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#14171d' : '#2563eb');
}
function cycleTheme() {
  let t = 'auto';
  try { t = localStorage.getItem('sm.theme') || 'auto'; } catch (e) { /* */ }
  t = t === 'auto' ? 'light' : t === 'light' ? 'dark' : 'auto';
  try { localStorage.setItem('sm.theme', t); } catch (e) { /* */ }
  applyTheme(t);
  toast(`화면 밝기: ${THEME_NAMES[t]}`);
}

// ───── 처음 안내 ─────
let tourI = 0;
function showTour(i = 0) {
  tourI = i;
  $$('#tourDlg .tour-slide').forEach((s) => { s.hidden = Number(s.dataset.i) !== i; });
  $$('#tourDlg .tour-dots i').forEach((d, k) => d.classList.toggle('on', k === i));
  $('#tourPrev').hidden = i === 0;
  $('#tourNext').textContent = i === 3 ? '시작하기' : '다음';
  if ($('#tourDlg').hidden) showModal('#tourDlg');
}
function endTour() {
  try { localStorage.setItem('sm.tour', '1'); } catch (e) { /* */ }
  closeModal();
}

// ───── 악보 글꼴 ─────
const FONT_STACK = {
  serif: '"Times New Roman", "AppleMyungjo", "Noto Serif KR", "Nanum Myeongjo", "Batang", serif',
  sans: '"Helvetica Neue", Helvetica, "Apple SD Gothic Neo", "Noto Sans KR", "Malgun Gothic", sans-serif',
};
function applyScoreFont() {
  const f = FONT_STACK[state.score?.layout?.font || 'serif'];
  if (osmd && osmd.__font !== f) { osmd.setOptions({ defaultFontFamily: f }); osmd.__font = f; state.lastXml = null; }
}


// ───── 휴대폰·태블릿 앱: 컴퓨터로 보내기 (컴퓨터 화면의 QR을 찍어서 파일 보내기) ─────
// 앱은 모든 기능을 혼자서 해요. 컴퓨터와는 이것 하나만 주고받아요.
const pcs = { scan: null, items: [], target: null, busy: false };
function parsePcUrl(text) {
  const m = String(text || '').trim().match(/^(https?:\/\/[^/?#\s]+)\/?\?(?:[^#\s]*&)?k=([\w-]+)/i);
  return m ? { base: m[1].replace(/\/+$/, ''), key: m[2] } : null;
}
async function pcPing(t) {
  try {
    const ctl = new AbortController(); setTimeout(() => ctl.abort(), 2500);
    const r = await fetch(`${t.base}/ping?k=${encodeURIComponent(t.key)}`, { signal: ctl.signal, cache: 'no-store' });
    if (!r.ok) return null;
    const j = await r.json();
    return j.app === 'scoremate' ? (j.name || '컴퓨터') : null;
  } catch (e) { return null; }
}
// files: [{name, blob}] — 저장 창에서 넘어온 파일 (없으면 지금 악보·보관함에서 고르기)
async function openPcSend(files = null) {
  showModal('#pcSendDlg');
  const list = [];
  if (files?.length) files.forEach((f) => list.push({ label: f.name, on: true, get: async () => f }));
  else if (state.score && !document.body.classList.contains('at-start')) {
    const nm = `${safeName()}.musicxml`;
    list.push({ label: `지금 악보 — ${nm}`, on: true, get: async () => ({ name: nm, blob: new Blob([M.exportMusicXML(state.score)], { type: 'application/vnd.recordare.musicxml+xml' }) }) });
  }
  if (!files?.length) {
    let lib = [];
    try { lib = await S.libList(); } catch (e) { /* 보관함 없음 */ }
    for (const x of lib.slice(0, 30)) {
      if (state.docId === x.id && list.length) continue;
      list.push({ label: `보관함 — ${x.title}`, on: false, get: async () => { const it = await S.libGet(x.id); if (!it) throw new Error(`"${x.title}"을(를) 찾지 못했어요.`); const nm = `${String(it.title || '악보').replace(/[\\/:*?"<>|]/g, '_')}.musicxml`; return { name: nm, blob: new Blob([M.exportMusicXML(it.score)], { type: 'application/vnd.recordare.musicxml+xml' }) }; } });
    }
  }
  pcs.items = list;
  renderPcsList();
  $('#pcsState').className = 'small';
  $('#pcsState').textContent = '';
  pcs.target = null;
  try { pcs.target = JSON.parse(sessionStorage.getItem('sm.pc') || 'null'); } catch (e) { /* */ }
  updatePcsGo();
  if (pcs.target) {
    const name = await pcPing(pcs.target);
    if (name) { pcs.target.name = name; updatePcsGo(); } else { pcs.target = null; updatePcsGo(); }
  }
}
function renderPcsList() {
  const box = $('#pcsList');
  if (!pcs.items.length) { box.innerHTML = '<p class="muted small">아래 <b>기기에서 파일 더 고르기</b>로 보낼 파일을 골라 주세요.</p>'; return; }
  box.innerHTML = pcs.items.map((it, i) => `<label class="pcs-item"><input type="checkbox" data-i="${i}"${it.on ? ' checked' : ''}><span></span></label>`).join('');
  $$('.pcs-item', box).forEach((row, i) => {
    $('span', row).textContent = pcs.items[i].label;
    $('input', row).onchange = (e) => { pcs.items[i].on = e.target.checked; };
  });
}
function updatePcsGo() {
  const t = pcs.target;
  $('#pcsGo').textContent = t?.name ? '보내기' : 'QR 찍고 보내기';
  $('#pcsRescan').hidden = !t?.name;
  if (t?.name) { $('#pcsState').className = 'small ok'; $('#pcsState').textContent = `연결됨 — ${t.name} · 바로 보낼 수 있어요`; }
}
function stopPcsScan() {
  if (!pcs.scan) return;
  clearInterval(pcs.scan.timer);
  pcs.scan.stream.getTracks().forEach((t) => t.stop());
  pcs.scan = null;
  $('#pcsScan').hidden = true;
}
async function pcsScanQr() {
  if (pcs.scan) { stopPcsScan(); return null; }
  if (!window.jsQR) { toast('QR 읽기 부품을 불러오지 못했어요.', 'error'); return null; }
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false }); } catch (e) { toast('카메라를 쓸 수 없어요. 설정 → 스코어메이트에서 카메라 권한을 허용해 주세요.', 'error'); return null; }
  const v = $('#pcsVideo');
  v.srcObject = stream;
  $('#pcsScan').hidden = false;
  $('#pcsState').className = 'small';
  $('#pcsState').textContent = '컴퓨터 화면의 QR 코드를 비춰 주세요.';
  await v.play().catch(() => {});
  const cv = document.createElement('canvas');
  const g = cv.getContext('2d', { willReadFrequently: true });
  return new Promise((resolve) => {
    pcs.scan = {
      stream,
      timer: setInterval(() => {
        if ($('#pcSendDlg').hidden) { stopPcsScan(); resolve(null); return; }
        if (!v.videoWidth) return;
        const w = 480; const h = Math.round((v.videoHeight * w) / v.videoWidth);
        cv.width = w; cv.height = h;
        g.drawImage(v, 0, 0, w, h);
        const code = window.jsQR(g.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'dontInvert' });
        const t = code && parsePcUrl(code.data);
        if (t) { stopPcsScan(); haptic('light'); resolve(t); }
      }, 250),
    };
  });
}
async function pcsGo(rescan = false) {
  if (pcs.busy) return;
  const pick = pcs.items.filter((it) => it.on);
  if (!pick.length) { toast('보낼 것을 하나 이상 골라 주세요.', 'error'); return; }
  const st = $('#pcsState');
  let t = rescan ? null : pcs.target;
  if (!t?.name) {
    t = await pcsScanQr();
    if (!t) return;
    st.className = 'small'; st.textContent = '컴퓨터에 연결하는 중…';
    const name = await pcPing(t);
    if (!name) { st.className = 'small err'; st.textContent = '컴퓨터에 닿지 않아요. ① 휴대폰과 컴퓨터가 같은 Wi‑Fi인지 ② 컴퓨터의 받기 창이 열려 있는지 확인하고 QR 코드를 다시 찍어 주세요.'; haptic('error'); return; }
    t.name = name;
    pcs.target = t;
    try { sessionStorage.setItem('sm.pc', JSON.stringify(t)); } catch (e) { /* */ }
    updatePcsGo();
  }
  pcs.busy = true;
  $('#pcsGo').disabled = true;
  let ok = 0;
  try {
    for (let i = 0; i < pick.length; i++) {
      st.className = 'small'; st.textContent = `보내는 중… (${i + 1}/${pick.length}) ${pick[i].label}`;
      const f = await pick[i].get();
      const fd = new FormData();
      fd.append('files', f.blob, f.name);
      const r = await fetch(`${t.base}/up?k=${encodeURIComponent(t.key)}`, { method: 'POST', body: fd });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || `HTTP ${r.status}`);
      ok++;
    }
    st.className = 'small ok'; st.textContent = `✓ ${ok}개를 보냈어요 → ${t.name}. 컴퓨터 화면에 바로 나타나요.`;
    toast(`컴퓨터로 ${ok}개를 보냈어요.`, 'ok');
    haptic('success');
  } catch (e) {
    st.className = 'small err';
    st.textContent = `${ok ? `${ok}개는 보냈지만, ` : ''}보내지 못했어요: ${/fetch|network|load failed/i.test(e.message) ? '컴퓨터에 닿지 않아요. 컴퓨터의 받기 창이 열려 있는지 확인하고 QR 코드를 다시 찍어 주세요.' : e.message}`;
    pcs.target = null; try { sessionStorage.removeItem('sm.pc'); } catch (er) { /* */ }
    updatePcsGo();
    haptic('error');
  } finally { pcs.busy = false; $('#pcsGo').disabled = false; }
}
function setupNativeApp() {
  if (!LA.STANDALONE) return;
  document.body.classList.add('native-app');
  // 앱을 켜면 인식 엔진을 미리 준비해 둠 (찍고 나서 기다리는 시간 단축)
  setTimeout(() => LA.warmOmr(), 1500);
  // 찍어서 바로 연주 (기기 안 인식이 음표의 사진 속 위치를 알려 줄 때만 가능)
  $('#btnPlayCam').hidden = false;
  $('#startQr').hidden = true; // 앱에서는 '컴퓨터로 보내기'
  $('#startPcSend').hidden = false;
  // 앱에서는 '사진 위 연주'가 기본 — 편집용 인식은 '악보로 옮기기'로
  const hp = $('.start-head p'); if (hp) hp.textContent = '악보를 찍으면 사진 위에서 바로 연주해요. 고치고 싶을 때만 악보로 옮기면 돼요.';
  $('#btnDev').hidden = true;
  if (LA.canCaptureAudio()) {
    $('#amtYtGo').textContent = '유튜브 틀면서 받아 적기';
    $('#amtYtNote').innerHTML = '🔗 주소를 넣으면 앱 안에서 영상을 틀고, 그 소리를 <b>디지털 그대로</b> 받아 적어요(10분까지 · 영상 길이만큼 걸려요). 처음에 <b>녹화·녹음 허락 창</b>이 뜨면 [지금 시작]을 눌러 주세요. 직접 연주했거나 허락받은 영상을 개인 연습용으로 써 주세요.';
  } else {
    $('#amtYtRow').hidden = true;
    if (LA.PLATFORM === 'android') { const intro = $('#amtDlg > p.muted'); if (intro) intro.innerHTML = intro.innerHTML.replace('(유튜브 주소로 가져올 때만 인터넷이 필요해요)', ''); }
    $('#amtYtNote').innerHTML = LA.PLATFORM === 'android'
      ? '🎵 다른 기기나 스피커로 음악을 틀어 놓고 <b>🎤 지금 녹음하기</b>로 들려주면 받아 적어요. 녹음 파일이 있으면 위에서 골라도 돼요.'
      : '🔗 <b>유튜브 주소로 가져오기</b>는 안드로이드 앱이나 컴퓨터의 스코어메이트에서 돼요. 이 기기에서는 영상을 다른 기기나 스피커로 틀어 놓고 <b>🎤 지금 녹음하기</b>로 들려주면 받아 적어요.';
  }
  $('#btnPcSend').hidden = false;
  $('#btnPcSend').onclick = () => openPcSend();
  $('#pcsGo').onclick = () => pcsGo();
  $('#pcsRescan').onclick = () => pcsGo(true);
  $('#pcsFile').onchange = (e) => {
    const fs = [...e.target.files]; e.target.value = '';
    fs.forEach((f) => pcs.items.unshift({ label: `${f.name} · ${sizeTxt(f.size)}`, on: true, get: async () => ({ name: f.name, blob: f }) }));
    renderPcsList();
  };
  const t = $('#tourDlg .tour-slide[data-i="3"] p');
  if (t) t.innerHTML = '오선 악보·타브 사진 인식, 자동 채보, 편집, 연주, PDF까지 <b>이 기기 혼자서</b> 다 돼요. 컴퓨터로 옮기고 싶을 땐 <b>더 보기 → 컴퓨터로 보내기</b>로 컴퓨터 화면의 QR 코드만 찍으면 돼요.';
  const t0 = $('#tourDlg .tour-slide[data-i="3"] b');
  if (t0) t0.textContent = '④ 혼자서 다 돼요';
  // 안드로이드 뒤로 가기: 열린 창을 닫고, 아니면 앱을 뒤로 보내기(작업은 그대로)
  const P = { App: LA.plugin('App') };
  if (P.App) {
    P.App.addListener('backButton', () => {
      if ($$('.modal').some((m) => !m.hidden)) { closeModal(); return; }
      if (document.body.classList.contains('orig-open')) { toggleOriginal(false); return; }
      if (sideIsOverlayOpen()) { closeSide(); return; }
      saveUiState(); flushAutosave();
      P.App.minimizeApp();
    });
    P.App.addListener('pause', () => { saveUiState(); flushAutosave(); });
  }
}


// ───── 사진으로 연주: 다시 그린 악보 대신, 찍은 사진 위에서 커서가 따라가며 연주 ─────
// 기기 안 인식(homr)이 음표마다 사진 속 위치(ev.img = [x, y, 쪽], 0~1 비율)를 알려 줌
const photo = { on: false, index: null, cur: null };

function scoreHasPhotoPos(score = state.score) {
  return !!score?.parts.some((p) => p.measures.some((m) => Object.values(m.voices).some((v) => v.some((ev) => ev.img))));
}

// 마디별로 (마디 안 위치 → 사진 위치들) 목록과, 마디가 차지하는 사진 범위
function buildPhotoIndex() {
  const byM = new Map();
  const ext = new Map();
  state.score.parts.forEach((p) => p.measures.forEach((m, mi) => {
    for (const v of Object.values(m.voices)) {
      let off = 0;
      for (const ev of v) {
        if (ev.img && !ev.hidden) {
          const [x, y, pg = 0] = ev.img;
          if (!byM.has(mi)) byM.set(mi, new Map());
          const g = byM.get(mi);
          if (!g.has(off)) g.set(off, []);
          g.get(off).push({ x, y, pg });
          const k = `${mi}:${pg}`;
          const e = ext.get(k) || { minY: y, maxY: y, minX: x, maxX: x };
          e.minY = Math.min(e.minY, y); e.maxY = Math.max(e.maxY, y);
          e.minX = Math.min(e.minX, x); e.maxX = Math.max(e.maxX, x);
          ext.set(k, e);
        }
        off += ev.grace ? 0 : ev.dur;
      }
    }
  }));
  const groups = new Map();
  for (const [mi, g] of byM) groups.set(mi, [...g.entries()].sort((a, b) => a[0] - b[0]).map(([off, pts]) => ({ off, pts })));
  const all = [];
  for (const [mi, list] of groups) for (const gr of list) for (const pt of gr.pts) all.push({ mi, off: gr.off, ...pt });
  return { groups, ext, all };
}

function renderPhotoPages() {
  const box = $('#photoPages');
  photo.zoom = 1;
  box.innerHTML = (state.orig?.pages || []).map((u, i) => `<div class="photo-page" data-p="${i}"><img src="${u}" alt="사진 ${i + 1}쪽" draggable="false"><div class="photo-cursor" hidden></div><div class="photo-dots"></div></div>`).join('');
  $$('img', box).forEach((img) => { img.onload = sizePhotoPages; });
  requestAnimationFrame(sizePhotoPages);
}

function setPhotoMode(on) {
  if (on && !photo.pending) $('#photoInfo').hidden = true;
  if (!on) { photo.pending = false; document.body.classList.remove('photo-pending'); $('#photoProg').hidden = true; $('#photoCtrl').hidden = true; }
  if (on && !(state.orig?.pages?.length && scoreHasPhotoPos())) {
    toast('사진으로 연주는 이 기기에서 사진·PDF로 인식한 악보에서 쓸 수 있어요. (원본 사진이 필요해요)', 'error');
    on = false;
  }
  photo.on = on;
  document.body.classList.toggle('photo-mode', on);
  $('#btnPhoto').classList.toggle('active', on);
  if (on) {
    if (document.body.classList.contains('orig-open')) toggleOriginal(false);
    photo.index = buildPhotoIndex();
    photo.cur = null;
    renderPhotoPages();
    $('#photoCtrl').hidden = false;
    updatePhotoTempo();
    sizePhotoPages();
    $('#scoreWrap').scrollTop = 0;
    const tick = player.playing ? player.currentTick() : state.pausedTick;
    if (tick != null) player.onTick(tick);
    status('사진으로 연주 — 사진의 음표를 누르면 거기부터 연주해요.');
  } else {
    $('#photoPages').innerHTML = '';
    $('#scoreWrap').classList.toggle('fit-snap', !!state.zoomFit);
    setTimeout(() => { if (state.score) { render(); fxEnter($('#score')); } }, 30);
  }
}

function photoTick(mi, offTicks) {
  const list = photo.index?.groups.get(mi);
  if (!list?.length) return;
  let gr = null;
  for (const g of list) { if (g.off <= offTicks + 1) gr = g; else break; }
  if (!gr) gr = list[0];
  const key = `${mi}:${gr.off}`;
  if (photo.cur === key) return;
  photo.cur = key;
  const pg = gr.pts[0].pg;
  const e = photo.index.ext.get(`${mi}:${pg}`);
  const pages = $$('#photoPages .photo-page');
  pages.forEach((p) => { $('.photo-cursor', p).hidden = true; $('.photo-dots', p).innerHTML = ''; });
  const page = pages[pg];
  if (!page) return;
  const xs = gr.pts.filter((p) => p.pg === pg).map((p) => p.x);
  const x = xs.reduce((s, v) => s + v, 0) / xs.length;
  const img = $('img', page);
  const ar = img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : 0.7;
  const padY = 0.035 * ar; // 오선 위아래 여유 (사진 폭 기준 비슷한 크기)
  const cur = $('.photo-cursor', page);
  cur.hidden = false;
  cur.style.left = `${(x * 100).toFixed(2)}%`;
  cur.style.top = `${((e.minY - padY) * 100).toFixed(2)}%`;
  cur.style.height = `${((e.maxY - e.minY + padY * 2) * 100).toFixed(2)}%`;
  $('.photo-dots', page).innerHTML = gr.pts.filter((p) => p.pg === pg).map((p) => `<i style="left:${(p.x * 100).toFixed(2)}%;top:${(p.y * 100).toFixed(2)}%"></i>`).join('');
  // 커서가 화면 밖(위 막대·아래 조작 막대에 가려진 곳 포함)이면 따라가기
  const wrap = $('#scoreWrap');
  const wr = wrap.getBoundingClientRect();
  const cr = cur.getBoundingClientRect();
  const topB = Math.max(wr.top, $('.photo-bar')?.getBoundingClientRect().bottom || wr.top) + 8;
  const botB = (!$('#photoCtrl').hidden ? $('#photoCtrl').getBoundingClientRect().top : wr.bottom) - 8;
  const outY = cr.top < topB || cr.bottom > botB;
  const outX = cr.left < wr.left + 8 || cr.right > wr.right - 8;
  if (outY || outX) {
    const opts = { behavior: player.playing ? 'smooth' : 'auto' };
    if (outY) opts.top = wrap.scrollTop + (cr.top - topB) - Math.max(0, (botB - topB - cr.height) * 0.25);
    if (outX) opts.left = wrap.scrollLeft + (cr.left - wr.left) - wr.width * 0.25;
    wrap.scrollTo(opts);
  }
}

// 사진의 음표를 누르면 그 위치부터
function photoClick(e) {
  const page = e.target.closest('.photo-page');
  if (!page || !photo.index) return;
  const r = $('img', page).getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width;
  const y = (e.clientY - r.top) / r.height;
  const pg = Number(page.dataset.p);
  let best = null; let bd = Infinity;
  for (const p of photo.index.all) {
    if (p.pg !== pg) continue;
    const d = ((p.x - x) ** 2) * 4 + (((p.y - y) * r.height) / r.width) ** 2;
    if (d < bd) { bd = d; best = p; }
  }
  if (!best) return;
  const tl = getTimeline();
  const seg = tl.segs.find((s) => s.mi === best.mi);
  if (!seg) return;
  const tick = seg.start + best.off;
  photo.cur = null;
  if (player.playing) player.play(tl, playParts(), tick, { loop: loopRange(tl) });
  else { state.pausedTick = tick; player.onTick(tick); status(`${best.mi + 1}마디부터 — ▶를 누르면 연주해요.`); }
}

// 원본 사진을 기기 안에 따로 보관 (보관함에서 다시 열어도 사진으로 연주할 수 있게)
async function savePhotos() {
  if (!state.orig?.pages?.length || !scoreHasPhotoPos()) return;
  try {
    const blobs = [];
    for (const u of state.orig.pages) blobs.push(await (await fetch(u)).blob());
    const key = state.score.photoKey || `photos-${Date.now()}`;
    state.score.photoKey = key;
    await S.kvSet(key, blobs);
  } catch (e) { console.warn('사진 보관 실패', e); }
}
async function loadPhotos() {
  const key = state.score?.photoKey;
  if (!key || state.orig) return;
  const blobs = await S.kvGet(key);
  if (!Array.isArray(blobs) || !blobs.length || state.score?.photoKey !== key || state.orig) return;
  state.orig = { pages: blobs.map((b) => URL.createObjectURL(b)), zoom: 1 };
  $('#btnOrig').hidden = false;
  updatePhotoBtn();
  // 앱: 사진으로 인식한 악보는 다시 열어도 사진 위 연주 화면으로 (악보로 옮긴 뒤면 악보 화면)
  if (LA.STANDALONE && state.score.view !== 'score' && !photo.on && !document.body.classList.contains('at-start')) setPhotoMode(true);
}

// 원본 사진 주소 정리 — 다른 열린 악보가 아직 쓰는 사진은 그대로 둠
function revokeOrig(orig) {
  if (!orig?.pages) return;
  const used = new Set();
  for (const t of tabs.list) for (const u of t.snap?.orig?.pages || []) used.add(u);
  for (const u of orig.pages) if (u.startsWith('blob:') && !used.has(u)) URL.revokeObjectURL(u);
}
// 찍어서 바로 연주가 실패하면: 전에 보던 악보로 돌아가거나 시작 화면으로 (어느 탭에도 속하지 않은 어정쩡한 상태로 두지 않음)
async function recoverAfterPhotoFail() {
  revokeOrig(state.orig);
  state.orig = null; $('#btnOrig').hidden = true;
  const prev = tabs.list.slice().sort((a, b) => b.at - a.at)[0];
  if (prev) { await switchTab(prev.key); return; }
  state.docId = null; state.dirty = false; state.history = []; state.future = []; state.sel = null; state.range = null;
  state.score = demoScore();
  showStart();
}
// ───── 찍어서 바로 연주: 다시 그린 악보는 보여 주지 않고, 찍은 사진 위에서 바로 연주 ─────
function startPhotoPlay(files) {
  if (photo.on) setPhotoMode(false);
  stopPlay();
  hideStart(true);
  // 지금 악보(와 그 원본 사진)는 '열린 악보'에 그대로 두기
  if (state.docId && curTab()) { stashCurrent(); tabs.cur = null; state.docId = null; state.orig = null; renderTabs(); }
  revokeOrig(state.orig);
  state.orig = { pages: files.map((f) => URL.createObjectURL(f)), zoom: 1 };
  photo.on = true;
  photo.pending = true;
  photo.index = null;
  photo.cur = null;
  document.body.classList.add('photo-mode', 'photo-pending');
  $('#btnPhoto').classList.add('active');
  renderPhotoPages();
  $('#scoreWrap').scrollTop = 0;
  clearTimeout(photo.progT);
  $('#photoProg').classList.remove('complete');
  $('#photoProgPct')._pct = 0;
  $('#photoProg').hidden = false;
  $('#photoCtrl').hidden = true;
  photoProg.pct = 0; photoProg.seg = false; photoProg.read = false;
  photoProgress('준비', 0);
  const [first, ...more] = files;
  recognize(first, { more, photoPlay: true, fields: { local: '1' } });
}
// 진행 표시: 단계(① 그림 분석 ② 보표 찾기 ③ 음표 읽기)와 전체 %
const photoProg = { pct: 0, seg: false, read: false };
function photoProgress(title, secs) {
  let page = 1; let pages = 1;
  const pm = title.match(/\((\d+)\/(\d+)쪽\)/);
  if (pm) { page = Number(pm[1]); pages = Number(pm[2]); }
  let p = 0; let step = 0; let label = '인식 준비 중…';
  const m1 = title.match(/그림 분석 중… (\d+)%/);
  const m3 = title.match(/보표 읽는 중… (\d+)\/(\d+)줄/);
  const m3b = title.match(/보표 읽는 중… \((\d+)줄 동시에\)/);
  if (m1) { photoProg.seg = true; step = 1; p = 0.12 + 0.36 * (Number(m1[1]) / 100); label = '악보 그림을 분석하고 있어요'; }
  else if (m3b) { photoProg.read = true; step = 3; p = 0.8; label = `음표를 읽고 있어요 (${m3b[1]}줄을 한꺼번에)`; }
  else if (m3) { photoProg.read = true; step = 3; p = 0.62 + 0.36 * (Number(m3[1]) / Number(m3[2])); label = `음표를 읽고 있어요 (${m3[1]}/${m3[2]}줄)`; }
  else if (/구조 찾는/.test(title) && photoProg.read) { step = 4; p = 0.99; label = '거의 다 됐어요 — 마무리하는 중'; }
  else if (/구조 찾는/.test(title)) { if (photoProg.seg) { step = 2; p = 0.5; label = '보표(오선 줄)를 찾고 있어요'; } else { p = 0.1; label = '사진을 살펴보고 있어요'; } }
  else if (/종류 확인/.test(title)) { p = 0.08; label = '악보 종류를 확인하고 있어요'; }
  else if (/준비|불러오는/.test(title)) { p = 0.04; label = '인식 준비 중…'; }
  const total = Math.min(0.99, ((page - 1) + p) / pages);
  photoProg.pct = Math.max(photoProg.pct, total);
  $('#photoProgTitle').textContent = pages > 1 ? `${label} · ${page}/${pages}쪽` : label;
  tweenPct($('#photoProgPct'), photoProg.pct * 100);
  $('#photoProgBar').style.width = `${(photoProg.pct * 100).toFixed(1)}%`;
  $$('#photoProg .pp-steps li').forEach((li) => { const n = Number(li.dataset.s); li.classList.toggle('on', n === step); li.classList.toggle('done', n < step); });
  $('#photoProgTime').textContent = secs ? `${secs}초 지났어요 · 다 읽으면 바로 연주할 수 있어요` : '다 읽으면 바로 연주할 수 있어요';
  // 진단: 지금 무엇을 하고 있는지 (멈췄을 때 캡처하면 원인을 알 수 있게)
  const lg = LA.recentOmrLog ? LA.recentOmrLog(3) : [];
  $('#photoProgLog').textContent = lg.join('\n');
}
async function finishPhotoPlay(ok, timing = '', secs = 0) {
  const info = $('#photoInfo');
  info.hidden = !(ok && timing);
  if (ok && timing) {
    info.textContent = `⏱ 인식 ${secs}초 — ${timing}`;
    clearTimeout(photo.infoTimer);
    photo.infoTimer = setTimeout(() => { info.hidden = true; sizePhotoPages(); }, 10000); // 10초 뒤 저절로 닫힘 (쪽이 화면에 꽉 차게)
  }
  photo.pending = false;
  document.body.classList.remove('photo-pending');
  if (ok && scoreHasPhotoPos() && !$('#photoProg').hidden && !reduceMotion()) {
    // 다 읽었어요: 막대가 끝까지 차고 체크 표시가 그려진 뒤 사라짐
    const pg = $('#photoProg');
    photoProg.pct = 1;
    $('#photoProgTitle').textContent = '다 읽었어요!';
    tweenPct($('#photoProgPct'), 100);
    $('#photoProgBar').style.width = '100%';
    $$('#photoProg .pp-steps li').forEach((li) => { li.classList.remove('on'); li.classList.add('done'); });
    pg.classList.add('complete');
    haptic('success');
    clearTimeout(photo.progT);
    photo.progT = setTimeout(() => { pg.hidden = true; }, 900);
  } else $('#photoProg').hidden = true;
  if (ok && scoreHasPhotoPos()) {
    photo.index = buildPhotoIndex();
    $('#photoCtrl').hidden = false;
    updatePhotoTempo();
    player.onTick(0); state.pausedTick = null;
    sizePhotoPages();
    updatePhotoBtn();
    savePhotos();
    state.score.view = 'photo'; markDirty();
    toast('준비 완료! ▶를 누르면 사진 위에서 연주해요. 음표를 누르면 거기부터 연주해요.', 'ok');
    status('찍어서 바로 연주 — ▶ 연주 · 음표를 누르면 거기부터');
    return;
  }
  // 실패하거나 사진 위치 정보가 없으면 보통 화면으로
  photo.on = false;
  document.body.classList.remove('photo-mode');
  $('#btnPhoto').classList.remove('active');
  $('#photoPages').innerHTML = '';
  if (ok) { toast('이 악보는 사진 위에서 연주할 수 없어서, 악보 화면으로 보여 드려요.', 'error'); setTimeout(() => render(), 30); }
  else if (tabs.cur == null) await recoverAfterPhotoFail();
}

// 사진 연주 화면의 빠르기 (♩ 숫자로)
function baseBpm() {
  const m0 = state.score?.parts[0]?.measures[0];
  return m0?.tempo || state.score?.tempo || 100;
}
function updatePhotoTempo() {
  $('#pcBpm').textContent = `♩=${Math.round(baseBpm() * state.tempoScale)}`;
}
function photoTempo(dir) {
  const base = baseBpm();
  const cur = Math.round(base * state.tempoScale);
  const next = Math.max(30, Math.min(240, Math.round((cur + dir * 8) / 2) * 2));
  setTempoScale(next / base);
  syncTempoUI();
  updatePhotoTempo();
}

// ───── 글씨 크기 (보통·크게·아주 크게) ─────
const FONT_LEVELS = { normal: [1, '보통'], large: [1.15, '크게'], xlarge: [1.3, '아주 크게'] };
function applyFont(level) {
  const f = FONT_LEVELS[level] || FONT_LEVELS.normal;
  document.documentElement.style.setProperty('--ui-zoom', String(f[0]));
  document.documentElement.dataset.font = level;
  $('#fontLabel').textContent = f[1];
}
function cycleFont() {
  const order = ['normal', 'large', 'xlarge'];
  const cur = document.documentElement.dataset.font || 'normal';
  const next = order[(order.indexOf(cur) + 1) % order.length];
  try { localStorage.setItem('sm.font', next); } catch (e) { /* */ }
  applyFont(next);
  toast(`글씨 크기: ${FONT_LEVELS[next][1]}`);
}


// ───── 화면 맞춤(A4 한 쪽이 화면에 꽉 차게) + 두 손가락 확대·축소 ─────
const PAGE_HEIGHT = { A4_P: 1123, A4_L: 794, Letter_P: 1056, Letter_L: 816 }; // 화면 100%일 때 쪽 높이(px)
const clampZoom = (z) => Math.max(0.2, Math.min(3, z));
// 휴대폰을 가로로 눕힌 화면 (높이가 아주 낮음)
const shortLand = () => window.innerHeight < 520 && window.innerWidth > window.innerHeight;
// 기기 종류 표시 (화면 배치 참고용): phone · tablet · desktop / port · land
function markDevice() {
  const w = window.innerWidth; const hh = window.innerHeight; const s = Math.min(w, hh);
  const touch = matchMedia('(pointer: coarse)').matches;
  const dev = s < 600 ? 'phone' : (touch || s < 900) && Math.max(w, hh) <= 1400 ? 'tablet' : 'desktop';
  document.body.dataset.dev = dev;
  document.body.dataset.ori = w > hh ? 'land' : 'port';
}
window.addEventListener('resize', markDevice);
window.addEventListener('orientationchange', () => setTimeout(markDevice, 200));
function fitZoom() {
  const wrap = $('#scoreWrap');
  const cs = getComputedStyle(wrap);
  const fmt = state.pageFormat || 'A4_P';
  const availW = wrap.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 4;
  const sb = $('#suspBar');
  const availH = wrap.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - 24 - (sb && !sb.hidden ? sb.offsetHeight + 10 : 0);
  if (availW < 120 || availH < 120) return 0; // 아직 화면이 안 그려짐
  const pw = PAGE_WIDTH[fmt] || 794;
  if (fmt === 'Endless') return clampZoom(availW / pw);
  if (shortLand()) return clampZoom(Math.min(availW / pw, 1)); // 휴대폰 가로: 폭에 맞춰 세로로 넘겨 보기
  // 터치 기기(태블릿 가로 등)에서는 한 쪽 맞춤이 너무 작아지면 읽을 수 있는 크기까지만 줄임
  const floor = matchMedia('(pointer: coarse)').matches ? 0.5 : 0;
  return clampZoom(Math.min(availW / pw, Math.max(availH / (PAGE_HEIGHT[fmt] || 1123), floor)));
}
function setFitMode(on) {
  state.zoomFit = on;
  try { localStorage.setItem('sm.zoomFit', on ? '1' : '0'); } catch (e) { /* */ }
  $('#scoreWrap').classList.toggle('fit-snap', on);
}

// 사진 연주 화면: 쪽마다 화면에 꽉 차는 크기 × 확대 배율
function photoAvail() {
  const wrap = $('#scoreWrap');
  const top = $('.photo-bar')?.getBoundingClientRect().bottom || 60;
  const bottom = $('#photoCtrl')?.hidden ? window.innerHeight : ($('#photoCtrl')?.getBoundingClientRect().top || window.innerHeight);
  return { w: wrap.clientWidth - 16, h: bottom - top - 16 };
}
function sizePhotoPages() {
  if (!photo.on) return;
  const { w, h } = photoAvail();
  const z = photo.zoom || 1;
  const coarse = matchMedia('(pointer: coarse)').matches;
  for (const pg of $$('#photoPages .photo-page')) {
    const img = $('img', pg);
    const ar = img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : 210 / 297;
    // 휴대폰 가로는 폭에 맞춤, 터치 기기(태블릿 가로)는 너무 작아지지 않게, 나머지는 한 쪽이 화면에 꽉 차게
    const fit = shortLand() ? Math.min(w, 1100) : Math.max(120, Math.min(w, Math.max(h * ar, coarse ? Math.min(w, 640) : 0)));
    pg.style.width = `${Math.round(fit * z)}px`;
  }
  $('#scoreWrap').classList.toggle('fit-snap', z <= 1.001);
}
function resetPhotoZoom() {
  const wrap = $('#scoreWrap');
  const midY = window.innerHeight / 2;
  const pages = $$('#photoPages .photo-page');
  const cur = pages.find((pg) => { const r = pg.getBoundingClientRect(); return r.top <= midY && r.bottom >= midY; }) || pages[0];
  photo.zoom = 1;
  sizePhotoPages();
  // 보고 있던 쪽이 위 막대 바로 아래에 오게
  if (cur) {
    const top = $('.photo-bar')?.getBoundingClientRect().bottom || 0;
    wrap.scrollLeft = 0;
    wrap.scrollTop += cur.getBoundingClientRect().top - top - 8;
  }
}

// 두 손가락: 벌리면 확대, 오므리면 축소 · 두 번 톡: 한 쪽 맞춤
function setupPinch() {
  const wrap = $('#scoreWrap');
  let pinch = null;
  let lastTap = { t: 0, x: 0, y: 0 };
  const dist = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  const mid = (a, b) => ({ x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 });
  const target = () => (photo.on ? $('#photoPages') : $('#score'));
  wrap.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) {
      const [a, b] = e.touches;
      const m = mid(a, b);
      const el = target();
      const r = el.getBoundingClientRect();
      pinch = { d0: dist(a, b), m0: m, z0: photo.on ? (photo.zoom || 1) : state.zoom, fx: (m.x - r.left) / r.width, fy: (m.y - r.top) / r.height, k: 1 };
      if (!photo.on) { el.style.transformOrigin = `${m.x - r.left}px ${m.y - r.top}px`; el.style.willChange = 'transform'; }
      e.preventDefault();
    } else if (e.touches.length === 1) {
      const t = e.touches[0];
      const now = Date.now();
      if (now - lastTap.t < 320 && Math.hypot(t.clientX - lastTap.x, t.clientY - lastTap.y) < 30) {
        // 두 번 톡 → 한 쪽 맞춤
        lastTap.t = 0;
        if (photo.on) resetPhotoZoom();
        else { setFitMode(true); render(); }
        toast('한 쪽 맞춤');
        haptic('light');
      } else lastTap = { t: now, x: t.clientX, y: t.clientY };
    }
  }, { passive: false });
  wrap.addEventListener('touchmove', (e) => {
    if (!pinch || e.touches.length !== 2) return;
    e.preventDefault();
    const [a, b] = e.touches;
    const m = mid(a, b);
    if (photo.on) {
      photo.zoom = Math.max(1, Math.min(6, pinch.z0 * (dist(a, b) / pinch.d0)));
      sizePhotoPages();
      const r = target().getBoundingClientRect();
      wrap.scrollLeft += r.left + pinch.fx * r.width - m.x;
      wrap.scrollTop += r.top + pinch.fy * r.height - m.y;
    } else {
      pinch.k = clampZoom(pinch.z0 * (dist(a, b) / pinch.d0)) / pinch.z0;
      target().style.transform = `translate(${m.x - pinch.m0.x}px, ${m.y - pinch.m0.y}px) scale(${pinch.k})`;
      pinch.m = m;
    }
  }, { passive: false });
  const end = async (e) => {
    if (!pinch || e.touches.length >= 2) return;
    const p = pinch;
    pinch = null;
    if (photo.on) return;
    const el = target();
    el.style.transform = ''; el.style.willChange = '';
    if (Math.abs(p.k - 1) < 0.03) return;
    setFitMode(false);
    state.zoom = clampZoom(p.z0 * p.k);
    $('#zoomVal').textContent = `${Math.round(state.zoom * 100)}%`;
    await render();
    // 손가락 사이에 있던 곳이 그대로 그 자리에 오게
    const m = p.m || p.m0;
    const r = el.getBoundingClientRect();
    wrap.scrollLeft += r.left + p.fx * r.width - m.x;
    wrap.scrollTop += r.top + p.fy * r.height - m.y;
  };
  wrap.addEventListener('touchend', end);
  wrap.addEventListener('touchcancel', end);
  // 화면 크기·방향이 바뀌면 다시 맞춤
  let rt = null;
  window.addEventListener('resize', () => {
    clearTimeout(rt);
    rt = setTimeout(() => { if (photo.on) sizePhotoPages(); else if (state.zoomFit && state.score) render(); }, 250);
  });
}

function updatePhotoBtn() {
  $('#btnPhoto').hidden = !(state.orig?.pages?.length && scoreHasPhotoPos());
}

function bind() {
  $('#btnNew').onclick = () => showModal('#newDlg');
  $('#newForm').onsubmit = (e) => { e.preventDefault(); createNew(); };
  $('#btnOpen').onclick = () => $('#fileInput').click();
  $('#btnScan').onclick = () => $('#scanInput').click();
  // 타브 인식
  const fillTunings = () => {
    const inst = $('#tInst').value;
    $('#tTuning').innerHTML = T.TUNINGS[inst].map((t) => `<option value="${t.key}">${t.name}</option>`).join('');
  };
  $('#tInst').onchange = fillTunings;
  fillTunings();
  $('#tabForm').view.value = state.tabDefaultShow ? 'both' : 'staff';
  $('#btnTab').onclick = () => { state.pendingTabFile = null; state.pendingTabMore = null; $('#tabFileName').textContent = ''; showModal('#tabDlg'); };
  $('#tabForm').onsubmit = (e) => {
    e.preventDefault();
    if (state.pendingTabFile) { const f = state.pendingTabFile; const mo = state.pendingTabMore || []; state.pendingTabFile = null; state.pendingTabMore = null; startTab(f, mo); return; }
    $('#tabInput').click();
  };
  $('#tabInput').onchange = (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) startTab(file);
  };
  const startTab = (file, more = []) => {
    const f = $('#tabForm');
    const inst = f.instrument.value;
    const tun = T.TUNINGS[inst].find((t) => t.key === f.tuning.value) || T.TUNINGS[inst][0];
    const capo = Math.max(0, Math.min(12, Number(f.capo.value) || 0));
    const show = f.view.value === 'both';
    state.tabDefaultShow = show;
    try { localStorage.setItem('sm.tabView', f.view.value); } catch (err) { /* 저장 불가 */ }
    closeModal();
    recognize(file, {
      url: 'api/tab', kind: '타브',
      fields: { instrument: inst, tuning: tun.notes.join(','), capo, time_sig: f.time_sig.value, rhythm: f.rhythm.value },
      loadOpts: { tab: { instrument: inst, tuningKey: tun.key, tuning: [...tun.notes], capo, show } },
      more,
    });
  };
  $('#fileInput').onchange = (e) => { const fs = [...e.target.files]; e.target.value = ''; openFiles(fs); };
  $('#scanInput').onchange = (e) => { const f = e.target.files[0]; if (f) recognize(f); e.target.value = ''; };
  $('#btnSave').onclick = saveXml;
  $('#btnExport').onclick = openExport;
  $('#btnPrint').onclick = () => { openExport(); };
  $('#btnLib').onclick = openLibrary;
  $('#btnTuner').onclick = openTuner;
  $('#exXml').onclick = () => { closeModal(); saveXml(); };
  $('#exMidi').onclick = () => { closeModal(); saveMidi(); };
  $('#exWav').onclick = exportWav;
  $('#exGp').onclick = exportGp;
  $('#exPrint').onclick = printParts;
  $('#libSearch').oninput = renderLibrary;
  $('#libSaveNow').onclick = async () => { await saveToLibrary(false); renderLibrary(); };
  $('#btnHelp').onclick = () => showModal('#help');
  $('#modalBg').onclick = (e) => { if (e.target === $('#modalBg')) closeModal(); };
  $$('[data-close]').forEach((b) => { b.onclick = closeModal; });
  $('#btnPlay').onclick = togglePlay;
  $('#btnStop').onclick = stopPlay;
  $('#btnMetro').onclick = () => { player.metronome = !player.metronome; $('#btnMetro').classList.toggle('active', player.metronome); };
  $('#tempo').oninput = (e) => setTempoScale(Number(e.target.value) / 100);
  $('#progress').oninput = (e) => seek(Number(e.target.value) / 1000);
  $('#btnUndo').onclick = undo;
  $('#btnRedo').onclick = redo;
  $('#btnInput').onclick = toggleInput;
  $$('[data-dur]').forEach((b) => { b.onclick = () => setDuration(b.dataset.dur, 0); });
  $('#btnDot').onclick = toggleDot;
  $('#btnRest').onclick = enterRest;
  $('#btnTie').onclick = toggleTie;
  $('#btnDel').onclick = deleteSel;
  $('#btnUp').onclick = () => shiftPitch(1);
  $('#btnDown').onclick = () => shiftPitch(-1);
  $('#btnOctUp').onclick = () => shiftPitch(12);
  $('#btnOctDown').onclick = () => shiftPitch(-12);
  $('#btnSharp').onclick = () => setAccidental(1);
  $('#btnFlat').onclick = () => setAccidental(-1);
  $('#btnNatural').onclick = () => setAccidental(0);
  $$('[data-letter]').forEach((b) => { b.onclick = () => { if (requireSel()) enterPitch(pitchFromLetter(b.dataset.letter, state.sel)); }; });
  $$('[data-mop]').forEach((b) => { b.onclick = () => measureOp(b.dataset.mop); });
  $('#btnKey').onclick = () => setMeasureAttr('key');
  $('#btnTime').onclick = () => setMeasureAttr('time');
  $('#btnTempo').onclick = () => setMeasureAttr('tempo');
  $('#btnTUp').onclick = () => doTranspose(1);
  $('#btnTDown').onclick = () => doTranspose(-1);
  $('#btnTOctUp').onclick = () => doTranspose(12, 0);
  $('#btnTOctDown').onclick = () => doTranspose(-12, 0);
  $('#btnTKey').onclick = transposeToKey;
  $('#zoomIn').onclick = () => zoom(1.15);
  $('#zoomOut').onclick = () => zoom(1 / 1.15);
  $('#pageFmt').value = state.pageFormat;
  $('#pageFmt').onchange = (e) => setPageFormat(e.target.value);
  $('#title').onchange = (e) => { commit('제목'); state.score.title = e.target.value; render(); };
  $('#composer').onchange = (e) => { commit('작곡가'); state.score.composer = e.target.value; render(); };
  for (const k of ['subtitle', 'lyricist', 'arranger']) $(`#${k}`).onchange = (e) => { commit({ subtitle: '부제', lyricist: '작사', arranger: '편곡' }[k]); state.score[k] = e.target.value.trim(); render(); };
  // 악보 꾸미기
  $('#lyPerLine').onchange = (e) => setLayout('measuresPerLine', Number(e.target.value), '한 줄 마디 수');
  $('#lyScale').oninput = (e) => { $('#lyScaleVal').textContent = `${Math.round(Number(e.target.value) * 100)}%`; };
  $('#lyScale').onchange = (e) => setLayout('staffScale', Number(e.target.value), '오선 크기');
  $('#lyPageNo').onchange = (e) => setLayout('pageNumbers', e.target.checked, '쪽 번호');
  $('#lyHeader').onchange = (e) => setLayout('header', e.target.value.trim(), '머리말');
  $('#lyFooter').onchange = (e) => setLayout('footer', e.target.value.trim(), '꼬리말');
  $('#btnBreakSys').onclick = () => toggleBreak('system');
  $('#btnBreakPage').onclick = () => toggleBreak('page');
  $('#btnBreakClear').onclick = clearBreaks;
  $('#exPdf').onclick = exportPdf;
  $('#btnFixAll').onclick = () => fixSuspects(false);
  $('#btnFixSel').onclick = () => fixSuspects(true);
  $('#suspFix').onclick = () => fixSuspects(false);
  $('#suspBarFix').onclick = () => fixSuspects(false);
  $('#suspBarNext').onclick = nextSuspect;
  $('#suspBarOff').onclick = () => { state.suspectOn = false; drawSuspects(); updateSuspectInfo(); toast('빨간 표시를 껐어요. 다시 보려면 도구 → 원본 대조 → 표시를 켜세요.'); };
  $('#exPng').onclick = exportImages;
  $('#saveGallery').onclick = () => saveTo('gallery');
  $('#saveFiles').onclick = () => saveTo('downloads');
  $('#savePc').onclick = () => saveTo('pc');
  $('#saveShare').onclick = () => saveTo('share');
  $('#btnHist').onclick = openHistory;
  $('#histRedo').onclick = () => { closeModal(); redo(); };
  $('#mvtSelect').onchange = (e) => { const f = state.omrResults?.[Number(e.target.value)]; if (f) loadXmlText(f.xml, f.name, { replace: true }); };
  $('#score').addEventListener('click', onScoreClick);
  document.addEventListener('keydown', onKey);
  // 2차 편집 기능
  $('#btnFb').onclick = () => toggleFretboard();
  $('#btnTabInput').onclick = () => toggleTabInput();
  $$('[data-tech]').forEach((b) => { b.onclick = () => toggleTech(b.dataset.tech); });
  $('#viewPrev').onclick = () => viewPage(-1);
  // 디자인: 상태 칩 · 입력 미리보기 · 밝기 · 안내 · 글꼴
  $('#sbKey').onclick = () => { setSideTab('score', { open: true }); setTimeout(() => flash($('#tKey').closest('.card')), 80); };
  $('#sbTime').onclick = () => { if (!state.sel) toast('박자를 바꿀 마디의 음표를 먼저 고르면 그 마디부터 바뀌어요.'); setSideTab('edit', { open: true }); setTimeout(() => { flash($('#mTime').closest('.row')); $('#mTime').focus(); }, 80); };
  $('#sbTempo').onclick = () => { setSideTab('edit', { open: true }); setTimeout(() => { flash($('#mTempo').closest('.row')); $('#mTempo').focus(); }, 80); };
  $('#score').addEventListener('pointermove', updateGhost);
  $('#score').addEventListener('pointerleave', () => { const g = $('#ghostNote'); if (g) g.hidden = true; });
  $('#btnTheme').onclick = cycleTheme;
  $('#btnTour').onclick = () => showTour(0);
  $('#tourNext').onclick = () => (tourI >= 3 ? endTour() : showTour(tourI + 1));
  $('#tourPrev').onclick = () => showTour(Math.max(0, tourI - 1));
  $('#tourSkip').onclick = endTour;
  $('#lyFont').onchange = (e) => setLayout('font', e.target.value, '악보 글꼴');
  $('#btnChordAuto').onclick = () => autoChords();
  // 자동 채보
  $('#btnAmt').onclick = openAmt;
  $('#amtYtGo').onclick = amtFromYoutube;
  $('#amtYt').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); amtFromYoutube(); } };
  $('#amtYt').onpaste = () => setTimeout(() => { if (/youtu/i.test($('#amtYt').value)) amtFromYoutube(); }, 50);
  $('#amtYtTool').onclick = amtYtTool;
  $('#ytCapStop').onclick = () => ytCapFinish();
  $('#ytCapCancel').onclick = () => ytCapAbort('유튜브 받아 적기를 그만뒀어요.');
  $('#amtFile').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) amtSetSource(f, f.name); };
  $('#amtRec').onclick = amtToggleRecord;
  $('#amtTakes').onfocus = () => { $('#amtTakes').innerHTML = '<option value="">최근 내 연주 녹음 쓰기…</option>' + rec.takes.map((t, i) => `<option value="${i}">${i + 1}. ${t.at.toTimeString().slice(0, 5)} 녹음</option>`).join(''); };
  $('#amtTakes').onchange = (e) => { const t = rec.takes[Number(e.target.value)]; if (t) amtSetSource(t.blob, `내 연주 ${t.at.toTimeString().slice(0, 5)}`); };
  $('#amtGo').onclick = async () => { await amtAnalyze(); $('#amtMake').disabled = !amt.notes?.length; };
  $('#amtSens').onchange = async () => { if (amt.raw) { await amtExtract(false); $('#amtMake').disabled = !amt.notes?.length; } };
  $('#amtShort').onchange = $('#amtSens').onchange;
  $$('#amtForm [name=kind]').forEach((r) => { r.onchange = $('#amtSens').onchange; });
  $('#amtBpm').onchange = amtSummary;
  $('#amtTs').onchange = amtSummary;
  $('#amtHalf').onclick = () => { $('#amtBpm').value = Math.round(Number($('#amtBpm').value) / 2); amtSummary(); };
  $('#amtDouble').onclick = () => { $('#amtBpm').value = Math.round(Number($('#amtBpm').value) * 2); amtSummary(); };
  $('#amtPrev').onclick = () => { amt.shift = (amt.shift || 0) - 1; amtSummary(); };
  $('#amtNext').onclick = () => { amt.shift = (amt.shift || 0) + 1; amtSummary(); };
  $('#amtMake').onclick = amtMakeScore;
  // 입력 장치 · 반주 · 녹음 · 정보
  $('#btnMidiIn').onclick = toggleMidiInput;
  $('#btnMicIn').onclick = toggleMicInput;
  $('#accompSel').value = state.accomp;
  $('#accompSel').onchange = (e) => setAccomp(e.target.value);
  $('#btnRec').hidden = false;
  $('#btnRec').onclick = openRecorder;
  $('#recGo').onclick = () => startRecording();
  $('#recStop').onclick = () => stopRecording();
  $('#recBadge').onclick = () => stopRecording();
  $('#btnAbout').hidden = false;
  $('#btnAbout').onclick = openAbout;
  setupLicenses();
  $('#updFile').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) uploadUpdate(f); };
  // 시작 화면 · 패널 탭
  $('#btnHome').onclick = () => showStart();
  $('#startBack').onclick = () => hideStart();
  $$('[data-start]').forEach((b) => { b.onclick = () => startAction(b.dataset.start); });
  $$('.side-tabs [data-side]').forEach((b) => { b.onclick = () => setSideTab(b.dataset.side); });
  setupSideOverlay();
  setupTabs();
  // 인쇄할 때는 선택 색·표시를 지움
  window.addEventListener('beforeprint', () => { $$('.sel-note').forEach((el) => el.classList.remove('sel-note', 'sel-main')); $$('.selm-band').forEach((el) => el.remove()); });
  window.addEventListener('afterprint', () => highlightSelection());
  // 음원 맞춰 듣기 · 연주 화면 · 다른 기기
  $('#btnSync').onclick = () => { updateSyncUI(); showModal('#syncDlg'); };
  $('#syncFile').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) syncUseFile(f); };
  $('#syncYt').onclick = () => syncUseYouTube($('#syncUrl').value);
  $('#syncPrev').onclick = syncPreview;
  $('#syncTap').onclick = syncTapNow;
  // 내 연주 녹음을 듣는 중에 맞춘 값은 '녹음 지연 보정'으로 기억 (다음 녹음부터 자동)
  const nudgeOffset = (next) => {
    const prev = sync.offset;
    sync.offset = sync.take ? next : Math.max(0, next);
    if (sync.take) { const v = setRecLatency(recLatency() + (sync.offset - prev)); sync.takeLat = v; status(`녹음 지연 보정 ${Math.round(v * 1000)}ms로 기억했어요.`); }
    updateSyncUI();
  };
  $('#syncOffset').onchange = (e) => nudgeOffset(Number(e.target.value) || 0);
  $$('[data-off]').forEach((b) => { b.onclick = () => nudgeOffset(sync.offset + Number(b.dataset.off)); });
  $('#recLat').onchange = (e) => { setRecLatency((Number(e.target.value) || 0) / 1000); };
  $('#recLatAuto').onclick = () => measureRecLatency();
  $('#syncBpm').onchange = (e) => { sync.recBpm = Number(e.target.value) || 0; };
  $('#syncMute').onchange = (e) => { sync.mute = e.target.checked; restartIfPlaying(); };
  $('#syncOff').onclick = () => { syncDisconnect(); toast('음원 연결을 끊었어요.'); };
  $('#btnPerform').onclick = () => togglePerform();
  $('#btnDev').onclick = openInbox;
  $('#btnQr').onclick = openInbox;
  window.addEventListener('pagehide', () => { if (inbox.timer) navigator.sendBeacon?.('api/inbox/close'); });
  // 촬영 · 원본 대조
  $('#btnCam').onclick = () => openCamera('staff');
  $('#btnPlayCam').onclick = () => openCamera('play');
  $$('#camForm input[name="kind"]').forEach((r) => { r.onchange = () => setCamKind(r.value); });
  $('#whatPlay').onclick = () => runWhat('play');
  $('#whatStaff').onclick = () => runWhat('staff');
  $('#whatTab').onclick = () => runWhat('tab');
  $('#photoFab').onclick = () => togglePlay();
  $('#pcStart').onclick = () => { stopPlay(); photo.cur = null; player.onTick(0); state.pausedTick = null; };
  $('#pcSlow').onclick = () => photoTempo(-1);
  $('#pcFast').onclick = () => photoTempo(1);
  $('#photoHome').onclick = () => { stopPlay(); setPhotoMode(false); showStart(); };
  $('#btnFont').onclick = cycleFont;
  new MutationObserver(() => { $('#photoFab').innerHTML = $('#btnPlay').innerHTML; }).observe($('#btnPlay'), { childList: true, subtree: true });
  $('#photoFab').innerHTML = $('#btnPlay').innerHTML;
  $('#camShot').onchange = (e) => { addCamFiles([...e.target.files]); e.target.value = ''; };
  $('#camPick').onchange = (e) => { addCamFiles([...e.target.files]); e.target.value = ''; };
  $('#camGo').onclick = camRecognize;
  $('#btnOrig').onclick = () => toggleOriginal();
  $('#btnPhoto').onclick = () => { if (!photo.on && state.score) { state.score.view = 'photo'; markDirty(); } setPhotoMode(!photo.on); };
  // 앱: 인식 메뉴·시작 화면의 인식 버튼을 누르는 순간 인식 엔진을 미리 준비 (사진 고르는 동안 준비가 끝나게)
  if (LA.STANDALONE) {
    document.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.filebar .menu-btn.primary, #btnScan, #btnCam, #btnPlayCam, [data-start="scan"], [data-start="cam"], [data-start="play"], [data-start="open"]')) LA.warmOmr();
    }, true);
  }
  $('#photoExit').onclick = () => { if (state.score) { state.score.view = 'score'; markDirty(); } setPhotoMode(false); toast('편집할 수 있는 악보로 옮겼어요. 틀린 음은 눌러서 고치고, 위쪽 [사진으로 연주]로 다시 사진 화면으로 갈 수 있어요.'); };
  $('#photoPages').addEventListener('click', photoClick);
  $('#origClose').onclick = () => toggleOriginal(false);
  $('#suspNext').onclick = nextSuspect;
  $('#suspToggle').onchange = (e) => { state.suspectOn = e.target.checked; drawSuspects(); };
  const oz = (f) => { if (!state.orig) return; state.orig.zoom = Math.max(0.5, Math.min(3, state.orig.zoom * f)); renderOriginal(); };
  $('#origZoomIn').onclick = () => oz(1.2);
  $('#origZoomOut').onclick = () => oz(1 / 1.2);
  $('#viewNext').onclick = () => viewPage(1);
  $('#viewAll').onclick = async () => {
    const goingAll = !!state.vr;
    if (goingAll) await showBusy('악보 전체를 그리는 중…', '마디가 많으면 시간이 걸려요');
    state.viewAll = goingAll;
    if (!goingAll && state.sel) state.viewFrom = state.sel.m;
    await render({ keepScroll: false });
    hideBusy();
  };
  // 코드 · 가사 · 기호 · 도약 · 이조
  $('#btnChord').onclick = () => applyChord();
  $('#chordIn').addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter') { e.preventDefault(); applyChord(); }
    if (e.key === 'Escape') { e.target.blur(); }
  });
  $('#btnChordDel').onclick = () => applyChord('', { advance: false });
  $('#btnChordStrip').onclick = () => {
    state.chordStrip = !state.chordStrip;
    try { localStorage.setItem('sm.chordStrip', state.chordStrip ? '1' : '0'); } catch (e) { /* 무시 */ }
    renderChordStrip(); updateChordPanel();
  };
  $('#btnLyric').onclick = () => openLyric();
  $('#btnLyricBulk').onclick = () => { showModal('#lyricDlg'); setTimeout(() => $('#lyricText').focus(), 50); };
  $('#lyricApply').onclick = () => applyBulkLyrics();
  $('#lyricClear').onclick = () => clearVerse();
  const lb = $('#lyricBox');
  lb.addEventListener('keydown', lyricKey);
  lb.addEventListener('input', (e) => { if (!e.isComposing) checkLyricBox(); });
  lb.addEventListener('compositionend', () => setTimeout(checkLyricBox, 0));
  lb.addEventListener('blur', () => setTimeout(() => { if (lyr.on && document.activeElement !== lb) finishLyric(true); }, 120));
  $$('[data-dyn]').forEach((b) => { b.onclick = () => applyDynamic(b.dataset.dyn); });
  $$('[data-wedge]').forEach((b) => { b.onclick = () => applyWedge(b.dataset.wedge); });
  $$('[data-art]').forEach((b) => { b.onclick = () => toggleArt(b.dataset.art); });
  fillNavSelect();
  $('#btnNav').onclick = () => toggleNav($('#navMark').value);
  $('#concertToggle').onchange = (e) => toggleConcert(e.target.checked);
  $('#btnTriplet').onclick = toggleTriplet;
  $('#btnGrace').onclick = toggleGrace;
  $('#btnVoice2').onclick = toggleVoice2;
  $('#btnCopy').onclick = () => copyRange(false);
  $('#btnPaste').onclick = pasteClip;
  // 연습 기능
  $('#btnLoopA').onclick = () => setLoopPoint('a');
  $('#btnLoopB').onclick = () => setLoopPoint('b');
  $('#btnLoopClear').onclick = clearLoop;
  $('#loopOn').onchange = (e) => {
    if (e.target.checked && practice.a == null) { e.target.checked = false; return toast('먼저 A 지점을 정해 주세요. (음표 클릭 → A 지점)'); }
    practice.loopOn = e.target.checked; updatePractice(); restartIfPlaying();
  };
  $('#btnLoopQuick').onclick = () => {
    if (state.range) {
      const ms = rangeEvents().map((x) => x.sel.m);
      practice.a = Math.min(...ms); practice.b = Math.max(...ms); practice.loopOn = true;
      updatePractice(); restartIfPlaying(); toast(`구간 반복: ${loopLabel()}`); return;
    }
    if (practice.loopOn && practice.a != null) { practice.loopOn = false; updatePractice(); restartIfPlaying(); return; }
    if (practice.a != null) { practice.loopOn = true; updatePractice(); restartIfPlaying(); return; }
    if (state.sel) { setLoopPoint('a'); return; }
    toast('반복할 마디의 음표를 클릭한 뒤 다시 눌러 주세요. 오른쪽 [연습]에서 A·B 지점을 정할 수 있어요.');
  };
  $('#countInOn').onchange = (e) => { practice.countIn = e.target.checked; updatePractice(); };
  $('#btnCountQuick').onclick = () => { practice.countIn = !practice.countIn; updatePractice(); toast(practice.countIn ? '카운트인 켜짐' : '카운트인 꺼짐'); };
  const trSync = () => {
    const t = practice.trainer;
    t.start = Math.max(20, Math.min(200, Number($('#trStart').value) || 60));
    t.target = Math.max(20, Math.min(200, Number($('#trTarget').value) || 100));
    t.step = Math.max(1, Math.min(50, Number($('#trStep').value) || 5)) * (t.target >= t.start ? 1 : -1);
    t.every = Math.max(1, Math.min(20, Number($('#trEvery').value) || 1));
    t.step = Math.abs(t.step) * (t.target >= t.start ? 1 : -1);
    updatePractice();
  };
  for (const id of ['#trStart', '#trTarget', '#trStep', '#trEvery']) $(id).onchange = trSync;
  $('#trOn').onchange = (e) => { practice.trainer.on = e.target.checked; trSync(); if (player.playing) { stopPlay(); togglePlay(); } };
  $('#btnTrainerQuick').onclick = () => {
    practice.trainer.on = !practice.trainer.on; updatePractice();
    toast(practice.trainer.on ? `속도 트레이너 켜짐: ${practice.trainer.start}% → ${practice.trainer.target}% (${practice.trainer.step}%씩). ${practice.a != null ? '' : '구간이 없으면 곡 전체를 반복해요.'}` : '속도 트레이너 꺼짐');
    if (player.playing) { stopPlay(); togglePlay(); }
  };
  window.addEventListener('resize', () => setTimeout(drawLoopOverlay, 300));
  $('#btnKb').onclick = () => { document.body.classList.toggle('no-kb'); $('#btnKb').classList.toggle('active', !document.body.classList.contains('no-kb')); };
  $$('.panel-toggle').forEach((b) => { b.onclick = () => document.body.classList.toggle('side-open'); });
  // 드래그 앤 드롭
  const wrap = $('#scoreWrap');
  wrap.addEventListener('dragover', (e) => { e.preventDefault(); wrap.classList.add('drop'); });
  wrap.addEventListener('dragleave', () => wrap.classList.remove('drop'));
  wrap.addEventListener('drop', (e) => {
    e.preventDefault(); wrap.classList.remove('drop');
    const f = e.dataTransfer.files[0];
    if (f) openFile(f);
  });
}

function registerSW() {
  if (LA.IS_NATIVE) return; // 앱은 파일이 기기 안에 있어서 필요 없음
  if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
}

async function main() {
  registerSW();
  osmd = new OpenSheetMusicDisplay($('#score'), {
    autoResize: true,
    backend: 'svg',
    drawTitle: true,
    drawComposer: true,
    drawPartNames: true,
    autoBeam: true,
    followCursor: true,
    pageFormat: state.pageFormat || 'A4_P',
    cursorsOptions: [{ type: 0, color: '#2563eb', alpha: 0.35, follow: true }],
    newSystemFromXML: true,
    newPageFromXML: true,
    drawLyricist: true,
    drawSubtitle: true,
  });
  window.__osmd = osmd;
  window.__state = state;
  window.__sync = sync;
  window.__player = player;
  Object.defineProperty(window, '__fb', { get: () => fb });
  setupKeyFields();
  $("#zoomVal").textContent = `${Math.round(state.zoom * 100)}%`;
  buildKeyboard();
  fb = new Fretboard($('#fretboard'), { onPick: fretPick });
  setupModals();
  applyIcons();
  setupArtGlyphs();
  setupFolds();
  try { applyTheme(localStorage.getItem('sm.theme') || 'auto'); } catch (e) { applyTheme('auto'); }
  // 글씨 크기: 휴대폰·태블릿 앱은 기본 '크게'
  { let f = null; try { f = localStorage.getItem('sm.font'); } catch (e) { /* */ } applyFont(f || (LA.STANDALONE ? 'large' : 'normal')); }
  $('#btnPlay').innerHTML = ICON.play;
  $('#btnStop').innerHTML = ICON.stop;
  setupGlyphs();
  bind();
  markDevice();
  setupMotion();
  setupNativeApp();
  setupPinch();
  setFitMode(state.zoomFit);
  setupMenus();
  setupTouchBar();
  let tab = 'edit';
  try { tab = localStorage.getItem('sm.sideTab') || 'edit'; } catch (e) { /* 저장 불가 */ }
  setSideTab(tab);
  try { if (localStorage.getItem('sm.fb') === '1') toggleFretboard(true); } catch (e) { /* 저장 불가 */ }
  updatePractice();
  if (!(await tryResume())) {
    state.score = demoScore();
    await render({ keepScroll: false });
    showStart();
    let seen = false;
    try { seen = localStorage.getItem('sm.tour') === '1'; } catch (e) { seen = true; }
    if (!seen) setTimeout(() => showTour(0), 600);
  }
  keepAliveHooks();
  await checkServer();
  status('준비 완료 — PDF/사진을 올리거나, 새 악보를 만들어 보세요.');
  startHeartbeat();
}

// 서버에 "아직 사용 중"이라고 알림 (앱 아이콘 실행 시 자동 종료 기능용)
function startHeartbeat() {
  if (LA.STANDALONE) return;
  if (state.serverOmr === false && $('#engine').textContent.startsWith('오프라인')) return;
  let fails = 0;
  setInterval(async () => {
    try {
      const r = await fetch('api/ping', { method: 'POST' });
      if (!r.ok) throw new Error();
      if (fails >= 2) checkServer();
      fails = 0;
    } catch (e) {
      fails++;
      if (fails === 2) {
        $('#engine').textContent = '서버 꺼짐 — 앱 아이콘을 다시 눌러 주세요';
        $('#engine').className = 'pill warn';
        toast('스코어메이트 서버가 꺼졌어요. 작업 중인 악보는 [저장]으로 보관한 뒤, Dock 아이콘을 다시 눌러 주세요.', 'error');
      }
    }
  }, 60000);
}

main();
