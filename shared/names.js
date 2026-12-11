// Display names: first name only, shortened when long in a recognisable way
// ("Abdul Rahman" -> "A.Rahman", "Josnamol" -> "Josna", "Mohammed" -> "Mohmd"; several
// Mohammeds -> "Mohmd.H", "Mohmd.G"); when names collide, add the initial of
// the second name ("Yusuf.B"); if that still collides, add more initials
// ("Yusuf.BA"); if it still collides, add the last digits of the staff ID.
// Full names and IDs are kept and shown in details/tooltips.

const JOINERS = new Set(['al', 'al-', 'el', 'abdul', 'abd', 'abu', 'bin', 'bint']);

function titleCase(w) {
  if (!w) return w;
  return w
    .split(/([-'])/)
    .map((p) => (p.length > 1 || /[a-z]/i.test(p) ? p.charAt(0).toUpperCase() + p.slice(1).toLowerCase() : p))
    .join('');
}

export function nameParts(fullName) {
  const tokens = String(fullName || '')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .map((t) => t.replace(/^[.,]+|[.,]+$/g, ''))
    .filter(Boolean);
  const parts = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    // "Al Waleed", "Abdul Rahman", "Al-Shamsa": a joiner belongs to the next word
    if (JOINERS.has(t.toLowerCase()) && i + 1 < tokens.length) {
      parts.push(`${titleCase(t)} ${titleCase(tokens[i + 1])}`);
      i++;
    } else {
      parts.push(titleCase(t));
    }
  }
  return parts;
}

/**
 * Shorter form of a long first name that people still recognise:
 * "Abdul Rahman" -> "A.Rahman", "Josnamol" -> "Josna", "Ajithkumar" -> "Ajith".
 */
export const MOHAMMED = /^m[ou]h[ae]mm?[ae]d$/i; // Mohammed, Mohammad, Muhammad, Mohamed …

export function shortFirstName(first) {
  if (MOHAMMED.test(first)) return 'Mohmd';
  const m = /^(Abdul|Abdel|Abd)[\s-]+(\S.*)$/i.exec(first);
  if (m) return `A.${m[2]}`;
  const suffix = /^(.{3,}?)(mole?|kumar)$/i.exec(first);
  if (suffix && !/\s/.test(first)) return suffix[1];
  return first;
}

export function firstName(fullName) {
  return nameParts(fullName)[0] || String(fullName || '').trim();
}

/**
 * @param {Array<{staffId:string, fullName:string, displayName?:string}>} people
 * @returns {Map<string,string>} staffId -> display name, unique within `people`
 */
export function buildDisplayNames(people) {
  const result = new Map();
  const base = people.map((p) => {
    const parts = nameParts(p.fullName);
    const custom = p.displayName && p.displayName.trim();
    const first = parts[0] || p.staffId;
    return { id: p.staffId, parts, first, short: shortFirstName(first), name: custom || first, custom: !!custom };
  });
  // use the short form unless it would look like someone else's name
  const taken = new Map();
  for (const b of base) for (const n of new Set([b.first, b.short])) taken.set(n.toLowerCase(), (taken.get(n.toLowerCase()) || 0) + 1);
  for (const b of base) {
    if (b.custom || b.short === b.first) continue;
    if ((taken.get(b.short.toLowerCase()) || 0) === 1) b.name = b.short;
  }
  // several Mohammeds: "Mohmd" with the first letter of the family name ("Mohmd.H",
  // "Mohmd.G"); more letters of the family name when two share the first one
  const mohds = base.filter((b) => !b.custom && MOHAMMED.test(b.first));
  if (mohds.length > 1) {
    const family = (b) => (b.parts.length > 1 ? b.parts[b.parts.length - 1].replace(/^(Al|El)[\s-]+/i, '').replace(/[^A-Za-z]/g, '') : '');
    let left = mohds;
    for (let n = 1; n <= 3 && left.length; n++) {
      const label = (b) => (family(b) ? `Mohmd.${family(b).charAt(0).toUpperCase()}${family(b).slice(1, n).toLowerCase()}` : 'Mohmd');
      const counts = {};
      for (const b of left) counts[label(b)] = (counts[label(b)] || 0) + 1;
      for (const b of left) if (counts[label(b)] === 1 || n === 3) b.name = label(b);
      left = left.filter((b) => counts[label(b)] > 1);
    }
  }
  const byName = new Map();
  for (const b of base) {
    const k = b.name.toLowerCase();
    if (!byName.has(k)) byName.set(k, []);
    byName.get(k).push(b);
  }
  for (const [, group] of byName) {
    if (group.length === 1) {
      result.set(group[0].id, group[0].name);
      continue;
    }
    // add initials of the following name parts until unique
    let level = 1;
    let labels = new Map();
    const maxParts = Math.max(...group.map((g) => g.parts.length));
    while (level < Math.max(maxParts, 2) + 1) {
      labels = new Map(group.map((g) => {
        const initials = g.parts.slice(1, 1 + level).map((p) => p.replace(/^(Al|El|Abdul|Abd|Abu|Bin|Bint)[\s-]+/i, '').charAt(0).toUpperCase()).join('');
        return [g.id, initials ? `${g.name}.${initials}` : g.name];
      }));
      const vals = [...labels.values()].map((v) => v.toLowerCase());
      if (new Set(vals).size === vals.length) break;
      level++;
    }
    const counts = {};
    for (const v of labels.values()) counts[v.toLowerCase()] = (counts[v.toLowerCase()] || 0) + 1;
    for (const g of group) {
      let label = labels.get(g.id);
      if (counts[label.toLowerCase()] > 1) label = `${label}·${String(g.id).slice(-3)}`;
      result.set(g.id, label);
    }
  }
  return result;
}
