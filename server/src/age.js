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

// A year has no month, so a limit counts as met only when the year is more than that many years back: a player is never let through early.
const past = (year, age, now) => new Date(now).getUTCFullYear() - year > age;

export const adultOf = (p, ages, now = Date.now()) => !!p.born && past(p.born, limits(ages, p.country).adult, now);

export const youngOf = (year, ages, country, now = Date.now()) => !past(year, limits(ages, country).min, now);

// the shape the admin page may save
export function validAges(o) {
  const ok = (m, low) => !!m && typeof m === 'object' && Number.isInteger(m['*']) && Object.entries(m).every(([k, v]) => /^(\*|[A-Z]{2})$/.test(k) && Number.isInteger(v) && v >= low && v <= 25);
  return !!o && typeof o === 'object' && Object.keys(o).length === 2 && ok(o.min, 13) && ok(o.adult, 18);
}
