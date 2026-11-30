// Where runs of the model check are kept between visits: this browser's IndexedDB (the web app's
// site, or the extension's own). One run per set, provider and model (check/run.js runKey).
const DB = "gytakusub-check", STORE = "runs";

function open() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx(mode, fn) {
  const db = await open();
  try {
    return await new Promise((res, rej) => {
      const t = db.transaction(STORE, mode), q = fn(t.objectStore(STORE));
      t.oncomplete = () => res(q?.result);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  } finally { db.close(); }
}
export const loadRun = (key) => tx("readonly", (s) => s.get(key));
export const saveRun = (key, run) => tx("readwrite", (s) => s.put(run, key));
export const deleteRun = (key) => tx("readwrite", (s) => s.delete(key));
