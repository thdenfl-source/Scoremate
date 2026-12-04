// 앱 화면(정적 파일) 시험용 서버 — 무거운 mobile/www (Pyodide 등 약 250MB) 없이 web/ 으로 앱처럼
//  node tests/serve_app.js [포트]     (기본 8795, 환경변수 SM_APP_ROOT 로 폴더 바꾸기: 예) mobile/www)
//  mobile/scripts/prepare-www.mjs 가 하는 일 중 화면에 필요한 작은 것만 그 자리에서 흉내 내요:
//   · index.html: manifest 링크 → <script src="vendor/capacitor.js">
//   · vendor/capacitor.js: 빈 파일 (시험은 가짜 window.Capacitor 를 넣음)
//   · version.txt, VERSION: 저장소의 VERSION
const http = require('http');
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const ROOT = path.resolve(process.env.SM_APP_ROOT || path.join(REPO, 'web'));
const PORT = Number(process.argv[2] || process.env.SM_APP_PORT || 8795);
const VERSION = (() => { try { return fs.readFileSync(path.join(REPO, 'VERSION'), 'utf8').trim(); } catch (e) { return ''; } })();

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon',
  '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8', '.wav': 'audio/wav', '.mp3': 'audio/mpeg',
  '.woff2': 'font/woff2', '.ttf': 'font/ttf',
};

// 폴더에 없을 때만 대신 돌려줄 것들
const VIRTUAL = {
  '/vendor/capacitor.js': () => ['', TYPES['.js']],
  '/version.txt': () => [VERSION, TYPES['.txt']],
  '/VERSION': () => [`${VERSION}\n`, 'application/octet-stream'],
};

function appIndex(html) {
  if (html.includes('vendor/capacitor.js')) return html;
  const tag = '<script src="vendor/capacitor.js"></script>';
  const out = html.replace('<link rel="manifest" href="manifest.webmanifest">', tag);
  return out.includes(tag) ? out : out.replace('</head>', `${tag}\n</head>`);
}

const server = http.createServer((req, res) => {
  let rel;
  try { rel = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch (e) { res.writeHead(400).end(); return; }
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.join(ROOT, path.normalize(rel));
  if (!file.startsWith(ROOT + path.sep)) { res.writeHead(403).end(); return; }
  fs.readFile(file, (err, buf) => {
    if (err) {
      const v = VIRTUAL[rel];
      if (v) { const [body, type] = v(); res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(body); return; }
      res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found'); return;
    }
    const ext = path.extname(file).toLowerCase();
    if (rel === '/index.html') buf = Buffer.from(appIndex(buf.toString('utf8')));
    res.writeHead(200, { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : buf);
  });
});
server.listen(PORT, () => console.log(`app page: http://localhost:${PORT}/  (root ${ROOT})`));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(0));
