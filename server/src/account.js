import Names from '../../www/js/names.js';
import Avatar from '../../www/js/avatar.js';
import Catalog from '../../www/js/catalog.js';
import { identity, refresh, revoke } from './apple.js';
import { agesOf, adultOf, youngOf, validBorn } from './age.js';
import { REGIONS, DEFAULT, regionOf } from './region.js';
import { LANGS } from './text.js';
import * as google from './google.js';
import { dots } from './rewards.js';
import { achCheck } from './ach.js';
import { arrive, touch } from './ref.js';

const DAY = 86400000;
// what the daily rewards, the pass and the league keep for a player; all of it goes with the account
const REWARD_TABLES = ['mission', 'wheel', 'wheel_ad', 'ad_nonce', 'ach', 'pass_xp', 'pass_seat', 'pass_claim', 'league_player'];
const START = 5000;
const LINK = 2500;
const MIN_ROOM = 1000;
export const STAKES = [100, 500, 2500, 10000, 50000];
export const ENTRY = 10;
// finished public matches an account needs before it may sit at a friend table with a stake
export const FRIEND_GAMES = 10;
export const BUYINS = [1000, 5000, 25000];

// a friend table's stake: payouts are counted in tenths of it; the top is a bound for the arithmetic, not a policy
export const stakeOk = s => Number.isInteger(s) && s >= 0 && s <= 1e9 && s % 10 === 0;

export const prizes = Catalog.prizes;

// Match chips move by a tenth of the stake each. The most a seat can lose is set aside at the deal, so no
// loss is ever forgiven; the rules phase changes the games count here and nowhere else.
export const maxLoss = games => 10 + 4 * games;
export const hold = (stake, games) => stake * maxLoss(games) / 10;

// the held amount back plus the match chips at stake/10 each
export const payout = (stake, games, chips) => hold(stake, games) + chips * stake / 10;

// What a seat is paid above its hold, given the chips it won or lost. A seat that could not be charged plays on without a bank, so
// what it lost (ghost, in chips) is nobody's to win: the winners' gains shrink together by that much.
export function gainOf(chips, all, ghost, stake) {
  const wins = all.reduce((n, c) => n + Math.max(0, c), 0);
  const cut = ghost > 0 && wins > 0 ? Math.max(0, (wins - ghost) / wins) : 1;
  const gain = chips * stake / 10;
  return gain > 0 && cut < 1 ? Math.floor(gain * cut) : gain;
}

// Level needed for each public table and each cup; a friend table takes the gate of the highest public stake at or below its own.
const GATES = { 100: 1, 500: 4, 2500: 10, 10000: 20, 50000: 30 };
const CUP_GATES = { 1000: 1, 5000: 10, 25000: 20 };
const FEES = { 100: 5, 500: 25, 2500: 125, 10000: 700, 50000: 4000 };
export const gates = () => ({ gate: GATES, cupGate: CUP_GATES, fee: FEES });

const tier = stake => STAKES.filter(s => s <= stake).pop() || 0;

// the table fee, taken from every seat at the deal; under the lowest table it is the same 5 % of the stake
export const feeFor = stake => !stake ? 0 : tier(stake) ? FEES[tier(stake)] : Math.floor(stake * 5 / 100);

// How many computer seats play sharp at a table, from the ladder in the settings: a public table by its stake, a cup by its buy-in,
// a friend table by the highest public stake at or below its own and none below the lowest.
export function strongFor(ladder, stake, buy) {
  const key = buy ? 'cup' + buy : tier(stake) && String(tier(stake));
  return key ? Number(ladder[key]) || 0 : 0;
}

// Why an account may not sit at a table with this stake, or null. Guests take the public 100 and 500 tables and no friend table at all.
export function barred(p, stake, pub) {
  if (!signedIn(p) && !(pub && stake > 0 && stake <= 500)) return { k: 'guest' };
  if (!stake) return null;
  const need = GATES[tier(stake)] || 1;
  if (p.level < need) return { k: 'level', need: need };
  if (!pub && p.pub_games < FRIEND_GAMES) return { k: 'games', need: FRIEND_GAMES };
  // a cooldown from leaving public tables covers the stake it was earned at and every larger one
  return pub && p.cool_until > Date.now() && stake >= p.cool_stake ? { k: 'cool', left: p.cool_until - Date.now() } : null;
}

// the level a seat at this table or cup needs, so a computer player is never below what a person could be
export const levelNeed = (stake, buy) => (buy ? CUP_GATES[buy] : GATES[tier(stake)]) || 1;

// Whether this player can put the chips on the table: kind is 'pub', 'friend' or 'cup', and a cup's stake is its buy-in. A debt shuts every
// table, stake 0 included. Chips bought in the last 72 hours stay off friend tables with a stake. It reads only the player row.
export function canStake(p, stake, kind) {
  if (p.debt > 0) return { k: 'debt' };
  const need = kind === 'cup' ? stake : ENTRY * stake;
  if (p.chips < need) return { k: 'poor' };
  if (kind === 'friend' && stake > 0 && p.fresh_until > Date.now() && p.chips - p.fresh < need) return { k: 'fresh', until: p.fresh_until };
  return null;
}

export function cupBarred(p, buy) {
  if (!signedIn(p)) return { k: 'guest' };
  return p.level < CUP_GATES[buy] ? { k: 'level', need: CUP_GATES[buy] } : null;
}

const ROLLS = 20;
const SESSIONS = 10;
const DEVICES = 10;
const PUSH = ['on', 'invite', 'daily', 'friend', 'week', 'dm'];
const TOKEN = /^([0-9a-f]{32})\.([0-9a-f]{64})$/;

const today = () => Math.floor(Date.now() / DAY);
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

function random(n) {
  return hex(crypto.getRandomValues(new Uint8Array(n)));
}

async function hash(s) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))));
}

// level n starts at 50n(n-1) xp, so the climb to level n+1 is 100n(n+1)/2 in total
export const levelAt = xp => {
  let n = 1;
  while (xp >= 50 * n * (n + 1)) n++;
  return n;
};

