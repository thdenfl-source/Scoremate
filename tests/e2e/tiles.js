// 앱(휴대폰 어둡게·밝게·큰 글씨)과 PC 서버의 시작 화면 타일 · 촬영 · 사진 열기 · 튜너 · 음악→악보 · MusicXML 바로 열기
const { chromium } = require('playwright');
const { PC, APP, out, fixture, routeCapacitorJs, finish, run } = require('../lib/common');
run(async () => {
  const b = await chromium.launch(); const errs = [];
  const native = async (vp, dark) => {
    const p = await b.newPage({ viewport: vp, deviceScaleFactor: 2, colorScheme: dark ? 'dark' : 'light' });
    p.on('pageerror', e => errs.push('PAGEERR ' + e.message)); p.on('console', m => { if (m.type() === 'error' && !/404|501/.test(m.text())) errs.push(m.text().slice(0, 200)); });
    await p.addInitScript(() => {
      window.__calls = [];
      const mk = (name) => new Proxy({}, { get: (_, k) => (k === 'then' ? undefined : async (arg) => { window.__calls.push([name, k]); if (k === 'writeFile') return { uri: 'file:///x' }; return {}; }) });
      const plugins = {};
      const C = { isNativePlatform: () => true, getPlatform: () => 'android', isPluginAvailable: (n) => n !== 'OmrNative', registerPlugin: (n) => (plugins[n] ||= mk(n)), Plugins: {} };
      Object.defineProperty(window, 'Capacitor', { get: () => C, set: () => {} });
    });
    await routeCapacitorJs(p);
    await p.goto(APP);
    await p.evaluate(() => { try { localStorage.setItem('sm.tour', '1'); } catch (e) {} }); await p.reload(); await p.waitForTimeout(2500);
    return p;
  };
  // 휴대폰 (앱)
  let p = await native({ width: 412, height: 860 }, true);
  await p.screenshot({ path: out('tl_phone_dark.png'), fullPage: false });
  const sizes = await p.$$eval('.tile', (e) => e.map((x) => `${Math.round(x.getBoundingClientRect().width)}x${Math.round(x.getBoundingClientRect().height)}`));
  console.log('phone tiles:', sizes.join(' '), '| list:', await p.$$eval('.start-list > button', (e) => e.filter((x) => !x.hidden).map((x) => x.querySelector('.lt').textContent).join(' / ')));
  await p.evaluate(() => document.querySelector('.start-list').scrollIntoView()); await p.waitForTimeout(300);
  await p.screenshot({ path: out('tl_phone_list.png') });
  // 촬영 타일
  await p.evaluate(() => window.scrollTo(0, 0));
  await p.click('[data-start="cam"]'); await p.waitForTimeout(700);
  console.log('cam kind:', await p.evaluate(() => document.querySelector('#camForm').kind.value), '| title', await p.textContent('#camTitle'), '| go', await p.textContent('#camGo'));
  await p.screenshot({ path: out('tl_cam.png') });
  await p.click('#camKindRow label:nth-child(3)'); await p.waitForTimeout(300);
  console.log('→ tab:', await p.evaluate(() => document.querySelector('#camForm').kind.value), '| note', await p.textContent('#camKindNote'), '| go', await p.textContent('#camGo'));
  await p.evaluate(() => document.querySelector('#camDlg [data-close]').click()); await p.waitForTimeout(500);
  // 파일 열기: 사진 → 무엇을 할까요?
  await p.setInputFiles('#fileInput', fixture('clementi_photo.jpg')); await p.waitForTimeout(700);
  console.log('what dlg:', await p.isVisible('#whatDlg'), '| play shown', await p.isVisible('#whatPlay'), '|', await p.textContent('#whatWhat'));
  await p.screenshot({ path: out('tl_what.png') });
  await p.click('#whatTab'); await p.waitForTimeout(600);
  console.log('tab dlg:', await p.isVisible('#tabDlg'), await p.textContent('#tabFileName'));
  await p.evaluate(() => document.querySelector('#tabDlg [data-close]').click()); await p.waitForTimeout(500);
  // 튜너 · 음악→악보 · 글씨
  await p.evaluate(() => document.querySelector('[data-start="tuner"]').click()); await p.waitForTimeout(500);
  console.log('tuner open:', await p.isVisible('#tunerDlg'));
  await p.evaluate(() => document.querySelector('#tunerDlg [data-close]').click()); await p.waitForTimeout(500);
  await p.evaluate(() => document.querySelector('[data-start="amt"]').click()); await p.waitForTimeout(500);
  console.log('amt open:', await p.isVisible('#amtDlg'));
  await p.evaluate(() => document.querySelector('#amtDlg [data-close]').click()); await p.waitForTimeout(500);
  await p.close();
  // 휴대폰 밝은 화면 · 큰 글씨
  p = await native({ width: 412, height: 860 }, false);
  await p.screenshot({ path: out('tl_phone_light.png') });
  await p.evaluate(() => document.querySelector('[data-start="font"]').click()); await p.waitForTimeout(300);
  await p.evaluate(() => document.querySelector('[data-start="font"]').click()); await p.waitForTimeout(500);
  console.log('xlarge tiles:', (await p.$$eval('.tile', (e) => e.map((x) => `${Math.round(x.getBoundingClientRect().width)}x${Math.round(x.getBoundingClientRect().height)}`))).join(' '), '| label', await p.textContent('#startFontLabel'));
  await p.screenshot({ path: out('tl_phone_xl.png') });
  await p.evaluate(() => document.querySelector('[data-start="font"]').click()); await p.waitForTimeout(200);
  await p.close();
  // 컴퓨터 (웹)
  p = await b.newPage({ viewport: { width: 1280, height: 900 } });
  p.on('pageerror', e => errs.push('PAGEERR ' + e.message));
  await p.goto(PC); await p.evaluate(() => { try { localStorage.setItem('sm.tour', '1'); } catch (e) {} }); await p.reload(); await p.waitForTimeout(2000);
  await p.evaluate(() => { document.querySelector('#restoreBar').hidden = true; });
  await p.waitForTimeout(400);
  await p.screenshot({ path: out('tl_desk.png') });
  console.log('desk tiles:', (await p.$$eval('.tile', (e) => e.map((x) => `${Math.round(x.getBoundingClientRect().width)}x${Math.round(x.getBoundingClientRect().height)}`))).join(' '));
  await p.setInputFiles('#fileInput', fixture('MuzioClementi_SonatinaOpus36No1_Part1.xml')); await p.waitForTimeout(3000);
  console.log('xml opened directly:', await p.evaluate(() => window.__state.score.title), '| start hidden', await p.evaluate(() => document.body.classList.contains('at-start')));
  console.log(errs.join('\n') || 'no errors'); await b.close();
  finish({ errs });
});
