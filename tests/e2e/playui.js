// 앱(녹음 기능 없음): 음악→악보 창의 유튜브 줄 · 안내 문구
const { chromium, devices } = require('playwright');
const { APP, out, mockCapacitor, finish, run } = require('../lib/common');
run(async () => {
  const b = await chromium.launch(); const errs = [];
  const ctx = await b.newContext({ ...devices['Pixel 7'] });
  const p = await ctx.newPage();
  p.on('pageerror', e => errs.push('PAGEERR ' + e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE ' + m.text()); });
  await mockCapacitor(p, { unavailable: ['OmrNative', 'AudioCapture'] });
  await p.goto(APP); await p.waitForTimeout(2500);
  await p.evaluate(() => { document.querySelector('#modalBg') && 0; }); 
  await p.evaluate(() => { const f = [...document.querySelectorAll('[data-start]')].find((b) => b.dataset.start === 'amt'); if (f) f.click(); });
  await p.waitForTimeout(800);
  if (await p.isHidden('#amtDlg')) { await p.evaluate(() => { document.querySelector('#amtDlg').hidden = false; }); }
  console.log('ytRow hidden', await p.isHidden('#amtYtRow'), '| note:', (await p.textContent('#amtYtNote')).trim());
  console.log('intro:', (await p.textContent('#amtDlg > p.muted')).trim().slice(0, 90));
  await p.screenshot({ path: out('playui.png') });
  console.log('ERRS', errs); await b.close();
  finish({ errs });
});
