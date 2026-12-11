// Deterministic duty-roster PDF parser.
//
// Reads the text layer of the hospital roster PDF (no OCR, nothing sent to any
// external service) and uses the x/y position of every text item:
//   * the rotated day labels ("22 Sun", "23 Mon", ...) define the day columns;
//   * the roster period ("Roster Dates: 22-Nov-2026 - 19-Dec-2026") defines the
//     exact dates. Every column label is checked against that period (day of
//     month AND weekday); any disagreement is reported as an error. Dates are
//     never taken from the file name or the upload date.
//   * section headings give the staff department / specialty;
//   * the shaded label above each "Total of D/E/N/d/e/n" block names the staff
//     group (Scrubs, Anaesthesia/RR, Endoscopy, Medical Orderly, ...);
//   * the printed totals are recomputed from the parsed cells and compared, which
//     proves (or disproves) that every cell was read correctly.
// Anything uncertain is reported in `issues` instead of being guessed.

import crypto from 'node:crypto';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { classifyCode } from './codes.js';
import { DEFAULT_GROUP_RULES } from '../../shared/defaults.js';

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_LABEL = /^(\d{1,2})\s*(Sun|Mon|Tue|Wed|Thu|Fri|Sat)$/i;

export { DEFAULT_GROUP_RULES };

export const CATEGORY_LABELS = {
  ot_nurse: 'OT nurse (scrub)',
  ot_admin: 'OT management / admin',
  anaesthesia: 'Anaesthesia / Recovery',
  mot: 'MOT – Endoscopy',
  orderly: 'Medical orderly',
  unknown: 'Unknown – needs verification',
};

export function categoryFor(label, rules = DEFAULT_GROUP_RULES) {
  if (!label) return 'unknown';
  for (const r of rules) {
    if (!r || !r.pattern) continue;
    let re;
    try {
      re = new RegExp(r.pattern, 'i');
    } catch {
      re = null; // an invalid pattern is matched as plain text
    }
    if (re ? re.test(label) : label.toLowerCase().includes(String(r.pattern).toLowerCase())) return r.category;
  }
  return 'unknown';
}

function isoDate(d) {
  return d.toISOString().slice(0, 10);
}

function parseDayMonYear(s) {
  const m = /^(\d{1,2})[-\s/]([A-Za-z]{3})[A-Za-z]*[-\s/](\d{4})$/.exec(s.trim());
  if (!m) return null;
  const mon = MONTHS[m[2].toLowerCase()];
  if (mon === undefined) return null;
  const d = new Date(Date.UTC(Number(m[3]), mon, Number(m[1])));
  if (d.getUTCDate() !== Number(m[1])) return null; // e.g. 31-Feb
  return d;
}

function toItems(textContent) {
  const out = [];
  for (const it of textContent.items) {
    const str = (it.str || '').trim();
    if (!str) continue;
    const [a, b, , , e, f] = it.transform;
    const rotated = Math.abs(b) > Math.abs(a);
    const h = it.height || Math.hypot(a, b);
    let cx, cy;
    if (rotated) {
      // text running bottom-to-top: glyphs sit to the left of the origin
      cx = e - h / 2;
      cy = f + it.width / 2;
    } else {
      cx = e + it.width / 2;
      cy = f + h / 2;
    }
    out.push({ str, rawStr: it.str, x: e, y: f, w: it.width, h, cx, cy, rotated });
  }
  return out;
}

// A run such as "ML ML" can span two neighbouring cells. Split it into one item
// per token, placing each token by its character offset in the run. Only used
// for runs that start inside the day columns (names are never split).
function splitRun(it) {
  const raw = it.rawStr || it.str;
  if (it.rotated || !/\S\s+\S/.test(raw.trim())) return [it];
  const perChar = it.w / Math.max(raw.length, 1);
  const out = [];
  const re = /\S+/g;
  let m;
  while ((m = re.exec(raw))) {
    const x = it.x + m.index * perChar;
    const w = m[0].length * perChar;
    out.push({ ...it, str: m[0], rawStr: m[0], x, w, cx: x + w / 2 });
  }
  return out;
}

function groupLines(items) {
  const sorted = [...items].sort((p, q) => q.cy - p.cy || p.x - q.x);
  const lines = [];
  for (const it of sorted) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.cy - it.cy) <= 4) {
      last.items.push(it);
    } else {
      lines.push({ cy: it.cy, items: [it] });
    }
  }
  for (const l of lines) l.items.sort((p, q) => p.x - q.x);
  return lines;
}

