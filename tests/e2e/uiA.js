// PC 서버: 시작 화면 · 연습 메뉴 · 마디 강조 · 되돌리기 알림 · 아이패드 터치 막대
const { chromium, devices } = require('playwright');
const { PC, out, finish, run } = require('../lib/common');
run(async () => { const b = await chromium.launch();
  const errs = [];
  const ctx = await b.newContext({ viewport: { width: 1400, height: 900 } }); const p = await ctx.newPage(); await p.addInitScript(() => localStorage.setItem('sm.tour', '1'));
  p.on('pageerror', e => errs.push('PAGEERR ' + e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await p.goto(PC); await p.waitForTimeout(1800);
  console.log('시작 화면:', await p.$eval('#startScreen', (e) => !e.hidden), '최근', await p.$$eval('#startRecent .recent', (e) => e.length));
  await p.screenshot({ path: out('uiA_start.png') });
  await p.click('[data-start="demo"]'); await p.waitForTimeout(1500);
  console.log('예제 후 시작화면 숨김:', await p.$eval('#startScreen', (e) => e.hidden));
  // 메뉴 열기
  await p.click('.transport .menu.c-practice .menu-btn'); await p.waitForTimeout(200);
  await p.screenshot({ path: out('uiA_menu.png') });
  await p.evaluate(() => document.querySelector('#btnCountQuick').click()); await p.waitForTimeout(300);
  console.log('연습 메뉴 점:', await p.$eval('.transport .menu .menu-btn', (e) => e.classList.contains('has-on')), '메뉴 닫힘', !(await p.$('.menu.open')));
  // 음표 선택 → 마디 강조, 편집 → 되돌리기 알림
  await p.evaluate(() => { window.__state.sel = { p: 0, m: 1, v: '1', i: 0, n: 0 }; });
  await p.keyboard.press('ArrowUp'); await p.waitForTimeout(800);
  await p.click('[data-art="staccato"]', { timeout: 5000 }).catch(() => {});
  await p.click('.side-tabs [data-side="marks"]'); await p.waitForTimeout(200);
  await p.click('[data-art="staccato"]'); await p.waitForTimeout(900);
  console.log('마디 강조:', await p.$$eval('.selm-band', (e) => e.length), '알림:', await p.$$eval('.toast-item', (e) => e.map((x) => x.textContent.trim()).join(' / ')));
  await p.screenshot({ path: out('uiA_main.png') });
  const und = await p.$('.toast-item .t-undo'); if (und) { await und.click(); await p.waitForTimeout(900); }
  console.log('되돌리기 후 스타카토:', await p.evaluate(() => (window.__state.score.parts[0].measures[1].voices['1'][0].notes[0].notationsXml || '').includes('staccato')));
  // 아이패드
  const ip = await b.newContext({ ...devices['iPad Pro 11 landscape'] }); const q = await ip.newPage(); await q.addInitScript(() => localStorage.setItem('sm.tour', '1'));
  q.on('pageerror', e => errs.push('IPAD ' + e.message));
  await q.goto(PC); await q.waitForTimeout(1800);
  await q.click('[data-start="demo"]'); await q.waitForTimeout(1500);
  console.log('아이패드 터치 막대:', await q.$eval('#touchBar', (e) => getComputedStyle(e).display));
  await q.screenshot({ path: out('uiA_ipad.png') });
  console.log(errs.slice(0, 6).join(' | ') || 'no errors'); await b.close();
  finish({ errs });
});
