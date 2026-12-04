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
let listFailed = false;
async function srv(method, path = '', body) {
  const r = await fetch(`api/lib${path}`, {
    method, cache: 'no-store',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
// 작은 id 목록 (localStorage — 막혀 있으면 조용히 넘어감)
// sm.libPending: 서버에 못 올린(이 기기 사본이 더 새) 악보 / sm.libDeleted: 이 기기에서 지웠지만 서버에서 아직 못 지운 악보
function idSet(key) {
  const read = () => { try { return new Set(JSON.parse(localStorage.getItem(key) || '[]')); } catch (e) { return new Set(); } };
  const write = (set) => { try { localStorage.setItem(key, JSON.stringify([...set])); } catch (e) { /* 무시 */ } };
  return {
    all: read,
    add: (id) => { const s = read(); if (!s.has(id)) { s.add(id); write(s); } },
    del: (id) => { const s = read(); if (s.delete(id)) write(s); },
  };
}
const pending = idSet('sm.libPending');
const deleted = idSet('sm.libDeleted');
const putSrv = (item) => srv('PUT', `/${encodeURIComponent(item.id)}`, item);

// 서버와 맞추기: 못 지운 것 지우기, 못 올린(더 새) 사본 올리기. 바뀐 게 있으면 true
async function migrateLocal(serverList) {
  migrated = true;
  let changed = false;
  const have = new Map(serverList.map((x) => [x.id, x.updatedAt || 0]));
  for (const id of deleted.all()) {
    if (!have.has(id)) { deleted.del(id); continue; }
    try { await srv('DELETE', `/${encodeURIComponent(id)}`); deleted.del(id); changed = true; } catch (e) { /* 다음에 */ }
  }
  // 처음 한 번: 예전 방식대로 서버보다 새 사본(서버에 없는 것 포함)을 올릴 목록에 넣음
  let first = false;
  try { first = !localStorage.getItem('sm.libPendingInit'); localStorage.setItem('sm.libPendingInit', '1'); } catch (e) { first = true; }
  if (first) {
    for (const m of await localList()) if ((have.get(m.id) ?? -1) < (m.updatedAt || 0)) pending.add(m.id);
  }
  const gone = deleted.all();
  for (const id of pending.all()) {
    if (gone.has(id)) { pending.del(id); continue; }
    const item = await localGet(id);
    if (!item || (have.get(id) ?? -1) >= (item.updatedAt || 0)) { pending.del(id); continue; }
    try { await putSrv(item); pending.del(id); changed = true; } catch (e) { /* 다음에 */ }
  }
  return changed;
}
export let libWhere = 'local';
export async function libListShared() {
  try {
    let list = await srv('GET');
    // 처음이거나, 지난번에 서버에 못 닿았거나, 올릴·지울 것이 남았으면 다시 맞춤
    if (!migrated || listFailed || pending.all().size || deleted.all().size) {
      listFailed = false;
      if (await migrateLocal(list)) list = await srv('GET');
    }
    const gone = deleted.all();
    libWhere = 'server';
    return gone.size ? list.filter((x) => !gone.has(x.id)) : list;
  } catch (e) { listFailed = true; libWhere = 'local'; return localList(); }
}
// 서버 사본과 이 기기 사본 중 더 새 것 (이 기기 것이 새면 서버에도 올려 둠)
export async function libGetShared(id) {
  const local = await localGet(id);
  let remote;
  try { remote = await srv('GET', `/${encodeURIComponent(id)}`); } catch (e) { return local; }
  if (local && (local.updatedAt || 0) > (remote?.updatedAt || 0)) {
    putSrv(local).then(() => pending.del(id), () => pending.add(id));
    return local;
  }
  return remote;
}
export async function libPutShared(item) {
  const ok = await localPut(item); // 오프라인 대비 사본
  deleted.del(item.id);
  try { await putSrv(item); pending.del(item.id); libWhere = 'server'; return true; } catch (e) { if (ok) pending.add(item.id); return ok; }
}
export async function libDelShared(id) {
  await localDel(id);
  pending.del(id);
  deleted.add(id);
  try { await srv('DELETE', `/${encodeURIComponent(id)}`); deleted.del(id); } catch (e) { /* 다음 목록 때 다시 */ }
}

export { libListShared as libList, libGetShared as libGet, libPutShared as libPut, libDelShared as libDel };
