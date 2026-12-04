// PC 서버: 여러 악보 열기(탭) · 바꾸기 · 되돌리기는 악보마다 · 다시 불러오기 · 닫기
const { chromium } = require('playwright');
const { PC, out, finish, run } = require('../lib/common');
run(async () => {
  const b = await chromium.launch(); const errs = [];
  const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } });
  const p = await ctx.newPage();
  p.on('pageerror', e => errs.push('PAGEERR ' + e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push(m.text().slice(0, 160)); });
  await p.addInitScript(() => { try { localStorage.setItem('sm.tour', '1'); } catch (e) {} });
  await p.goto(PC); await p.waitForTimeout(2000);
  const st = () => p.evaluate(() => ({ title: window.__state.score.title, hist: window.__state.history.length, docBtn: !document.querySelector('#docBtn').hidden, count: document.querySelector('#docBtn .doc-count').textContent, m1: (() => { const n = window.__state.score.parts[0].measures[1]?.voices?.['1']?.[0]?.notes?.[0]; return n ? JSON.stringify(n.pitch || n).slice(0, 40) : '-'; })() }));
  await p.click('[data-start="demo"]'); await p.waitForTimeout(1500);
  console.log('1 demo:', JSON.stringify(await st()));
  // 작은 별 고치기 (2마디 첫 음 올리기)
  await p.evaluate(() => { window.__state.sel = { p: 0, m: 1, v: '1', i: 0, n: 0 }; });
  await p.keyboard.press('ArrowUp'); await p.waitForTimeout(700);
  console.log('2 edited:', JSON.stringify(await st()));
  // 새 악보 만들기
  await p.click('#btnNew'); await p.waitForTimeout(400);
  await p.fill('#newForm [name=title]', '두 번째 곡'); await p.evaluate(() => document.querySelector('#newForm').requestSubmit()); await p.waitForTimeout(1500);
  console.log('3 new:', JSON.stringify(await st()), '| toast:', await p.$$eval('.toast-item', (e) => e.map((x) => x.textContent.trim()).join(' / ')));
  await p.waitForTimeout(1200);
  console.log('  hint:', await p.$$eval('.toast-item', (e) => e.map((x) => x.textContent.trim()).join(' / ')));
  await p.screenshot({ path: out('tabs_bar.png'), clip: { x: 0, y: 0, width: 1280, height: 120 } });
  // 열기 대화상자
  await p.click('#docBtn'); await p.waitForTimeout(500);
  console.log('4 dlg rows:', await p.$$eval('#docsList .doc-row', (e) => e.map((x) => x.querySelector('b').textContent + (x.classList.contains('cur') ? '*' : ''))));
  await p.screenshot({ path: out('tabs_dlg.png') });
  await p.click('#docsList .doc-row:not(.cur) .doc-go'); await p.waitForTimeout(1500);
  console.log('5 switched back:', JSON.stringify(await st()), '(edit kept? m1 should be raised)');
  // 되돌리기는 이 악보 것만
  await p.keyboard.press('Control+z'); await p.waitForTimeout(800);
  console.log('6 undo on 작은 별:', JSON.stringify(await st()));
  // Alt+→
  await p.keyboard.press('Alt+ArrowRight'); await p.waitForTimeout(1200);
  console.log('7 alt+right:', (await st()).title);
  await p.keyboard.press('Alt+ArrowLeft'); await p.waitForTimeout(1200);
  console.log('8 alt+left:', (await st()).title);
  // 시작 화면 → 열린 악보 목록 → 바꾸기
  await p.click('#btnHome'); await p.waitForTimeout(1000);
  console.log('9 start open list:', await p.$$eval('#startOpen .open-doc b', (e) => e.map((x) => x.textContent)), 'visible', await p.isVisible('#startOpenBox'));
  await p.screenshot({ path: out('tabs_start.png') });
  await p.click('#startOpen .open-doc:not(.cur) .doc-go'); await p.waitForTimeout(1500);
  console.log('10 from start:', (await st()).title, '| start hidden', await p.evaluate(() => document.querySelector('#startScreen').hidden));
  // 세 번째: 보관함에서 이미 열린 것 다시 열기 → 중복 없이 바꾸기
  await p.click('#btnLib'); await p.waitForTimeout(1200);
  const libTitles = await p.$$eval('#libList .lib-item b, .lib-item b', (e) => e.map((x) => x.textContent));
  console.log('11 lib:', libTitles.slice(0, 5));
  const row = await p.$('.lib-item:has(b:text-is("작은 별")) [data-act=open]');
  if (row) { await row.click(); await p.waitForTimeout(1500); }
  console.log('12 lib reopen:', JSON.stringify(await st()));
  // 다시 불러오기 (같은 창) → 열린 악보 그대로
  await p.evaluate(() => window.dispatchEvent(new Event('pagehide'))); await p.waitForTimeout(800);
  await p.reload(); await p.waitForTimeout(3000);
  console.log('13 after reload:', JSON.stringify(await st()));
  // 닫기
  await p.click('#docBtn'); await p.waitForTimeout(500);
  await p.click('#docsList .doc-row.cur .doc-x'); await p.waitForTimeout(1500);
  console.log('14 closed current:', JSON.stringify(await st()), '| dlg hidden', await p.evaluate(() => document.querySelector('#docsDlg').hidden));
  const real = errs.filter((e) => !/favicon|soundfont|404/i.test(e));
  console.log('ERRS', real);
  await b.close();
  finish({ errs: real });
});
