// 앱(안드로이드): 유튜브 소리 받기 (가짜 YT 플레이어 + 가짜 AudioCapture) — 정상 · 중간 멈춤 · 퍼가기 막힘 · 긴 영상 · 허락 안 함 · 창 닫기 · 자동재생 안 됨 · 무음 · iOS
const { chromium } = require('playwright');
const { APP, out, fixture, routeCapacitorJs, finish, run } = require('../lib/common');
const fs = require('fs');
const WAV = fs.readFileSync(fixture('scale.wav'));
const FAKE_YT = `
(function(){
  const S = { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3 };
  function Player(el, o) {
    const mode = window.__ytMode || 'ok';
    const host = document.getElementById(el);
    const f = document.createElement('iframe'); f.id = el; f.style.background = '#223'; host.replaceWith(f);
    this.o = o; this.st = -1; this.t = 0; this.adLeft = mode === 'ok' ? 2 : 0;
    this.dur = mode === 'long' ? 900 : 6; this.calls = [];
    window.__ytPlayer = this;
    setTimeout(() => { if (mode === 'embed') o.events.onError({ data: 150 }); else o.events.onReady({ target: this }); }, 300);
  }
  Player.prototype.getVideoData = function(){ return { title: '테스트 음계', isLive: false }; };
  Player.prototype.getDuration = function(){ return this.dur; };
  Player.prototype.getCurrentTime = function(){ return this.t; };
  Player.prototype.getPlayerState = function(){ return this.st; };
  Player.prototype.seekTo = function(t){ this.calls.push('seek'); this.t = t; };
  Player.prototype.pauseVideo = function(){ this.calls.push('pause'); clearInterval(this.iv); this.st = 2; };
  Player.prototype.destroy = function(){ this.calls.push('destroy'); clearInterval(this.iv); };
  Player.prototype.playVideo = function(){
    this.calls.push('play');
    if (window.__ytNoAutoplay && !this.userPlayed) return;
    clearInterval(this.iv);
    this.iv = setInterval(() => {
      if (this.adLeft > 0) { this.adLeft -= 0.1; this.st = -1; return; }
      if (this.st !== 1) { this.st = 1; this.o.events.onStateChange({ data: 1 }); }
      this.t += 0.1;
      if (this.t >= this.dur) { clearInterval(this.iv); this.st = 0; this.o.events.onStateChange({ data: 0 }); }
    }, 100);
  };
  window.YT = { Player, PlayerState: S };
  setTimeout(() => window.onYouTubeIframeAPIReady && window.onYouTubeIframeAPIReady(), 50);
})();`;
run(async () => {
  const b = await chromium.launch(); const errs = [];
  const mkPage = async (platform = 'android', capOpts = {}) => {
    const p = await b.newPage({ viewport: { width: 412, height: 900 }, deviceScaleFactor: 1 });
    p.on('pageerror', e => errs.push('PAGEERR ' + e.message));
    p.on('console', m => { if (m.type() === 'error') errs.push(m.text().slice(0, 160)); });
    await p.addInitScript(([platform, capOpts]) => {
      window.__cap = { log: [], opts: capOpts };
      const AC = {
        start: async () => { window.__cap.log.push('start'); await new Promise(r => setTimeout(r, 200)); if (capOpts.deny) { const e = new Error('녹화·녹음을 허락하지 않아서 시작하지 못했어요. 다시 누르고 [지금 시작]을 골라 주세요.'); e.code = 'denied'; throw e; } window.__cap.t0 = performance.now(); return {}; },
        addListener: async (ev, cb) => { const iv = setInterval(() => cb({ rms: capOpts.silent ? 0 : 0.08, sec: (performance.now() - window.__cap.t0) / 1000 }), 250); return { remove: () => clearInterval(iv) }; },
        stop: async (o) => { window.__cap.log.push('stop:' + o.trimStart.toFixed(2)); return { path: '/data/user/0/com.scoremate.app/cache/yt-capture-1.wav', seconds: 6.2, peak: capOpts.silent ? 0 : 0.6 }; },
        cancel: async () => { window.__cap.log.push('cancel'); },
      };
      const mk = (n) => n === 'AudioCapture' ? AC : new Proxy({}, { get: (_, k) => (k === 'then' ? undefined : async () => ({})) });
      const C = { isNativePlatform: () => true, getPlatform: () => platform, isPluginAvailable: (n) => n !== 'OmrNative' && (n !== 'AudioCapture' || platform === 'android'), registerPlugin: mk, Plugins: {}, convertFileSrc: (u) => location.origin + '/_capacitor_file_' + u.replace('file://', '') };
      Object.defineProperty(window, 'Capacitor', { get: () => C, set: () => {} });
      try { localStorage.setItem('sm.tour', '1'); } catch (e) {}
    }, [platform, capOpts]);
    await routeCapacitorJs(p);
    await p.route('**/iframe_api', (r) => r.fulfill({ body: FAKE_YT, contentType: 'text/javascript' }));
    await p.route('**/_capacitor_file_/**', (r) => r.fulfill({ body: WAV, contentType: 'audio/wav' }));
    await p.goto(APP); await p.waitForTimeout(2500);
    await p.evaluate(() => [...document.querySelectorAll('#startScreen .tile')].find((x) => /음악/.test(x.textContent)).click()); await p.waitForTimeout(700);
    return p;
  };
  const go = async (p, url = 'https://youtu.be/ZJz1hZdn648?si=abc') => { await p.fill('#amtYt', url); await p.click('#amtYtGo'); };

  // 1) 정상: 광고 2초 → 6초 영상 → 끝나면 자동으로 음원
  let p = await mkPage();
  console.log('button:', await p.textContent('#amtYtGo'), '| note:', (await p.textContent('#amtYtNote')).slice(0, 50));
  await p.screenshot({ path: out('cap_0.png') });
  await go(p);
  await p.waitForTimeout(1500);
  console.log('during:', await p.isVisible('#amtYtCap'), '|', await p.textContent('#ytCapMsg'), '|', await p.textContent('#amtProg span'));
  await p.waitForTimeout(3500);
  console.log('mid:', await p.textContent('#ytCapTime'), '| lvl', await p.evaluate(() => document.querySelector('#ytCapLvl').style.width), '|', await p.textContent('#amtProg span'));
  await p.screenshot({ path: out('cap_1.png') });
  await p.waitForFunction(() => /받았어요/.test(document.querySelector('#amtProg span').textContent), null, { timeout: 20000 });
  console.log('done: src=', await p.textContent('#amtSrc'), '| log', await p.evaluate(() => window.__cap.log.join(',')), '| capPanel', await p.isVisible('#amtYtCap'), '| goEnabled', await p.evaluate(() => !document.querySelector('#amtGo').disabled), '| toast', await p.textContent('#toast'));
  await p.screenshot({ path: out('cap_2.png') });
  await p.check('input[name=kind][value=melody]'); await p.click('#amtGo');
  await p.waitForFunction(() => !document.querySelector('#amtStep2').hidden, null, { timeout: 180000 });
  await p.waitForTimeout(400); await p.click('#amtMake'); await p.waitForTimeout(3000);
  console.log('score notes:', await p.evaluate(() => document.querySelectorAll('#score svg .vf-stavenote, #score svg g.vf-stavenote').length));
  await p.close();

  // 2) 중간에 [여기까지 받기]
  p = await mkPage(); await go(p); await p.waitForTimeout(3500);
  await p.click('#ytCapStop');
  await p.waitForFunction(() => /받았어요|못|없/.test(document.querySelector('#amtProg span').textContent + document.querySelector('#toast').textContent), null, { timeout: 10000 });
  console.log('stop-early:', await p.evaluate(() => window.__cap.log.join(',')), '|', await p.textContent('#amtSrc'), '| ytcalls', await p.evaluate(() => window.__ytPlayer.calls.join(',')));
  await p.close();

  // 3) 퍼가기 막힌 영상
  p = await mkPage(); await p.evaluate(() => { window.__ytMode = 'embed'; }); await go(p); await p.waitForTimeout(1500);
  console.log('embed:', await p.textContent('#toast'), '| panel', await p.isVisible('#amtYtCap'), '| btn enabled', await p.evaluate(() => !document.querySelector('#amtYtGo').disabled), '| log', await p.evaluate(() => window.__cap.log.join(',')));
  await p.close();
  // 4) 너무 긴 영상
  p = await mkPage(); await p.evaluate(() => { window.__ytMode = 'long'; }); await go(p); await p.waitForTimeout(1500);
  console.log('long:', await p.textContent('#toast'), '| log', await p.evaluate(() => window.__cap.log.join(',')));
  await p.close();
  // 5) 허락 안 함
  p = await mkPage('android', { deny: true }); await go(p); await p.waitForTimeout(1800);
  console.log('deny:', await p.textContent('#toast'), '| panel', await p.isVisible('#amtYtCap'), '| btn enabled', await p.evaluate(() => !document.querySelector('#amtYtGo').disabled));
  await p.close();
  // 6) 받는 중 창 닫기 → 버림
  p = await mkPage(); await go(p); await p.waitForTimeout(2500);
  await p.evaluate(() => document.querySelector('#amtDlg .close, #amtDlg [data-close]')?.click() || document.querySelector('.modal-bg, #modalBg')?.click());
  await p.waitForTimeout(800);
  console.log('close:', await p.evaluate(() => window.__cap.log.join(',')), '| dlg hidden', await p.evaluate(() => document.querySelector('#amtDlg').hidden));
  // 다시 열어서 또 할 수 있나
  await p.evaluate(() => [...document.querySelectorAll('#startScreen .tile')].find((x) => /음악/.test(x.textContent))?.click());
  await p.waitForTimeout(600);
  console.log('reopen: panel', await p.isVisible('#amtYtCap'), '| btn enabled', await p.evaluate(() => !document.querySelector('#amtYtGo').disabled));
  await p.close();
  // 7) 자동재생 안 됨 → ▶ 안내
  p = await mkPage(); await p.evaluate(() => { window.__ytNoAutoplay = true; }); await go(p); await p.waitForTimeout(6000);
  console.log('noautoplay:', await p.textContent('#ytCapMsg'));
  await p.click('#ytCapCancel'); await p.waitForTimeout(400);
  console.log('cancel:', await p.evaluate(() => window.__cap.log.join(',')), '|', await p.textContent('#toast'));
  await p.close();
  // 8) 소리 안 들어옴
  p = await mkPage('android', { silent: true }); await go(p);
  await p.waitForFunction(() => /못|않/.test(document.querySelector('#toast').textContent), null, { timeout: 20000 });
  console.log('silent:', await p.textContent('#toast'));
  await p.close();
  // 9) iOS
  p = await mkPage('ios');
  console.log('ios row visible', await p.isVisible('#amtYtRow'), '|', (await p.textContent('#amtYtNote')).slice(0, 60));
  await p.close();
  const real = errs.filter((e) => !/favicon|404|soundfont/i.test(e));
  console.log('ERRS', real);
  await b.close();
  finish({ errs: real });
});
