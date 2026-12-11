// Small browser stand-ins for node:path and node:url (POSIX paths only), and the
// process / Buffer globals the server code reads.
import { Buffer } from 'buffer';

const normalize = (p) => {
  const abs = p.startsWith('/');
  const out = [];
  for (const part of p.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return (abs ? '/' : '') + out.join('/');
};

export const path = {
  sep: '/',
  join: (...parts) => normalize(parts.filter(Boolean).join('/')),
  resolve: (...parts) => {
    let p = '';
    for (const part of parts) p = part.startsWith('/') ? part : `${p}/${part}`;
    return normalize(p.startsWith('/') ? p : `/${p}`);
  },
  dirname: (p) => normalize(p).split('/').slice(0, -1).join('/') || '/',
  basename: (p) => normalize(p).split('/').pop(),
  extname: (p) => {
    const b = normalize(p).split('/').pop();
    const i = b.lastIndexOf('.');
    return i > 0 ? b.slice(i) : '';
  },
};

export const url = {
  fileURLToPath: (u) => new URL(String(u)).pathname,
};

// one local user: the session lasts a year instead of a working day
export const process = { env: { OT_SESSION_HOURS: String(24 * 365) }, cwd: () => '/', platform: 'browser' };
// the Buffer polyfill lacks Node's "base64url" encoding (used for session tokens)
const toString = Buffer.prototype.toString;
Buffer.prototype.toString = function (enc, ...rest) {
  if (enc === 'base64url') return toString.call(this, 'base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return toString.call(this, enc, ...rest);
};
export { Buffer };
