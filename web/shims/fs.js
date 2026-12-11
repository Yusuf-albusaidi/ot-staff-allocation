// Browser stand-in for node:fs: files (uploaded roster PDFs) are kept in memory and saved
// in the browser's storage by web/main.js. Only the calls the server code makes.
import { Buffer } from 'buffer';

const files = new Map();
let onChange = () => {};

/** Called at start-up with the saved files ([path, Uint8Array] pairs) and a save callback. */
export function loadFiles(entries, changed) {
  files.clear();
  for (const [p, data] of entries || []) files.set(p, new Uint8Array(data));
  onChange = changed || (() => {});
}

export const allFiles = () => [...files.entries()];

const notFound = (p) => Object.assign(new Error(`ENOENT: no such file, '${p}'`), { code: 'ENOENT' });

const fs = {
  mkdirSync() {},
  existsSync: (p) => files.has(p),
  statSync(p) {
    if (!files.has(p)) throw notFound(p);
    return { isFile: () => true, size: files.get(p).length, mtime: new Date() };
  },
  readFileSync(p) {
    if (!files.has(p)) throw notFound(p);
    return Buffer.from(files.get(p));
  },
  writeFileSync(p, data) {
    files.set(p, typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data));
    onChange();
  },
  unlinkSync(p) {
    files.delete(p);
    onChange();
  },
  readdirSync: () => [],
};

export default fs;
