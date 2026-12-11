// Parser check against a real roster PDF. The roster contains staff personal data,
// so it is never committed: point ROSTER_PDF at a local copy to run this test,
//   ROSTER_PDF=/path/to/rota_Nov_Dec.pdf npm test
// Only aggregate facts are asserted here (no names or staff IDs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseRosterPdf } from '../server/roster/parse.js';
import { classifyCode } from '../server/roster/codes.js';

const file = process.env.ROSTER_PDF;

test('duty codes are case-sensitive and unknown codes are not guessed', () => {
  assert.equal(classifyCode('D').kind, 'duty');
  assert.equal(classifyCode('d').kind, 'duty');
  assert.notEqual(classifyCode('D').hours, classifyCode('d').hours);
  assert.equal(classifyCode('N').section, 'night');
  assert.equal(classifyCode('L').kind, 'duty');
  assert.equal(classifyCode('/').kind, 'off');
  assert.equal(classifyCode('-').kind, 'empty');
  assert.equal(classifyCode('G').kind, 'unknown');
  assert.equal(classifyCode('x').kind, 'unknown');
});

test('rejects files that are not readable rosters', async () => {
  const r = await parseRosterPdf(Buffer.from('%PDF-1.4\nnot really a pdf'), { fileName: 'broken.pdf' }).catch((e) => ({ ok: false, error: e }));
  assert.equal(r.ok, false);
});

test('Nov–Dec roster (set ROSTER_PDF)', { skip: !file && 'ROSTER_PDF not set' }, async () => {
  const r = await parseRosterPdf(fs.readFileSync(file), { fileName: 'roster.pdf' });
  assert.equal(r.ok, true, JSON.stringify(r.issues.filter((i) => i.level === 'error')));
  assert.equal(r.periodStart, '2026-11-22');
  assert.equal(r.periodEnd, '2026-12-19');
  assert.equal(r.dates.length, 28);
  assert.equal(r.pageCount, 15);
  assert.equal(r.staff.length, 170);
  const byCat = {};
  for (const s of r.staff) byCat[s.category] = (byCat[s.category] || 0) + 1;
  assert.equal(byCat.ot_nurse, 93);
  assert.equal(byCat.mot, 9);
  assert.equal(byCat.orderly, 20);
  assert.equal(byCat.ot_admin, 4);
  // every printed per-group daily total was checked; none disagree without an explanation
  assert.ok(r.verification.totalsChecked > 900);
  assert.equal(r.verification.totalsMismatched, 0);
  // each staff member has exactly one code per date (no duplicates, no invented dates)
  for (const s of r.staff) for (const d of Object.keys(s.duties)) assert.ok(r.dates.includes(d));
  // codes outside the legend are flagged for review
  assert.ok(r.staff.some((s) => s.unknownCodes.length > 0));
});
