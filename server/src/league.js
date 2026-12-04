import { setting } from './admin.js';
import { json, signedIn, creditStmts } from './account.js';
import { grantStmt } from './persona.js';
import { spend } from './push.js';
import Catalog from '../../www/js/catalog.js';

const DAY = 86400000;
const SIZE = 30;
// matches in a week to be ranked, and the most computer rows a group may hold
const MIN = 5;
const MOST = 24;
const WEEKS = 7 * DAY;
// the chips for places 1 to 3 in each tier, Bronze to Diamond
export const PRIZE = [[2000, 1500, 1000], [4000, 3000, 2000], [8000, 6000, 4000], [15000, 10000, 7500]];

// Ranked members in order, and who moves. Ties on xp go to whoever reached it first. Moves are k places each way, 6 once 12 are
// ranked and half of them below that. A computer row has no tier to move to, so its place passes to the next human in line, and
// a human promoted that way is not also relegated. A passed place stops at the middle of the list: with mostly computer rows it
// would otherwise reach the last humans for promotion and the best ones for relegation.
export function standings(rows, tier) {
  const ranked = rows.filter(r => r.matches >= MIN).sort((a, b) => b.xp - a.xp || a.last_at - b.last_at || (a.who < b.who ? -1 : 1));
  ranked.forEach((r, i) => { r.rank = i + 1; });
  const n = ranked.length;
  const k = n >= 12 ? 6 : Math.floor(n / 2);
  const up = new Set();
  const down = new Set();
  if (tier < 3) {
    let pass = 0;
    for (let i = 0; i < k; i++) {
      if (ranked[i].fake) pass++;
      else up.add(ranked[i].who);
    }
    for (let i = k; i < Math.ceil(n / 2) && pass; i++) {
      if (!ranked[i].fake) {
        up.add(ranked[i].who);
        pass--;
      }
    }
  }
  if (tier > 0) {
    let pass = 0;
    for (let i = n - k; i < n; i++) {
      if (ranked[i].fake || up.has(ranked[i].who)) pass++;
      else down.add(ranked[i].who);
    }
    for (let i = n - k - 1; i >= Math.floor(n / 2) && pass; i--) {
      if (!ranked[i].fake && !up.has(ranked[i].who) && !down.has(ranked[i].who)) {
        down.add(ranked[i].who);
        pass--;
      }
    }
  }
  return { ranked: ranked, k: k, up: up, down: down };
}

async function heldIds(db) {
  const { results } = await db.prepare("SELECT a, b FROM flags WHERE kind = 'pair' AND cleared IS NULL").all();
  return new Set(results.flatMap(r => [r.a, r.b]));
}

// the rows of one group with what the screen shows; held and banned accounts are left out, and so is a row whose owner is gone
async function groupRows(db, id, badgeWeek) {
  const held = await heldIds(db);
  const { results } = await db.prepare(
    'SELECT m.who, m.fake, m.xp, m.matches, m.last_at, coalesce(p.name_seed, q.name_seed) AS seed, coalesce(p.avatar, q.avatar) AS avatar, coalesce(p.level, q.level) AS level, coalesce(p.banned, 0) AS banned, b.place AS badge ' +
    'FROM league_member m LEFT JOIN players p ON p.id = m.who LEFT JOIN personas q ON q.id = m.who LEFT JOIN league_badge b ON b.who = m.who AND b.week = ?2 WHERE m.group_id = ?1'
  ).bind(id, badgeWeek).all();
  return results.filter(r => r.seed !== null && !r.banned && !held.has(r.who));
}

// the share of seats at public tables and in cups that computer players took over the last 7 days, as a count of the 30; the admin can set it
async function slotsFor(db, now) {
  const set = await setting(db, 'leaguefake');
  if (set) return Number(set);
  const r = await db.prepare("SELECT coalesce(sum(fake), 0) AS f, count(*) AS n FROM match_seat WHERE kind <> 'friend' AND at > ?").bind(now - WEEKS).first();
  return r.n ? Math.min(MOST, Math.round(r.f / r.n * SIZE)) : 20;
}

