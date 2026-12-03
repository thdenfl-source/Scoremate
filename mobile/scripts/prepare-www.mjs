// 스코어메이트 앱에 들어갈 화면 파일(www) 모으기
//  web/ 화면 + 기기 안 파이썬(Pyodide, 타브 인식용) + server/tabomr.py
//  처음 한 번은 Pyodide(약 30MB)를 인터넷에서 받아 mobile/.cache 에 보관해요.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MOBILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.resolve(MOBILE, '..');
const WWW = path.join(MOBILE, 'www');
const CACHE = path.join(MOBILE, '.cache', 'pyodide-0.26.4');
const PYODIDE_URL = 'https://cdn.jsdelivr.net/pyodide/v0.26.4/full/';
const PYODIDE_FILES = [
  'pyodide.js', 'pyodide.asm.js', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json',
  'numpy-1.26.4-cp312-cp312-pyodide_2024_0_wasm32.whl',
  'opencv_python-4.9.0.80-cp312-cp312-pyodide_2024_0_wasm32.whl',
  // 오선 악보 인식(homr)용
  'pillow-10.2.0-cp312-cp312-pyodide_2024_0_wasm32.whl',
  'typing_extensions-4.11.0-py3-none-any.whl',
  'lzma-1.0.0.zip',
];
const ORT_FILES = ['ort.webgpu.min.js', 'ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm'];

async function ensurePyodide() {
  fs.mkdirSync(CACHE, { recursive: true });
  for (const f of PYODIDE_FILES) {
    const dst = path.join(CACHE, f);
    if (fs.existsSync(dst) && fs.statSync(dst).size > 0) continue;
    process.stdout.write(`  Pyodide 받는 중: ${f} … `);
    const r = await fetch(PYODIDE_URL + f);
    if (!r.ok) throw new Error(`${f} 받기 실패 (HTTP ${r.status})`);
    fs.writeFileSync(`${dst}.part`, Buffer.from(await r.arrayBuffer()));
    fs.renameSync(`${dst}.part`, dst);
    console.log('완료');
  }
}

async function main() {
  console.log('▶ 앱 화면 파일 모으는 중 (mobile/www)');
  fs.rmSync(WWW, { recursive: true, force: true });
  fs.cpSync(path.join(ROOT, 'web'), WWW, {
    recursive: true,
    filter: (src) => !/[\\/]top_\d+\.png$/.test(src) && !src.endsWith('.DS_Store'),
  });

  // 앱 기능(파일 저장·공유·뒤로 가기) 연결용
  fs.copyFileSync(path.join(MOBILE, 'node_modules/@capacitor/core/dist/capacitor.js'), path.join(WWW, 'vendor/capacitor.js'));
  const idx = path.join(WWW, 'index.html');
  let html = fs.readFileSync(idx, 'utf8');
  html = html.replace('<link rel="manifest" href="manifest.webmanifest">', '<script src="vendor/capacitor.js"></script>');
  if (!html.includes('vendor/capacitor.js')) html = html.replace('</head>', '<script src="vendor/capacitor.js"></script>\n</head>');
  fs.writeFileSync(idx, html);

  // 타브 인식: 서버와 같은 파이썬 코드를 기기 안에서
  await ensurePyodide();
  fs.cpSync(CACHE, path.join(WWW, 'vendor/pyodide'), { recursive: true });
  fs.mkdirSync(path.join(WWW, 'py'), { recursive: true });
  for (const f of ['tabomr.py', 'tab_digits.npz', 'tab_timesig.npz']) fs.copyFileSync(path.join(ROOT, 'server', f), path.join(WWW, 'py', f));
  fs.copyFileSync(path.join(ROOT, 'VERSION'), path.join(WWW, 'VERSION'));
  fs.writeFileSync(path.join(WWW, 'version.txt'), fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim());

  // 오선 악보 인식: homr 파이썬 코드 + 인공지능 모델 3개 + ONNX Runtime Web
  fs.cpSync(path.join(MOBILE, 'py'), path.join(WWW, 'py'), { recursive: true, filter: (src) => !src.includes('__pycache__') });
  const pyFiles = [];
  const walkPy = (d, rel) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const r = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) walkPy(path.join(d, e.name), r); else if (/\.(py|json)$/.test(e.name)) pyFiles.push(r); } };
  walkPy(path.join(MOBILE, 'py'), '');
  fs.writeFileSync(path.join(WWW, 'py', 'homr-files.json'), JSON.stringify(pyFiles));
  fs.cpSync(path.join(MOBILE, 'models'), path.join(WWW, 'models'), { recursive: true });
  fs.mkdirSync(path.join(WWW, 'vendor/ort'), { recursive: true });
  for (const f of ORT_FILES) fs.copyFileSync(path.join(MOBILE, 'node_modules/onnxruntime-web/dist', f), path.join(WWW, 'vendor/ort', f));

  let total = 0;
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else total += fs.statSync(p).size; } };
  walk(WWW);
  console.log(`✔ 준비 완료 — ${(total / 1048576).toFixed(0)}MB (버전 ${fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim()})`);
}

main().catch((e) => { console.error(`✖ ${e.message}`); process.exit(1); });
