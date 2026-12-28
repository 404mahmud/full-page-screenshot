// Tiny IndexedDB wrapper shared by the service worker and the preview page.
// Captures can be tens of megabytes, too big for chrome.storage or messages,
// so the pieces are stored here as Blobs and the preview page reads them by id.

const DB_NAME = 'full-page-screenshot';
const STORE = 'captures';
const KEEP_LATEST = 5;

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function run(mode, fn) {
  return open().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const result = fn(tx.objectStore(STORE));
        tx.oncomplete = () => {
          db.close();
          resolve(result && 'result' in result ? result.result : undefined);
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error);
        };
      })
  );
}

export function saveCapture(record) {
  return run('readwrite', (store) => store.put(record));
}

export function getCapture(id) {
  return run('readonly', (store) => store.get(id));
}

export function deleteCapture(id) {
  return run('readwrite', (store) => store.delete(id));
}

// Newest first, without the image pieces.
export async function listCaptures() {
  const all = (await run('readonly', (store) => store.getAll())) || [];
  return all
    .map(({ id, title, url, createdAt }) => ({ id, title, url, createdAt }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

// Delete everything except the newest few captures.
export async function pruneCaptures() {
  const keys = await run('readonly', (store) => store.getAllKeys());
  if (!keys || keys.length <= KEEP_LATEST) return;
  // Ids start with a timestamp, so sorting them sorts by age.
  const old = keys.sort().slice(0, keys.length - KEEP_LATEST);
  await run('readwrite', (store) => old.forEach((k) => store.delete(k)));
}
