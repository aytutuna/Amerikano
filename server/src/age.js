// The lowest age to play and the adult age, per country, from the `ages` setting: {"min":{"*":13},"adult":{"*":18,"KR":19}}.
const FALLBACK = { min: { '*': 13 }, adult: { '*': 18, KR: 19 } };

export async function agesOf(db) {
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'ages'").first();
  try {
    return row ? JSON.parse(row.value) : FALLBACK;
  } catch (e) {
    return FALLBACK;
  }
}

export function limits(ages, country) {
  const pick = m => (country && m[country]) || m['*'];
  return { min: pick(ages.min), adult: pick(ages.adult) };
}

// Age is completed years: a birthday counts from its own day, and 29 February from 1 March in a year without one.
export function ageOn(born, now) {
  const [y, m, d] = born.split('-').map(Number);
  const t = new Date(now);
  return t.getUTCFullYear() - y - ((t.getUTCMonth() + 1) * 100 + t.getUTCDate() < m * 100 + d ? 1 : 0);
}

// a real calendar date as YYYY-MM-DD, not in the future
export function validBorn(s, now = Date.now()) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return y >= 1900 && t.getUTCMonth() === m - 1 && t.getUTCDate() === d && t.getTime() <= now;
}

export const adultOf = (p, ages, now = Date.now()) => !!p.born && ageOn(p.born, now) >= limits(ages, p.country).adult;

// contact details between two people are hidden when either one is a minor, or has not given a date of birth yet
export const hidden = (a, b, ages, now = Date.now()) => !adultOf(a, ages, now) || !adultOf(b, ages, now);

export const youngOf = (born, ages, country, now = Date.now()) => ageOn(born, now) < limits(ages, country).min;

// the shape the admin page may save
export function validAges(o) {
  const ok = (m, low) => !!m && typeof m === 'object' && Number.isInteger(m['*']) && Object.entries(m).every(([k, v]) => /^(\*|[A-Z]{2})$/.test(k) && Number.isInteger(v) && v >= low && v <= 25);
  return !!o && typeof o === 'object' && Object.keys(o).length === 2 && ok(o.min, 13) && ok(o.adult, 18);
}
