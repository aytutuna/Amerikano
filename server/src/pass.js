import Catalog from '../../www/js/catalog.js';
import { setting } from './admin.js';
import { signedIn, creditStmts, grantTokens, isVip, player, json, fail } from './account.js';
import { seasonKey } from './rewards.js';

const DAY = 86400000;
const TIERS = 30;
const TRACKS = ['free', 'prem'];

// a pass runs to the end of its month, and VIP holds it through its paid months
export const hasPass = (p, now = Date.now()) => p.pass_until > now || isVip(p, now);

const prevOf = abs => (abs % 100 === 1 ? abs - 89 : abs - 1);

// the last moment a season's rewards can be claimed: the end of the 7th of the next month
const windowEnd = abs => Date.UTC(Math.floor(abs / 100), abs % 100, 8);

const tierOf = xp => Math.min(TIERS, Math.floor(xp / Catalog.PASS_XP));

// the premium right: a seat row, or for the current season the pass or VIP held right now
export const premiumOf = (p, seat, cur) => !!seat || (cur && hasPass(p));

// Where a player stands in one season (abs is the plain key; a test account keeps its rows under the negated one). The premium
// right is a seat row, or for the current season the pass or VIP held right now.
async function standing(db, p, c, abs) {
  const key = c.shift ? -abs : abs;
  const cur = abs === Math.abs(c.season);
  const at = Date.now() + c.shift * DAY;
  const xp = await db.prepare('SELECT xp FROM pass_xp WHERE player = ? AND season = ?').bind(p.id, key).first();
  const seat = await db.prepare('SELECT src FROM pass_seat WHERE player = ? AND season = ?').bind(p.id, key).first();
  const claimed = { free: [], prem: [] };
  for (const r of (await db.prepare('SELECT track, tier FROM pass_claim WHERE player = ? AND season = ?').bind(p.id, key).all()).results) claimed[r.track].push(r.tier);
  const have = xp ? xp.xp : 0;
  return { season: abs, key: key, cur: cur, open: cur || (abs === prevOf(Math.abs(c.season)) && at < windowEnd(abs)), xp: have, tier: tierOf(have),
    premium: premiumOf(p, seat, cur), seat: !!seat, claimed: claimed, end: windowEnd(abs) };
}

const rewardAt = (track, tier) => Catalog.PASS_TIERS[track][tier];

// the cells a player can claim now in a season
function waiting(st) {
  let n = 0;
  for (const track of TRACKS) {
    if (track === 'prem' && !st.premium) continue;
    for (const k of Object.keys(Catalog.PASS_TIERS[track])) if (Number(k) <= st.tier && !st.claimed[track].includes(Number(k))) n++;
  }
  return n;
}

// the count behind the lobby button's dot: rewards waiting in this season, and in the last one while its days are open
export async function passWaiting(db, p, c) {
  if (!signedIn(p)) return 0;
  const cur = Math.abs(c.season);
  let n = waiting(await standing(db, p, c, cur));
  const old = await standing(db, p, c, prevOf(cur));
  if (old.open) n += waiting(old);
  return n;
}

export async function passView(db, p, c, abs) {
  const cur = Math.abs(c.season);
  const now = await player(db, p.id);
  const signed = signedIn(p);
  const st = await standing(db, p, c, abs === prevOf(cur) ? abs : cur);
  const old = await standing(db, p, c, prevOf(cur));
  return json({
    signed: signed, season: st.season, cur: st.cur, open: st.open, xp: st.xp, tier: st.tier, premium: st.premium, held: hasPass(p),
    claimed: st.claimed, waiting: signed ? waiting(st) : 0, end: st.end, vip: isVip(p),
    prev: signed && old.open && waiting(old) ? { season: old.season, waiting: waiting(old), end: old.end } : null,
    offer: (await setting(db, 'pass')) === '1', chips: now.chips, tokens: now.tokens
  });
}

// One tier of one track: the claim row, the chips, the tokens and the thing to keep are one batch, and each step waits on the one
// before it through changes(), so a tier that was already claimed, here or on another device, pays nothing twice.
async function claimTier(db, p, st, track, tier) {
  const r = rewardAt(track, tier);
  const id = p.id;
  const tail = ':' + st.key + ':' + track + ':' + tier;
  // a premium tier needs the seat at the moment it is written, so a refund that took the seat meanwhile stops it
  const row = track === 'prem'
    ? db.prepare('INSERT OR IGNORE INTO pass_claim (player, season, track, tier, at) SELECT ?1, ?2, ?3, ?4, ?5 WHERE EXISTS (SELECT 1 FROM pass_seat WHERE player = ?1 AND season = ?2)')
    : db.prepare('INSERT OR IGNORE INTO pass_claim (player, season, track, tier, at) VALUES (?1, ?2, ?3, ?4, ?5)');
  const stmts = [row.bind(id, st.key, track, tier, Date.now())];
  if (r.chips) stmts.push(...creditStmts(db, id, r.chips, 'pass', 'pass' + tail, { set: {}, where: 'changes() > 0', args: [] }));
  const post = [];
  const owned = item => db.prepare('INSERT OR IGNORE INTO owned (player, item, at) SELECT ?, ?, ? WHERE changes() > 0').bind(id, item, Date.now());
  if (r.item) post.push(owned(Catalog.passItem(st.season, r.item)));
  if (r.title) post.push(owned(r.title), db.prepare('UPDATE players SET title = ? WHERE id = ? AND title IS NULL AND changes() > 0').bind(r.title, id));
  // token refs carry the player: the log's ref is unique across everyone
  if (r.tokens) await grantTokens(db, id, r.tokens, 'pass', 'pass:' + id + tail, 0, { pre: stmts, guard: 'changes() > 0', post: post });
  else await db.batch([...stmts, ...post]);
}