// claim: {set: {column: value}, where: 'sql with ? marks', args: [...]} makes a once-only grant (daily, bailout) one batch with its log row;
// pre: statements that run first, in the same batch (a purchase row); env marks the log row; also: statements that run after the log row,
// each guarding itself with changes() > 0 on the one before it, so a batch that logged nothing changes nothing more.
// A positive amount pays the debt first and the rest goes to the balance; the log row keeps the whole amount.
export function creditStmts(db, id, delta, reason, ref, claim) {
  const set = claim ? Object.keys(claim.set) : [];
  const pay = 'CASE WHEN ?1 > 0 THEN MIN(debt, ?1) ELSE 0 END';
  const stmts = [
    ...(claim && claim.pre || []),
    db.prepare('UPDATE players SET chips = chips + ?1 - ' + pay + ', debt = debt - ' + pay + set.map((k, i) => ', ' + k + ' = ?' + (i + 2)).join('') + ' WHERE id = ?' + (set.length + 2) + ' AND chips + ?1 >= 0' + (claim ? ' AND (' + claim.where + ')' : ''))
      .bind(delta, ...set.map(k => claim.set[k]), id, ...(claim ? claim.args : []))
  ];
  // a claim that pays nothing still sets its columns but leaves no log row
  if (delta) stmts.push(db.prepare('INSERT INTO chip_log (player, delta, reason, at, ref, env) SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE changes() > 0').bind(id, delta, reason, Date.now(), ref || null, claim && claim.env || null));
  if (claim && claim.also) stmts.push(...claim.also);
  return stmts;
}

// The only way chips change. Returns false when the player is gone, would go below zero or lost the claim.
// A ref makes the change happen once: the unique index fails the batch on a repeat, which counts as done.
export async function credit(db, id, delta, reason, ref, claim) {
  if (!delta && !claim) return true;
  // a retry after the balance has moved must still see the first run
  if (ref && await db.prepare('SELECT 1 FROM chip_log WHERE player = ? AND ref = ?').bind(id, ref).first()) return true;
  try {
    const r = await db.batch(creditStmts(db, id, delta, reason, ref, claim));
    return r[claim && claim.pre ? claim.pre.length : 0].meta.changes === 1;
  } catch (e) {
    if (ref && /UNIQUE/.test(e.message)) return true;
    throw e;
  }
}

// A refund takes chips back: what the balance holds, and the rest becomes debt. The only place that writes debt upward, so the log
// (minus the amount) and chips - debt stay in step. pre ends with the statement that guards the refund (a purchase turned refunded);
// also follows the log row as in creditStmts. Returns false when it had already run or the guard failed.
export async function takeBack(db, id, amount, ref, opts = {}) {
  if (!(amount > 0)) return false;
  if (await db.prepare('SELECT 1 FROM chip_log WHERE player = ? AND ref = ?').bind(id, ref).first()) return false;
  const pre = opts.pre || [];
  try {
    const r = await db.batch([
      ...pre,
      db.prepare('UPDATE players SET chips = chips - MIN(chips, ?1), debt = debt + ?1 - MIN(chips, ?1) WHERE id = ?2' + (pre.length ? ' AND changes() > 0' : '')).bind(amount, id),
      db.prepare("INSERT INTO chip_log (player, delta, reason, at, ref, env) SELECT ?1, ?2, ?6, ?3, ?4, ?5 WHERE changes() > 0").bind(id, -amount, Date.now(), ref, opts.env || null, opts.reason || 'refund'),
      ...(opts.also || [])
    ]);
    return r[pre.length].meta.changes === 1;
  } catch (e) {
    if (/UNIQUE/.test(e.message)) return false;
    throw e;
  }
}

// What a refund of a deleted account left, put back on the account that signs in with the same identity: the refund count, and the
// debt as a refund would take it (out of what the account holds, the rest owed). All identities of the deleted account share one
// group, so the debt comes back once whichever of them signs in first; the rows stay, each pointing at the account that holds its
// identity now, so a refund that comes later reaches a live one at once. The log ref carries the group's count of debts added (seq),
// so a debt that is added after a restore is restored too.
async function restoreMoney(db, id, h) {
  const row = await db.prepare('SELECT refunds, debt, grp, seq FROM money_ids WHERE hash = ? AND until > ?').bind(h, Date.now()).first();
  if (!row) return;
  const mark = db.prepare('UPDATE money_ids SET refunds = 0, debt = 0, owner = CASE WHEN hash = ?3 THEN ?1 ELSE owner END WHERE grp = ?2 AND EXISTS (SELECT 1 FROM money_ids m WHERE m.hash = ?3 AND m.grp = ?2 AND m.refunds = ?4 AND m.debt = ?5 AND m.seq = ?6)').bind(id, row.grp, h, row.refunds, row.debt, row.seq);
  const count = db.prepare('UPDATE players SET refunds = refunds + ?1 WHERE id = ?2 AND changes() > 0').bind(row.refunds, id);
  if (row.debt > 0) await takeBack(db, id, row.debt, 'restore:' + row.grp + ':' + row.seq, { pre: [mark], also: [count] });
  else await db.batch([mark, count]);
}

// The bonus for the first time an identity is attached to any account. It pays once: the hash stays in linked_ids when the account is
// deleted, so linking the same identity again pays nothing. These run right after the statement that attaches it and do nothing
// unless that one changed a row.
function bonusStmts(db, id, h) {
  return [
    db.prepare('INSERT OR IGNORE INTO linked_ids (hash, at) SELECT ?1, ?2 WHERE changes() > 0').bind(h, Date.now()),
    ...creditStmts(db, id, LINK, 'link', 'link:' + h, { set: {}, where: 'changes() > 0', args: [] })
  ];
}

// Several credits that stand or fall together: each one carries the guard (sql with ? marks, over rows that `done` changes), and
// `done` goes last. True when this run was the one that got through, so a repeat or a second click changes nothing.
export async function creditAll(db, list, guard, args, done) {
  const stmts = list.flatMap(c => creditStmts(db, c.id, c.delta, c.reason, c.ref, { set: {}, where: guard, args: args }));
  stmts.push(done);
  const r = await db.batch(stmts);
  return r[r.length - 1].meta.changes === 1;
}

// The deal's charge in one batch: the held amount (ref <match>:in) and the table fee (ref <match>:fee) both go, or neither.
// False when the player cannot cover both. friend: chips bought in the last 72 hours do not count.
export async function charge(db, id, held, fee, match, friend = false) {
  if (!held && !fee) return true;
  const ref = match + ':in';
  if (await db.prepare('SELECT 1 FROM chip_log WHERE player = ? AND ref = ?').bind(id, ref).first()) return true;
  const stmts = creditStmts(db, id, -held, 'escrow', ref, { set: {}, where: 'chips >= ? AND debt = 0' + (friend ? ' AND (fresh_until IS NULL OR fresh_until <= ? OR chips - fresh >= ?)' : ''), args: friend ? [held + fee, Date.now(), held + fee] : [held + fee] });
  if (fee) stmts.push(...creditStmts(db, id, -fee, 'fee', match + ':fee', { set: {}, where: 'EXISTS (SELECT 1 FROM chip_log WHERE player = ? AND ref = ?)', args: [id, ref] }));
  try {
    const r = await db.batch(stmts);
    return r[0].meta.changes === 1;
  } catch (e) {
    if (/UNIQUE/.test(e.message)) return true;
    throw e;
  }
}

