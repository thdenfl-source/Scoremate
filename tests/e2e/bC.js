// PC 서버: 오선 눌러 입력 · 가상 MIDI 건반 · 빠른 연속 편집 · 코드 반주 · 확인할 음 · 녹음 · 프로그램 정보
const { chromium } = require('playwright');
const { PC, out, finish, run } = require('../lib/common');
run(async () => { const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  const ctx = await b.newContext({ viewport: { width: 1400, height: 950 }, permissions: ['microphone'] });
  await ctx.addInitScript(() => {
    // 가상 MIDI 건반
    const input = { name: '가상 건반', onmidimessage: null };
    window.__midiInput = input;
    navigator.requestMIDIAccess = async () => ({ inputs: new Map([['1', input]]), onstatechange: null });
  });
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', e => errs.push('PAGEERR ' + e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await p.goto(PC); await require('../lib/prep.js')(p);
  const notes = (m) => p.evaluate((m) => window.__state.score.parts[0].measures[m].voices['1'].map((e) => e.rest ? 'r' : e.notes.map((n) => n.step + (n.alter ? (n.alter > 0 ? '#' : 'b') : '') + n.octave).join('+')).join(' '), m);
  // 1) 오선 눌러 입력: 2마디 셋째 음 자리, 가운데 줄(B4)
  await p.keyboard.press('n'); await p.waitForTimeout(300);
  const pt = await p.evaluate(() => { const o = window.__osmd; const gm = o.GraphicSheet.MeasureList[1][0]; const se = gm.staffEntries[2]; const gn = se.graphicalVoiceEntries[0].notes[0]; const svg = document.querySelectorAll('#score svg')[0].getBoundingClientRect(); const u = 10 * o.zoom; return { x: svg.left + gn.PositionAndShape.AbsolutePosition.x * u, y: svg.top + (gm.PositionAndShape.AbsolutePosition.y + 2) * u }; });
  console.log('누르기 전 2마디:', await notes(1));
  await p.mouse.click(pt.x, pt.y + 1); await p.waitForTimeout(900);
  console.log('가운데 줄 누른 뒤:', await notes(1));
  await p.mouse.click(pt.x + 2, pt.y - 15 * 1); await p.waitForTimeout(900);
  console.log('한 칸 반 위:', await notes(1));
  // 2) 가상 MIDI 건반
  await p.evaluate(() => document.querySelector('#btnMidiIn').click()); await p.waitForTimeout(400);
  await p.evaluate(() => { window.__state.sel = { p: 0, m: 2, v: '1', i: 0, n: 0 }; });
  await p.evaluate(() => { const i = window.__midiInput; i.onmidimessage({ data: [0x90, 64, 100] }); });
  await p.waitForTimeout(700);
  await p.evaluate(() => { const i = window.__midiInput; i.onmidimessage({ data: [0x90, 67, 100] }); i.onmidimessage({ data: [0x90, 72, 100] }); });
  await p.waitForTimeout(900);
  console.log('MIDI 입력 3마디:', await notes(2));
  await p.keyboard.press('Escape'); await p.waitForTimeout(400);
  // 3) 빠른 연속 편집 (그리기 모으기)
  await p.evaluate(() => { window.__state.inputMode = false; window.__state.sel = { p: 0, m: 4, v: '1', i: 0, n: 0 }; });
  const t0 = Date.now();
  for (let k = 0; k < 6; k++) await p.keyboard.press('ArrowUp');
  await p.waitForTimeout(100); await p.waitForFunction(() => !window.__state.rendering); await p.waitForTimeout(300); await p.waitForFunction(() => !window.__state.rendering);
  console.log('↑ 6번:', await notes(4), `${Date.now() - t0}ms`, '화면 음', await p.evaluate(() => document.querySelector('.sel-main') ? 'ok' : 'none'));
  // 4) 코드 반주
  await p.evaluate(async () => { const C = await import('./js/chords.js'); const s = window.__state.score; s.parts[0].measures[0].harmonies = [{ tick: 0, staff: 1, chord: C.parseChord('C') }]; s.parts[0].measures[1].harmonies = [{ tick: 0, staff: 1, chord: C.parseChord('F') }, { tick: 960, staff: 1, chord: C.parseChord('G7') }]; window.__state.timeline = null; });
  await p.selectOption('#accompSel', 'guitar'); await p.waitForTimeout(300);
  console.log('기타 반주 음:', await p.evaluate(() => { const tl = window.__state.timeline || null; return 'x'; }));
  console.log(await p.evaluate(async () => { const P = await import('./js/player.js'); const s = window.__state.score; const tl = P.buildTimeline(s, { accomp: 'guitar' }); const ac = tl.notes.filter((n) => n.part === s.parts.length); const tl2 = P.buildTimeline(s, { accomp: 'piano' }); const ac2 = tl2.notes.filter((n) => n.part === s.parts.length); return `기타 ${ac.length}음 (첫 박 ${ac.filter((n) => n.start < 30).map((n) => n.midi).join(',')}), 피아노 ${ac2.length}음 (첫 박 ${ac2.filter((n) => n.start === 0).map((n) => n.midi).join(',')}), 2마디 3박 ${ac2.filter((n) => n.start === 1920 + 960).map((n) => n.midi).join(',')}`; }));
  await p.click('#btnPlay'); await p.waitForTimeout(1500); await p.click('#btnPlay');
  // 5) 확인할 음 표시
  await p.evaluate(async () => { const s = window.__state.score; s.parts[0].measures[5].voices['1'][1].notes[0].low = true; window.__state.suspectOn = true; });
  await p.keyboard.press('ArrowDown'); await p.waitForTimeout(800); await p.keyboard.press('ArrowUp'); await p.waitForTimeout(1000);
  console.log('확인할 음 표시:', await p.$$eval('.low-note', (e) => e.length), await p.textContent('#suspInfo'));
  const rt = await p.evaluate(async () => { const M = await import('./js/model.js'); const s2 = M.parseMusicXML(M.exportMusicXML(window.__state.score)); return !!s2.parts[0].measures[5].voices['1'][1].notes[0].low; });
  console.log('확인 표시 저장·불러오기:', rt);
  // 6) 녹음
  await p.evaluate(() => document.querySelector('#btnRec').click()); await p.waitForTimeout(300);
  await p.check('#recMute');
  await p.evaluate(() => { window.__state.sel = { p: 0, m: 0, v: '1', i: 0, n: 0 }; window.__state.pausedTick = null; });
  await p.click('#recGo'); await p.waitForTimeout(3000);
  console.log('녹음 중 표시:', await p.$eval('#recBadge', (e) => !e.hidden));
  await p.click('#recBadge'); await p.waitForTimeout(1200);
  await p.evaluate(() => document.querySelector('#btnRec').click()); await p.waitForTimeout(300);
  console.log('녹음 목록:', await p.$$eval('.take', (e) => e.map((x) => x.textContent.replace(/\s+/g, ' ').trim().slice(0, 40)).join(' / ')));
  await p.click('.take [data-take="with"]'); await p.waitForTimeout(2500);
  console.log('함께 듣기:', await p.evaluate(() => `음원=${window.__sync.name} 위치=${window.__sync.audio?.currentTime?.toFixed(2)} 재생=${!window.__sync.audio?.paused}`));
  await p.click('#btnPlay');
  // 7) 프로그램 정보
  await p.evaluate(() => document.querySelector('#btnAbout').click()); await p.waitForTimeout(800);
  console.log('정보:', (await p.textContent('#aboutInfo')).replace(/\s+/g, ' ').slice(0, 120));
  await p.screenshot({ path: out('bC_about.png') });
  console.log(errs.slice(0, 6).join(' | ') || 'no errors'); await b.close();
  finish({ errs });
});
