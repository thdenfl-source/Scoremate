// 앱: 프로그램 정보 → 오픈소스 사용 허가 목록 · 본문 · 돌아가기
const { chromium, devices } = require('playwright');
const { APP, out, mockCapacitor, finish, run } = require('../lib/common');
run(async () => {
  const b = await chromium.launch(); const errs = [];
  const ctx = await b.newContext({ ...devices['Pixel 7'] });
  const p = await ctx.newPage();
  p.on('pageerror', e => errs.push('PAGEERR ' + e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE ' + m.text()); });
  await mockCapacitor(p);
  await p.goto(APP); await p.waitForTimeout(2500);
  await p.evaluate(() => document.querySelector('#btnAbout').click()); await p.waitForTimeout(800);
  await p.tap('#aboutLic'); await p.waitForTimeout(800);
  console.log('items', await p.$$eval('#licList li', (l) => l.length), '| src', await p.textContent('#licSrc'));
  await p.screenshot({ path: out('lic1.png') });
  await p.tap('#licList [data-lic="MPL-2.0.txt"]'); await p.waitForTimeout(600);
  console.log('text', (await p.textContent('#licText')).slice(0, 40).replace(/\s+/g, ' '));
  await p.screenshot({ path: out('lic2.png') });
  await p.tap('#licBack'); await p.waitForTimeout(300);
  console.log('back main visible', await p.isVisible('#licMain'));
  await p.tap('.lic-own [data-lic]'); await p.waitForTimeout(500);
  console.log('agpl', (await p.textContent('#licText')).slice(0, 60).replace(/\s+/g, ' '));
  await p.tap('#licToAbout'); await p.waitForTimeout(500);
  console.log('about visible', await p.isVisible('#aboutDlg'), 'lic hidden', await p.isHidden('#licDlg'));
  console.log('ERRS', errs); await b.close();
  finish({ errs });
});