// A leave from a started public match: counted once per match, and from the third in a rolling week the player pays one more
// stake (at most 2,500, destroyed), is flagged for the admin page and may not sit at that stake or a larger one for a while.
// Safe to run again for the same match.
export async function strike(db, id, match, code, stake, now = Date.now()) {
  await db.prepare('INSERT OR IGNORE INTO leaves (player, match, at, code, stake, kind) VALUES (?, ?, ?, ?, ?, ?)').bind(id, match, now, code, stake, 'pub').run();
  // a repeat works from the first run's time, so the cooldown does not move
  now = (await db.prepare('SELECT at FROM leaves WHERE player = ? AND match = ?').bind(id, match).first()).at;
  const { n } = await db.prepare('SELECT count(*) AS n FROM leaves WHERE player = ? AND at > ?').bind(id, now - 7 * DAY).first();
  if (n < 3) return n;
  const cost = Math.min(stake, 2500);
  let paid = 0;
  for (let i = 0; i < 2 && cost; i++) {
    const p = await player(db, id);
    if (!p) return n;
    paid = Math.min(cost, p.chips);
    if (!paid || await credit(db, id, -paid, 'leave', match + ':leave')) break;
  }
  const mins = n >= 6 ? 60 : 15;
  const until = now + mins * 60000;
  await db.batch([
    db.prepare('UPDATE players SET cool_until = CASE WHEN cool_until > ?1 THEN max(cool_until, ?2) ELSE ?2 END, cool_stake = CASE WHEN cool_until > ?1 THEN min(cool_stake, ?3) ELSE ?3 END WHERE id = ?4').bind(now, until, stake, id),
    db.prepare("INSERT INTO flags (kind, a, b, x, y, at) SELECT 'leave', ?1, ?2, ?3, ?4, ?5 WHERE NOT EXISTS (SELECT 1 FROM flags WHERE kind = 'leave' AND a = ?1 AND b = ?2)").bind(id, match, n, paid, now),
    db.prepare("INSERT INTO admin_log (at, who, action, target, detail) SELECT ?1, 'auto', 'leave', ?2, ?3 WHERE changes() > 0").bind(now, id, JSON.stringify({ match: match, leaves: n, paid: paid, minutes: mins }))
  ]);
  return n;
}

// Takes a strike back for a match that never started. The cooldown it may have set is left to run out.
export async function unstrike(db, id, match) {
  await db.batch([
    db.prepare('DELETE FROM leaves WHERE player = ? AND match = ?').bind(id, match),
    db.prepare("DELETE FROM flags WHERE kind = 'leave' AND a = ? AND b = ?").bind(id, match)
  ]);
  const paid = await db.prepare("SELECT delta FROM chip_log WHERE player = ? AND ref = ?").bind(id, match + ':leave').first();
  if (paid && paid.delta < 0) await credit(db, id, -paid.delta, 'leave', match + ':leaveback');
}

// The only way tokens change, with the same ref rule as credit(). A cap makes it an earning: the day's total may not pass it.
// opts is for a store purchase: env marks the log row, pre and post are statements in the same batch around the grant, and
// guard (sql with ? marks, args) lets the grant through only while the purchase row stands unrefunded.
export async function grantTokens(db, id, delta, reason, ref, cap, opts = {}) {
  if (!delta) return true;
  if (ref && await db.prepare('SELECT 1 FROM token_log WHERE ref = ?').bind(ref).first()) return true;
  const day = today();
  const pre = opts.pre || [];
  const guard = opts.guard ? ' AND (' + opts.guard + ')' : '';
  try {
    const r = await db.batch([
      ...pre,
      cap
        ? db.prepare('UPDATE players SET tokens = tokens + ?1, earn_day = ?3, earned = CASE WHEN earn_day = ?3 THEN earned + ?1 ELSE ?1 END WHERE id = ?2 AND (earn_day <> ?3 OR earned + ?1 <= ?4)').bind(delta, id, day, cap)
        : db.prepare('UPDATE players SET tokens = tokens + ?1 WHERE id = ?2 AND tokens + ?1 >= 0' + guard).bind(delta, id, ...(opts.args || [])),
      db.prepare('INSERT INTO token_log (player, delta, reason, ref, at, env) SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE changes() > 0').bind(id, delta, reason, ref || null, Date.now(), opts.env || null),
      ...(opts.post || [])
    ]);
    return r[pre.length].meta.changes === 1;
  } catch (e) {
    if (ref && /UNIQUE/.test(e.message)) return true;
    throw e;
  }
}

// A banned or locked player is refused unless any is set (deleting the account stays possible). Their sessions are kept,
// so lifting the ban or the lock needs nothing from them and the client keeps its key.
export async function verify(db, token, any) {
  const m = TOKEN.exec(token || '');
  if (!m) return null;
  const h = await hash(m[2]);
  const p = await db.prepare('SELECT p.* FROM players p JOIN sessions s ON s.player = p.id WHERE p.id = ?1 AND s.secret_hash = ?2' + (any ? '' : ' AND p.banned = 0 AND p.locked IS NULL')).bind(m[1], h).first();
  return p && Object.assign(p, { session: h });
}

// the error for a key that verify refused: a banned or locked player is told so and keeps the key, anything else is a dead login
export async function refusal(db, token) {
  const p = await verify(db, token, true);
  return p && p.banned ? 'banned' : p && p.locked ? 'locked' : 'auth';
}

export async function denied(db, request) {
  const k = await refusal(db, (request.headers.get('Authorization') || '').replace(/^Bearer /, ''));
  return fail(k, k === 'banned' || k === 'locked' ? 403 : 401);
}

export function player(db, id) {
  return db.prepare('SELECT * FROM players WHERE id = ?').bind(id).first();
}

// a player, or failing that a stored profile for the same lookups
export async function who(db, id) {
  const p = await player(db, id);
  if (p) return p;
  const q = await db.prepare('SELECT * FROM personas WHERE id = ?').bind(id).first();
  return q && Object.assign(q, { persona: true });
}

// What a guest tells support to have the account deleted. It comes from the session's stored hash, so only a device that is signed in
// can read it, and the admin page works it out again from the database.
export async function deleteCode(sessionHash) {
  return (await hash('delete:' + sessionHash)).slice(0, 10);
}

