// 앱(휴대폰): 여러 악보 단추 · 열린 악보 창에서 바꾸기
const { chromium, devices } = require('playwright');
const { APP, out, mockCapacitor, finish, run } = require('../lib/common');
run(async () => {
  const b = await chromium.launch(); const errs = [];
  const ctx = await b.newContext({ ...devices['Pixel 7'] });
  const p = await ctx.newPage();
  p.on('pageerror', e => errs.push('PAGEERR ' + e.message));
  await mockCapacitor(p);
  await p.goto(APP); await p.waitForTimeout(2500);
  await p.evaluate(() => document.querySelector('[data-start="demo"]').click()); await p.waitForTimeout(1500);
  await p.evaluate(() => document.querySelector('[data-start="new"]')?.click() || document.querySelector('#btnNew').click()); await p.waitForTimeout(300);
  await p.evaluate(() => { document.querySelector('#btnHome').click(); }); await p.waitForTimeout(800);
  await p.evaluate(() => document.querySelector('[data-start="new"]').click()); await p.waitForTimeout(500);
  await p.evaluate(() => document.querySelector('#newForm').requestSubmit()); await p.waitForTimeout(1500);
  console.log('docBtn visible', await p.isVisible('#docBtn'), '| text', (await p.textContent('#docBtn')).trim(), '| verTag', await p.textContent('#verTag'));
  await p.screenshot({ path: out('tabs_phone.png') });
  await p.tap('#docBtn'); await p.waitForTimeout(700);
  await p.screenshot({ path: out('tabs_phone_dlg.png') });
  await p.tap('#docsList .doc-row:not(.cur) .doc-go'); await p.waitForTimeout(1500);
  console.log('switched to', await p.evaluate(() => window.__state.score.title));
  console.log('ERRS', errs); await b.close();
  finish({ errs });
});
