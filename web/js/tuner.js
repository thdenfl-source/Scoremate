// 스코어메이트 — 조율기(튜너): 마이크 소리의 음 높이를 찾아 표시
const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

// 자기상관(ACF)과 포물선 보간으로 기본 주파수 찾기
export function detectPitch(buf, sampleRate) {
  const n = buf.length;
  let rms = 0;
  for (let i = 0; i < n; i++) rms += buf[i] * buf[i];
  rms = Math.sqrt(rms / n);
  if (rms < 0.008) return null; // 너무 작은 소리
  const minLag = Math.floor(sampleRate / 1400); // 최고 약 1400Hz
  const maxLag = Math.floor(sampleRate / 38); // 최저 약 38Hz (5현 베이스 B 아래)
  const c = new Float32Array(maxLag + 2);
  for (let lag = minLag; lag <= maxLag + 1; lag++) {
    let s = 0;
    for (let i = 0; i < n - lag; i++) s += buf[i] * buf[i + lag];
    c[lag] = s;
  }
  let best = -1; let bestLag = -1;
  for (let lag = minLag + 1; lag <= maxLag; lag++) {
    if (c[lag] > c[lag - 1] && c[lag] >= c[lag + 1] && c[lag] > best) { best = c[lag]; bestLag = lag; }
  }
  if (bestLag < 0) return null;
  // 옥타브 아래로 잘못 잡는 것 방지: 절반 지연에도 강한 봉우리가 있으면 그쪽
  const half = Math.round(bestLag / 2);
  if (half > minLag && c[half] > 0.85 * best) bestLag = half;
  const a = c[bestLag - 1]; const b = c[bestLag]; const d = c[bestLag + 1];
  const shift = (a - d) / (2 * (a - 2 * b + d) || 1);
  return sampleRate / (bestLag + (Number.isFinite(shift) ? shift : 0));
}

export function noteInfo(freq, a4 = 440) {
  const midiF = 69 + 12 * Math.log2(freq / a4);
  const midi = Math.round(midiF);
  return { midi, name: NAMES[((midi % 12) + 12) % 12], octave: Math.floor(midi / 12) - 1, cents: Math.round((midiF - midi) * 100) };
}

export class Tuner {
  constructor({ onUpdate } = {}) {
    this.onUpdate = onUpdate;
    this.running = false;
  }

  async start() {
    if (this.running) return;
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('이 브라우저에서는 마이크를 쓸 수 없어요.');
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    const src = this.ctx.createMediaStreamSource(this.stream);
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass'; hp.frequency.value = 30;
    this.an = this.ctx.createAnalyser();
    this.an.fftSize = 4096;
    src.connect(hp); hp.connect(this.an);
    this.buf = new Float32Array(this.an.fftSize);
    this.running = true;
    this.hist = [];
    const loop = () => {
      if (!this.running) return;
      this.an.getFloatTimeDomainData(this.buf);
      const f = detectPitch(this.buf, this.ctx.sampleRate);
      if (f) {
        this.hist.push(f);
        if (this.hist.length > 5) this.hist.shift();
        const sorted = [...this.hist].sort((x, y) => x - y);
        this.onUpdate?.(sorted[Math.floor(sorted.length / 2)]); // 중앙값으로 흔들림 줄이기
      } else this.onUpdate?.(null);
      this.raf = requestAnimationFrame(loop);
    };
    loop();
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx?.close();
  }
}
