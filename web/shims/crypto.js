// Browser stand-in for node:crypto: SHA-256, scrypt, random bytes (pure JS, synchronous,
// like the Node calls it replaces). Nothing leaves the browser.
import { sha256 } from '@noble/hashes/sha2.js';
import { scrypt } from '@noble/hashes/scrypt.js';
import { Buffer } from 'buffer';

const bytes = (d) => (typeof d === 'string' ? new TextEncoder().encode(d) : new Uint8Array(d));

export function createHash(alg) {
  if (alg !== 'sha256') throw new Error(`Hash ${alg} is not available in the browser.`);
  const h = sha256.create();
  return {
    update(d) {
      h.update(bytes(d));
      return this;
    },
    digest(enc) {
      const out = Buffer.from(h.digest());
      return enc ? out.toString(enc) : out;
    },
  };
}

export function randomBytes(n) {
  const a = new Uint8Array(n);
  globalThis.crypto.getRandomValues(a);
  return Buffer.from(a);
}

export function scryptSync(password, salt, keylen, { N = 16384, r = 8, p = 1 } = {}) {
  return Buffer.from(scrypt(bytes(password), bytes(salt), { N, r, p, dkLen: keylen }));
}

export function timingSafeEqual(a, b) {
  if (a.length !== b.length) throw new RangeError('Input buffers must have the same length');
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export default { createHash, randomBytes, scryptSync, timingSafeEqual };
