// 스코어메이트 — 아이콘 (같은 굵기의 선 아이콘으로 통일, 24×24)
const P = {
  play: '<path d="M8 5v14l11-7z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor" stroke="none"/>',
  stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="1.5" fill="currentColor" stroke="none"/>',
  new: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M12 11v6M9 14h6"/>',
  open: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1"/><path d="M3 7v10a2 2 0 0 0 2 2h12.5a2 2 0 0 0 1.9-1.4L22 11H7.5a2 2 0 0 0-1.9 1.4L3 19"/>',
  scan: '<path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"/><path d="M7 12h10"/><path d="M9 9.5v5M12 8.5v7M15 9.5v5" stroke-width="1.4"/>',
  camera: '<path d="M4 8a2 2 0 0 1 2-2h1.5l1.5-2h6l1.5 2H18a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><circle cx="12" cy="12.5" r="3.5"/>',
  tab: '<path d="M4 6h16M4 10h16M4 14h16M4 18h16" stroke-width="1.3"/><text x="7" y="13.2" font-size="6" font-family="system-ui" font-weight="700" fill="currentColor" stroke="none">3</text><text x="14" y="17.2" font-size="6" font-family="system-ui" font-weight="700" fill="currentColor" stroke="none">5</text>',
  save: '<path d="M5 3h11l3 3v13a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2z"/><path d="M8 3v5h7V3M8 21v-6h8v6"/>',
  export: '<path d="M12 3v12M7 8l5-5 5 5"/><path d="M5 14v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5"/>',
  library: '<path d="M4 4h4v16H4zM10 4h4v16h-4z"/><path d="M16.5 4.8l3.7-.9 3.3 15.4-3.7.9z" transform="translate(-2 0)"/>',
  tuner: '<path d="M4 16a8 8 0 0 1 16 0"/><path d="M12 16l4-6"/><circle cx="12" cy="16" r="1.3" fill="currentColor"/>',
  devices: '<rect x="3" y="4" width="13" height="10" rx="1.5"/><path d="M7 18h5"/><rect x="16" y="8" width="5" height="12" rx="1.2"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.7v.5"/><circle cx="12" cy="17" r=".9" fill="currentColor"/>',
  more: '<circle cx="5" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="19" cy="12" r="1.6" fill="currentColor"/>',
  chevron: '<path d="M6 9l6 6 6-6"/>',
  metronome: '<path d="M9 3h6l4 18H5z"/><path d="M12 15l5-8"/><path d="M7.5 15h9"/>',
  countin: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M9 2h6"/>',
  loop: '<path d="M17 2l3 3-3 3"/><path d="M4 11V9a4 4 0 0 1 4-4h12"/><path d="M7 22l-3-3 3-3"/><path d="M20 13v2a4 4 0 0 1-4 4H4"/>',
  trainer: '<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>',
  practice: '<path d="M12 8v4l3 2"/><circle cx="12" cy="12" r="9"/>',
  keyboard: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M7 5v8M12 5v8M17 5v8M5 13h4M10 13h4M15 13h4" stroke-width="1.4"/>',
  fretboard: '<path d="M3 7h18M3 10.5h18M3 14h18M3 17.5h18" stroke-width="1.2"/><path d="M7 5v15M12 5v15M17 5v15" stroke-width="1.8"/>',
  audio: '<path d="M4 15v-3a8 8 0 0 1 16 0v3"/><rect x="3" y="14" width="4" height="6" rx="1.5"/><rect x="17" y="14" width="4" height="6" rx="1.5"/>',
  perform: '<rect x="4" y="3" width="16" height="13" rx="1.5"/><path d="M7 7h10M7 10h10M7 13h6" stroke-width="1.3"/><path d="M12 16v5M8 21h8"/>',
  compare: '<rect x="3" y="4" width="8" height="16" rx="1.5"/><rect x="13" y="4" width="8" height="16" rx="1.5"/><path d="M6 8h2M6 11h2M16 8h2M16 11h2" stroke-width="1.3"/>',
  view: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  zoomIn: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.5-4.5M8 11h6M11 8v6"/>',
  zoomOut: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.5-4.5M8 11h6"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
  redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H9a5 5 0 0 0 0 10h3"/>',
  pencil: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  chord: '<path d="M6 4v16M10 4v16M14 4v16M18 4v16M6 4h12" stroke-width="1.3"/><circle cx="10" cy="9" r="1.7" fill="currentColor"/><circle cx="14" cy="13" r="1.7" fill="currentColor"/>',
  lyric: '<path d="M4 6h16M4 12h10M4 18h7"/><path d="M17 14v6M15 18h4" stroke-width="1.5"/>',
  home: '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h5v-6h4v6h5V10"/>',
  check: '<path d="M5 12l5 5 9-10"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  wand: '<path d="M4 20L16 8"/><path d="M15 4v2M19 8h2M18 5l1.5-1.5M13 3l.5 1.5"/>',
  record: '<circle cx="12" cy="12" r="6" fill="currentColor" stroke="none"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  piano: '<rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M8 4v10M13 4v10M8 14v6M12.5 14v6M17 14v6" stroke-width="1.3"/>',
  pdf: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><text x="7.2" y="17" font-size="5.4" font-family="system-ui" font-weight="800" fill="currentColor" stroke="none">PDF</text>',
  layout: '<rect x="5" y="3" width="14" height="18" rx="1.5"/><path d="M8 7h8M8 10h8M8 13h8M8 16h5" stroke-width="1.3"/>',
  wave: '<path d="M3 12h2M7 8v8M11 5v14M15 9v6M19 7v10M21 12h0"/>',
  qr: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3M21 14v.01M17 21h4v-4M14 18v3" /><rect x="5.5" y="5.5" width="2" height="2" fill="currentColor" stroke="none"/><rect x="16.5" y="5.5" width="2" height="2" fill="currentColor" stroke="none"/><rect x="5.5" y="16.5" width="2" height="2" fill="currentColor" stroke="none"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6"/><circle cx="12" cy="7.5" r=".9" fill="currentColor"/>',
};