// A new group with its computer rows. Made with no room for people (cap 0) until the rows are in, so a crash between the two
// steps leaves a group nobody joins.
export async function makeGroup(db, week, tier, test, now) {
  const slots = await slotsFor(db, now);
  const g = await db.prepare('INSERT INTO league_group (week, tier, cap, test) VALUES (?, ?, 0, ?) RETURNING id').bind(week, tier, test).first();
  if (!slots) {
    await db.prepare('UPDATE league_group SET cap = ? WHERE id = ?').bind(SIZE, g.id).run();
    return g.id;
  }
  // who is already in a group that week is not offered again
  const live = await db.prepare('SELECT id FROM personas WHERE busy_at >= ?1 AND id NOT IN (SELECT who FROM league_member WHERE week = ?2) ORDER BY random() LIMIT ?3')
    .bind(now - 14 * DAY, week, slots).all();
  const per = Catalog.matchXp();
  const row = r => {
    // a test group is for the gate and the real week may not have started: its computer rows get a fixed xp
    if (test) {
      const xp = 300 + Math.floor(Math.random() * 1401);
      return db.prepare('INSERT OR IGNORE INTO league_member (group_id, week, who, fake, xp, matches, last_at) VALUES (?, ?, ?, 1, ?, ?, ?)').bind(g.id, week, r.id, xp, Math.floor(xp / per), now);
    }
    // the persona's xp is read in the same statement, so a gain landing meanwhile is in the row or moves it afterwards
    return db.prepare('INSERT OR IGNORE INTO league_member (group_id, week, who, fake, xp, matches, last_at) SELECT ?1, ?2, id, 1, x, CAST(x / ?3 AS INTEGER), ?4 FROM (SELECT id, CASE WHEN week = ?2 THEN week_xp ELSE 0 END AS x FROM personas WHERE id = ?5)').bind(g.id, week, per, now, r.id);
  };
  await db.batch([...live.results.map(row), db.prepare('UPDATE league_group SET cap = ?1 - (SELECT count(*) FROM league_member WHERE group_id = ?2) WHERE id = ?2').bind(SIZE, g.id)]);
  return g.id;
}

export function enter(db, group, week, id) {
  return [
    db.prepare('INSERT OR IGNORE INTO league_member (group_id, week, who, fake, xp, matches, last_at) SELECT ?1, ?2, ?3, 0, 0, 0, 0 WHERE (SELECT humans FROM league_group WHERE id = ?1) < (SELECT cap FROM league_group WHERE id = ?1) AND (SELECT closed FROM league_group WHERE id = ?1) = 0').bind(group, week, id),
    db.prepare('UPDATE league_group SET humans = humans + 1 WHERE id = ? AND changes() > 0').bind(group)
  ];
}

// Puts the player in a group of this week if they are not in one. The second statement of each try counts the place only when
// the first one took it, so two joins for the last place never overfill a group; the loser tries the next group.
export async function joinLeague(db, p, c, now = Date.now()) {
  const test = c.shift ? 1 : 0;
  const mine = () => db.prepare('SELECT 1 FROM league_member WHERE week = ? AND who = ?').bind(c.week, p.id).first();
  if (await mine()) return;
  // the tier moves when the earlier week's group closes, which the hourly run may not have reached yet
  if (!test) {
    const old = await db.prepare('SELECT g.id, g.week, g.tier FROM league_member m JOIN league_group g ON g.id = m.group_id WHERE m.who = ? AND g.test = 0 AND g.closed = 0 AND g.week > 0 AND g.week < ?').bind(p.id, c.week).all();
    for (const g of old.results) await closeGroup(db, g);
  }
  // a test account follows its own closed test weeks; the real tier is only where it starts
  const t = (test && await db.prepare('SELECT g.tier + m.move AS tier FROM league_member m JOIN league_group g ON g.id = m.group_id WHERE m.who = ? AND g.test = 1 AND g.closed = 1 ORDER BY g.week LIMIT 1').bind(p.id).first())
    || await db.prepare('SELECT tier FROM league_player WHERE player = ?').bind(p.id).first();
  const tier = t ? t.tier : 0;
  const open = await db.prepare('SELECT id FROM league_group WHERE week = ? AND tier = ? AND closed = 0 AND test = ? AND humans < cap ORDER BY id LIMIT 3').bind(c.week, tier, test).all();
  for (const g of open.results) {
    await db.batch(enter(db, g.id, c.week, p.id));
    if (await mine()) return;
  }
  await db.batch(enter(db, await makeGroup(db, c.week, tier, test, now), c.week, p.id));
}

