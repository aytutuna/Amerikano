import { setting } from './admin.js';
import { signedIn, credit, player, verify, denied, json } from './account.js';
import { isoWeek } from './league.js';

// a friend counts once they have finished this many public or cup matches
export const ACH_FRIEND_MATCHES = 10;

// [key, where the number comes from, the line it has to reach, chips]; cup_final and cup_win have no count, the cup payout names them
export const ACH = [
  ['first_match', 'play', 'pub_matches', 1, 500],
  ['first_win', 'play', 'pub_wins', 1, 1000],
  ['first_hand', 'play', 'hands', 1, 500],
  ['matches_10', 'play', 'pub_matches', 10, 1000],
  ['matches_100', 'play', 'pub_matches', 100, 5000],
  ['matches_1000', 'play', 'pub_matches', 1000, 20000],
  ['run_3', 'play', 'win_run', 3, 2000],
  ['run_5', 'play', 'win_run', 5, 5000],
  ['hands_100', 'play', 'hands', 100, 5000],
  ['first_cup', 'play', 'cups', 1, 1000],
  ['cup_final', 'cup', null, 1, 2500],
  ['cup_win', 'cup', null, 1, 5000],
  ['streak_7', 'streak', 'streak', 7, 2000],
  ['days_30', 'play', 'play_days', 30, 5000],
  ['level_10', 'level', 'level', 10, 2000],
  ['level_25', 'level', 'level', 25, 5000],
  ['level_50', 'level', 'level', 50, 15000],
  ['first_friend', 'friends', 'friends', 1, 500],
  ['friends_10', 'friends', 'friends', 10, 2000],
  ['first_gift', 'gift', 'gift', 1, 500]
].map(a => ({ key: a[0], src: a[1], col: a[2], need: a[3], chips: a[4] }));

// friends of this player who have finished enough matches
export async function friendCount(db, id) {
  const r = await db.prepare("SELECT count(*) AS n FROM friends f JOIN players q ON q.id = CASE WHEN f.a = ?1 THEN f.b ELSE f.a END WHERE f.state = 'friend' AND (f.a = ?1 OR f.b = ?1) AND q.pub_matches >= ?2").bind(id, ACH_FRIEND_MATCHES).first();
  return r.n;
}

// the numbers behind the keys of the given sources, read from the account as it is now
async function counts(db, p, srcs) {
  const out = { streak: p.streak, level: p.level, pub_matches: p.pub_matches, pub_wins: p.pub_wins, hands: p.hands, win_run: p.win_run, cups: p.cups, play_days: p.play_days };
  if (srcs.includes('friends')) out.friends = await friendCount(db, p.id);
  if (srcs.includes('gift')) out.gift = (await db.prepare("SELECT count(*) AS n FROM (SELECT 1 FROM chip_log WHERE player = ? AND reason = 'gift' LIMIT 1)").bind(p.id).first()).n;
  return out;
}

// Pays what the account has earned and not been paid for yet. srcs names the kinds of count that may have moved (default all) and facts
// the keys that have no count (a cup reached or won). Does nothing for a guest: their counts keep running and are paid when they sign in.
export async function achCheck(db, id, srcs, facts = []) {
  if ((await setting(db, 'ach')) === '0') return;
  const p = await player(db, id);
  if (!p || !signedIn(p)) return;
  const all = ['play', 'streak', 'level', 'friends', 'gift'];
  const kinds = srcs || all;
  const have = await counts(db, p, kinds);
  const done = new Set((await db.prepare('SELECT key FROM ach WHERE player = ?').bind(id).all()).results.map(r => r.key));
  for (const a of ACH) {
    if (done.has(a.key)) continue;
    if (a.src === 'cup' ? !facts.includes(a.key) : !kinds.includes(a.src) || have[a.col] < a.need) continue;
    const at = [id, a.key];
    // the chips and the earned mark are one batch behind the credit's ref, so two paths reaching the same line pay once
    await credit(db, id, a.chips, 'achievement', 'ach:' + a.key, {
      set: {},
      where: 'NOT EXISTS (SELECT 1 FROM ach WHERE player = ? AND key = ?)',
      args: at,
      also: [db.prepare('INSERT OR IGNORE INTO ach (player, key, at) SELECT ?, ?, ? WHERE changes() > 0').bind(id, a.key, Date.now())]
    });
  }
}

// the friends of a player, who are checked again when that player's count of matches crosses the line
export async function achFriends(db, id) {
  const { results } = await db.prepare("SELECT CASE WHEN a = ?1 THEN b ELSE a END AS id FROM friends WHERE state = 'friend' AND (a = ?1 OR b = ?1)").bind(id).all();
  for (const f of results) await achCheck(db, f.id, ['friends']);
}

async function list(db, p) {
  const on = (await setting(db, 'ach')) !== '0';
  const signed = signedIn(p);
  // the safety net for the friend keys: a friend's counter may have crossed while a check was missed
  if (on && signed) await achCheck(db, p.id, ['friends', 'level', 'streak']);
  const now = await player(db, p.id);
  const have = await counts(db, now, ['friends', 'gift']);
  const done = new Set((await db.prepare('SELECT key FROM ach WHERE player = ?').bind(p.id).all()).results.map(r => r.key));
  const items = ACH.map(a => {
    const item = { key: a.key, chips: a.chips, done: done.has(a.key) };
    if (a.col && a.col !== 'gift') {
      item.need = a.need;
      item.have = Math.min(have[a.col], a.need);
    }
    return item;
  });
  // the title the pass gave and the weekly top-three badges, which the profile shows under the name
  const badges = (await db.prepare('SELECT week, tier FROM league_badge WHERE who = ? ORDER BY week DESC').bind(p.id).all()).results;
  const badge = { n: badges.length, last: badges.length ? { tier: badges[0].tier, week: isoWeek(badges[0].week) } : null };
  return json({ on: on, signed: signed, done: done.size, total: ACH.length, list: items, title: now.title || null, badges: badge });
}

export async function achievements(request, env) {
  const p = await verify(env.DB, (request.headers.get('Authorization') || '').replace(/^Bearer /, ''));
  if (!p) return denied(env.DB, request);
  return list(env.DB, p);
}
