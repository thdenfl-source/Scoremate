// 녹음 지연 재기(latency.js) 단위 시험: 가짜 녹음에 딸깍을 넣고 늦어진 시간을 맞게 찾는지
import { detectClickLatency } from '../../web/js/latency.js';
const sr = 48000;
function make(lat, noise = 0.003, n = 8, miss = 0, jitter = 0) {
  const len = sr * 7; const s = new Float32Array(len);
  let seed = 1; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  for (let i = 0; i < len; i++) s[i] = rnd() * 2 * noise;
  const exp = [];
  for (let k = 0; k < n; k++) {
    const e = 0.7 + k * 0.6; exp.push(e);
    if (k < miss) continue;
    const at = Math.floor((e + lat + (rnd() * 2 * jitter)) * sr);
    for (let j = 0; j < 2400; j++) s[at + j] += 0.5 * Math.exp(-j / 300) * Math.sin(j * 2 * Math.PI * 1000 / sr);
  }
  return { s, exp };
}
let bad = 0;
for (const lat of [0, 0.035, 0.12, 0.28, 0.5, -0.02]) {
  const { s, exp } = make(lat);
  const r = detectClickLatency(s, sr, exp);
  const ok = r.ok && Math.abs(r.latency - lat) < 0.003;
  if (!ok) bad++;
  console.log(ok ? 'OK ' : 'BAD', 'lat', lat, '→', r.latency?.toFixed(4), r.found, r.reason || '');
}
{ const { s, exp } = make(0.1, 0.003, 8, 6); const r = detectClickLatency(s, sr, exp); console.log(!r.ok ? 'OK ' : 'BAD', 'mostly missing →', r.reason); if (r.ok) bad++; }
{ const s = new Float32Array(sr * 6); const r = detectClickLatency(s, sr, [0.7, 1.3, 1.9]); console.log(!r.ok && r.reason === 'silent' ? 'OK ' : 'BAD', 'silent →', r.reason); if (r.ok) bad++; }
{ const { s, exp } = make(0.1, 0.003, 8, 0, 0.08); const r = detectClickLatency(s, sr, exp); console.log(!r.ok ? 'OK ' : 'BAD', 'jittery →', r.reason, r.spread?.toFixed(3)); if (r.ok) bad++; }
console.log('BAD', bad);
process.exit(bad ? 1 : 0);
