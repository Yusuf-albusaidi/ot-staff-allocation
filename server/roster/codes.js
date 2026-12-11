// Duty codes. Codes are CASE-SENSITIVE: "D" (7 h day) is not "d" (12 h day).
// `section` says where a staff member with this code is shown on the daily sheet:
//   morning  - eligible for morning room allocation
//   evening  - Evening Shift section
//   night    - Night Shift section
//   sick / course / comp - the matching Staff Status box
//   excluded - never shown on the daily allocation (leave)
//   off      - not working
export const DUTY_CODES = {
  D:  { label: 'Regular day duty', hours: 7, section: 'morning', working: true },
  E:  { label: 'Evening duty', hours: 8, section: 'evening', working: true },
  N:  { label: 'Night duty', hours: 10.5, section: 'night', working: true },
  d:  { label: '12-hour day duty', hours: 12, section: 'morning', working: true },
  n:  { label: '12-hour night duty', hours: 12, section: 'night', working: true },
  L:  { label: 'Annual leave', hours: 0, section: 'excluded', working: false },
  ML: { label: 'Maternity leave', hours: 0, section: 'excluded', working: false },
  SL: { label: 'Sick leave', hours: 0, section: 'sick', working: false },
  R:  { label: 'Course / training', hours: 0, section: 'course', working: false },
  C:  { label: 'Compensated hours off', hours: 0, section: 'comp', working: false },
  Q:  { label: 'Compensated hours off', hours: 0, section: 'comp', working: false },
};

// Cell values that mean "not working this day" and are not flagged.
export const OFF_CODES = new Set(['/']);
// Cell values that mean "this row does not cover this day" (used when one
// staff member is split across two rows of the roster).
export const NOT_ROSTERED = new Set(['-', '']);

export function classifyCode(code) {
  if (code === null || code === undefined) return { kind: 'empty' };
  const c = String(code).trim();
  if (NOT_ROSTERED.has(c)) return { kind: 'empty' };
  if (OFF_CODES.has(c)) return { kind: 'off' };
  if (Object.prototype.hasOwnProperty.call(DUTY_CODES, c)) return { kind: 'duty', code: c, ...DUTY_CODES[c] };
  return { kind: 'unknown', code: c };
}

export const SHIFT_CODES = ['D', 'd', 'E', 'N', 'n'];