export const isVip = (p, now = Date.now()) => p.vip_until > now;

// a guest has no Apple or Google account behind the key
export const signedIn = p => !!(p.apple || p.google);

// the items a player wears, by slot; the felt is only for their own table. VIP items come off when the subscription ends.
export function worn(p, slots = Catalog.WORN, now = Date.now()) {
  const vip = isVip(p, now);
  return Object.fromEntries(slots.filter(k => p['wear_' + k] && (vip || !(Catalog.item(p['wear_' + k]) || {}).vip)).map(k => [k, p['wear_' + k]]));
}

export function seat(p) {
  return { pid: p.id, seed: p.name_seed, av: p.avatar.split(',').map(Number), level: p.level, wear: worn(p, ['frame', 'plate', 'back']), vip: isVip(p) };
}

// xp, games and wins for one finished match (and the public one that opens friend tables); a level-up pays 200 chips times the new level
export async function award(db, id, add) {
  await db.prepare('UPDATE players SET xp = xp + ?, games = games + 1, wins = wins + ?, pub_games = pub_games + ? WHERE id = ?').bind(add.xp, add.win ? 1 : 0, add.pub ? 1 : 0, id).run();
  const p = await db.prepare('SELECT xp, level FROM players WHERE id = ?').bind(id).first();
  if (!p) return;
  const to = levelAt(p.xp);
  if (to <= p.level) return;
  // only the settle that moves the level pays for it
  const r = await db.prepare('UPDATE players SET level = ? WHERE id = ? AND level = ?').bind(to, id, p.level).run();
  if (r.meta.changes !== 1) return;
  for (let l = p.level + 1; l <= to; l++) await credit(db, id, 200 * l, 'level');
  await achCheck(db, id, ['level']);
}

// The daily bonus by streak day: 500 up to 1,500 in steps of 200, then 1,700 from day 7 on.
const DAILY = [500, 700, 900, 1100, 1300, 1500, 1700];
export const dailyPay = day => DAILY[Math.min(day, 7) - 1];

// The streak day a claim made at this moment counts as. Every whole day skipped takes the streak back two days, never below day 1.
export function streakDay(p, at = Date.now()) {
  const missed = Math.max(0, Math.floor(at / DAY) - 1 - Math.floor(p.daily_at / DAY));
  return Math.min(7, Math.max(1, p.streak + 1 - 2 * missed));
}

// what a claim made at this moment pays
export const reward = (p, at = Date.now()) => dailyPay(streakDay(p, at));

// Chip packs the store charged for that were refused, bought through Apple and not yet told about: only the buyer can ask Apple for the
// money back, so the app says how, once for each of them.
const asked = async (db, id) => (await db.prepare("SELECT count(*) AS n FROM purchases WHERE player = ? AND refused = 1 AND refunded = 0 AND store = 'APP_STORE'").bind(id).first()).n;

function profile(p, ages, ask) {
  const last = Math.floor(p.daily_at / DAY);
  const now = today();
  return {
    seed: p.name_seed, avatar: p.avatar.split(',').map(Number), chips: p.chips, debt: p.debt, tokens: p.tokens, vipUntil: isVip(p) ? p.vip_until : 0, wear: worn(p), xp: p.xp, level: p.level,
    from: 50 * p.level * (p.level - 1), to: 50 * p.level * (p.level + 1), games: p.games, wins: p.wins,
    daily: { ready: last < now, streak: last >= now - 1 ? p.streak : 0, day: streakDay(p), reward: reward(p), next: [1, 2, 3, 4, 5, 6].map(i => dailyPay(streakDay(p) + i)) },
    bailout: p.chips < MIN_ROOM && Math.floor(p.bail_at / DAY) < now && !p.debt,
    apple: !!p.apple,
    google: !!p.google,
    signed: signedIn(p),
    linkBonus: LINK,
    born: !!p.born,
    minor: !adultOf(p, ages),
    // personalised ads are for adults only; no ad code reads it yet
    ads: { personal: adultOf(p, ages) },
    cool: p.cool_until > Date.now() ? { until: p.cool_until, stake: p.cool_stake } : null,
    typed: !!p.typed,
    voice: !!p.voice,
    lang: p.lang,
    region: p.region || DEFAULT,
    refundAsk: ask,
    push: Object.fromEntries(PUSH.map(k => [k, !!p['push_' + k]]))
  };
}

export const json = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { 'Content-Type': 'application/json' } });
export const fail = (error, status) => json({ error: error }, status || 400);

async function body(request) {
  try {
    const b = await request.json();
    return b && typeof b === 'object' ? b : {};
  } catch (e) {
    return {};
  }
}

// one secret per device, so signing in on a new one leaves the others signed in; a pruned session takes its device along
async function sessionStmts(db, id, secret) {
  return [
    db.prepare('INSERT INTO sessions (player, secret_hash, created) VALUES (?1, ?2, ?3)').bind(id, await hash(secret), Date.now()),
    db.prepare('DELETE FROM sessions WHERE player = ?1 AND rowid NOT IN (SELECT rowid FROM sessions WHERE player = ?1 ORDER BY created DESC, rowid DESC LIMIT ?2)').bind(id, SESSIONS),
    db.prepare('DELETE FROM devices WHERE player = ?1 AND session NOT IN (SELECT secret_hash FROM sessions WHERE player = ?1)').bind(id)
  ];
}

// a is {sub, aud, token} for an account made by signing in with Apple, or {sub} for Google; kind says which; born is the date of birth
async function guest(db, a, kind, born) {
  const id = random(16);
  const secret = random(32);
  const now = Date.now();
  const apple = kind === 'apple' ? a : null;
  await db.batch([
    db.prepare("INSERT INTO players (id, secret_hash, name_seed, avatar, chips, created, apple, apple_refresh, apple_client, google, born) VALUES (?, '', ?, ?, 0, ?, ?, ?, ?, ?, ?)")
      .bind(id, Names.pick(), Avatar.random().join(','), now, apple ? apple.sub : null, apple ? apple.token : null, apple && apple.token ? apple.aud : null, kind === 'google' ? a.sub : null, born),
    ...kind ? bonusStmts(db, id, await hash(kind + ':' + a.sub)) : [],
    ...creditStmts(db, id, START, 'start'),
    ...await sessionStmts(db, id, secret)
  ]);
  if (kind) await restoreMoney(db, id, await hash(kind + ':' + a.sub));
  return json({ id: id, secret: secret });
}