// Changes to a computer player's week_xp. The league row follows by the same amount in the same batch, so the profile card, the
// boards and the league always show one number. idle, when given, skips a persona that has been taken for a table meanwhile.
export function personaXp(db, id, gain, w, now, idle) {
  return [
    db.prepare('UPDATE personas SET week_xp = CASE WHEN week = ?1 THEN week_xp + ?2 ELSE ?2 END WHERE id = ?3' + (idle ? ' AND (busy IS NULL OR busy_at < ?4)' : '')).bind(w, gain, id, ...idle ? [idle] : []),
    db.prepare('UPDATE league_member SET xp = xp + ?1, matches = CAST((xp + ?1) / ?2 AS INTEGER), last_at = ?3 WHERE week = ?4 AND who = ?5' + (idle ? ' AND EXISTS (SELECT 1 FROM personas WHERE id = ?5 AND (busy IS NULL OR busy_at < ?6))' : '')).bind(gain, Catalog.matchXp(), now, w, id, ...idle ? [idle] : [])
  ];
}

// Pays and closes one group in a single batch: the prizes, the badges, the humans' new tiers and the mark go together or not at all.
// Two closers can read the rows at different moments (a join and the hourly run, with a flag or a ban in between) and rank them
// differently, so every statement runs only while the group is still open and the mark comes last: the second batch does nothing.
export async function closeGroup(db, g, budget) {
  const rows = await groupRows(db, g.id, 0);
  if (budget) budget();
  const st = standings(rows, g.tier);
  const open = 'EXISTS (SELECT 1 FROM league_group WHERE id = ' + Number(g.id) + ' AND closed = 0)';
  const stmts = [];
  st.ranked.forEach((r, i) => {
    if (i < 3) {
      const prize = PRIZE[g.tier][i];
      const have = 'NOT EXISTS (SELECT 1 FROM league_badge WHERE who = ?1 AND week = ?2)';
      if (r.fake) stmts.push(db.prepare('UPDATE personas SET chips = chips + ?3 WHERE id = ?1 AND ' + have + ' AND ' + open).bind(r.who, g.week, prize));
      else {
        const ref = 'lg:' + g.week + ':' + r.who;
        stmts.push(...creditStmts(db, r.who, prize, 'league', ref, { set: {}, where: 'NOT EXISTS (SELECT 1 FROM chip_log WHERE player = ? AND ref = ?) AND ' + open, args: [r.who, ref] }));
      }
      stmts.push(db.prepare('INSERT OR IGNORE INTO league_badge (who, week, tier, place) SELECT ?, ?, ?, ? WHERE ' + open).bind(r.who, g.week, g.tier, i + 1));
    }
    if (!r.fake) {
      const to = st.up.has(r.who) ? g.tier + 1 : st.down.has(r.who) ? g.tier - 1 : g.tier;
      if (!g.test) stmts.push(db.prepare('INSERT INTO league_player (player, tier, last_week) SELECT ?1, ?2, ?3 WHERE ' + open + ' ON CONFLICT (player) DO UPDATE SET tier = ?2, last_week = ?3').bind(r.who, to, g.week));
      // what the screen and the weekly push say about this week is read back from here, not worked out again
      stmts.push(db.prepare('UPDATE league_member SET rank = ?1, size = ?2, move = ?3 WHERE group_id = ?4 AND who = ?5 AND ' + open).bind(r.rank, rows.length, to - g.tier, g.id, r.who));
    }
  });
  stmts.push(db.prepare('UPDATE league_group SET closed = 1 WHERE id = ?').bind(g.id));
  await db.batch(stmts);
}

