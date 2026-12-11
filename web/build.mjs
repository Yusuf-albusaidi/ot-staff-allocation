// Builds the website edition into site/ (for GitHub Pages or any static web host):
// the page, styles and assets from public/, one bundle with the app and the server code
// (Node parts replaced by the browser stand-ins in web/shims/), SQLite (WebAssembly) and
// the PDF reader's worker.  Usage: npm run build:web
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'site');
const shim = (f) => path.join(ROOT, 'web', 'shims', f);

const SHIMS = {
  'node:sqlite': shim('sqlite.js'),
  'node:fs': shim('fs.js'),
  'node:path': shim('path.js'),
  'node:url': shim('url.js'),
  'node:crypto': shim('crypto.js'),
  'node:zlib': shim('zlib.js'),
};

const browserParts = {
  name: 'browser-parts',
  setup(b) {
    // Node built-ins → browser stand-ins
    b.onResolve({ filter: /^node:/ }, (args) => {
      if (SHIMS[args.path]) return { path: SHIMS[args.path] };
      return { errors: [{ text: `${args.path} is not available in the website edition (imported by ${args.importer})` }] };
    });
    // the page imports shared modules as "/shared/…" (served by the hospital server)
    b.onResolve({ filter: /^\/shared\// }, (args) => ({ path: path.join(ROOT, args.path) }));
    // automatic server backups → download / restore in the browser
    b.onResolve({ filter: /\/backup\.js$/ }, (args) => (args.importer.includes(`${path.sep}server${path.sep}`) ? { path: shim('backup.js') } : undefined));
  },
};

fs.rmSync(OUT, { recursive: true, force: true });
fs.cpSync(path.join(ROOT, 'public'), OUT, { recursive: true });
fs.rmSync(path.join(OUT, 'js'), { recursive: true, force: true });

await build({
  entryPoints: { app: path.join(ROOT, 'web', 'main.js') },
  outdir: path.join(OUT, 'js'),
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  sourcemap: false,
  inject: [shim('node.js')],
  plugins: [browserParts],
  logLevel: 'warning',
  legalComments: 'linked',
});

// SQLite (WebAssembly) and the PDF reader's worker, next to the page
fs.copyFileSync(path.join(ROOT, 'node_modules/sql.js/dist/sql-wasm-browser.wasm'), path.join(OUT, 'sql-wasm-browser.wasm'));
fs.copyFileSync(path.join(ROOT, 'node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs'), path.join(OUT, 'pdf.worker.min.mjs'));
// GitHub Pages cannot send security headers: the page carries the policy itself. As on
// the hospital server, nothing may be loaded from or sent to another site (connect-src
// 'self'); SQLite needs 'wasm-unsafe-eval'. Framing stays allowed, for embedding.
const CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'";
const html = fs.readFileSync(path.join(OUT, 'index.html'), 'utf8')
  .replace('<html lang="en">', '<html lang="en" data-edition="web">')
  .replace('<meta charset="utf-8">', `<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${CSP}">`);
fs.writeFileSync(path.join(OUT, 'index.html'), html);
fs.writeFileSync(path.join(OUT, '.nojekyll'), '');
console.log(`Website edition built in ${path.relative(ROOT, OUT)}/`);
