// 앱(가로 휴대폰): 옆 창 열기·닫기 (바깥 누르기 · 접기 단추 · 밀기 · Esc) · 넓은 화면에서는 붙박이
const { chromium } = require('playwright');
const { APP, out, mockCapacitor, finish, run } = require('../lib/common');
run(async () => {
  const b = await chromium.launch(); const errs = [];
  const ctx = await b.newContext({ viewport: { width: 800, height: 390 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  const p = await ctx.newPage();
  p.on('pageerror', e => errs.push('PAGEERR ' + e.message));
  await mockCapacitor(p);
  // 앱처럼: 확장자 없는 주소는 첫 화면 문서를 돌려줌
  await p.route('**/VERSION', (r) => r.fulfill({ body: '<!doctype html> <html>', contentType: 'text/html' }));
  await p.goto(APP); await p.waitForTimeout(2500);
  await p.evaluate(() => document.querySelector('[data-start="demo"]').click()); await p.waitForTimeout(2000);
  console.log('verTag:', await p.textContent('#verTag'));
  const open = () => p.evaluate(() => document.body.classList.contains('side-open'));
  const openSide = async () => { await p.evaluate(() => document.querySelector('.panel-toggle').click()); await p.waitForTimeout(600); };
  await openSide();
  console.log('opened', await open(), '| scrim visible', await p.isVisible('#sideScrim'), '| close btn', await p.isVisible('#sideClose'));
  await p.screenshot({ path: out('side_open.png') });
  // 1) 빈 곳(왼쪽) 누르기
  await p.touchscreen.tap(150, 300); await p.waitForTimeout(600);
  console.log('tap outside -> open', await open());
  // 2) 접기 단추
  await openSide(); await p.tap('#sideClose'); await p.waitForTimeout(600);
  console.log('close btn -> open', await open());
  // 3) 오른쪽으로 밀기
  await openSide();
  const swipe = async (dxTotal, steps = 8) => p.evaluate(async ([dxTotal, steps]) => {
    const el = document.querySelector('.side .card:not([hidden])') || document.querySelector('.side');
    const r = el.getBoundingClientRect(); const x = r.left + 60, y = r.top + 80;
    const T = (cx) => new Touch({ identifier: 1, target: el, clientX: cx, clientY: y });
    el.dispatchEvent(new TouchEvent('touchstart', { touches: [T(x)], changedTouches: [T(x)], bubbles: true }));
    for (let i = 1; i <= steps; i++) { await new Promise(r => setTimeout(r, 30)); el.dispatchEvent(new TouchEvent('touchmove', { touches: [T(x + dxTotal * i / steps)], changedTouches: [T(x + dxTotal * i / steps)], bubbles: true })); }
    el.dispatchEvent(new TouchEvent('touchend', { touches: [], changedTouches: [T(x + dxTotal)], bubbles: true }));
  }, [dxTotal, steps]);
  await swipe(20, 4); await p.waitForTimeout(500);
  console.log('small swipe -> still open', await open());
  await swipe(150, 10); await p.waitForTimeout(600);
  console.log('swipe right -> open', await open());
  // 4) 세로 스크롤은 닫지 않음
  await openSide();
  await p.evaluate(async () => { const el = document.querySelector('.side'); const r = el.getBoundingClientRect(); const x = r.left + 80; const T = (cy) => new Touch({ identifier: 1, target: el, clientX: x, clientY: cy });
    el.dispatchEvent(new TouchEvent('touchstart', { touches: [T(300)], changedTouches: [T(300)], bubbles: true }));
    for (let i = 1; i <= 8; i++) { await new Promise(r => setTimeout(r, 30)); el.dispatchEvent(new TouchEvent('touchmove', { touches: [T(300 - i * 20)], changedTouches: [T(300 - i * 20)], bubbles: true })); }
    el.dispatchEvent(new TouchEvent('touchend', { touches: [], changedTouches: [T(140)], bubbles: true })); });
  await p.waitForTimeout(400);
  console.log('vertical scroll -> still open', await open());
  // 5) Esc
  await p.keyboard.press('Escape'); await p.waitForTimeout(400);
  console.log('esc -> open', await open());
  // 6) 넓은 화면(태블릿 가로)에서는 그대로 붙박이 — 막 없음
  await p.setViewportSize({ width: 1280, height: 800 }); await p.waitForTimeout(600);
  console.log('wide: scrim visible', await p.isVisible('#sideScrim'), '| close btn', await p.isVisible('#sideClose'), '| side visible', await p.isVisible('.side'));
  await p.screenshot({ path: out('side_wide.png') });
  console.log('ERRS', errs); await b.close();
  finish({ errs });
});
