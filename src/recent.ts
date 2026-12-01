/** File aperti di recente, salvati in IndexedDB per riaprirli senza passare da File. */

export interface RecentEntry {
  key: string;
  name: string;
  size: number;
  date: number;
}

const DB = 'ifc-viewer';
const STORE = 'files';
const MAX_FILES = 6;
const MAX_BYTES = 300 * 1024 * 1024;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function done(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function listRecent(): Promise<RecentEntry[]> {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).getAll();
    const all: any[] = await new Promise((res, rej) => {
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
    return all
      .map(({ key, name, size, date }) => ({ key, name, size, date }))
      .sort((a, b) => b.date - a.date);
  } catch {
    return [];
  }
}

/**
 * Salva una copia del file. IndexedDB clona i dati in modo sincrono durante put(),
 * quindi dopo il ritorno il buffer può essere trasferito al worker.
 */
export function saveRecent(name: string, data: ArrayBuffer): Promise<void> {
  const key = `${name}|${data.byteLength}`;
  return openDb()
    .then((db) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put({ key, name, size: data.byteLength, date: Date.now(), data });
      return done(tx).then(() => prune(db));
    })
    .catch((e) => console.warn('Impossibile salvare tra i recenti', e));
}

async function prune(db: IDBDatabase) {
  const items = await listRecent();
  let total = 0;
  const remove: string[] = [];
  items.forEach((it, i) => {
    total += it.size;
    if (i >= MAX_FILES || (i > 0 && total > MAX_BYTES)) remove.push(it.key);
  });
  if (!remove.length) return;
  const tx = db.transaction(STORE, 'readwrite');
  for (const k of remove) tx.objectStore(STORE).delete(k);
  await done(tx);
}

export async function loadRecent(key: string): Promise<{ name: string; data: ArrayBuffer } | null> {
  const db = await openDb();
  const tx = db.transaction(STORE, 'readwrite');
  const store = tx.objectStore(STORE);
  const req = store.get(key);
  const item: any = await new Promise((res, rej) => {
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
  if (!item) return null;
  item.date = Date.now();
  store.put(item);
  await done(tx);
  return { name: item.name, data: item.data };
}

export async function deleteRecent(key: string) {
  const db = await openDb();
  const tx = db.transaction(STORE, 'readwrite');
  tx.objectStore(STORE).delete(key);
  await done(tx);
}