// every new account starts with chips, so keep one address from minting them in bulk
const limited = async (env, request) => env.GUESTS && !(await env.GUESTS.limit({ key: request.headers.get('CF-Connecting-IP') || '' })).success;

// A new account needs a real date of birth, and is refused outright when the player is too young for the country the call came from.
async function bornBad(env, request, born) {
  const now = Date.now();
  if (!validBorn(born, now)) return fail('born');
  if (youngOf(born, await agesOf(env.DB), countryOf(env, request), now)) return fail('young', 403);
  return null;
}

// A token counts once: its nonce was issued by /api/apple/nonce (or /api/google/nonce) and is used up here.
async function spendToken(env, b, check) {
  if (typeof b.token !== 'string' || typeof b.nonce !== 'string') return null;
  const a = await (check || identity)(env, b.token, b.nonce);
  if (!a) return null;
  const r = await env.DB.prepare('DELETE FROM nonces WHERE raw = ? AND exp > ?').bind(b.nonce, Date.now()).run();
  return r.meta.changes === 1 ? a : null;
}

async function signIn(env, request) {
  const b = await body(request);
  const a = await spendToken(env, b);
  if (!a) return fail('apple', 401);
  // an authorization code works once, so it is exchanged here and not again on the retry
  a.token = await refresh(env, typeof b.code === 'string' ? b.code : null, a.aud);
  return enter(env, request, a, 'apple', b.born, b.existing === true, b);
}

async function signInGoogle(env, request) {
  const b = await body(request);
  const a = await spendToken(env, b, google.identity);
  if (!a) return fail('google', 401);
  return enter(env, request, a, 'google', b.born, b.existing === true, b);
}

// kind is 'apple' or 'google': the identity column and the prefix of its ban hash, never user input.
// existing is the deletion page's sign-in: it never makes an account, and a banned or locked account gets a session too, which
// verify accepts for deleting the account and nothing else.
async function enter(env, request, a, kind, born, existing, b) {
  const db = env.DB;
  const old = await db.prepare(`SELECT id, banned, locked FROM players WHERE ${kind} = ?`).bind(a.sub).first();
  if (!old && existing) return fail('noaccount', 404);
  if (!old && await db.prepare('SELECT 1 FROM banned_ids WHERE hash = ?').bind(await hash(kind + ':' + a.sub)).first()) return fail('banned', 403);
  if (old) {
    if (old.banned && !existing) return fail('banned', 403);
    if (old.locked && !existing) return fail('locked', 403);
    const secret = random(32);
    await db.batch([
      ...kind === 'apple' ? [db.prepare('UPDATE players SET apple_refresh = COALESCE(?1, apple_refresh), apple_client = CASE WHEN ?1 IS NULL THEN apple_client ELSE ?2 END WHERE id = ?3').bind(a.token, a.aud, old.id)] : [],
      ...await sessionStmts(db, old.id, secret),
      // an account made before the bonus existed has no record yet; this pays nothing, it only stops a later delete and sign-in from being paid
      db.prepare('INSERT OR IGNORE INTO linked_ids (hash, at) VALUES (?, ?)').bind(await hash(kind + ':' + a.sub), Date.now())
    ]);
    await restoreMoney(db, old.id, await hash(kind + ':' + a.sub));
    await arrive(env, request, old.id, b, false);
    return json({ id: old.id, secret: secret });
  }
  const bad = await bornBad(env, request, born);
  if (bad) return bad;
  if (await limited(env, request)) return fail('slow', 429);
  const fresh = await unseen(db, await hash(kind + ':' + a.sub));
  try {
    const made = await guest(db, a, kind, born);
    await arrive(env, request, (await made.clone().json()).id, b, fresh);
    return made;
  } catch (e) {
    if (!/UNIQUE/.test(e.message)) throw e;
    // a parallel sign-in made the account first
    return enter(env, request, a, kind, born, existing, b);
  }
}

// whether nobody has used this identity before, which is when an invite code counts
const unseen = async (db, h) => !await db.prepare('SELECT 1 FROM linked_ids WHERE hash = ?').bind(h).first();

async function link(env, request, p) {
  const b = await body(request);
  const a = await spendToken(env, b);
  if (!a) return fail('apple', 401);
  const h = await hash('apple:' + a.sub);
  if (await env.DB.prepare('SELECT 1 FROM banned_ids WHERE hash = ?').bind(h).first()) return fail('banned', 403);
  const fresh = !p.apple && !p.google && await unseen(env.DB, h);
  const token = await refresh(env, typeof b.code === 'string' ? b.code : null, a.aud);
  try {
    const r = await env.DB.batch([
      env.DB.prepare('UPDATE players SET apple = ?1, apple_refresh = COALESCE(?2, apple_refresh), apple_client = CASE WHEN ?2 IS NULL THEN apple_client ELSE ?4 END WHERE id = ?3 AND (apple IS NULL OR apple = ?1)').bind(a.sub, token, p.id, a.aud),
      ...bonusStmts(env.DB, p.id, h)
    ]);
    if (r[0].meta.changes !== 1) return json({ k: 'linked' }, 409);
  } catch (e) {
    if (/UNIQUE/.test(e.message)) return json({ k: 'taken' }, 409);
    throw e;
  }
  await restoreMoney(env.DB, p.id, h);
  await arrive(env, request, p.id, b, fresh);
  await achCheck(env.DB, p.id);
}

async function linkGoogle(env, request, p) {
  const b = await body(request);
  const a = await spendToken(env, b, google.identity);
  if (!a) return fail('google', 401);
  const h = await hash('google:' + a.sub);
  if (await env.DB.prepare('SELECT 1 FROM banned_ids WHERE hash = ?').bind(h).first()) return fail('banned', 403);
  const fresh = !p.apple && !p.google && await unseen(env.DB, h);
  try {
    const r = await env.DB.batch([
      env.DB.prepare('UPDATE players SET google = ?1 WHERE id = ?2 AND (google IS NULL OR google = ?1)').bind(a.sub, p.id),
      ...bonusStmts(env.DB, p.id, h)
    ]);
    if (r[0].meta.changes !== 1) return json({ k: 'linked' }, 409);
  } catch (e) {
    if (/UNIQUE/.test(e.message)) return json({ k: 'taken' }, 409);
    throw e;
  }
  await restoreMoney(env.DB, p.id, h);
  await arrive(env, request, p.id, b, fresh);
  await achCheck(env.DB, p.id);
}

