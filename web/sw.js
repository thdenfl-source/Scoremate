// 스코어메이트 — 오프라인용 서비스 워커
// 항상 서버의 최신 파일을 먼저 쓰고(업데이트 바로 반영), 서버가 꺼져 있을 때만 저장해 둔 사본을 씀
const CACHE = 'scoremate-v1';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  e.respondWith(
    fetch(req).then((res) => {
      if (res.ok && res.status === 200) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {}); }
      return res;
    }).catch(() => caches.match(req).then((r) => r || caches.match('./index.html'))),
  );
});
