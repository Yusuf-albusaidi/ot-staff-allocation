// The browser scripts are not imported by the other tests: at least check they parse.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'js');

for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
  test(`public/js/${f} parses`, () => {
    assert.doesNotThrow(() => execFileSync(process.execPath, ['--check', path.join(dir, f)], { stdio: 'pipe' }));
  });
}
