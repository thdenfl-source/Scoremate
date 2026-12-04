// PC 서버: 예제를 WAV로 내보낸 뒤 자동 채보(basic-pitch, 브라우저) → 악보 만들기 · 멜로디 한 줄
const { chromium } = require('playwright');
const { PC, out, finish, run } = require('../lib/common');
run(async () => { const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] }); const p = await b.newPage({ viewport: { width: 1400, height: 950 }, acceptDownloads: true });
  const errs = []; p.on('pageerror', e => errs.push('PAGEERR ' + e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); if (/backend|webgl/i.test(m.text())) console.log('[console]', m.text().slice(0, 120)); });
  await p.addInitScript(() => localStorage.setItem('sm.tour', '1')); await p.goto(PC); await p.waitForTimeout(1500);
  await p.click('[data-start="demo"]'); await p.waitForTimeout(1500);
  const orig = await p.evaluate(() => window.__state.score.parts[0].measures.slice(0, 4).map((m) => Object.values(m.voices).map((l) => l.filter((e) => !e.hidden).map((e) => e.rest ? 'r' : e.notes.map((n) => n.step + (n.alter ? '#' : '') + n.octave).join('+') + ':' + e.dur).join(' ')).join(' / ')).join(' | '));
  // WAV 만들기
  await p.click('#btnExport'); const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 90000 }), p.click('#exWav')]); await dl.saveAs(out('star.wav'));
  console.log('원래 악보:', orig);
  // 자동 채보
  await p.evaluate(() => document.querySelector('#btnAmt').click()); await p.waitForTimeout(300);
  await p.setInputFiles('#amtFile', out('star.wav')); await p.waitForTimeout(300);
  const t0 = Date.now();
  await p.click('#amtGo');
  await p.waitForFunction(() => !document.querySelector('#amtStep2').hidden || /못|error/.test(document.querySelector('#toast').textContent), null, { timeout: 600000 });
  console.log('분석 시간:', Math.round((Date.now() - t0) / 1000), '초 | 백엔드:', await p.evaluate(() => window.tf?.getBackend()));
  console.log('결과:', await p.textContent('#amtInfo'), '| 빠르기 추정:', await p.inputValue('#amtBpm'));
  await p.screenshot({ path: out('amt_dlg.png') });
  await p.click('#amtMake'); await p.waitForTimeout(2500);
  const got = await p.evaluate(() => window.__state.score.parts[0].measures.slice(0, 4).map((m) => Object.values(m.voices).map((l) => l.filter((e) => !e.hidden).map((e) => e.rest ? 'r' : e.notes.map((n) => n.step + (n.alter ? '#' : '') + n.octave).join('+') + ':' + e.dur).join(' ')).join(' / ')).join(' | '));
  console.log('채보 악보:', got);
  console.log('음원 연결:', await p.evaluate(() => window.__sync.name + ' offset=' + window.__sync.offset.toFixed(2)));
  await p.screenshot({ path: out('amt_score.png') });
  // 멜로디 한 줄
  await p.evaluate(() => document.querySelector('#btnAmt').click()); await p.waitForTimeout(300);
  await p.check('#amtForm input[value="melody"]'); await p.waitForTimeout(800);
  console.log('멜로디:', await p.textContent('#amtInfo'));
  await p.click('#amtMake'); await p.waitForTimeout(2500);
  console.log('멜로디 악보:', await p.evaluate(() => window.__state.score.parts[0].measures.slice(0, 4).map((m) => m.voices['1'].filter((e) => !e.hidden).map((e) => e.rest ? 'r' : e.notes.map((n) => n.step + n.octave).join('+') + ':' + e.dur).join(' ')).join(' | ')));
  console.log(errs.slice(0, 5).join(' | ') || 'no errors'); await b.close();
  finish({ errs });
});
