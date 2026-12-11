// Staffing census for one day: who is on duty, by post and shift, with 12-hour shifts
// counted apart from regular hours. Minor OT has its own team leaders and its own census;
// main OT and anaesthesia are counted together. Staff placed in Sick / Emergency Leave,
// C/Q or Courses are not on duty and are not counted. Each entry: { count, ids }.
import { placements } from './engine.js';
import { DEFAULT_SETTINGS } from './defaults.js';

const NURSING = new Set(['ot_nurse', 'ot_admin', 'anaesthesia', 'mot']);
const RECEPTIONS = ['REC_MAIN', 'REC_2F', 'REC_3F'];
/** boxes of staff who are not on duty today */
export const OFF_DUTY_AREAS = new Set(['SICK', 'COMP', 'COURSE']);
/** role of the minor OT team leader inside a shift (evening, night, weekend morning) */
export const MOT_SHIFT_TL = 'mtl';

/** main OT or minor OT for a medical orderly: by duty code, with named exceptions (Settings) */
export function orderlyUnit(p, settings = {}) {
  const ou = settings.orderlyUnits || DEFAULT_SETTINGS.orderlyUnits;
  if ((ou.mainIds || ou.mainStaffIds || []).includes(p.staffId)) return 'ot';
  return (ou.motCodes || []).includes(p.code) ? 'mot' : 'ot';
}

export const unitOf = (p, settings = {}) => (p.category === 'mot' ? 'mot' : p.category === 'orderly' ? orderlyUnit(p, settings) : 'ot');

export function census(day, alloc = {}, settings = {}) {
  const A = alloc.assignments || {};
  const P = placements(A);
  const longDay = new Set(settings.longDayCodes || ['d']);
  const longNight = new Set(settings.longNightCodes || ['n']);
  const mainArea = (id) => (A[id] ? A[id].area : null);
  const on = day.people.filter((p) => p.available && !OFF_DUTY_AREAS.has(mainArea(p.staffId)));
  const pack = (list) => ({ count: list.length, ids: list.map((p) => p.staffId) });
  const holds = (area, role) => new Set(P.filter((a) => a.area === area && a.role === role).map((a) => a.staffId));

  const unit = (u) => {
    const mine = on.filter((p) => unitOf(p, settings) === u);
    const ord = mine.filter((p) => p.category === 'orderly');
    const nursing = mine.filter((p) => NURSING.has(p.category));
    const has = (set) => nursing.filter((p) => set.has(p.staffId));
    const ids = (pred) => nursing.filter(pred).map((p) => p.staffId);
    const tlRole = u === 'mot' ? MOT_SHIFT_TL : 'tl';
    // morning team leaders: main OT — the reception posts (designated staff, not the added
    // extra); minor OT — the MOT TL; on the weekend layout the leader of the morning shift
    const morningTl = u === 'mot'
      ? new Set([...ids((p) => mainArea(p.staffId) === 'MOT_TL'), ...holds('MORNING', tlRole)])
      : new Set([...ids((p) => RECEPTIONS.includes(mainArea(p.staffId)) && !A[p.staffId].autoExtra), ...holds('MORNING', tlRole)]);
    const eveningTl = holds('EVENING', tlRole);
    const nightTl = holds('NIGHT', tlRole);
    const posts = ['HN', 'DHN', 'CLERK', 'OTHER'];
    const morning = nursing.filter((p) => p.section === 'morning' && !posts.includes(mainArea(p.staffId)) && !morningTl.has(p.staffId));
    const evening = nursing.filter((p) => p.section === 'evening' && !eveningTl.has(p.staffId));
    const night = nursing.filter((p) => p.section === 'night' && !nightTl.has(p.staffId));
    return {
      hn: pack(nursing.filter((p) => mainArea(p.staffId) === 'HN')),
      dhn: pack(nursing.filter((p) => mainArea(p.staffId) === 'DHN')),
      morningTl: pack(has(morningTl)),
      morningSn: pack(morning.filter((p) => !longDay.has(p.code))),
      morning12: pack(morning.filter((p) => longDay.has(p.code))),
      eveningTl: pack(has(eveningTl)),
      eveningSn: pack(evening),
      nightTl: pack(has(nightTl)),
      nightSn: pack(night.filter((p) => !longNight.has(p.code))),
      night12: pack(night.filter((p) => longNight.has(p.code))),
      ordMorning: pack(ord.filter((p) => p.section === 'morning' && !longDay.has(p.code))),
      ordMorning12: pack(ord.filter((p) => p.section === 'morning' && longDay.has(p.code))),
      ordEvening: pack(ord.filter((p) => p.section === 'evening')),
      ordNight: pack(ord.filter((p) => p.section === 'night' && !longNight.has(p.code))),
      ordNight12: pack(ord.filter((p) => p.section === 'night' && longNight.has(p.code))),
      orderlies: pack(ord),
      orientees: pack(mine.filter((p) => p.orientee)),
      total: pack(nursing),
    };
  };
  return { ot: unit('ot'), mot: unit('mot') };
}

