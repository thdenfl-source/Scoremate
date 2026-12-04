// 스코어메이트 — 오프라인용 서비스 워커
// 항상 서버의 최신 파일을 먼저 쓰고(업데이트 바로 반영), 서버가 꺼져 있을 때만 저장해 둔 사본을 씀
const CACHE = 'scoremate-v2';
// 아주 큰 파일(인공지능 모델·파이썬 등)은 저장하지 않음 — 저장 공간이 끝없이 커지지 않게
const NO_CACHE = /\/models\/|\/vendor\/pyodide\/|\/vendor\/ort\/|\.onnx$|\.wasm$|\.whl$/i;
const MAX_BYTES = 15 * 1024 * 1024;
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k.startsWith('scoremate-')).map((k) => caches.delete(k))))
    .catch(() => {})
    .then(() => self.clients.claim()),
));
self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (NO_CACHE.test(url.pathname)) return; // 큰 파일은 브라우저가 그냥 받게
  e.respondWith(
    fetch(req).then((res) => {
      const len = Number(res.headers.get('Content-Length') || 0);
      if (res.ok && res.status === 200 && !(len > MAX_BYTES)) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {}); }
      return res;
    }).catch(() => caches.match(req).then((r) => r || caches.match('./index.html'))),
  );
});
