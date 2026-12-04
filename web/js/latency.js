// 녹음 지연 재기: 스피커로 낸 딸깍 소리가 녹음 파일의 어디에 들어갔는지 찾아서
// '예상한 자리'와 '실제로 들어간 자리'의 차이(초)를 구함.
// samples: 녹음(모노) Float32Array, sr: 표본 빈도, expected: 각 딸깍이 녹음 시작 뒤 몇 초에 날 예정이었는지
// 돌려주는 값: { ok, latency(초), found(찾은 수), spread(흩어진 정도, 초), reason }
export function detectClickLatency(samples, sr, expected, { maxLate = 0.6, early = 0.05 } = {}) {
  const n = samples.length;
  if (!n || !expected.length) return { ok: false, found: 0, reason: 'empty' };
  // 첫 딸깍 전 구간으로 잡음 크기 재기
  const quietEnd = Math.max(1, Math.min(n, Math.floor((expected[0] - early) * sr)));
  const quiet = [];
  for (let i = 0; i < quietEnd; i += 4) quiet.push(Math.abs(samples[i]));
  quiet.sort((a, b) => a - b);
  const noise = quiet.length ? quiet[Math.floor(quiet.length * 0.9)] : 0;
  let peak = 0;
  for (let i = 0; i < n; i++) { const v = Math.abs(samples[i]); if (v > peak) peak = v; }
  if (peak < 0.01) return { ok: false, found: 0, reason: 'silent' };
  const thr = Math.max(noise * 6, peak * 0.25, 0.005);
  const lats = [];
  for (const e of expected) {
    const a = Math.max(0, Math.floor((e - early) * sr));
    const b = Math.min(n, Math.floor((e + maxLate) * sr));
    for (let i = a; i < b; i++) {
      if (Math.abs(samples[i]) > thr) { lats.push(i / sr - e); break; }
    }
  }
  if (lats.length < Math.max(3, Math.ceil(expected.length * 0.6))) return { ok: false, found: lats.length, reason: 'few' };
  const sorted = lats.slice().sort((x, y) => x - y);
  const med = sorted[Math.floor(sorted.length / 2)];
  const dev = sorted.map((x) => Math.abs(x - med)).sort((x, y) => x - y);
  const spread = dev[Math.floor(dev.length / 2)];
  if (spread > 0.02) return { ok: false, found: lats.length, latency: med, spread, reason: 'noisy' };
  return { ok: true, latency: med, found: lats.length, spread };
}
