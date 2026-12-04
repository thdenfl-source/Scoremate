// 6.5 고친 것 확인: 메뉴 바로 바꾸기, 재생 두 번 누르기, 탭 닫는 중 바꾸기, 트랙 창 X로 닫기, 자동 저장 반복 안 함
const { chromium, devices } = require('playwright');
const { APP, fixture, mockCapacitor, finish, run } = require('../lib/common');
run(async () => {
  const b = await chromium.launch(); const errs = []; let bad = 0;
  const ok = (c, msg) => { console.log(c ? 'OK ' : 'BAD', msg); if (!c) bad++; };
  const ctx = await b.newContext({ ...devices['Pixel 7'] });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push('PAGEERR ' + e.message));
  await mockCapacitor(p);
  await p.goto(APP); await p.waitForTimeout(2500);
  await p.evaluate(() => document.querySelector('[data-start="demo"]').click()); await p.waitForTimeout(1500);

  // 1) 메뉴 A가 열린 채로 메뉴 B를 바로 누르기
  const menus = await p.evaluate(() => [...document.querySelectorAll('.menu')].map((m, i) => (m.querySelector('.menu-btn')?.offsetParent ? i : -1)).filter((i) => i >= 0));
  const tapMenu = async (i) => { const h = await p.evaluateHandle((i) => document.querySelectorAll('.menu')[i].querySelector('.menu-btn'), i); await h.tap(); await p.waitForTimeout(550); };
  for (let k = 0; k + 1 < menus.length; k++) {
    await tapMenu(menus[k]);
    await tapMenu(menus[k + 1]);
    const r = await p.evaluate((i) => { let hits = 0; for (let y = 0; y < innerHeight; y += 8) for (let x = 0; x < innerWidth; x += 8) { const e = document.elementFromPoint(x, y); if (e && e.closest('.menu-portal .menu-pop')) hits++; } const m = document.querySelectorAll('.menu')[i]; return { hits, open: document.querySelectorAll('.menu.open').length, right: m.classList.contains('open'), aria: m.querySelector('.menu-btn').getAttribute('aria-expanded') }; }, menus[k + 1]);
    ok(r.hits > 20 && r.open === 1 && r.right && r.aria === 'true', `menu ${menus[k]}→${menus[k + 1]} ${JSON.stringify(r)}`);
    await p.keyboard.press('Escape'); await p.touchscreen.tap(6, (await p.evaluate(() => innerHeight)) - 6); await p.waitForTimeout(350);
  }

  // 2) 재생을 빠르게 두 번 → 멈춘 상태로 끝나야 함
  await p.evaluate(() => { document.querySelector('#btnPlay').click(); document.querySelector('#btnPlay').click(); });
  await p.waitForTimeout(2500);
  const pl = await p.evaluate(() => ({ playing: window.__player.playing, title: document.querySelector('#btnPlay').title, loading: document.querySelector('#btnPlay').classList.contains('loading') }));
  ok(!pl.playing && !pl.loading && /재생/.test(pl.title), `double play cancels ${JSON.stringify(pl)}`);
  await p.evaluate(() => document.querySelector('#btnPlay').click()); await p.waitForTimeout(2500);
  const pl2 = await p.evaluate(() => window.__player.playing);
  ok(pl2, 'single play plays');
  await p.evaluate(() => document.querySelector('#btnPlay').click()); await p.waitForTimeout(300);

  // 3) 자동 저장: 바뀐 게 없으면 다시 쓰지 않음
  await p.waitForTimeout(1800);
  const info1 = await p.textContent('#saveInfo');
  await p.evaluate(() => { document.querySelector('#saveInfo').textContent = 'X'; });
  await p.evaluate(() => window.dispatchEvent(new Event('resize'))); await p.waitForTimeout(2500);
  const info2 = await p.textContent('#saveInfo');
  ok(info2 === 'X', `no re-save without change (was "${info1}", now "${info2}")`);

  // 4) 새 악보 하나 더 → 구간 반복은 악보마다
  await p.evaluate(() => { window.__state.practice.a = 1; window.__state.practice.b = 2; window.__state.practice.loopOn = true; });
  await p.evaluate(() => document.querySelector('#btnHome').click()); await p.waitForTimeout(800);
  await p.evaluate(() => document.querySelector('[data-start="new"]').click()); await p.waitForTimeout(500);
  await p.evaluate(() => document.querySelector('#newForm').requestSubmit()); await p.waitForTimeout(1500);
  const lp = await p.evaluate(() => ({ a: window.__state.practice.a, on: window.__state.practice.loopOn, title: window.__state.score.title }));
  ok(lp.a == null && !lp.on, `new doc has no loop ${JSON.stringify(lp)}`);

  // 5) 지금 악보를 닫는 동시에 다른 악보 누르기 → 남은 악보가 화면에, 상태가 섞이지 않음
  await p.tap('#docBtn'); await p.waitForTimeout(700);
  await p.evaluate(() => { const cur = document.querySelector('#docsList .doc-row.cur .doc-x') || document.querySelector('#docsList .cur .doc-x'); cur.click(); const other = document.querySelector('#docsList .doc-row:not(.cur) .doc-go'); other?.click(); });
  await p.waitForTimeout(2000);
  const st = await p.evaluate(() => ({ title: window.__state.score.title, docId: window.__state.docId, a: window.__state.practice.a, on: window.__state.practice.loopOn }));
  ok(st.title !== '새 악보' && st.docId && st.a === 1 && st.on, `close+switch race ${JSON.stringify(st)}`);
  await p.evaluate(() => document.querySelectorAll('.modal').forEach((m) => { if (!m.hidden) m.querySelector('[data-close]')?.click(); }));
  await p.waitForTimeout(400);

  // 6) 트랙 고르기 창을 X로 닫으면 '취소'로 끝남 (멈추지 않음)
  const fc = p.waitForEvent('filechooser').catch(() => null);
  await p.evaluate(() => document.querySelector('#fileInput').click());
  const chooser = await Promise.race([fc, new Promise((r) => setTimeout(() => r(null), 3000))]);
  if (chooser) {
    await chooser.setFiles(fixture('drum.gp'));
    let shown = false;
    for (let i = 0; i < 40 && !shown; i++) { await p.waitForTimeout(250); shown = await p.evaluate(() => !document.querySelector('#trackDlg').hidden); }
    if (shown) {
      await p.evaluate(() => document.querySelector('#trackDlg [data-close]').click());
      await p.waitForTimeout(1500);
      const r = await p.evaluate(() => ({ busy: !document.querySelector('#overlay').hidden, modal: !document.querySelector('#modalBg').hidden }));
      ok(!r.busy && !r.modal, `track dialog X cancels ${JSON.stringify(r)}`);
    } else console.log('-- track dialog not shown for this file (skip)');
  } else console.log('-- no file chooser (skip)');

  // 7) 창 접근성 표시
  await p.evaluate(() => document.querySelector('#btnAbout').click()); await p.waitForTimeout(600);
  const a11y = await p.evaluate(() => { const m = [...document.querySelectorAll('.modal')].find((x) => !x.hidden); return { role: m?.getAttribute('role'), modal: m?.getAttribute('aria-modal'), lbl: !!m?.getAttribute('aria-labelledby'), focus: m?.contains(document.activeElement) }; });
  ok(a11y.role === 'dialog' && a11y.modal === 'true' && a11y.lbl && a11y.focus, `dialog a11y ${JSON.stringify(a11y)}`);

  console.log('BAD', bad, 'ERRS', errs); await b.close();
  finish({ errs, bad });
});
