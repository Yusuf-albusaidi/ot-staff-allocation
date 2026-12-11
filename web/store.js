// Keeps the website edition's data in this browser (IndexedDB): the database file and the
// uploaded roster PDFs. Each browser has its own copy; nothing is uploaded anywhere.
const DB_NAME = 'ot-allocation';
const STORE = 'data';

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run(mode, fn) {
  const idb = await open();
  try {
    return await new Promise((resolve, reject) => {
      const t = idb.transaction(STORE, mode);
      const out = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(out && 'result' in out ? out.result : undefined);
      t.onerror = () => reject(t.error);
    });
  } finally {
    idb.close();
  }
}

export async function load() {
  try {
    const saved = await run('readonly', (s) => s.get('state'));
    return saved || { db: null, files: [] };
  } catch {
    return { db: null, files: [] }; // storage blocked (e.g. a private window): start empty
  }
}

export async function save(state) {
  try {
    await run('readwrite', (s) => s.put(state, 'state'));
  } catch {
    /* storage blocked: the data lasts until the page is closed */
  }
}

export const clear = () => run('readwrite', (s) => s.clear());
