// 22번: 녹음 지연 — 카운트인 켜고 녹음하면 녹음 안의 시작 위치(delay)가 카운트인 길이만큼 잡히는지, 함께 듣기 오프셋, 자동 재기 실패 처리
const { chromium, devices } = require('playwright');
const { APP, routeCapacitorJs, finish, run } = require('../lib/common');
run(async () => {
  const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const errs = []; let bad = 0;
  const ok = (c, m) => { console.log(c ? 'OK ' : 'BAD', m); if (!c) bad++; };
  const ctx = await b.newContext({ ...devices['Pixel 7'], permissions: ['microphone'] });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push('PAGEERR ' + e.message));
  await p.addInitScript(() => { const mk = () => new Proxy({}, { get: (_, k) => (k === 'then' ? undefined : async () => ({})) }); const C = { isNativePlatform: () => true, getPlatform: () => 'android', isPluginAvailable: (n) => n !== 'OmrNative', registerPlugin: () => mk(), Plugins: {} }; Object.defineProperty(window, 'Capacitor', { get: () => C, set: () => {} }); try { localStorage.setItem('sm.tour', '1'); localStorage.setItem('sm.countIn', '1'); localStorage.setItem('sm.recLatency', '0.05'); } catch (e) {} });
  await routeCapacitorJs(p);
  await p.goto(APP); await p.waitForTimeout(2500);
  await p.evaluate(() => document.querySelector('[data-start="demo"]').click()); await p.waitForTimeout(1500);
  // 녹음 창
  await p.evaluate(() => document.querySelector('#btnRec').click()); await p.waitForTimeout(500);
  ok((await p.inputValue('#recLat')) === '50', 'latency box shows saved 50ms');
  await p.evaluate(() => document.querySelector('#recGo').click());
  await p.waitForTimeout(6500);
  await p.evaluate(() => document.querySelector('#btnPlay').click()); // 일시정지 → 녹음 멈춤
  await p.waitForTimeout(1500);
  const bpm = await p.evaluate(() => (window.__state.score.parts[0].measures[0].tempo || window.__state.score.tempo || 100));
  const beats = await p.evaluate(() => window.__state.score.parts[0].measures[0].time?.beats || 4);
  const countSec = beats * 60 / bpm;
  await p.evaluate(() => document.querySelector('#btnRec').click()); await p.waitForTimeout(500);
  const takes = await p.$$eval('#recTakes .take', (x) => x.length);
  ok(takes === 1, `one take recorded (${takes})`);
  // 함께 듣기 → 오프셋 = 시작 위치(0) + delay + 50ms
  await p.evaluate(() => document.querySelector('[data-take="with"]').click()); await p.waitForTimeout(800);
  const off = await p.evaluate(() => window.__sync.offset);
  ok(off > countSec + 0.05 && off < countSec + 2.5, `take offset ${off.toFixed(3)}s includes count-in ${countSec.toFixed(2)}s + start + 50ms`);
  await p.evaluate(() => document.querySelector('#btnPlay').click()); await p.waitForTimeout(400);
  // ±로 맞추면 지연 보정으로 기억
  await p.evaluate(() => document.querySelector('[data-off="0.02"]').click()); await p.waitForTimeout(200);
  const lat2 = await p.evaluate(() => localStorage.getItem('sm.recLatency'));
  ok(Math.abs(Number(lat2) - 0.07) < 0.0005, `nudge +0.02 remembered as latency ${lat2}`);
  const off2 = await p.evaluate(() => window.__sync.offset);
  ok(Math.abs(off2 - off - 0.02) < 0.001, 'offset moved by 0.02');
  // 연결 끊고 일반 음원이면 0 아래로 안 내려감 (기존 동작)
  // 자동 재기: 가짜 마이크(삐 소리)로는 실패 안내가 나와야 하고 오류는 없어야 함
  await p.evaluate(() => document.querySelector('#btnRec').click()); await p.waitForTimeout(400);
  await p.evaluate(() => document.querySelector('#recLatAuto').click());
  await p.waitForTimeout(8500);
  const info = await p.textContent('#recLatInfo');
  ok(info.length > 10 && !(await p.evaluate(() => document.querySelector('#recLatAuto').disabled)), `auto measure finished: "${info.slice(0, 60)}"`);
  console.log('ERRS', errs); await b.close();
  finish({ errs, bad });
});