export async function passClaim(env, p, request, c) {
  const db = env.DB;
  if (!signedIn(p)) return fail('guest', 403);
  const b = await request.json().catch(() => ({})) || {};
  const cur = Math.abs(c.season);
  const abs = b.season === undefined ? cur : b.season;
  if (abs !== cur && abs !== prevOf(cur)) return fail('season');
  const st = await standing(db, p, c, abs);
  if (!st.open) return fail('closed', 403);
  const todo = [];
  if (b.all) {
    for (const track of TRACKS) {
      if (track === 'prem' && !st.premium) continue;
      for (const k of Object.keys(Catalog.PASS_TIERS[track])) if (Number(k) <= st.tier && !st.claimed[track].includes(Number(k))) todo.push([track, Number(k)]);
    }
  } else {
    if (!TRACKS.includes(b.track) || !Number.isInteger(b.tier) || b.tier < 1 || b.tier > TIERS || !rewardAt(b.track, b.tier)) return fail('tier');
    if (b.tier > st.tier) return fail('tier', 403);
    if (st.claimed[b.track].includes(b.tier)) return fail('claimed', 409);
    if (b.track === 'prem' && !st.premium) return fail('premium', 403);
    todo.push([b.track, b.tier]);
  }
  // a season's right is written the first time it is used, and only for the current one
  if (todo.some(t => t[0] === 'prem') && !st.seat && st.cur) {
    const now = Date.now();
    await db.prepare('INSERT OR IGNORE INTO pass_seat (player, season, src) SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM players WHERE id = ?1 AND (pass_until > ?4 OR vip_until > ?4))').bind(p.id, st.key, p.pass_until > now ? 'buy' : 'vip', now).run();
  }
  // one tier at a time: a tier that another device took meanwhile is skipped by its own claim row, and never rolls the rest back
  for (const [track, tier] of todo) await claimTier(db, p, st, track, tier);
  return passView(db, await player(db, p.id), c, abs);
}

// The premium right a purchase writes, in the same batch as the purchase: only for the month it was bought in, and only while the
// purchase stands. A pass replaces a seat that VIP gave.
export const seatStmt = (db, id, season, tx) =>
  db.prepare("INSERT INTO pass_seat (player, season, src) SELECT ?1, ?2, 'buy' WHERE EXISTS (SELECT 1 FROM purchases WHERE tx = ?3 AND player = ?1 AND refunded = 0) ON CONFLICT (player, season) DO UPDATE SET src = 'buy'").bind(id, season, tx);

// the seasons from one moment to another, as keys
const seasonsBetween = (from, to) => {
  const out = [];
  for (let k = seasonKey(from); k <= seasonKey(to - 1); k = k % 100 === 12 ? k + 89 : k + 1) out.push(k);
  return out;
};

// The premium tokens a refund takes back: those claimed in a season and still held, as for a token pack. Claimed items and titles
// stay. What an earlier refund took and its reversal gave back is counted, so a second refund of the same purchase takes them again.
async function tokensBack(db, id, season, ref) {
  // the player is already in the query, and D1 refuses a long pattern
  const mine = 'pass:%:' + season + ':prem:%';
  const back = 'pass-refund:%:' + season + ':%';
  const again = 'pass-reversed:%:' + season + ':%';
  const got = await db.prepare('SELECT coalesce(sum(delta), 0) AS n FROM token_log WHERE player = ?1 AND (ref LIKE ?2 OR ref LIKE ?3 OR ref LIKE ?4)').bind(id, mine, back, again).first();
  const p = await player(db, id);
  if (!p || !(got.n > 0)) return 0;
  const take = Math.min(got.n, p.tokens);
  if (take > 0) await grantTokens(db, id, -take, 'refund', 'pass-refund:' + id + ':' + season + ':' + ref);
  return take;
}

// the purchase and its reversals count, so a second refund writes refs of its own
const cycleRef = r => r.tx + (r.cycles ? ':' + r.cycles : '');