export function icon(name, size = 18) {
  const body = P[name];
  if (!body) return '';
  return `<svg class="ic" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

// 음표·쉼표 모양 (길이 버튼용)
export function noteGlyph(type, { dot = false, rest = false } = {}) {
  const head = (filled) => `<ellipse cx="9" cy="17" rx="3.6" ry="2.6" transform="rotate(-22 9 17)" ${filled ? 'fill="currentColor"' : 'fill="none" stroke="currentColor" stroke-width="1.6"'}/>`;
  const stem = '<path d="M12.3 16.2V4" stroke="currentColor" stroke-width="1.5"/>';
  const flag = (y) => `<path d="M12.3 ${y}c3 1.2 4.6 3 4 6.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>`;
  let g = '';
  if (rest) {
    g = '<path d="M10 4l3.5 4.2-2.6 3.3 3.1 3.9c-2.2-.9-3.7-.3-3.3 1.7.2 1.1 1 1.9 1.6 2.4-2.5-.5-3.9-2.6-2.2-4.6L12.5 12 9 7.9z" fill="currentColor"/>';
  } else if (type === 'whole') g = '<ellipse cx="12" cy="13" rx="5" ry="3.3" fill="none" stroke="currentColor" stroke-width="2.2" transform="rotate(-18 12 13)"/>';
  else if (type === 'half') g = head(false) + stem;
  else {
    g = head(true) + stem;
    if (type === 'eighth') g += flag(4);
    if (type === '16th') g += flag(4) + flag(7.5);
    if (type === '32nd') g += flag(4) + flag(7) + flag(10);
  }
  if (dot) g += '<circle cx="18.5" cy="16" r="1.6" fill="currentColor"/>';
  return `<svg class="ng" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">${g}</svg>`;
}

// [data-icon] 요소에 아이콘 넣기 (글자는 그대로 둠)
export function applyIcons(root = document) {
  for (const el of root.querySelectorAll('[data-icon]')) {
    if (el.querySelector(':scope > svg.ic')) continue;
    el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon, Number(el.dataset.iconSize) || 18));
  }
}