// An account made before the date was asked for answers once. Too young: the account is locked, shut out like a ban, and deleted after 30 days
// unless support sets another date (a parent may write in).
async function setBorn(env, p, request) {
  const db = env.DB;
  const now = Date.now();
  const b = await body(request);
  if (p.born) return fail('set', 409);
  if (!validBorn(b.born, now)) return fail('born');
  const young = youngOf(b.born, await agesOf(db), p.country, now);
  const r = await db.prepare('UPDATE players SET born = ?1, locked = ?2 WHERE id = ?3 AND born IS NULL').bind(b.born, young ? now : null, p.id).run();
  if (r.meta.changes !== 1) return fail('set', 409);
  if (!young) return null;
  await db.prepare('DELETE FROM devices WHERE player = ?').bind(p.id).run();
  await env.HUB.get(env.HUB.idFromName('h')).drop(p.id, null).catch(() => {});
  return fail('young', 403);
}

// The store's answer about the player's age, as the app reports it. Nothing can check it, so it only ever closes things: "under 18" is
// kept until support clears it, "18 or over" opens nothing and is not kept.
async function signal(db, p, request) {
  const b = await body(request);
  if (b.range !== 'minor' && b.range !== 'adult') return fail('range');
  if (b.range === 'adult') return null;
  await db.prepare("UPDATE players SET signal = 'minor', signal_at = ?1, signal_src = ?2 WHERE id = ?3 AND signal IS NULL").bind(Date.now(), b.source === 'apple' || b.source === 'google' ? b.source : null, p.id).run();
  return null;
}

async function reroll(db, p) {
  const day = today();
  let seed = Names.pick();
  if (seed === p.name_seed) seed = Names.pick();
  const r = await db.prepare('UPDATE players SET name_seed = ?1, rolls = CASE WHEN roll_day = ?2 THEN rolls + 1 ELSE 1 END, roll_day = ?2 WHERE id = ?3 AND (roll_day <> ?2 OR rolls < ?4)')
    .bind(seed, day, p.id, ROLLS).run();
  if (r.meta.changes !== 1) return fail('limit', 429);
}

async function daily(db, p) {
  const day = today();
  const last = Math.floor(p.daily_at / DAY);
  if (last >= day) return fail('claimed', 409);
  const streak = streakDay(p);
  if (!await credit(db, p.id, dailyPay(streak), 'daily', null, { set: { daily_at: Date.now(), streak: streak }, where: 'daily_at = ?', args: [p.daily_at] })) return fail('claimed', 409);
  await achCheck(db, p.id, ['streak']);
}

// the token comes from the phone, so its shape is checked: an APNs one goes into a URL
async function device(db, p, request) {
  const b = await body(request);
  if (b.kind !== 'apns' && b.kind !== 'fcm') return fail('kind');
  if (typeof b.token !== 'string' || !(b.kind === 'apns' ? /^[0-9a-fA-F]{32,200}$/ : /^[\w:.-]{20,4096}$/).test(b.token)) return fail('token');
  if (!Number.isInteger(b.tz) || b.tz < -840 || b.tz > 840) return fail('tz');
  const token = b.kind === 'apns' ? b.token.toLowerCase() : b.token;
  const now = Date.now();
  await db.batch([
    db.prepare('INSERT INTO devices (token, player, kind, lang, tz, session, created, seen) VALUES (?1, ?2, ?3, ?4, ?5, ?7, ?6, ?6) ON CONFLICT (token) DO UPDATE SET player = ?2, kind = ?3, lang = ?4, tz = ?5, session = ?7, seen = ?6')
      .bind(token, p.id, b.kind, LANGS.includes(b.lang) ? b.lang : 'en', b.tz, now, p.session),
    db.prepare('DELETE FROM devices WHERE player = ?1 AND rowid NOT IN (SELECT rowid FROM devices WHERE player = ?1 ORDER BY seen DESC, rowid DESC LIMIT ?2)').bind(p.id, DEVICES)
  ]);
}

async function prefs(db, p, request) {
  const b = await body(request);
  const keys = PUSH.filter(k => typeof b[k] === 'boolean');
  if (!keys.length) return fail('push');
  await db.prepare('UPDATE players SET ' + keys.map(k => 'push_' + k + ' = ?').join(', ') + ' WHERE id = ?').bind(...keys.map(k => +b[k]), p.id).run();
}

async function voiceSwitch(db, p, request) {
  const b = await body(request);
  if (typeof b.voice !== 'boolean') return fail('voice');
  await db.prepare('UPDATE players SET voice = ? WHERE id = ?').bind(+b.voice, p.id).run();
}

async function typedSwitch(db, p, request) {
  const b = await body(request);
  if (typeof b.typed !== 'boolean') return fail('typed');
  await db.prepare('UPDATE players SET typed = ? WHERE id = ?').bind(+b.typed, p.id).run();
}

// the app language decides which word lists apply to what this player types and reads
async function langSwitch(db, p, request) {
  const b = await body(request);
  if (!LANGS.includes(b.lang)) return fail('lang');
  await db.prepare('UPDATE players SET lang = ? WHERE id = ?').bind(b.lang, p.id).run();
}

// from the country Cloudflare saw; the dev server (PACE set) has no real one, so the tests pin it by header
function guess(env, request) {
  const h = request.headers;
  if (env.PACE) return h.get('X-Country') ? regionOf(h.get('X-Country'), h.get('X-Continent')) : DEFAULT;
  return regionOf(request.cf && request.cf.country, request.cf && request.cf.continent);
}

// the country code of the address a call came from, or null when there is none (XX and T1 are Cloudflare's unknown and Tor)
function countryOf(env, request) {
  const h = request.headers;
  const c = env.PACE ? h.get('X-Country') : h.get('CF-IPCountry') || (request.cf && request.cf.country);
  return /^[A-Z]{2}$/.test(c || '') && c !== 'XX' && c !== 'T1' ? c : null;
}

// The US state of the address a call came from, as US-WA, or null for any other country or a state Cloudflare does not give; the dev
// server has none either, so the tests pin it by header.
function stateOf(env, request, country) {
  const r = env.PACE ? request.headers.get('X-Region') : request.cf && request.cf.regionCode;
  return country === 'US' && /^[A-Z0-9]{1,3}$/.test(r || '') ? 'US-' + r : null;
}

// The country and US state the call came from, kept on the account for the chip pack switch. They are the address's, so nothing the
// player sends can change them; the dev server has no real ones, so the tests pin them by header. A call with no usable country, or a US one
// with no state, leaves the place unknown, which closes the packs.
export async function placed(env, p, request) {
  const c = countryOf(env, request);
  const st = c && stateOf(env, request, c);
  if (c === p.country && st === p.state) return;
  await env.DB.prepare('UPDATE players SET country = ?1, state = ?2 WHERE id = ?3').bind(c, st, p.id).run();
  p.country = c;
  p.state = st;
}

