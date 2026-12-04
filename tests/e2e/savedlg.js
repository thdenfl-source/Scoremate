// 앱: 내보내기 → 저장 창 (사진첩 · 내 파일 · 다른 앱으로)
const { chromium } = require('playwright');
const { APP, out, routeCapacitorJs, finish, run } = require('../lib/common');
run(async () => {
  const b = await chromium.launch(); const errs = [];
  const p = await b.newPage({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 2 });
  p.on('pageerror', e => errs.push('PAGEERR ' + e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)); });
  // 앱(안드로이드)인 척: 기기 기능을 가짜로
  await p.addInitScript(() => {
    window.__calls = [];
    const mk = (name) => new Proxy({}, { get: (_, k) => (k === 'then' ? undefined : async (arg) => { window.__calls.push([name, k, arg && { ...arg, data: arg.data ? `(${arg.data.length}자)` : undefined }]); if (k === 'save') return { place: arg.where === 'gallery' ? 'Pictures/ScoreMate' : 'Download/ScoreMate' }; if (k === 'writeFile') return { uri: 'file:///cache/' + arg.path }; return {}; }) });
    const plugins = {};
    const C = { isNativePlatform: () => true, getPlatform: () => 'android', isPluginAvailable: (n) => n !== 'OmrNative', registerPlugin: (n) => (plugins[n] ||= mk(n)), Plugins: {} }; Object.defineProperty(window, 'Capacitor', { get: () => C, set: () => {}, configurable: false });
  });
  await routeCapacitorJs(p);
  await p.goto(APP);
  await p.evaluate(() => { try { localStorage.setItem('sm.tour', '1'); } catch (e) {} }); await p.reload(); await p.waitForTimeout(2500);
  // 예제 열기
  await p.evaluate(() => { const s = document.querySelector('#startMoreBtn'); if (s && !s.hidden) s.click(); });
  await p.evaluate(() => [...document.querySelectorAll('#startScreen button')].find((x) => /작은 별/.test(x.textContent))?.click());
  await p.waitForTimeout(2500);
  // 그림 내보내기
  await p.evaluate(() => document.querySelector('#btnExport').click()); await p.waitForTimeout(600);
  await p.click('#exPng');
  await p.waitForFunction(() => !document.querySelector('#saveDlg').hidden, null, { timeout: 60000 });
  await p.waitForTimeout(800);
  console.log('dlg:', await p.textContent('#saveDlg .modal-head h2'), '|', await p.textContent('#saveWhat'), '| gallery shown', await p.isVisible('#saveGallery'));
  await p.screenshot({ path: out('save_dlg.png') });
  await p.click('#saveGallery'); await p.waitForTimeout(800);
  console.log('calls:', JSON.stringify(await p.evaluate(() => window.__calls.filter((c) => c[0] === 'DeviceSave'))));
  console.log('toast:', await p.textContent('#toast'));
  // MusicXML → 내 파일
  await p.evaluate(() => { window.__calls = []; document.querySelector('#btnExport').click(); }); await p.waitForTimeout(500);
  await p.click('#exXml'); await p.waitForFunction(() => !document.querySelector('#saveDlg').hidden); await p.waitForTimeout(500);
  console.log('xml dlg: gallery shown', await p.isVisible('#saveGallery'), '|', await p.textContent('#saveWhat'));
  await p.click('#saveFiles'); await p.waitForTimeout(800);
  console.log('calls:', JSON.stringify(await p.evaluate(() => window.__calls.filter((c) => c[0] === 'DeviceSave'))), '| toast:', await p.textContent('#toast'));
  // 다른 앱으로
  await p.evaluate(() => { window.__calls = []; document.querySelector('#btnExport').click(); }); await p.waitForTimeout(500);
  await p.click('#exMidi'); await p.waitForFunction(() => !document.querySelector('#saveDlg').hidden); await p.waitForTimeout(500);
  await p.click('#saveShare'); await p.waitForTimeout(800);
  console.log('share calls:', JSON.stringify(await p.evaluate(() => window.__calls.map((c) => c[0] + '.' + c[1]))));
  console.log(errs.join('\n') || 'no errors'); await b.close();
  finish({ errs });
});