// Hourly: closes the groups of weeks that are over, oldest first, a few at a time and within the run's budget. A group left for the
// next run is closed then; closing twice does nothing.
export async function leagueClose(env, now) {
  const db = env.DB;
  if ((await setting(db, 'leagues')) === '0') return;
  const w = Math.floor((now - 4 * DAY) / WEEKS);
  spend(env);
  const { results } = await db.prepare('SELECT id, week, tier FROM league_group WHERE test = 0 AND week > 0 AND week < ? AND closed = 0 ORDER BY week, id LIMIT 20').bind(w).all();
  for (const g of results) {
    // reading the rows and flags, and the batch
    if (env.bud && env.bud.left < 3) return;
    spend(env);
    spend(env);
    await closeGroup(db, g, () => spend(env));
  }
}

// the week's number in the year, by the Monday it starts on (ISO 8601: the week holding the year's first Thursday is week 1)
export function isoWeek(w) {
  const thu = new Date((Math.abs(w) * 7 + 4 + 3) * DAY);
  const jan1 = Date.UTC(thu.getUTCFullYear(), 0, 1);
  return Math.floor((thu.getTime() - jan1) / DAY / 7) + 1;
}

const lastOf = (c, shift) => (shift ? c.week + 1 : c.week - 1);

// what last week was for this player, as the close recorded it
async function lastWeek(db, p, c) {
  const week = lastOf(c, c.shift);
  const m = await db.prepare('SELECT g.tier, m.rank, m.size, m.move FROM league_member m JOIN league_group g ON g.id = m.group_id WHERE m.week = ? AND m.who = ? AND g.closed = 1').bind(week, p.id).first();
  if (!m) return null;
  if (m.rank === null) return { week: isoWeek(week), tier: m.tier, rank: null };
  return { week: isoWeek(week), tier: m.tier, rank: m.rank, size: m.size, prize: PRIZE[m.tier][m.rank - 1] || 0, move: ['down', 'stay', 'up'][m.move + 1] };
}

// GET /api/league: my group this week, or what is needed to be in one, and how last week ended
export async function leagueView(env, p, c) {
  const db = env.DB;
  const on = (await setting(db, 'leagues')) !== '0';
  if (!signedIn(p)) return json({ signed: false, on: on });
  const t = await db.prepare('SELECT tier FROM league_player WHERE player = ?').bind(p.id).first();
  const out = { signed: true, on: on, week: isoWeek(c.week), tier: t ? t.tier : 0, left: (Math.abs(c.week) * 7 + 11) * DAY - (Date.now() + c.shift * DAY), min: MIN, last: await lastWeek(db, p, c) };
  const m = await db.prepare('SELECT g.id, g.tier FROM league_member m JOIN league_group g ON g.id = m.group_id WHERE m.week = ? AND m.who = ?').bind(c.week, p.id).first();
  out.prizes = PRIZE[m ? m.tier : out.tier];
  if (!m) return json(out);
  out.tier = m.tier;
  const rows = await groupRows(db, m.id, lastOf(c, c.shift));
  const st = standings(rows, m.tier);
  const place = new Map(st.ranked.map(r => [r.who, r.rank]));
  const full = st.ranked.length >= 12;
  const list = rows.sort((a, b) => (place.get(a.who) || 99) - (place.get(b.who) || 99) || b.xp - a.xp || a.last_at - b.last_at || (a.who < b.who ? -1 : 1));
  out.rank = place.get(p.id) || null;
  out.matches = (rows.find(r => r.who === p.id) || { matches: 0 }).matches;
  out.k = st.k;
  out.cuts = { up: full && m.tier < 3 ? st.k : 0, down: full && m.tier > 0 ? st.k : 0 };
  out.rows = list.map(r => ({ id: r.who, seed: r.seed, avatar: r.avatar.split(',').map(Number), level: r.level, xp: r.xp, rank: place.get(r.who) || null, badge: r.badge || null, you: r.who === p.id }));
  return json(out);
}
