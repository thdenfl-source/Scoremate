// 스코어메이트 — 브라우저 안 저장소 (IndexedDB): 자동 저장·복구, 악보 보관함
const DB_NAME = 'scoremate';
const DB_VER = 1;
let dbp = null;

function db() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VER);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
        if (!d.objectStoreNames.contains('library')) d.createObjectStore('library', { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbp;
}

async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    const st = t.objectStore(store);
    let out;
    Promise.resolve(fn(st)).then((r) => { out = r; });
    t.oncomplete = () => resolve(out?.result ?? out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export async function kvGet(key) {
  try {
    return await tx('kv', 'readonly', (st) => st.get(key));
  } catch (e) { return null; }
}

export async function kvSet(key, value) {
  try { await tx('kv', 'readwrite', (st) => st.put(value, key)); return true; } catch (e) { return false; }
}

export async function kvDel(key) {
  try { await tx('kv', 'readwrite', (st) => st.delete(key)); } catch (e) { /* 무시 */ }
}

// ── 악보 보관함 ──
async function localList() {
  try {
    const all = await tx('library', 'readonly', (st) => st.getAll());
    return (all || []).map(({ score, ...meta }) => meta).sort((a, b) => b.updatedAt - a.updatedAt);
  } catch (e) { return []; }
}
async function localGet(id) {
  try { return await tx('library', 'readonly', (st) => st.get(id)); } catch (e) { return null; }
}
async function localPut(item) {
  try { await tx('library', 'readwrite', (st) => st.put(item)); return true; } catch (e) { return false; }
}
async function localDel(id) {
  try { await tx('library', 'readwrite', (st) => st.delete(id)); } catch (e) { /* 무시 */ }
}

// ───── 보관함: 이 컴퓨터(스코어메이트 서버)에 저장해서 Mac·아이패드가 같은 목록을 씀 ─────
// 서버에 닿지 않으면 브라우저 안(IndexedDB)에만 저장했다가, 다음에 연결되면 올려 보냄
let migrated = false;
async function srv(method, path = '', body) {
  const r = await fetch(`api/lib${path}`, {
    method, cache: 'no-store',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
async function migrateLocal(serverList) {
  if (migrated) return;
  migrated = true;
  const have = new Map(serverList.map((x) => [x.id, x.updatedAt || 0]));
  const local = await localList();
  for (const m of local) {
    if ((have.get(m.id) ?? -1) >= (m.updatedAt || 0)) continue;
    const item = await localGet(m.id);
    if (item) { try { await srv('PUT', `/${encodeURIComponent(item.id)}`, item); } catch (e) { /* 다음에 */ } }
  }
}
export let libWhere = 'local';
export async function libListShared() {
  try {
    let list = await srv('GET');
    if (!migrated) { await migrateLocal(list); list = await srv('GET'); }
    libWhere = 'server';
    return list;
  } catch (e) { libWhere = 'local'; return localList(); }
}
export async function libGetShared(id) {
  try { return await srv('GET', `/${encodeURIComponent(id)}`); } catch (e) { return localGet(id); }
}
export async function libPutShared(item) {
  const ok = await localPut(item); // 오프라인 대비 사본
  try { await srv('PUT', `/${encodeURIComponent(item.id)}`, item); libWhere = 'server'; return true; } catch (e) { return ok; }
}
export async function libDelShared(id) {
  await localDel(id);
  try { await srv('DELETE', `/${encodeURIComponent(id)}`); } catch (e) { /* 무시 */ }
}

export { libListShared as libList, libGetShared as libGet, libPutShared as libPut, libDelShared as libDel };