/**
 * Parse a roster PDF.
 * @param {Buffer|Uint8Array} buffer
 * @param {{groupRules?: Array, fileName?: string}} [opts]
 */
export async function parseRosterPdf(buffer, opts = {}) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const fileHash = crypto.createHash('sha256').update(bytes).digest('hex');
  const issues = [];
  const issue = (level, message, extra = {}) => issues.push({ level, message, ...extra });

  let doc;
  try {
    doc = await getDocument({
      data: new Uint8Array(bytes), // pdfjs takes ownership of the buffer
      verbosity: 0,
      isEvalSupported: false,
      disableFontFace: true,
      useSystemFonts: false,
    }).promise;
  } catch (err) {
    return { ok: false, fileHash, issues: [{ level: 'error', message: `The file could not be read as a PDF (${err.message}).` }] };
  }

  const groupRules = opts.groupRules || DEFAULT_GROUP_RULES;
  let rosterTitle = null;
  let periodStart = null;
  let periodEnd = null;
  let dates = null; // ISO dates of the day columns
  const rows = []; // raw staff rows (before merging duplicates)
  const groups = [];
  let current = null;
  let totalsTarget = null;
  let textFound = false;

  const newGroup = (opening) => {
    const g = {
      index: groups.length, openingHeading: opening || null, heading: opening || null,
      label: null, closed: false, hasTotals: false, totals: {}, rowIdx: [], pages: new Set(),
    };
    groups.push(g);
    return g;
  };

  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const items = toItems(await page.getTextContent());
    page.cleanup();
    if (items.length) textFound = true;

    // --- title block (roster name + period) -------------------------------
    const lines = groupLines(items.filter((i) => !i.rotated));
    for (const l of lines) {
      const text = l.items.map((i) => i.str).join(' ').replace(/\s+/g, ' ');
      const mPeriod = /Roster Dates\s*:?\s*(\d{1,2}[-\s/][A-Za-z]{3,9}[-\s/]\d{4})\s*[-–to]+\s*(\d{1,2}[-\s/][A-Za-z]{3,9}[-\s/]\d{4})/i.exec(text);
      if (mPeriod) {
        const s = parseDayMonYear(mPeriod[1]);
        const e = parseDayMonYear(mPeriod[2]);
        if (!s || !e) {
          issue('error', `Roster period "${mPeriod[0]}" on page ${p} could not be read as dates.`, { page: p });
        } else if (periodStart && (isoDate(s) !== periodStart || isoDate(e) !== periodEnd)) {
          issue('error', `Page ${p} states a different roster period (${isoDate(s)} to ${isoDate(e)}) from page 1 (${periodStart} to ${periodEnd}).`, { page: p });
        } else {
          periodStart = isoDate(s);
          periodEnd = isoDate(e);
        }
      }
      const mTitle = /Duty Roster\s*:\s*(.+)$/i.exec(text);
      if (mTitle && !rosterTitle) rosterTitle = mTitle[1].trim();
    }

    // --- day columns --------------------------------------------------------
    const dayLabels = items.filter((i) => i.rotated && DAY_LABEL.test(i.str)).sort((a, b) => a.cx - b.cx);
    if (!dayLabels.length) {
      if (items.length) issue('warning', `Page ${p} has no day columns and was skipped.`, { page: p });
      continue;
    }
    const centers = dayLabels.map((d) => d.cx);
    const spacing = centers.length > 1 ? (centers[centers.length - 1] - centers[0]) / (centers.length - 1) : 18;
    const half = spacing / 2;
    const firstLeft = centers[0] - half;
    const lastRight = centers[centers.length - 1] + half;
    const headerBottom = Math.min(...dayLabels.map((d) => d.y)) - 3;
    const colLabels = dayLabels.map((d) => d.str.replace(/\s+/g, ' '));

    if (!dates) {
      if (!periodStart) {
        issue('error', 'The roster period ("Roster Dates: … - …") was not found on the first page, so the dates of the day columns cannot be determined. The file was not imported.');
        return finish();
      }
      const start = new Date(periodStart + 'T00:00:00Z');
      const end = new Date(periodEnd + 'T00:00:00Z');
      const nDays = Math.round((end - start) / 86400000) + 1;
      if (nDays !== colLabels.length) {
        issue('error', `The roster period ${periodStart} to ${periodEnd} has ${nDays} days but the table has ${colLabels.length} day columns.`);
      }
      dates = [];
      for (let i = 0; i < colLabels.length; i++) {
        const d = new Date(start.getTime() + i * 86400000);
        dates.push(isoDate(d));
      }
    }
    if (colLabels.length !== dates.length) {
      issue('error', `Page ${p} has ${colLabels.length} day columns; page 1 has ${dates.length}.`, { page: p });
    }
    colLabels.forEach((lab, i) => {
      const m = DAY_LABEL.exec(lab);
      if (!dates[i]) return;
      const d = new Date(dates[i] + 'T00:00:00Z');
      const okDay = Number(m[1]) === d.getUTCDate();
      const okWd = m[2].slice(0, 3).toLowerCase() === WEEKDAYS[d.getUTCDay()].toLowerCase();
      if (!okDay || !okWd) {
        issue('error', `Page ${p}: column ${i + 1} is labelled "${lab}" but the roster period gives ${WEEKDAYS[d.getUTCDay()]} ${dates[i]}.`, { page: p });
      }
    });

    const footer = items.find((i) => /^Prepared By/i.test(i.str));
    const footerTop = footer ? footer.cy + 4 : -Infinity;

    const colOf = (cx) => {
      if (cx < firstLeft || cx > lastRight) return -1;
      let best = -1;
      let bestD = Infinity;
      centers.forEach((c, i) => {
        const dd = Math.abs(c - cx);
        if (dd < bestD) { bestD = dd; best = i; }
      });
      return bestD <= half ? best : -1;
    };

    const body = groupLines(items.filter((i) => !i.rotated && i.cy < headerBottom && i.cy > footerTop));
    let prevStaffCy = null;
    let headingSinceLastRow = false;

    for (let li = 0; li < body.length; li++) {
      const line = body[li];
      const left = line.items.filter((i) => i.x < firstLeft - 2);
      const leftText = left.map((i) => i.str).join(' ').replace(/\s+/g, ' ').trim();
      const first = line.items[0];

      // totals line ("Total of D:")
      const mTot = /Total of\s*([A-Za-z]+)\s*:?/.exec(line.items.map((i) => i.str).join(' '));
      if (mTot) {
        const code = mTot[1];
        const vals = new Array(centers.length).fill(null);
        for (const it of line.items.flatMap(splitRun)) {
          if (!/^\d+$/.test(it.str)) continue;
          const c = colOf(it.cx);
          if (c >= 0) vals[c] = Number(it.str);
        }
        if (!totalsTarget) totalsTarget = current || newGroup(null);
        totalsTarget.totals[code] = (totalsTarget.totals[code] || new Array(centers.length).fill(null)).map((v, i) => (vals[i] ?? v));
        totalsTarget.hasTotals = true;
        totalsTarget.closed = true;
        continue;
      }
      totalsTarget = null;

      // staff row: starts with a numeric staff ID left of the name column
      if (/^\d{3,7}$/.test(first.str) && first.x < firstLeft - 60) {
        const staffId = first.str;
        const nameItems = line.items.filter((i) => i !== first && i.x < firstLeft - 2);
        const fullName = nameItems.map((i) => i.str).join(' ').replace(/\s+/g, ' ').trim();
        const cells = new Array(centers.length).fill('');
        const strays = [];
        const tail = [];
        for (const run of line.items) {
          if (run === first || nameItems.includes(run)) continue;
          for (const it of splitRun(run)) {
            if (it.cx > lastRight) { tail.push(it); continue; }
            const c = colOf(it.cx);
            if (c < 0) { strays.push(it.str); continue; }
            cells[c] = cells[c] ? `${cells[c]}${it.str}` : it.str;
          }
        }
        if (!current || current.closed) current = newGroup(null);
        current.pages.add(p);
        const nums = tail.map((i) => Number(i.str)).filter((v) => Number.isFinite(v));
        const row = {
          staffId, fullName, page: p, groupIndex: current.index,
          department: current.heading || null, cells,
          accumulated: nums.length >= 5 ? { totalHrs: nums[0], forH: nums[1], forS: nums[2], C: nums[3], Q: nums[4] } : null,
          flags: [],
        };
        if (!fullName) row.flags.push('Name could not be read.');
        if (strays.length) row.flags.push(`Unplaced text in row: ${strays.join(' ')}`);
        // a large vertical gap without a heading suggests a missing section heading
        if (prevStaffCy !== null && !headingSinceLastRow && prevStaffCy - line.cy > spacing * 1.7 + 8) {
          row.flags.push(`Row is separated from the "${row.department || 'previous'}" section by a gap with no heading; department needs verification.`);
          row.departmentUncertain = true;
        }
        prevStaffCy = line.cy;
        headingSinceLastRow = false;
        current.rowIdx.push(rows.length);
        rows.push(row);
        continue;
      }

      // any other text in the left area: a heading or a totals-group label
      if (!leftText || /^(ID|Emp Name)$/i.test(leftText)) continue;
      const next = body[li + 1];
      const nextIsTotals = next && /Total of/.test(next.items.map((i) => i.str).join(' '));
      if (nextIsTotals) {
        // label of the group the following totals belong to
        if (!current || current.closed) current = newGroup(null);
        current.label = leftText;
        totalsTarget = current;
        continue;
      }
      // section heading
      if (!current || current.closed) {
        current = newGroup(leftText);
      } else if (leftText === current.openingHeading && current.rowIdx.length) {
        // the same top-level heading again: the previous block ended without totals
        current.closed = true;
        current = newGroup(leftText);
      }
      current.heading = leftText;
      headingSinceLastRow = true;
    }
  }

  return finish();

  function finish() {
    if (!textFound) {
      issues.unshift({ level: 'error', message: 'No text layer was found in this PDF (it may be a scanned image). Scanned rosters need an approved text-recognition step before import; nothing was imported.' });
    }
    // categories and totals verification per group
    const outGroups = groups.map((g) => ({
      index: g.index, label: g.label, heading: g.openingHeading, category: categoryFor(g.label, groupRules),
      hasTotals: g.hasTotals, staffCount: g.rowIdx.length, pages: [...g.pages], totals: g.totals,
      verification: { checked: 0, mismatches: [], explained: [] },
      rowIdx: g.rowIdx,
    }));
    // Compare printed totals with the parsed cells. A difference that equals the
    // number of unknown codes in that column is "explained": the roster system
    // counted those unknown codes as this duty. It is reported, not hidden.
    const verify = (g, rowList) => {
      for (const [code, printed] of Object.entries(g.totals)) {
        printed.forEach((val, i) => {
          if (val === null || val === undefined || !dates) return;
          const computed = rowList.filter((r) => r.cells[i] === code).length;
          g.verification.checked++;
          if (computed === val) return;
          const unknown = rowList.filter((r) => classifyCode(r.cells[i]).kind === 'unknown');
          const m = { code, date: dates[i], printed: val, computed };
          if (val > computed && unknown.length === val - computed) {
            m.unknownCodes = [...new Set(unknown.map((r) => r.cells[i]))];
            m.staffIds = unknown.map((r) => r.staffId);
            g.verification.explained.push(m);
          } else {
            g.verification.mismatches.push(m);
          }
        });
      }
    };
    for (const g of outGroups) {
      if (g.hasTotals && g.staffCount) verify(g, g.rowIdx.map((ri) => rows[ri]));
    }
    // A totals block with no staff rows is a grand total ("Overall Resource").
    // The staff rows are already proven by their own group totals, so the grand
    // total is only compared with the sum of the printed group totals; any
    // difference is an inconsistency inside the source document itself.
    for (const g of outGroups) {
      if (g.staffCount || !g.hasTotals) continue;
      g.summary = true;
      const parts = outGroups.filter((x) => x.hasTotals && x.staffCount);
      const diffs = [];
      for (const [code, printed] of Object.entries(g.totals)) {
        printed.forEach((val, i) => {
          if (val === null || val === undefined || !dates) return;
          if (parts.some((x) => x.totals[code] && x.totals[code][i] == null)) return;
          const sum = parts.reduce((acc, x) => acc + (x.totals[code] ? x.totals[code][i] : 0), 0);
          g.verification.checked++;
          if (sum !== val) diffs.push({ code, date: dates[i], printed: val, groupSum: sum });
        });
      }
      g.verification.sourceInconsistencies = diffs;
      if (diffs.length) {
        const codes = [...new Set(diffs.map((d) => d.code))].join(', ');
        const ex = diffs.slice(0, 2).map((d) => `${d.code} on ${d.date}: ${d.printed} vs ${d.groupSum}`).join('; ');
        issue('warning', `The roster's own "${g.label || 'overall'}" totals do not equal the sum of its group totals for ${codes} on ${diffs.length} day-column(s) (${ex}). This is an inconsistency inside the PDF, not a reading error; the staff rows were checked against their group totals.`, { groupIndex: g.index });
      }
    }

    for (const g of outGroups) {
      const name = g.label || g.heading || `group ${g.index + 1}`;
      if (!g.summary && g.staffCount && !g.label) {
        issue('warning', `${g.staffCount} staff (page ${g.pages.join(', ')}, heading "${g.heading || '—'}") are not followed by a totals block, so their staff group is unknown. Choose a category before confirming.`, { groupIndex: g.index });
      } else if (!g.summary && g.staffCount && g.category === 'unknown') {
        issue('warning', `Staff group "${g.label}" is not mapped to a category. Choose one before confirming.`, { groupIndex: g.index });
      }
      if (g.verification.mismatches.length) {
        const ex = g.verification.mismatches.slice(0, 3).map((m) => `${m.code} on ${m.date}: printed ${m.printed}, read ${m.computed}`).join('; ');
        issue('error', `Totals check failed for "${name}": ${g.verification.mismatches.length} difference(s) (${ex}). Check the rows of this group against the PDF.`, { groupIndex: g.index });
      }
      const byCode = {};
      for (const m of g.verification.explained) {
        const k = `${m.unknownCodes.join('/')}→${m.code}`;
        (byCode[k] = byCode[k] || []).push(m.date);
      }
      for (const [k, ds] of Object.entries(byCode)) {
        const [unk, code] = k.split('→');
        issue('warning', `"${name}": the roster's printed totals count the unknown code "${unk}" as "${code}" (${ds.length} day(s): ${ds.join(', ')}). Confirm what "${unk}" means before those days are allocated.`, { groupIndex: g.index });
      }
    }
    for (const g of outGroups) delete g.rowIdx;
    const totalsChecked = outGroups.reduce((s, g) => s + g.verification.checked, 0);
    const totalsMismatched = outGroups.reduce((s, g) => s + g.verification.mismatches.length, 0);
    const totalsExplained = outGroups.reduce((s, g) => s + g.verification.explained.length, 0);

    // merge rows that share a staff ID
    const byId = new Map();
    for (const r of rows) {
      const g = outGroups[r.groupIndex];
      if (!byId.has(r.staffId)) {
        byId.set(r.staffId, {
          staffId: r.staffId, fullName: r.fullName, department: r.department,
          category: g ? g.category : 'unknown', groupLabel: g ? g.label : null, groupIndex: r.groupIndex,
          pages: [r.page], cells: [...r.cells], accumulated: r.accumulated, flags: [...r.flags],
          departmentUncertain: !!r.departmentUncertain, rowCount: 1,
        });
        continue;
      }
      const s = byId.get(r.staffId);
      s.rowCount++;
      s.pages.push(r.page);
      s.flags.push(...r.flags);
      if (r.fullName !== s.fullName) s.flags.push(`Staff ID appears with two names: "${s.fullName}" and "${r.fullName}".`);
      if (r.groupIndex !== s.groupIndex) s.flags.push('Staff ID appears in two different staff groups.');
      r.cells.forEach((c, i) => {
        const a = classifyCode(s.cells[i]);
        const b = classifyCode(c);
        if (b.kind === 'empty') return;
        if (a.kind === 'empty') { s.cells[i] = c; return; }
        if (s.cells[i] !== c) s.flags.push(`Conflicting codes on ${dates ? dates[i] : `column ${i + 1}`}: "${s.cells[i]}" and "${c}".`);
      });
    }
    const staff = [...byId.values()].map((s) => {
      if (s.rowCount > 1) s.flags.unshift(`Listed in ${s.rowCount} rows of the roster; the rows were merged by staff ID.`);
      const duties = {};
      const unknownCodes = [];
      const emptyDates = [];
      s.cells.forEach((c, i) => {
        if (!dates || !dates[i]) return;
        const k = classifyCode(c);
        duties[dates[i]] = k.kind === 'empty' ? '' : c;
        if (k.kind === 'unknown') unknownCodes.push({ date: dates[i], code: c });
        if (k.kind === 'empty') emptyDates.push(dates[i]);
      });
      if (unknownCodes.length) {
        const codes = [...new Set(unknownCodes.map((u) => u.code))].join(', ');
        s.flags.push(`Unknown duty code(s) ${codes} on ${unknownCodes.length} day(s); these days need manual review.`);
      }
      delete s.cells;
      return { ...s, duties, unknownCodes, emptyDates };
    });

    for (const s of staff) {
      if (s.flags.length) issue('warning', `${s.staffId} ${s.fullName}: ${s.flags.join(' ')}`, { staffId: s.staffId });
    }

    const errors = issues.filter((i) => i.level === 'error').length;
    return {
      ok: errors === 0 && !!dates && staff.length > 0,
      fileHash,
      fileName: opts.fileName || null,
      rosterTitle,
      periodStart,
      periodEnd,
      dates: dates || [],
      pageCount: doc ? doc.numPages : 0,
      groups: outGroups,
      staff,
      verification: { totalsChecked, totalsMismatched, totalsExplained },
      issues,
    };
  }
}
