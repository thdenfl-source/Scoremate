// 시험 스크립트 공통 도우미
//  · 주소: SM_PC_URL (PC 서버), SM_APP_URL (앱 화면 = mobile/www 또는 web/ 정적 파일)
//  · 앱인 척하기: 가짜 window.Capacitor + vendor/capacitor.js 빈 파일
//  · 결과: 문제가 있으면 종료 코드 1, 없으면 0
const fs = require('fs');
const os = require('os');
const path = require('path');

const trimSlash = (u) => u.replace(/\/+$/, '');
const PC_URL = trimSlash(process.env.SM_PC_URL || 'http://localhost:8781');
const APP_URL = trimSlash(process.env.SM_APP_URL || 'http://localhost:8795');
const PC = `${PC_URL}/`;
const APP = `${APP_URL}/`;

const FIXTURES = path.join(__dirname, '..', 'fixtures');
const fixture = (name) => path.join(FIXTURES, name);

// 화면 사진·임시 파일은 저장소 밖에 (SM_OUT 으로 바꿀 수 있음)
const OUT = process.env.SM_OUT || path.join(os.tmpdir(), 'scoremate-test-out');
fs.mkdirSync(OUT, { recursive: true });
const out = (name) => path.join(OUT, name);

// 가장 흔한 가짜 Capacitor: 모든 플러그인 호출이 {} 로 끝남
//  unavailable: isPluginAvailable 이 false 를 돌려줄 플러그인 이름들
async function mockCapacitor(target, { unavailable = ['OmrNative'] } = {}) {
  await target.addInitScript((unavailable) => {
    const mk = () => new Proxy({}, { get: (_, k) => (k === 'then' ? undefined : async () => ({})) });
    const C = { isNativePlatform: () => true, getPlatform: () => 'android', isPluginAvailable: (n) => !unavailable.includes(n), registerPlugin: () => mk(), Plugins: {} };
    Object.defineProperty(window, 'Capacitor', { get: () => C, set: () => {} });
    try { localStorage.setItem('sm.tour', '1'); } catch (e) {}
  }, unavailable);
  await routeCapacitorJs(target);
}

// 진짜 capacitor.js 대신 빈 파일 (가짜 Capacitor 를 덮어쓰지 않게)
const routeCapacitorJs = (target) => target.route('**/vendor/capacitor.js', (r) => r.fulfill({ body: '', contentType: 'text/javascript' }));

// 끝 정리: 페이지 오류·BAD 가 있으면 실패
function finish({ errs = [], bad = 0 } = {}) {
  const fail = errs.length > 0 || bad > 0;
  console.log(fail ? `RESULT FAIL (bad=${bad}, errs=${errs.length})` : 'RESULT PASS');
  process.exitCode = fail ? 1 : 0;
  return !fail;
}

// 이 환경에서는 할 수 없는 시험: 종료 코드 77 → run_all.sh 가 SKIP 으로 표시
//  예) if (!fs.existsSync(...)) skip('mobile/www 전용 파일이 필요해요 (로컬 전용)');
function skip(reason) {
  console.log(`SKIP ${reason}`);
  process.exit(77);
}

// 시험 본문 실행: 예외가 나면 종료 코드 1 (브라우저가 열려 있어도 바로 끝냄)
function run(fn) {
  fn().then(
    () => process.exit(process.exitCode || 0),
    (e) => { console.error('RESULT FAIL (exception)\n', e && e.stack ? e.stack : e); process.exit(1); },
  );
}

module.exports = { PC, APP, PC_URL, APP_URL, FIXTURES, fixture, OUT, out, mockCapacitor, routeCapacitorJs, finish, skip, run };