/** Rows of the census: [group, label, key] */
export const CENSUS_COLUMNS = [
  ['Morning', 'HN', 'hn'], ['Morning', 'DHN', 'dhn'], ['Morning', 'TL', 'morningTl'], ['Morning', 'SN (D)', 'morningSn'], ['Morning', '12 hr (d)', 'morning12'],
  ['Evening', 'TL', 'eveningTl'], ['Evening', 'SN (E)', 'eveningSn'],
  ['Night', 'TL', 'nightTl'], ['Night', 'SN (N)', 'nightSn'], ['Night', '12 hr (n)', 'night12'],
  ['Medical orderlies', 'Morning (D)', 'ordMorning'], ['Medical orderlies', '12 hr (d)', 'ordMorning12'], ['Medical orderlies', 'Evening (E)', 'ordEvening'],
  ['Medical orderlies', 'Night (N)', 'ordNight'], ['Medical orderlies', '12 hr (n)', 'ordNight12'], ['Medical orderlies', 'Total orderlies', 'orderlies'],
  ['Nursing', 'Orientees *', 'orientees'], ['Nursing', 'Total nursing', 'total'],
];

/** the two censuses: [key, title, rows they show]; HN and DHN belong to main OT */
export const CENSUS_UNITS = [
  ['ot', 'Main OT & Anaesthesia', CENSUS_COLUMNS],
  ['mot', 'Minor OT', CENSUS_COLUMNS.filter(([, , k]) => !['hn', 'dhn'].includes(k))],
];

/** Short summary for the corner of a sheet section, e.g. "TL 1 · SN 6 · d 2" (d / n = 12-hour staff) */
export function shiftSummary(c, shift) {
  const [tl, sn, long, code] = { morning: ['morningTl', 'morningSn', 'morning12', 'd'], evening: ['eveningTl', 'eveningSn', null], night: ['nightTl', 'nightSn', 'night12', 'n'] }[shift];
  const parts = [`TL ${c[tl].count}`, `SN ${c[sn].count}`];
  if (long && c[long].count) parts.push(`${code} ${c[long].count}`);
  return parts.join(' · ');
}

/** orderlies on duty by duty code, e.g. "D 1 · d 8 · n 1" (E and N only when someone is on) */
export const ORDERLY_CODES = [['D', 'ordMorning'], ['d', 'ordMorning12'], ['E', 'ordEvening'], ['N', 'ordNight'], ['n', 'ordNight12']];
export function orderlySummary(c, always = 'Ddn') {
  return ORDERLY_CODES.filter(([code, k]) => always.includes(code) || c[k].count).map(([code, k]) => `${code} ${c[k].count}`).join(' · ');
}

/** names behind a summary, for its tooltip */
export function shiftSummaryIds(c, shift) {
  const keys = { morning: ['morningTl', 'morningSn', 'morning12'], evening: ['eveningTl', 'eveningSn'], night: ['nightTl', 'nightSn', 'night12'] }[shift];
  return keys.map((k) => [k, c[k].ids]);
}
