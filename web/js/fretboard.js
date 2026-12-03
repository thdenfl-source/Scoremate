// 스코어메이트 — 기타 지판(프렛보드) 보기
// 재생 중인 음·선택한 음을 지판 위에 표시하고, 지판을 눌러 음을 입력
const NS = 'http://www.w3.org/2000/svg';
const FRETS = 22;
const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

export class Fretboard {
  constructor(container, { onPick } = {}) {
    this.el = container;
    this.onPick = onPick;
    this.tuning = [40, 45, 50, 55, 59, 64]; // 낮은 줄 → 높은 줄
    this.capo = 0;
    this.cursor = null; // 입력 중인 줄 (1 = 가장 높은 줄)
    this.marks = [];
    this.build();
  }

  setTuning(tuning, capo = 0) {
    if (tuning.join() === this.tuning.join() && capo === this.capo) return;
    this.tuning = [...tuning];
    this.capo = capo;
    this.build();
  }

  geom() {
    const n = this.tuning.length;
    const fw = (f) => (f === 0 ? 34 : Math.max(30, 62 - f * 1.4)); // 높은 프렛일수록 좁게
    const xs = [0];
    for (let f = 0; f <= FRETS; f++) xs.push(xs[xs.length - 1] + fw(f));
    const rowH = Math.min(17, 96 / n);
    return { n, xs, rowH, top: 10, width: xs[xs.length - 1] + 8, height: 10 + rowH * (n - 1) + 22 };
  }

  build() {
    const g = this.geom();
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('width', g.width);
    svg.setAttribute('height', g.height);
    svg.setAttribute('class', 'fb-svg');
    const add = (tag, attrs, parent = svg) => {
      const e = document.createElementNS(NS, tag);
      for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
      parent.appendChild(e);
      return e;
    };
    const y = (s) => g.top + (s - 1) * g.rowH; // s: 1 = 가장 높은 줄(위)
    add('rect', { x: g.xs[1], y: g.top - 4, width: g.xs[FRETS + 1] - g.xs[1], height: g.rowH * (g.n - 1) + 8, class: 'fb-wood', rx: 3 });
    // 자리 표시 점
    for (const f of [3, 5, 7, 9, 15, 17, 19, 21]) add('circle', { cx: (g.xs[f] + g.xs[f + 1]) / 2, cy: g.top + (g.rowH * (g.n - 1)) / 2, r: 4, class: 'fb-inlay' });
    for (const dy of [-1, 1]) add('circle', { cx: (g.xs[12] + g.xs[13]) / 2, cy: g.top + (g.rowH * (g.n - 1)) / 2 + dy * g.rowH, r: 4, class: 'fb-inlay' });
    // 프렛 줄
    for (let f = 1; f <= FRETS + 1; f++) add('line', { x1: g.xs[f], x2: g.xs[f], y1: g.top - 4, y2: y(g.n) + 4, class: f === 1 ? 'fb-nut' : 'fb-fret' });
    // 카포
    if (this.capo) add('rect', { x: g.xs[this.capo + 1] - 5, y: g.top - 6, width: 7, height: g.rowH * (g.n - 1) + 12, rx: 3, class: 'fb-capo' });
    // 줄
    this.cursorRect = add('rect', { x: 0, y: 0, width: g.width, height: g.rowH, class: 'fb-cursor', visibility: 'hidden' });
    for (let s = 1; s <= g.n; s++) {
      add('line', { x1: g.xs[1] - 30, x2: g.xs[FRETS + 1], y1: y(s), y2: y(s), class: 'fb-string', 'stroke-width': 0.8 + (s - 1) * (1.6 / Math.max(1, g.n - 1)) });
      const open = this.tuning[g.n - s];
      const t = add('text', { x: 6, y: y(s) + 4, class: 'fb-label' });
      t.textContent = NAMES[open % 12];
    }
    // 프렛 번호
    for (const f of [3, 5, 7, 9, 12, 15, 17, 19, 21]) {
      const t = add('text', { x: (g.xs[f] + g.xs[f + 1]) / 2, y: g.height - 4, class: 'fb-num', 'text-anchor': 'middle' });
      t.textContent = f;
    }
    this.markLayer = add('g', {});
    svg.addEventListener('pointerdown', (e) => {
      const r = svg.getBoundingClientRect();
      const px = e.clientX - r.left;
      const py = e.clientY - r.top;
      const s = Math.max(1, Math.min(g.n, Math.round((py - g.top) / g.rowH) + 1));
      let f = 0;
      for (let k = 0; k <= FRETS; k++) if (px >= g.xs[k] && px < g.xs[k + 1]) f = k;
      if (px >= g.xs[FRETS + 1]) f = FRETS;
      if (f < this.capo) f = this.capo; // 카포 아래는 누를 수 없음
      this.onPick?.(s, f - this.capo, e.shiftKey);
    });
    this.g = g;
    this.el.innerHTML = '';
    this.el.appendChild(svg);
    this.svg = svg;
    this.draw();
  }

  // marks: [{string, fret, kind: 'play'|'sel'}] (fret은 카포 기준)
  show(marks) {
    const key = JSON.stringify(marks);
    if (key === this.lastKey) return;
    this.lastKey = key;
    this.marks = marks;
    this.draw();
  }

  setCursor(s) {
    this.cursor = s;
    this.draw();
  }

  draw() {
    const g = this.g;
    if (!g) return;
    const y = (s) => g.top + (s - 1) * g.rowH;
    if (this.cursor) {
      this.cursorRect.setAttribute('visibility', 'visible');
      this.cursorRect.setAttribute('y', y(this.cursor) - g.rowH / 2);
    } else this.cursorRect.setAttribute('visibility', 'hidden');
    this.markLayer.innerHTML = '';
    for (const m of this.marks) {
      if (m.string < 1 || m.string > g.n) continue;
      const f = m.fret + this.capo;
      if (f > FRETS) continue;
      const cx = f === 0 ? g.xs[1] - 14 : (g.xs[f] + g.xs[f + 1]) / 2;
      const c = document.createElementNS(NS, 'circle');
      c.setAttribute('cx', cx); c.setAttribute('cy', y(m.string)); c.setAttribute('r', Math.min(8, g.rowH * 0.48));
      c.setAttribute('class', `fb-mark ${m.kind}`);
      this.markLayer.appendChild(c);
      const t = document.createElementNS(NS, 'text');
      t.setAttribute('x', cx); t.setAttribute('y', y(m.string) + 3.5); t.setAttribute('class', 'fb-mark-t'); t.setAttribute('text-anchor', 'middle');
      t.textContent = m.fret;
      this.markLayer.appendChild(t);
    }
    // 처음 보일 때 표시된 음 쪽으로 스크롤
    const first = this.marks[0];
    if (first && this.el.clientWidth) {
      const f = first.fret + this.capo;
      const cx = (g.xs[f] + g.xs[f + 1]) / 2;
      if (cx < this.el.scrollLeft + 40 || cx > this.el.scrollLeft + this.el.clientWidth - 40) this.el.scrollLeft = Math.max(0, cx - this.el.clientWidth / 2);
    }
  }
}

// 지판이 없는 음(피아노 파트 등)의 기본 위치: 낮은 프렛 우선
export function positionFor(midi, tuning, capo = 0) {
  let best = null;
  tuning.forEach((open, i) => {
    const f = midi - open - capo;
    if (f >= 0 && f <= FRETS && (!best || f < best.fret)) best = { string: tuning.length - i, fret: f };
  });
  return best;
}
