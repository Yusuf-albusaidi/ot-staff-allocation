// Website edition: the same app with no server. The server code (routes, rules, roster
// reading, Excel) runs inside the browser on an SQLite database kept in this browser's
// storage (IndexedDB). Nothing is sent anywhere: the roster PDF is read on this computer.
import initSqlJs from 'sql.js/dist/sql-wasm-browser.js';
import { zipSync, unzipSync } from 'fflate';
import { GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { Buffer } from 'buffer';
import { setSqlJs, currentDb } from './shims/sqlite.js';
import { loadFiles, allFiles } from './shims/fs.js';
import { openDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createSession, ROLES } from '../server/auth.js';
import * as store from './store.js';

const DB_FILE = '/data/ot.db';
const asset = (f) => new URL(f, document.baseURI).href;

async function start() {
  GlobalWorkerOptions.workerSrc = asset('pdf.worker.min.mjs');
  const SQL = await initSqlJs({ locateFile: (f) => asset(f) });
  const saved = await store.load();
  setSqlJs(SQL, saved.db);
  loadFiles(saved.files, () => save());

  const db = openDb(DB_FILE);
  const handler = createApp(db, {});
  // one local administrator: this browser is the only user, no password
  let user = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
  if (!user) {
    const at = new Date().toISOString();
    db.prepare('INSERT INTO users(username, display_name, role, password_hash, active, created_at, updated_at) VALUES (?,?,?,?,1,?,?)')
      .run('admin', 'This browser', ROLES[0], '!', at, at);
    user = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
  }
  const { token } = createSession(db, user.id);
  await save();

  // the page talks to "/api/…" as it does to the hospital server; answer those here
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (!url.startsWith('/api/')) return realFetch(input, init);
    const response = await call(handler, url, init, token);
    if ((init.method || 'GET') !== 'GET') await save();
    return response;
  };

  window.OT_WEB = { download, restore, erase };
  await import('../public/js/app.js');
}

/** one request through the app's own request handler */
async function call(handler, url, init, token) {
  const headers = { cookie: `ot_session=${token}` };
  for (const [k, v] of Object.entries(init.headers || {})) headers[k.toLowerCase()] = v;
  let body = init.body;
  if (body instanceof Blob) body = Buffer.from(await body.arrayBuffer());
  else if (body instanceof ArrayBuffer) body = Buffer.from(body);
  else if (typeof body === 'string') body = Buffer.from(body, 'utf8');
  else body = Buffer.alloc(0);
  const listeners = {};
  const req = {
    method: init.method || 'GET',
    url,
    headers,
    on(ev, fn) {
      listeners[ev] = fn;
      if (ev === 'end') queueMicrotask(() => { if (body.length && listeners.data) listeners.data(body); fn(); });
      return req;
    },
    destroy() {},
  };
  return new Promise((resolve) => {
    const out = { status: 200, headers: {} };
    const res = {
      writeHead(status, h = {}) { out.status = status; Object.assign(out.headers, h); return res; },
      setHeader(k, v) { out.headers[k] = v; },
      end(payload) {
        const h = new Headers();
        for (const [k, v] of Object.entries(out.headers)) if (k.toLowerCase() !== 'set-cookie') h.set(k, String(v));
        resolve(new Response(out.status === 204 || out.status === 304 ? null : payload, { status: out.status, headers: h }));
      },
    };
    handler(req, res);
  });
}

async function save() {
  const db = currentDb();
  if (db) await store.save({ db: db.export(), files: allFiles() });
}

const stamp = () => new Date().toISOString().slice(0, 10);

/** Download all data as a .zip laid out like the hospital server's data folder. */
async function download() {
  await save();
  const entries = { 'ot.db': currentDb().export() };
  for (const [p, data] of allFiles()) entries[p.replace(/^\/data\//, '')] = data;
  const blob = new Blob([zipSync(entries)], { type: 'application/zip' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `ot-allocation-data-${stamp()}.zip`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/** Replace the data in this browser with a downloaded .zip (or a server's ot.db). */
async function restore(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let db = null;
  const files = [];
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    for (const [name, data] of Object.entries(unzipSync(bytes))) {
      if (name === 'ot.db') db = data;
      else if (/^uploads\/[\w.-]+\.pdf$/.test(name)) files.push([`/data/${name}`, data]);
    }
  } else if (new TextDecoder().decode(bytes.subarray(0, 15)) === 'SQLite format 3') {
    db = bytes;
  }
  if (!db) throw new Error('This file is not a data download from this app.');
  await store.save({ db, files });
  location.reload();
}

/** Delete everything kept in this browser. */
async function erase() {
  await store.clear();
  location.reload();
}

start().catch((e) => {
  document.getElementById('main').textContent = `The app could not start in this browser: ${e.message}`;
  throw e;
});