// the accounts a VIP month gave the premium right to: the one holding it now, the one that paid and everyone who collected its drops
async function holders(db, r) {
  const ids = new Set([r.player]);
  const paid = await db.prepare('SELECT player FROM token_log WHERE ref = ?').bind('rc:' + r.tx).first();
  if (paid) ids.add(paid.player);
  for (const d of (await db.prepare('SELECT DISTINCT player FROM vip_drops WHERE sub = ?').bind(r.orig || r.tx).all()).results) ids.add(d.player);
  return [...ids];
}

// What a refund of a pass or of a VIP month does to the premium right of the seasons it covered. src is the seat it wrote. A season
// that another pass, another VIP month or the other kind of seat still holds keeps its right; otherwise the seat goes (so the premium
// tiers not yet claimed close) and the premium tokens still held are taken back, from every account that held the right through this
// purchase. Each deleted seat is written to the admin log first, which is what a reversal restores from. A flag tells the admin page
// what had been claimed.
export async function seatsBack(db, r, src, from, to) {
  const ids = src === 'vip' ? await holders(db, r) : [r.player];
  for (const abs of seasonsBetween(from, to)) for (const id of ids) await seatBack(db, r, src, abs, id);
}

async function seatBack(db, r, src, abs, id) {
  const start = Date.UTC(Math.floor(abs / 100), abs % 100 - 1, 1);
  const end = Date.UTC(Math.floor(abs / 100), abs % 100, 1);
  const vip = () => db.prepare('SELECT 1 FROM purchases WHERE player = ? AND product = ? AND refunded = 0 AND tx <> ? AND at < ? AND until > ?').bind(id, Catalog.VIP, r.tx, end, start).first();
  if (src === 'buy') {
    if (await db.prepare('SELECT 1 FROM purchases WHERE player = ? AND product = ? AND refunded = 0 AND until = ? AND tx <> ?').bind(id, Catalog.PASS, r.until, r.tx).first()) return;
    // a VIP month paid for the same season holds the right on its own
    if (await vip()) {
      await db.prepare("UPDATE pass_seat SET src = 'vip' WHERE player = ? AND season = ? AND src = 'buy'").bind(id, abs).run();
      return;
    }
  } else if (await vip()) return;
  const detail = JSON.stringify({ tx: r.tx, cycles: r.cycles || 0, season: abs, src: src });
  await db.prepare("INSERT INTO admin_log (at, who, action, target, detail) SELECT ?1, 'auto', 'seat-back', ?2, ?3 WHERE EXISTS (SELECT 1 FROM pass_seat WHERE player = ?2 AND season = ?4 AND src = ?5) AND NOT EXISTS (SELECT 1 FROM admin_log WHERE action = 'seat-back' AND target = ?2 AND detail = ?3)").bind(Date.now(), id, detail, abs, src).run();
  await db.prepare('DELETE FROM pass_seat WHERE player = ? AND season = ? AND src = ?').bind(id, abs, src).run();
  if (await db.prepare('SELECT 1 FROM pass_seat WHERE player = ? AND season = ?').bind(id, abs).first()) return;
  const taken = await tokensBack(db, id, abs, cycleRef(r));
  const n = (await db.prepare("SELECT count(*) AS n FROM pass_claim WHERE player = ? AND season = ? AND track = 'prem'").bind(id, abs).first()).n;
  if (n) await db.prepare("INSERT INTO flags (kind, a, b, x, y, at, note) SELECT 'refund', ?1, ?2, ?3, 0, ?4, ?5 WHERE NOT EXISTS (SELECT 1 FROM flags WHERE kind = 'refund' AND b = ?2)").bind(id, r.tx + ':pass:' + abs, taken, Date.now(), 'premium tiers claimed: ' + n + ', tokens taken back: ' + taken).run();
}

// A reversed refund of a pass or of a VIP month gives back the seats it deleted and the premium tokens it took. It runs before the
// purchase counts again, so a store retry after a failure finds it still refunded; every step is safe to repeat.
export async function seatsReturn(db, r) {
  const { results } = await db.prepare("SELECT target, detail FROM admin_log WHERE action = 'seat-back' AND json_extract(detail, '$.tx') = ?1 AND json_extract(detail, '$.cycles') = ?2").bind(r.tx, r.cycles || 0).all();
  for (const row of results) {
    const d = JSON.parse(row.detail);
    await db.prepare("INSERT INTO pass_seat (player, season, src) VALUES (?1, ?2, ?3) ON CONFLICT (player, season) DO UPDATE SET src = CASE WHEN excluded.src = 'buy' THEN 'buy' ELSE src END").bind(row.target, d.season, d.src).run();
    const took = await db.prepare('SELECT delta FROM token_log WHERE ref = ?').bind('pass-refund:' + row.target + ':' + d.season + ':' + cycleRef(r)).first();
    if (took) await grantTokens(db, row.target, -took.delta, 'reversed', 'pass-reversed:' + row.target + ':' + d.season + ':' + cycleRef(r));
  }
}
