// 앱(세로·가로·작은 휴대폰): 모든 메뉴가 화면 안에 열리고, 바깥을 누르면 닫히는지
const { chromium, devices } = require('playwright');
const { APP, out, mockCapacitor, finish, run } = require('../lib/common');
run(async () => {
  const b = await chromium.launch(); const errs = []; let bad = 0;
  for (const [name, dev] of [['portrait', devices['Pixel 7']], ['landscape', devices['Pixel 7 landscape']], ['small', devices['iPhone SE']]]) {
    const ctx = await b.newContext({ ...dev });
    const p = await ctx.newPage();
    p.on('pageerror', e => errs.push('PAGEERR ' + e.message));
    await mockCapacitor(p);
    await p.goto(APP); await p.waitForTimeout(2500);
    await p.evaluate(() => document.querySelector('[data-start="demo"]').click()); await p.waitForTimeout(1500);
    const n = await p.evaluate(() => document.querySelectorAll('.menu').length);
    for (let i = 0; i < n; i++) {
      const vis = await p.evaluate((i) => { const m = document.querySelectorAll('.menu')[i]; const btn = m.querySelector('.menu-btn'); return btn && btn.offsetParent !== null ? (m.className.replace('menu', '').trim() || btn.textContent.trim().slice(0, 8)) : null; }, i);
      if (!vis) continue;
      const h = await p.evaluateHandle((i) => document.querySelectorAll('.menu')[i].querySelector('.menu-btn'), i);
      await h.tap().catch((e) => console.log('tap err', e.message.slice(0, 80)));
      await p.waitForTimeout(550);
      const res = await p.evaluate(() => { let hits = 0; for (let y = 0; y < innerHeight; y += 8) for (let x = 0; x < innerWidth; x += 8) { const e = document.elementFromPoint(x, y); if (e && e.closest('.menu-portal .menu-pop')) hits++; } return { hits, open: document.querySelectorAll('.menu.open').length }; });
      const ok = res.hits > 20 && res.open === 1;
      if (!ok) bad++;
      console.log(name, (ok ? 'OK ' : 'BAD'), vis, JSON.stringify(res));
      if (!ok) await p.screenshot({ path: out(`menu_bad_${name}_${i}.png`) });
      await p.keyboard.press('Escape').catch(() => {}); const vh = await p.evaluate(() => innerHeight); await p.touchscreen.tap(6, vh - 6); await p.waitForTimeout(350);
      const still = await p.evaluate(() => document.querySelectorAll('.menu.open').length);
      if (still) { bad++; console.log('   still open after outside tap', still); }
    }
    await ctx.close();
  }
  console.log('BAD', bad, 'ERRS', errs); await b.close();
  finish({ errs, bad });
});
