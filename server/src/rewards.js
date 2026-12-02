import { setting } from './admin.js';
import { signedIn, fail } from './account.js';

const DAY = 86400000;

// A test account can be moved forward in days (players.dshift, only while the rewardtest setting is on). Its day, week and season
// keys are negated, so what it earns can never meet a real row.
export const dayOf = (shift, now = Date.now()) => {
  const d = Math.floor((now + shift * DAY) / DAY);
  return shift ? -d : d;
};

// weeks run Monday to Monday, UTC, as the weekly board counts them
export const weekOf = (shift, now = Date.now()) => {
  const w = Math.floor((now + shift * DAY - 4 * DAY) / (7 * DAY));
  return shift ? -w : w;
};

// a season is a calendar month, UTC, written 202612
export const seasonKey = t => {
  const d = new Date(t);
  return d.getUTCFullYear() * 100 + d.getUTCMonth() + 1;
};

// the oldest season kept: 13 months back
export const oldSeason = now => {
  const d = new Date(now);
  return seasonKey(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 13, 1));
};

export const seasonOf = (shift, now = Date.now()) => {
  const s = seasonKey(now + shift * DAY);
  return shift ? -s : s;
};

export async function shiftOf(db, p) {
  return p.dshift && (await setting(db, 'rewardtest')) === '1' ? p.dshift : 0;
}

export async function clock(db, p, now = Date.now()) {
  const shift = await shiftOf(db, p);
  return { shift: shift, day: dayOf(shift, now), week: weekOf(shift, now), season: seasonOf(shift, now) };
}

const hash = s => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};

// The day's three missions, made the first time they are needed and never changed after. The variant comes from a hash of the player
// and the day. The final is offered only to an account that can buy into a cup.
export async function ensureMissions(db, p, day) {
  const n = (await db.prepare('SELECT count(*) AS n FROM mission WHERE player = ? AND day = ?').bind(p.id, day).first()).n;
  if (n >= 3) return;
  const h = hash(p.id + ':' + day);
  const hard = ['win', 'hand'].concat(signedIn(p) && p.chips >= 1000 ? ['final'] : []);
  const k = hard[(h >>> 1) % hard.length];
  const rows = [
    ['easy', 'match', 2],
    h & 1 ? ['medium', 'pick', 3] : ['medium', 'match', 4],
    ['hard', k, k === 'hand' ? 2 : 1]
  ];
  await db.batch(rows.map(r => db.prepare('INSERT OR IGNORE INTO mission (player, day, slot, key, need) VALUES (?, ?, ?, ?, ?)').bind(p.id, day, r[0], r[1], r[2])));
}

// Counts one settled seat toward missions, achievements, the pass and the league. ev is {match, pid, kind, xp, win, hands, picks} for
// a seat of a public or tournament match that counts (the caller has checked it played and no bot finished it), or {cup, pid, won}
// for a seat that reached the final of a tournament. The count is one batch whose last statement marks the event done, so a repeat
// after a crash changes nothing. again skips the early check, so a test can reach the guards inside the batch.
export async function progress(db, ev, again) {
  const ref = ev.cup ? 'cf:' + ev.cup + ':' + ev.pid : 'm:' + ev.match + ':' + ev.pid;
  if (!again && await db.prepare('SELECT 1 FROM ev_done WHERE ref = ?').bind(ref).first()) return;
  const p = await db.prepare('SELECT * FROM players WHERE id = ?').bind(ev.pid).first();
  if (!p) return;
  const now = Date.now();
  const c = await clock(db, p, now);
  const signed = signedIn(p);
  const missions = (await setting(db, 'missions')) !== '0';
  if (missions) await ensureMissions(db, p, c.day);
  const open = 'NOT EXISTS (SELECT 1 FROM ev_done WHERE ref = ?)';
  const mission = (key, n) => n > 0 && db.prepare('UPDATE mission SET have = MIN(have + ?, need) WHERE player = ? AND day = ? AND key = ? AND ' + open).bind(n, p.id, c.day, key, ref);
  const stmts = [];
  if (ev.cup) {
    if (missions) stmts.push(mission('final', 1));
  } else {
    stmts.push(
      db.prepare('UPDATE players SET pub_matches = pub_matches + 1, cups = cups + ?, pub_wins = pub_wins + ?, hands = hands + ?, win_run = CASE WHEN ? = 1 THEN win_run + 1 ELSE 0 END, ' +
        'play_days = play_days + (play_day <> ?), play_day = ? WHERE id = ? AND ' + open).bind(ev.kind === 'cup' ? 1 : 0, ev.win ? 1 : 0, ev.hands || 0, ev.win ? 1 : 0, c.day, c.day, p.id, ref));
    if (missions) stmts.push(mission('match', 1), mission('pick', ev.picks || 0), mission('win', ev.win ? 1 : 0), mission('hand', ev.hands || 0));
    // guests have no pass XP and no league
    if (signed) {
      stmts.push(
        db.prepare('INSERT INTO pass_xp (player, season, xp) SELECT ?1, ?2, ?3 WHERE ' + open.replace('?', '?4') + ' ON CONFLICT (player, season) DO UPDATE SET xp = xp + ?3').bind(p.id, c.season, ev.xp, ref),
        db.prepare('UPDATE league_member SET xp = xp + ?, matches = matches + 1, last_at = ? WHERE week = ? AND who = ? AND ' + open).bind(ev.xp, now, c.week, p.id, ref));
    }
  }
  stmts.push(db.prepare('INSERT OR IGNORE INTO ev_done (ref, at) VALUES (?, ?)').bind(ref, now));
  await db.batch(stmts.filter(Boolean));
}

// the screens come in later parts; until then nothing answers under these names
export async function rewards() {
  return fail('none', 404);
}
