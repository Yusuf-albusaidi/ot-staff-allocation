// Reads a "closed rooms" schedule (.xlsx): rows of dates ("Sun 14 Jun") followed by
// rows labelled "Room Closed / Team" naming the team (or area, e.g. MRI) whose room
// is closed that day. The file gives day and month only, so the year is the one
// (nearest to today) in which every listed weekday matches its date.
import { readXlsx } from './xlsxRead.js';

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const DAYS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

function parseDayCell(text) {
  const m = String(text).replace(/\s+/g, ' ').trim().match(/^([A-Za-z]{3})[a-z]*[,.]?\s*(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3})/);
  if (!m) return null;
  const wd = DAYS[m[1].toLowerCase()];
  const mon = MONTHS[m[3].toLowerCase()];
  if (wd === undefined || mon === undefined) return null;
  return { weekday: wd, day: Number(m[2]), month: mon };
}

const iso = (y, m, d) => `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

export function parseClosureSchedule(buf, { today = new Date() } = {}) {
  const issues = [];
  const cells = []; // { day, month, weekday, teams: [] }
  for (const sheet of readXlsx(buf)) {
    let header = null; // column -> date cell
    for (const row of sheet.rows) {
      const first = String(row[0] || '').replace(/\s+/g, ' ').trim().toLowerCase();
      if (first.startsWith('day')) {
        header = new Map();
        row.forEach((v, i) => {
          if (i === 0 || !String(v).trim()) return;
          const d = parseDayCell(v);
          if (d) header.set(i, (cells.push({ ...d, teams: [] }), cells.length - 1));
          else issues.push({ level: 'warning', message: `Sheet "${sheet.name}": could not read the date "${String(v).replace(/\s+/g, ' ')}".` });
        });
      } else if (first.startsWith('room closed') && header) {
        row.forEach((v, i) => {
          const team = String(v || '').replace(/\s+/g, ' ').trim();
          if (i === 0 || !team) return;
          if (!header.has(i)) {
            issues.push({ level: 'warning', message: `Sheet "${sheet.name}": "${team}" has no date above it.` });
            return;
          }
          cells[header.get(i)].teams.push(team);
        });
      }
    }
  }
  if (!cells.length) return { ok: false, closures: [], issues: [{ level: 'error', message: 'No date rows ("Day / Date") were found.' }] };

  const year0 = today.getUTCFullYear();
  const fits = (y) => cells.every((c) => new Date(Date.UTC(y, c.month, c.day)).getUTCDay() === c.weekday);
  const years = [year0, year0 + 1, year0 - 1, year0 + 2, year0 - 2].filter(fits);
  if (!years.length) return { ok: false, closures: [], issues: [...issues, { level: 'error', message: 'The weekdays do not match the dates in any nearby year. Check the file.' }] };
  const year = years[0];
  const closures = [];
  for (const c of cells) for (const team of c.teams) closures.push({ date: iso(year, c.month, c.day), team });
  closures.sort((a, b) => a.date.localeCompare(b.date) || a.team.localeCompare(b.team));
  const dates = cells.map((c) => iso(year, c.month, c.day)).sort();
  return { ok: true, year, from: dates[0], to: dates[dates.length - 1], days: cells.length, closures, issues };
}