async function region(env, p, request) {
  const b = await body(request);
  if (!REGIONS.includes(b.region)) return fail('region');
  if (b.region === p.region) return;
  await env.DB.prepare('UPDATE players SET region = ? WHERE id = ?').bind(b.region, p.id).run();
  await env.HUB.get(env.HUB.idFromName('h')).move(p.id, b.region).catch(() => {});
}

// Ends this device's session and its device rows, or every session of the account. The hub drops the sockets that came with them.
async function signout(env, p, request) {
  const all = (await body(request)).all === true;
  const db = env.DB;
  await db.batch(all ? [
    db.prepare('DELETE FROM devices WHERE player = ?').bind(p.id),
    db.prepare('DELETE FROM sessions WHERE player = ?').bind(p.id)
  ] : [
    db.prepare('DELETE FROM devices WHERE player = ?1 AND session = ?2').bind(p.id, p.session),
    db.prepare('DELETE FROM sessions WHERE player = ?1 AND secret_hash = ?2').bind(p.id, p.session)
  ]);
  await env.HUB.get(env.HUB.idFromName('h')).drop(p.id, all ? null : p.session).catch(() => {});
  return json({ ok: true });
}

async function bailout(db, p) {
  if (p.debt > 0) return fail('debt', 409);
  if (p.chips >= MIN_ROOM) return fail('rich', 409);
  // the balance read above is part of the claim: a match settling in between makes the top-up miss, and the next try gets it
  const claim = { set: { bail_at: Date.now() }, where: 'bail_at < ? AND chips = ?', args: [today() * DAY, p.chips] };
  if (!await credit(db, p.id, MIN_ROOM - p.chips, 'bailout', null, claim)) return fail('claimed', 409);
}

export const rcBase = env => env.RC_API || 'https://api.revenuecat.com';

// Removes an account for good (the caller has revoked its Apple token). A banned account leaves the hash of each identity and the rows behind the ban.
export async function erase(env, p, ctx) {
  const db = env.DB;
  // deleting must not undo a ban: the identities are kept as hashes so the same ID cannot start over, and the rows behind
  // the ban stay for a year (reports, chips, matches, leaves, flags and trade phrases of the player)
  const keep = !!p.banned;
  const ids = [];
  if (keep && p.apple) ids.push(await hash('apple:' + p.apple));
  if (keep && p.google) ids.push(await hash('google:' + p.google));
  const now = Date.now();
  // What a refund would hold against the account stays under the identity for a year, and the chip purchases of the last 90 days
  // with the people the account sat with at friend tables, so a refund that comes after the deletion still counts. Kept apart from the ban.
  const idh = [];
  if (p.apple) idh.push(await hash('apple:' + p.apple));
  if (p.google) idh.push(await hash('google:' + p.google));
  const recent = (await db.prepare("SELECT tx, chips FROM purchases WHERE player = ? AND kind = 'chips' AND refunded = 0 AND refused = 0 AND env IS NOT 'SANDBOX' AND at > ?").bind(p.id, now - 90 * DAY).all()).results;
  const owed = idh.length && (p.debt > 0 || p.refunds > 0 || recent.length);
  const grp = random(8);
  const partners = owed && recent.length ? JSON.stringify((await db.prepare("SELECT DISTINCT b.player FROM match_seat a JOIN match_seat b ON b.match = a.match AND b.player <> a.player WHERE a.player = ? AND a.kind = 'friend' AND a.at > ? AND b.fake = 0").bind(p.id, now - 7 * DAY).all()).results.map(r => r.player)) : null;
  await db.batch([
    ...owed ? idh.map(h => db.prepare('INSERT OR REPLACE INTO money_ids (hash, refunds, debt, until, grp, owner) VALUES (?, ?, ?, ?, ?, NULL)').bind(h, p.refunds, p.debt, now + 365 * DAY, grp)) : [],
    ...owed ? recent.map(r => db.prepare('INSERT OR REPLACE INTO gone_tx (tx, hash, chips, until, partners, grp) VALUES (?, ?, ?, ?, ?, ?)').bind(r.tx, idh[0], r.chips, now + 90 * DAY, partners, grp)) : [],
    db.prepare('UPDATE money_ids SET owner = NULL WHERE owner = ?').bind(p.id),
    ...ids.map(h => db.prepare('INSERT OR IGNORE INTO banned_ids (hash, at) VALUES (?, ?)').bind(h, Date.now())),
    ...ids.map(h => db.prepare('INSERT OR IGNORE INTO kept_ids (player, hash) VALUES (?, ?)').bind(p.id, h)),
    ...(keep ? [db.prepare('INSERT OR REPLACE INTO kept (player, until) VALUES (?, ?)').bind(p.id, Date.now() + 365 * 86400000)] : []),
    db.prepare('DELETE FROM sessions WHERE player = ?').bind(p.id),
    db.prepare('DELETE FROM devices WHERE player = ?').bind(p.id),
    ...(keep ? [] : [db.prepare('DELETE FROM chip_log WHERE player = ?').bind(p.id)]),
    db.prepare('DELETE FROM token_log WHERE player = ?').bind(p.id),
    db.prepare('DELETE FROM owned WHERE player = ?').bind(p.id),
    db.prepare('DELETE FROM vip_drops WHERE player = ?').bind(p.id),
    db.prepare('DELETE FROM shop_ok WHERE player = ?').bind(p.id),
    db.prepare('DELETE FROM active WHERE player = ?').bind(p.id),
    db.prepare('DELETE FROM purchases WHERE player = ?').bind(p.id),
    db.prepare('DELETE FROM friends WHERE a = ?1 OR b = ?1').bind(p.id),
    db.prepare('DELETE FROM messages WHERE sender = ?1 OR recipient = ?1').bind(p.id),
    // a mail still waiting for the hourly digest holds the report's text, so it goes with the report
    ...(keep ? [] : [db.prepare('DELETE FROM mail_log WHERE sent = 0 AND report IN (SELECT id FROM reports WHERE reporter = ?1 OR reported = ?1)').bind(p.id)]),
    ...(keep ? [] : [db.prepare('DELETE FROM reports WHERE reporter = ?1 OR reported = ?1').bind(p.id)]),
    ...(keep ? [] : [db.prepare('DELETE FROM match_seat WHERE player = ?').bind(p.id)]),
    ...(keep ? [] : [db.prepare('DELETE FROM leaves WHERE player = ?').bind(p.id)]),
    ...(keep ? [] : [db.prepare('DELETE FROM trade_hits WHERE player = ?').bind(p.id)]),
    db.prepare('DELETE FROM persona_flow WHERE player = ?').bind(p.id),
    db.prepare('DELETE FROM friend_day WHERE player = ?').bind(p.id),
    ...REWARD_TABLES.map(t => db.prepare('DELETE FROM ' + t + ' WHERE player = ?').bind(p.id)),
    db.prepare("DELETE FROM ev_done WHERE ref LIKE '%:' || ?").bind(p.id),
    db.prepare('DELETE FROM league_member WHERE who = ?').bind(p.id),
    db.prepare('DELETE FROM league_badge WHERE who = ?').bind(p.id),
    db.prepare('DELETE FROM referral WHERE inviter = ?1 OR invitee = ?1').bind(p.id),
    db.prepare('DELETE FROM sign_trace WHERE player = ?').bind(p.id),
    ...(keep ? [] : [db.prepare('DELETE FROM held WHERE player = ?').bind(p.id)]),
    db.prepare('DELETE FROM players WHERE id = ?').bind(p.id)
  ]);
  // RevenueCat keeps the purchase history by account id, so it goes too; a failure there never stops the deletion
  if (env.RC_SECRET_KEY) {
    const gone = fetch(rcBase(env) + '/v1/subscribers/' + p.id, { method: 'DELETE', headers: { Authorization: 'Bearer ' + env.RC_SECRET_KEY } }).catch(() => {});
    if (ctx) ctx.waitUntil(gone);
    else await gone;
  }
}

export async function api(request, env, ctx) {
  const db = env.DB;
  const path = new URL(request.url).pathname;
  const method = request.method;
  if (path === '/api/guest' && method === 'POST') {
    const b = await body(request);
    const bad = await bornBad(env, request, b.born);
    if (bad) return bad;
    if (await limited(env, request)) return fail('slow', 429);
    const made = await guest(db, null, null, b.born);
    await arrive(env, request, (await made.clone().json()).id, b, false);
    // the dev server can make an account that already has an identity, which saves the tests a database call each
    if (env.PACE && request.headers.get('X-Test-Signed')) {
      await db.prepare("UPDATE players SET apple = 'test-' || id WHERE id = ?").bind((await made.clone().json()).id).run();
    }
    return made;
  }
  if (path.startsWith('/api/apple') && !env.APPLE_KEY) return fail('apple', 503);
  if (path.startsWith('/api/google') && !google.configured(env)) return fail('google', 503);
  if ((path === '/api/apple/nonce' || path === '/api/google/nonce') && method === 'POST') {
    if (env.NONCES && !env.PACE && !(await env.NONCES.limit({ key: request.headers.get('CF-Connecting-IP') || '' })).success) return fail('slow', 429);
    const raw = random(16);
    const now = Date.now();
    await db.batch([
      db.prepare('DELETE FROM nonces WHERE exp < ?').bind(now),
      db.prepare('INSERT INTO nonces (raw, exp) VALUES (?, ?)').bind(raw, now + 600000)
    ]);
    return json({ nonce: raw });
  }
  if (path === '/api/apple' && method === 'POST') return signIn(env, request);
  if (path === '/api/google' && method === 'POST') return signInGoogle(env, request);
  const p = await verify(db, (request.headers.get('Authorization') || '').replace(/^Bearer /, ''), (path === '/api/me' && method === 'DELETE') || (path === '/api/signout' && method === 'POST'));
  if (!p) return denied(db, request);
  if (!p.region) {
    p.region = guess(env, request);
    await db.prepare('UPDATE players SET region = ?1 WHERE id = ?2 AND region IS NULL').bind(p.region, p.id).run();
  }
  await placed(env, p, request);
  if (path === '/api/me' && method === 'DELETE') {
    let token = p.apple_refresh;
    let client = p.apple_client;
    if (p.apple && !token && env.APPLE_KEY) {
      // no token was kept, so Apple has to be asked again before the account goes
      const b = await body(request);
      const a = await spendToken(env, b);
      if (!a || a.sub !== p.apple) return fail('reauth', 409);
      token = await refresh(env, typeof b.code === 'string' ? b.code : null, a.aud);
      if (!token) return fail('apple', 502);
      client = a.aud;
    }
    await revoke(env, token, client);
    await erase(env, p, ctx);
    // an old client that did not warn can still tell the player the subscription is theirs to stop
    return json({ ok: true, vip: isVip(p) });
  }
  if (path === '/api/me' && method === 'GET') {
    await touch(env, request, p.id);
    return json(Object.assign(profile(p, await agesOf(db), await asked(db, p.id)), { today: await dots(db, p) }));
  }
  if (path === '/api/me/code' && method === 'GET') return json({ code: await deleteCode(p.session) });
  if (path === '/api/signout' && method === 'POST') return signout(env, p, request);
  if (path === '/api/device' && method === 'DELETE') {
    const b = await body(request);
    await db.prepare('DELETE FROM devices WHERE (token = ?1 OR token = lower(?1)) AND player = ?2').bind(String(b.token), p.id).run();
    return json({ ok: true });
  }
  if (method !== 'POST') return fail('nope', 404);
  let err = null;
  if (path === '/api/name') err = await reroll(db, p);
  else if (path === '/api/avatar') {
    const b = await body(request);
    if (!Avatar.valid(b.avatar)) return fail('avatar');
    await db.prepare('UPDATE players SET avatar = ? WHERE id = ?').bind(b.avatar.join(','), p.id).run();
  } else if (path === '/api/daily') err = await daily(db, p);
  else if (path === '/api/bailout') err = await bailout(db, p);
  else if (path === '/api/device') err = await device(db, p, request);
  else if (path === '/api/push') err = await prefs(db, p, request);
  else if (path === '/api/born') err = await setBorn(env, p, request);
  else if (path === '/api/signal') err = await signal(db, p, request);
  else if (path === '/api/region') err = await region(env, p, request);
  else if (path === '/api/typed') err = await typedSwitch(db, p, request);
  else if (path === '/api/voice') err = await voiceSwitch(db, p, request);
  else if (path === '/api/lang') err = await langSwitch(db, p, request);
  else if (path === '/api/apple/link') err = await link(env, request, p);
  else if (path === '/api/google/link') err = await linkGoogle(env, request, p);
  else return fail('nope', 404);
  if (err) return err;
  const row = await db.prepare('SELECT * FROM players WHERE id = ?').bind(p.id).first();
  return row ? json(profile(row, await agesOf(db), await asked(db, p.id))) : fail('auth', 401);
}
