import Catalog from '../../www/js/catalog.js';
import { seasonKey } from './rewards.js';
import { setting } from './admin.js';
import { agesOf, adultOf } from './age.js';
import { hasPass, seatStmt, seatsBack, seatsReturn } from './pass.js';
import { verify, denied, placed, player, grantTokens, credit, takeBack, worn, isVip, rcBase, signedIn, json, fail } from './account.js';

const DAY = 86400000;
const SYNC_GAP = 10000;
const ID = /^[0-9a-f]{32}$/;
const FRESH = 72 * 3600000;
const FAR = 8640000000000000;

// Play sends a subscription as <product>:<base plan>
const strip = id => typeof id === 'string' ? id.split(':')[0] : id;

export async function owns(db, id, item) {
  return !!await db.prepare('SELECT 1 FROM owned WHERE player = ? AND item = ?').bind(id, item).first();
}

async function body(request) {
  try {
    const b = await request.json();
    return b && typeof b === 'object' ? b : {};
  } catch (e) {
    return {};
  }
}

async function minor(env, p) {
  return !adultOf(p, await agesOf(env.DB)) || p.signal === 'minor' || !!p.born_moved;
}

async function closed(env, p) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'chipsoff'").first();
  const off = row ? row.value.split(',') : [];
  // a US address with no state is unknown too: Kentucky's law reaches back three times the losses
  return !p.country || p.country === 'US' && !p.state || off.includes(p.country) || off.includes(p.state);
}

// Chip packs are for adults. null when they are open, else the reason: no sign-in (guest); a minor by the date of birth, by the store's
// answer or by a date support changed after a purchase (minor); a country or US state on the admin page's list, or no known place
// (closed); two refunds that took chips back (refunds). Only the offer closes: a charge the store has already taken goes through takeChips.
export async function chipsOpen(env, p) {
  if (!signedIn(p)) return 'guest';
  if (await minor(env, p)) return 'minor';
  if (await closed(env, p)) return 'closed';
  return p.refunds >= 2 ? 'refunds' : null;
}

// VIP's daily chips close only for a minor or a closed place: refunds and a debt do not stop them, a drop repays the debt first
export async function vipChips(env, p) {
  if (await minor(env, p)) return 'minor';
  return await closed(env, p) ? 'closed' : null;
}

// The paid VIP period a drop comes from: the unrefunded month with the latest end that has not ended and paid tokens (a trial or a grace
// period pays nothing). sub is its subscription's original transaction id, which a restore onto another account keeps.
const period = (db, id, now) => db.prepare('SELECT coalesce(orig, tx) AS sub, env FROM purchases WHERE player = ? AND product = ? AND refunded = 0 AND tokens > 0 AND until > ? AND at <= ? ORDER BY until DESC LIMIT 1').bind(id, Catalog.VIP, now, now).first();

// 40,000 chips a month in daily drops: the month's days divide it, rounded up
export function dropSize(now = Date.now()) {
  const d = new Date(now);
  return Math.ceil(40000 / new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate());
}

// what the VIP chips button shows: open says whether they are paid to this player at all (an adult in an open place), ready whether
// today's drop is there to collect
async function dropView(env, p, now) {
  if (await vipChips(env, p)) return { open: false, ready: false, amount: 0 };
  const sub = isVip(p, now) && await period(env.DB, p.id, now);
  const day = Math.floor(now / DAY);
  const taken = sub && await env.DB.prepare('SELECT 1 FROM vip_drops WHERE day = ?1 AND (sub = ?2 OR player = ?3)').bind(day, sub.sub, p.id).first();
  return { open: true, ready: !!sub && !taken, amount: dropSize(now) };
}

// The day's VIP drop, once per day and per subscription. The drop row, the chips (the debt first) and the log go in one batch.
async function drop(env, p) {
  const now = Date.now();
  const why = await vipChips(env, p);
  if (why) return fail(why, 403);
  if (!isVip(p, now)) return fail('vip', 403);
  const sub = await period(env.DB, p.id, now);
  if (!sub) return fail('vip', 403);
  const day = Math.floor(now / DAY);
  if (await env.DB.prepare('SELECT 1 FROM vip_drops WHERE day = ?1 AND (sub = ?2 OR player = ?3)').bind(day, sub.sub, p.id).first()) return fail('claimed', 409);
  const pre = env.DB.prepare('INSERT OR IGNORE INTO vip_drops (day, sub, player) VALUES (?, ?, ?)').bind(day, sub.sub, p.id);
  if (!await credit(env.DB, p.id, dropSize(now), 'vip', 'vip:' + day, { set: {}, where: 'changes() > 0', args: [], pre: [pre], env: sub.env, also: sub.env === 'SANDBOX' ? [freshStmt(env.DB, p.id, true)] : [] })) return fail('claimed', 409);
  return null;
}

async function view(env, id) {
  const db = env.DB;
  const p = await player(db, id);
  if (!p) return fail('auth', 401);
  const { results } = await db.prepare('SELECT item FROM owned WHERE player = ?').bind(id).all();
  // subscriber items are owned for as long as the subscription runs
  const vip = isVip(p);
  return json({
    tokens: p.tokens, owned: results.map(r => r.item).concat(vip ? Catalog.ITEMS.filter(i => i.vip).map(i => i.id) : []), worn: worn(p),
    vipUntil: vip ? p.vip_until : 0, signed: signedIn(p),
    earned: p.earn_day === Math.floor(Date.now() / DAY) ? p.earned : 0, cap: Catalog.DAILY, chips: !await chipsOpen(env, p),
    vipChips: await dropView(env, p, Date.now()), pass: await passView(env, p), monthly: await monthlyView(env)
  });
}

// the month's limited items and when they end, none while the admin setting is 0
async function monthlyView(env) {
  const now = await shopNow(env);
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'monthly'").first();
  const items = row && row.value === '1' ? Catalog.monthly(now) : [];
  return { items: items, until: items.length ? Catalog.monthEnd(now) : 0 };
}

// the dev server can fix the month the shop sells in, so the sale and the refusal outside it are tested in any month
async function shopNow(env) {
  const v = env.PACE ? await setting(env.DB, 'monthnow') : null;
  return v ? Number(v) : Date.now();
}

// The season pass is not offered while the admin setting is 0
async function passView(env, p) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'pass'").first();
  return { offer: !!row && row.value === '1', until: p.pass_until > Date.now() ? p.pass_until : 0, held: hasPass(p) };
}

// what this account has bought, newest first, for the parent view; refunded ones are marked
async function purchases(db, id) {
  const { results } = await db.prepare('SELECT product, at, refunded, refused FROM purchases WHERE player = ? ORDER BY at DESC LIMIT 100').bind(id).all();
  return json({ purchases: results.map(r => ({ product: r.product, at: r.at, refunded: !!r.refunded, refused: !!r.refused })) });
}

// Right before a purchase the app asks whether it may go ahead, and the confirmation is written down with the time: chip packs run the whole
// gate against where this call came from, anything else needs only a signed-in account. A check is no lock, the grant decides again.
async function check(env, p, request) {
  const product = (await body(request)).product;
  if (!(Catalog.amount(product) || Catalog.chipsOf(product) || product === Catalog.VIP || product === Catalog.PASS)) return fail('product');
  const why = Catalog.chipsOf(product) ? await chipsOpen(env, p) : signedIn(p) ? null : 'guest';
  if (why) return json({ ok: false, reason: why });
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM shop_ok WHERE at < ?').bind(now - DAY),
    env.DB.prepare('INSERT INTO shop_ok (player, product, at) VALUES (?, ?, ?)').bind(p.id, product, now)
  ]);
  return json({ ok: true });
}

// The price is taken first under a ref of its own, so a retry after a failure in between only adds the item.
// a limited item is sold in its own month, and only while the admin setting is on
async function monthlyOn(env, id) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'monthly'").first();
  return !!row && row.value === '1' && Catalog.onSale(id, await shopNow(env));
}

async function buy(env, p, request) {
  const db = env.DB;
  const item = Catalog.item((await body(request)).item);
  if (!item) return fail('item');
  if (item.vip) return fail('vip', 403);
  // the pass's items are only claimed, and an item with no price would cost nothing
  if (item.pass) return fail('pass', 403);
  if (!(item.price > 0)) return fail('item');
  const ref = 'buy:' + p.id + ':' + item.id;
  // a price already taken is not refused for the month or the switch, so the retry can still add the item
  if (item.month && !await db.prepare('SELECT 1 FROM token_log WHERE ref = ?').bind(ref).first() && !await monthlyOn(env, item.id)) return fail('month', 403);
  if (await owns(db, p.id, item.id)) return fail('owned', 409);
  if (!await grantTokens(db, p.id, -item.price, 'buy', ref)) return fail('broke', 409);
  await db.prepare('INSERT OR IGNORE INTO owned (player, item, at) VALUES (?, ?, ?)').bind(p.id, item.id, Date.now()).run();
}

async function wear(db, p, request) {
  const b = await body(request);
  if (!Catalog.WORN.includes(b.slot)) return fail('slot');
  if (b.item !== null) {
    const item = Catalog.item(b.item);
    if (!item || item.slot !== b.slot) return fail('item');
    if (item.vip ? !isVip(p) : !await owns(db, p.id, item.id)) return fail(item.vip ? 'vip' : 'unowned', 403);
  }
  await db.prepare('UPDATE players SET wear_' + b.slot + ' = ? WHERE id = ?').bind(b.item, p.id).run();
}

// A refund and its reversal can repeat, so their log refs carry the cycle (how often the purchase was reversed before)
const cyc = (kind, tx, n) => kind + ':' + tx + (n ? ':' + n : '');

const worth = product => product === Catalog.VIP ? Catalog.VIP_TOKENS : Catalog.amount(product);

const envOf = e => e === 'SANDBOX' || e === 'PRODUCTION' ? e : null;
const countryOf = c => typeof c === 'string' && /^[A-Z]{2}$/.test(c) ? c : null;
const storeOf = s => typeof s === 'string' && /^[A-Za-z_]{3,20}$/.test(s) ? s.toUpperCase() : null;
const origOf = s => typeof s === 'string' && s && s.length <= 100 ? s : null;
const kindOf = product => product === Catalog.VIP ? 'vip' : product === Catalog.PASS ? 'pass' : Catalog.chipsOf(product) ? 'chips' : 'tokens';

// the first moment of the next UTC month: a pass bought now runs to it
const monthEnd = at => {
  const d = new Date(at);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
};

// The purchase row of one store transaction. agreed is the time of the buyer's confirmation of this product in the hour before.
function rowStmt(db, id, product, tx, tokens, until, o) {
  const now = Date.now();
  return db.prepare('INSERT OR IGNORE INTO purchases (tx, player, product, tokens, env, at, until, country, kind, chips, store, orig, agreed) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, (SELECT max(at) FROM shop_ok WHERE player = ?2 AND product = ?3 AND at > ?13)')
    .bind(tx, id, product, tokens, envOf(o.env), now, until, countryOf(o.country), kindOf(product), Catalog.chipsOf(product) || null, storeOf(o.store), origOf(o.orig), now - 3600000);
}

// What the player holds that was bought in the last 72 hours, or any sandbox pack that was not wiped: the friend tables do not take
// it. Recomputed from the purchase rows, so a refund, a wipe or a repeat leaves it right. guard chains it on the statement before.
function freshStmt(db, id, guard) {
  const live = "player = ?1 AND kind = 'chips' AND refunded = 0 AND refused = 0 AND (env = 'SANDBOX' OR at > ?2) AND NOT EXISTS (SELECT 1 FROM chip_log w WHERE w.player = purchases.player AND w.ref = 'wipe:buy:' || purchases.tx)";
  // a sandbox subscription's drops are free chips to pay out, but like a sandbox pack they stay off friend tables until wiped or refunded
  const drops = "FROM chip_log l WHERE l.player = ?1 AND l.env = 'SANDBOX' AND l.reason = 'vip' AND l.delta > 0 AND NOT EXISTS (SELECT 1 FROM chip_log w WHERE w.player = l.player AND w.ref = 'wipe:' || l.ref) AND NOT EXISTS (SELECT 1 FROM vip_drops d WHERE d.player = l.player AND 'vip:' || d.day = l.ref AND d.back IS NOT NULL)";
  return db.prepare("UPDATE players SET fresh = (SELECT coalesce(sum(chips), 0) FROM purchases WHERE " + live + ") + (SELECT coalesce(sum(l.delta), 0) " + drops + "), fresh_until = (SELECT CASE WHEN count(env = 'SANDBOX' OR NULL) > 0 OR (SELECT count(*) " + drops + ") > 0 THEN ?3 ELSE max(at) + ?4 END FROM purchases WHERE " + live + ") WHERE id = ?1" + (guard ? ' AND changes() > 0' : ''))
    .bind(id, Date.now() - FRESH, FAR, FRESH);
}

// Trials, price-0 offers and family shares give access but no tokens. A sandbox purchase counts as paid, since the store charges
// nothing there and App Review has to see the tokens arrive. A price the event does not carry is taken as paid.
const paid = e => String(e.period_type || 'NORMAL').toUpperCase() === 'NORMAL' && !e.is_family_share && (e.environment === 'SANDBOX' || !(typeof e.price === 'number' && e.price <= 0));

// A chip pack the player may not have: nothing is credited, the admin page gets a flag, and a Google purchase is refunded through
// RevenueCat (only the buyer can ask Apple, so the app shows how). Run once per transaction, by the flag.
async function chipbuy(env, id, tx, chips, why, o) {
  const r = await env.DB.prepare("INSERT INTO flags (kind, a, b, x, y, at, note) SELECT 'chipbuy', ?1, ?2, ?3, 0, ?4, ?5 WHERE NOT EXISTS (SELECT 1 FROM flags WHERE kind = 'chipbuy' AND b = ?2)").bind(id, tx, chips, Date.now(), why).run();
  // TODO: check the refund path and the event it answers with against a licence tester's purchase before Android sells
  if (r.meta.changes === 1 && storeOf(o.store) === 'PLAY_STORE' && env.RC_SECRET_KEY) {
    await fetch(rcBase(env) + '/v1/subscribers/' + id + '/transactions/' + encodeURIComponent(tx) + '/refund', { method: 'POST', headers: { Authorization: 'Bearer ' + env.RC_SECRET_KEY } }).catch(() => {});
  }
}

// A chip pack: the purchase row, the chips (the debt first) and the 72-hour mark go in one batch, so a repeat or a refund racing it
// leaves nothing behind. A player who may not buy gets nothing (chipbuy); one with two refunds is credited and flagged, since the
// money is taken and the choice was theirs. A sandbox pack stays off friend tables until it is wiped.
async function takeChips(env, id, product, tx, o) {
  const db = env.DB;
  const chips = Catalog.chipsOf(product);
  const p = await player(db, id);
  if (!p) return false;
  const why = await chipsOpen(env, p);
  // a reversed refund that came before its purchase turns the row back in the same batch that credits it
  const revive = o.revive ? [db.prepare('UPDATE purchases SET refunded = 0, cycles = cycles + 1 WHERE tx = ? AND refunded = 1').bind(tx)] : [];
  if (why && why !== 'refunds') {
    // the refusal is written down, so a later sync finds a row and never credits it from a place that would be open
    await db.batch([...revive, rowStmt(db, id, product, tx, 0, 0, o), db.prepare("UPDATE purchases SET refused = 1 WHERE tx = ? AND NOT EXISTS (SELECT 1 FROM chip_log WHERE player = purchases.player AND ref = 'buy:' || purchases.tx)").bind(tx)]);
    await chipbuy(env, id, tx, chips, why, o);
    return false;
  }
  const also = [freshStmt(db, id, true)];
  if (why) also.push(db.prepare("INSERT INTO flags (kind, a, b, x, y, at, note) SELECT 'chipbuy', ?1, ?2, ?3, 0, ?4, ?5 WHERE changes() > 0").bind(id, tx, chips, Date.now(), why));
  await credit(db, id, chips, 'purchase', 'buy:' + tx, { set: {}, where: 'EXISTS (SELECT 1 FROM purchases WHERE tx = ? AND player = ? AND refunded = 0 AND refused = 0)', args: [tx, id], pre: [...revive, rowStmt(db, id, product, tx, 0, 0, o)], env: envOf(o.env), also: also });
  const now = await db.prepare('SELECT refunded FROM purchases WHERE tx = ?').bind(tx).first();
  return !(now && now.refunded);
}

// Credits one store transaction. The purchase row, the tokens and a subscription month's end date go in one batch, guarded on the row
// not being refunded, so a refund racing its purchase leaves nothing behind in either order. A repeat adds nothing.
// o: env, until (a month's end), paid (false pays no tokens) and country. False when the transaction was refunded.
async function take(env, id, product, tx, o) {
  const db = env.DB;
  const old = await db.prepare('SELECT player, until, refunded FROM purchases WHERE tx = ?').bind(tx).first();
  if (old && old.refunded) return false;
  if (Catalog.chipsOf(product)) return old ? true : takeChips(env, id, product, tx, o);
  const vip = product === Catalog.VIP;
  if (old && old.player !== id) {
    // a restore on another account: the subscription follows it, the tokens stay with the account that paid
    if (vip) await move(db, tx, old, id, o.until);
    return vip;
  }
  const pass = product === Catalog.PASS;
  // a repeated pass event keeps the end its first purchase got, and a pass seen late runs to the end of the month it was bought in
  const until = vip ? o.until || 0 : pass ? old ? old.until : monthEnd(o.at || Date.now()) : 0;
  const tokens = o.paid === false ? 0 : worth(product);
  const row = rowStmt(db, id, product, tx, tokens, until, o);
  const post = [db.prepare('UPDATE purchases SET country = ?1 WHERE tx = ?2 AND country IS NULL AND ?1 IS NOT NULL').bind(countryOf(o.country), tx)];
  if (vip) post.push(db.prepare('UPDATE players SET vip_until = MAX(vip_until, ?1) WHERE id = ?2 AND ?1 > 0 AND EXISTS (SELECT 1 FROM purchases WHERE tx = ?3 AND player = ?2 AND refunded = 0)').bind(until, id, tx));
  if (pass) post.push(db.prepare('UPDATE players SET pass_until = MAX(coalesce(pass_until, 0), ?1) WHERE id = ?2 AND EXISTS (SELECT 1 FROM purchases WHERE tx = ?3 AND player = ?2 AND refunded = 0)').bind(until, id, tx), seatStmt(db, id, seasonKey(until - 1), tx));
  const given = tokens > 0 && await db.prepare('SELECT 1 FROM token_log WHERE ref = ?').bind('rc:' + tx).first();
  if (tokens > 0 && !given) await grantTokens(db, id, tokens, 'purchase', 'rc:' + tx, undefined, { env: envOf(o.env), pre: [row], guard: 'EXISTS (SELECT 1 FROM purchases WHERE tx = ? AND player = ? AND refunded = 0)', args: [tx, id], post: post });
  else await db.batch([row, ...post]);
  const now = await db.prepare('SELECT refunded FROM purchases WHERE tx = ?').bind(tx).first();
  return !(now && now.refunded);
}

// A subscription month that changes hands: the old account loses VIP now unless it holds a later period, the new one gets the end date.
async function move(db, tx, old, to, until) {
  await db.batch([
    db.prepare('UPDATE purchases SET player = ?1 WHERE tx = ?2 AND player = ?3 AND refunded = 0').bind(to, tx, old.player),
    db.prepare('UPDATE players SET vip_until = ?1 WHERE id = ?2 AND vip_until > ?1 AND NOT EXISTS (SELECT 1 FROM purchases WHERE player = ?2 AND product = ?3 AND refunded = 0 AND until > ?4)').bind(Date.now(), old.player, Catalog.VIP, old.until),
    db.prepare('UPDATE players SET vip_until = MAX(vip_until, ?1) WHERE id = ?2 AND EXISTS (SELECT 1 FROM purchases WHERE tx = ?3 AND player = ?2 AND refunded = 0)').bind(until || old.until, to, tx)
  ]);
}

// RevenueCat moved entitlements between app user ids: the accounts they came from lose VIP, and the subscription months go to the
// account that now has them, when that is one of ours.
async function transfer(db, e) {
  const ids = list => (Array.isArray(list) ? list : []).filter(x => typeof x === 'string' && ID.test(x));
  let to = null;
  for (const x of ids(e.transferred_to)) if (await player(db, x)) { to = x; break; }
  for (const from of ids(e.transferred_from)) {
    if (from === to || !await player(db, from)) continue;
    if (to) {
      const { results } = await db.prepare('SELECT tx, until FROM purchases WHERE player = ? AND product = ? AND refunded = 0 AND until > ? ORDER BY until').bind(from, Catalog.VIP, Date.now()).all();
      for (const r of results) await move(db, r.tx, { player: from, until: r.until }, to, r.until);
    }
    await db.prepare('UPDATE players SET vip_until = ?1 WHERE id = ?2 AND vip_until > ?1').bind(Date.now(), from).run();
  }
}

// A refund takes back what is still there: tokens that were spent stay spent, and they come from the account that was paid them.
// One that arrives before its purchase is written down as already refunded, so the purchase is never credited. Marked done only once
// the tokens are really back; after three tries the admin page gets a flag. Returns the account that holds the purchase now.
async function refund(db, tx, id, product, until) {
  let r = await db.prepare('SELECT * FROM purchases WHERE tx = ?').bind(tx).first();
  if (!r) {
    await db.prepare('INSERT OR IGNORE INTO purchases (tx, player, product, tokens, at, refunded, until) VALUES (?, ?, ?, 0, ?, 1, ?)').bind(tx, id, product, Date.now(), until || 0).run();
    // the purchase may have landed in between, and then it is refunded the ordinary way
    r = await db.prepare('SELECT * FROM purchases WHERE tx = ?').bind(tx).first();
  }
  if (r.refunded) return r.player;
  if (r.product === Catalog.VIP) await vipBack(db, r);
  if (r.product === Catalog.PASS) await passBack(db, r);
  const given = await db.prepare('SELECT player, delta FROM token_log WHERE ref = ?').bind('rc:' + tx).first();
  for (let i = 0; i < 3; i++) {
    const p = given && await player(db, given.player);
    const back = p ? Math.min(given.delta, p.tokens) : 0;
    if (back > 0 && !await grantTokens(db, p.id, -back, 'refund', cyc('refund', tx, r.cycles))) continue;
    await db.prepare('UPDATE purchases SET refunded = 1 WHERE tx = ?').bind(tx).run();
    return r.player;
  }
  await db.prepare("INSERT INTO flags (kind, a, b, x, y, at) SELECT 'refund', ?1, ?2, ?3, 0, ?4 WHERE NOT EXISTS (SELECT 1 FROM flags WHERE kind = 'refund' AND b = ?2)").bind(given.player, tx, given.delta, Date.now()).run();
  return r.player;
}

// A refunded pass ends the pass it gave, unless another pass bought in the same month still stands
async function passBack(db, r) {
  // the right ends before the seat goes, so a match or claim that was already running cannot write the seat back
  await db.prepare('UPDATE players SET pass_until = NULL WHERE id = ?1 AND pass_until = ?2 AND NOT EXISTS (SELECT 1 FROM purchases WHERE player = ?1 AND product = ?3 AND refunded = 0 AND until = ?2 AND tx <> ?4)').bind(r.player, r.until, Catalog.PASS, r.tx).run();
  await seatsBack(db, r, 'buy', r.until - 1, r.until);
}

// What a refund of a chip pack does, together in one batch so a repeated event counts once: the purchase turns refunded, the whole pack
// is taken back (what the balance holds, the rest owed), the player's refund count goes up and a flag says how much debt is left.
// A refund before its purchase is written down as already refunded, so the purchase is never credited. One for a deleted account's
// purchase adds to the debt kept under its identity and raises a flag naming the people it sat with.
async function refundChips(db, tx, id, product, env) {
  const now = Date.now();
  const r = await db.prepare('SELECT * FROM purchases WHERE tx = ?').bind(tx).first();
  if (!r) {
    const g = await db.prepare('SELECT * FROM gone_tx WHERE tx = ? AND until > ?').bind(tx, now).first();
    if (g) {
      const gone = db.prepare('DELETE FROM gone_tx WHERE tx = ?').bind(tx);
      // An identity belongs to the group of its newest row, and that one group settles the refund. Any account that holds an identity
      // of the group takes it now, not at its next sign-in.
      const kept = await db.prepare('SELECT grp FROM money_ids WHERE hash = ?').bind(g.hash).first();
      const grp = kept ? kept.grp : g.grp;
      // the newest group first; the purchase's own group counts too when the identity has moved on and another one of it is still held
      const live = await db.prepare('SELECT p.id FROM money_ids m JOIN players p ON p.id = m.owner WHERE m.grp IN (?1, ?2) ORDER BY m.grp = ?1 DESC LIMIT 1').bind(grp, g.grp).first();
      if (live) {
        const flag = db.prepare("INSERT INTO flags (kind, a, b, x, y, at, note) SELECT 'latechip', ?1, ?2, ?3, 0, ?4, ?5 WHERE changes() > 0").bind(g.hash, tx, g.chips, now, g.partners);
        await takeBack(db, live.id, g.chips, 'refund:' + tx, { pre: [gone], also: [db.prepare('UPDATE players SET refunds = refunds + 1 WHERE id = ? AND changes() > 0').bind(live.id), flag] });
        return;
      }
      // every step waits on the gone_tx row, which the last one deletes
      const there = 'EXISTS (SELECT 1 FROM gone_tx WHERE tx = ?4)';
      await db.batch([
        db.prepare('UPDATE money_ids SET refunds = refunds + 1, debt = debt + ?1, until = max(until, ?2), seq = seq + 1 WHERE grp = ?3 AND ' + there).bind(g.chips, now + 365 * DAY, grp, tx),
        db.prepare('INSERT INTO money_ids (hash, refunds, debt, until, grp, seq) SELECT ?1, 1, ?2, ?3, ?5, 1 WHERE ' + there + ' AND NOT EXISTS (SELECT 1 FROM money_ids WHERE grp = ?5 OR hash = ?1)').bind(g.hash, g.chips, now + 365 * DAY, tx, grp),
        db.prepare("INSERT INTO flags (kind, a, b, x, y, at, note) SELECT 'latechip', ?1, ?2, ?3, 0, ?4, ?5 WHERE EXISTS (SELECT 1 FROM gone_tx WHERE tx = ?2)").bind(g.hash, tx, g.chips, now, g.partners),
        gone
      ]);
      return;
    }
    // nothing is written for an account that is gone: no purchase can follow it
    if (!await player(db, id)) return;
    // the refund's environment is kept, so a reversal that credits the pack later credits it as the store's test or real one
    await db.prepare("INSERT OR IGNORE INTO purchases (tx, player, product, tokens, at, refunded, until, kind, chips, env) VALUES (?, ?, ?, 0, ?, 1, 0, 'chips', ?, ?)").bind(tx, id, product, now, Catalog.chipsOf(product), env).run();
    return;
  }
  if (r.refunded) return;
  const guard = db.prepare('UPDATE purchases SET refunded = 1 WHERE tx = ? AND refunded = 0').bind(tx);
  // chips a wipe already took back are not taken twice, and a refused pack never gave any
  if (r.refused || await db.prepare('SELECT 1 FROM chip_log WHERE player = ? AND ref = ?').bind(r.player, 'wipe:buy:' + tx).first()) {
    await guard.run();
    return;
  }
  await takeBack(db, r.player, r.chips || Catalog.chipsOf(product), cyc('refund', tx, r.cycles), {
    env: r.env,
    pre: [guard],
    also: [
      db.prepare('UPDATE players SET refunds = refunds + 1 WHERE id = ? AND changes() > 0').bind(r.player),
      db.prepare("INSERT INTO flags (kind, a, b, x, y, at) SELECT 'refund', ?1, ?2, ?3, debt, ?4 FROM players WHERE id = ?1 AND changes() > 0").bind(r.player, tx, r.chips || Catalog.chipsOf(product), now),
      freshStmt(db, r.player, true)
    ]
  });
}

// A VIP month that is refunded takes back the chips its daily drops paid, from the end of the month before it to its own end, from
// every account that collected them (a restore moves the subscription, not the chips already paid), and counts as a refund for each
// of them. The drops belong to the subscription, which the month's original transaction id names. The month before counts whether or
// not it was refunded itself, so its drops are not taken twice.
const vipRef = r => cyc('refund', r.tx, r.cycles) + ':vip';

async function vipBack(db, r) {
  const sub = r.orig || r.tx;
  const prev = await db.prepare('SELECT max(until) AS u FROM purchases WHERE product = ?1 AND coalesce(orig, tx) = ?2 AND tx <> ?3 AND until < ?4').bind(Catalog.VIP, sub, r.tx, r.until).first();
  const { results } = await db.prepare("SELECT d.player, coalesce(sum(l.delta), 0) AS total FROM vip_drops d JOIN chip_log l ON l.player = d.player AND l.ref = 'vip:' || d.day WHERE d.sub = ?1 AND d.day * ?4 >= ?2 AND d.day * ?4 < ?3 GROUP BY d.player").bind(sub, prev && prev.u || 0, r.until, DAY).all();
  // the premium right of the months this one covered goes with it, after VIP itself has ended
  await endNow(db, r.player, r.tx, r.until);
  await seatsBack(db, r, 'vip', prev && prev.u || r.at, r.until);
  for (const t of results) {
    if (!(t.total > 0)) continue;
    await takeBack(db, t.player, t.total, vipRef(r), {
      env: r.env,
      also: [
        db.prepare('UPDATE players SET refunds = refunds + 1 WHERE id = ? AND changes() > 0').bind(t.player),
        db.prepare("INSERT INTO flags (kind, a, b, x, y, at) SELECT 'refund', ?1, ?2, ?3, debt, ?4 FROM players WHERE id = ?1 AND changes() > 0").bind(t.player, r.tx + ':vip', t.total, Date.now()),
        // the drops it took are marked, so a wipe or the 72-hour count leaves them out
        db.prepare('UPDATE vip_drops SET back = ?1 WHERE sub = ?2 AND player = ?3 AND day * ?4 >= ?5 AND day * ?4 < ?6 AND changes() > 0').bind(vipRef(r), sub, t.player, DAY, prev && prev.u || 0, r.until),
        freshStmt(db, t.player, true)
      ]
    });
  }
}

// A reversed VIP refund gives the drops back and lowers the refund counts it raised.
async function vipUndo(db, r) {
  const ref = vipRef(r);
  const { results } = await db.prepare("SELECT player, delta FROM chip_log WHERE ref = ? AND reason = 'refund'").bind(ref).all();
  for (const t of results) {
    await credit(db, t.player, -t.delta, 'reversed', 'reversed:' + ref, { set: {}, where: '1 = 1', args: [], also: [
      db.prepare('UPDATE players SET refunds = MAX(refunds - 1, 0) WHERE id = ? AND changes() > 0').bind(t.player),
      db.prepare('UPDATE vip_drops SET back = NULL WHERE back = ?1 AND player = ?2 AND changes() > 0').bind(ref, t.player),
      freshStmt(db, t.player, true)
    ] });
  }
  await db.prepare("UPDATE flags SET cleared = ? WHERE kind = 'refund' AND b = ? AND cleared IS NULL").bind(Date.now(), r.tx + ':vip').run();
}

// The end date only moves later here, so an event that arrives late cannot cut a paid month short.
const extend = (db, id, until) => db.prepare('UPDATE players SET vip_until = MAX(vip_until, ?1) WHERE id = ?2').bind(until, id).run();

// A refund that was reversed: the purchase counts again and what the refund took back is paid again.
async function reverse(env, tx) {
  const db = env.DB;
  const r = await db.prepare('SELECT * FROM purchases WHERE tx = ?').bind(tx).first();
  if (!r || !r.refunded) return;
  if (r.kind === 'chips') return reverseChips(env, r);
  // the purchase stays refunded until everything is paid back, so a store retry after a failure finds it; each step runs once by its ref
  const took = await db.prepare('SELECT player, delta FROM token_log WHERE ref = ?').bind(cyc('refund', tx, r.cycles)).first();
  if (took) await grantTokens(db, took.player, -took.delta, 'reversed', cyc('reversed', tx, r.cycles));
  if (r.product === Catalog.VIP || r.product === Catalog.PASS) await seatsReturn(db, r);
  if (r.product === Catalog.VIP) await vipUndo(db, r);
  if (r.product === Catalog.VIP && r.until > Date.now()) await extend(db, r.player, r.until);
  if (r.product === Catalog.PASS && r.until > Date.now()) await db.prepare('UPDATE players SET pass_until = MAX(coalesce(pass_until, 0), ?1) WHERE id = ?2').bind(r.until, r.player).run();
  await db.prepare('UPDATE purchases SET refunded = 0, cycles = cycles + 1 WHERE tx = ? AND refunded = 1').bind(tx).run();
}

// A chip refund that was reversed: the pack counts again, the chips come back (the debt is repaid first) and the refund is not counted.
// A refund that came before its purchase took nothing, so the reversal credits the pack the way a purchase does.
async function reverseChips(env, r) {
  const db = env.DB;
  const took = await db.prepare('SELECT delta FROM chip_log WHERE player = ? AND ref = ?').bind(r.player, cyc('refund', r.tx, r.cycles)).first();
  // the credit comes first, or in the batch that turns the purchase back, so a failed one is retried by the store
  if (took) await credit(db, r.player, -took.delta, 'reversed', cyc('reversed', r.tx, r.cycles), { set: {}, where: '1 = 1', args: [], env: r.env });
  else if (!r.refused && !await db.prepare('SELECT 1 FROM chip_log WHERE player = ? AND ref = ?').bind(r.player, 'buy:' + r.tx).first()) await takeChips(env, r.player, r.product, r.tx, { env: r.env, country: r.country, store: r.store, revive: true });
  await db.batch([
    db.prepare('UPDATE purchases SET refunded = 0, cycles = cycles + 1 WHERE tx = ? AND refunded = 1').bind(r.tx),
    db.prepare('UPDATE players SET refunds = MAX(refunds - ?1, 0) WHERE id = ?2 AND changes() > 0').bind(took ? 1 : 0, r.player),
    db.prepare("UPDATE flags SET cleared = ? WHERE kind = 'refund' AND b = ? AND cleared IS NULL").bind(Date.now(), r.tx)
  ]);
  await freshStmt(db, r.player, false).run();
}

// A refund ends VIP now, unless a later month has been paid since: the refunded one must be the last period. The stored end of the
// month counts first, because the date a refund event carries is the refund's own.
async function endNow(db, id, tx, until) {
  const r = await db.prepare('SELECT until FROM purchases WHERE tx = ?').bind(tx).first();
  const end = (r && r.until) || until || 0;
  await db.prepare('UPDATE players SET vip_until = ?1 WHERE id = ?2 AND vip_until > ?1 AND (?3 = 0 OR vip_until <= ?3)').bind(Date.now(), id, end).run();
}

// An expiration of an old period says nothing once a later one has been paid.
async function lapse(db, id, until) {
  if (!until || await db.prepare('SELECT 1 FROM purchases WHERE player = ? AND product = ? AND until > ? AND refunded = 0').bind(id, Catalog.VIP, until).first()) return;
  await db.prepare('UPDATE players SET vip_until = MIN(vip_until, ?1) WHERE id = ?2').bind(until, id).run();
}

// What sandbox purchases left on an account: the tokens they gave, as far as the account still holds them, and VIP when every month it
// ever had was sandbox. Items it bought stay. The wipe row's ref comes from the grant, so a second run finds nothing to do.
export async function wipe(db, id) {
  // a pack is read from its purchase row, so one that was refunded and then reversed is still taken back once
  const packs = "SELECT 'buy:' || p.tx AS ref, p.chips AS delta FROM purchases p WHERE p.player = ?1 AND p.kind = 'chips' AND p.env = 'SANDBOX' AND p.refunded = 0 AND p.refused = 0 AND p.chips > 0 AND NOT EXISTS (SELECT 1 FROM chip_log w WHERE w.player = ?1 AND w.ref = 'wipe:buy:' || p.tx)";
  const drops = "SELECT l.ref, l.delta FROM chip_log l WHERE l.player = ?1 AND l.env = 'SANDBOX' AND l.reason = 'vip' AND NOT EXISTS (SELECT 1 FROM chip_log w WHERE w.player = ?1 AND w.ref = 'wipe:' || l.ref) AND NOT EXISTS (SELECT 1 FROM vip_drops d WHERE d.player = l.player AND 'vip:' || d.day = l.ref AND d.back IS NOT NULL)";
  const chipRows = (await db.prepare(packs + ' UNION ALL ' + drops).bind(id).all()).results;
  let chips = 0;
  for (const g of chipRows) if (await takeBack(db, id, g.delta, 'wipe:' + g.ref, { env: 'SANDBOX', reason: 'wipe' })) chips += g.delta;
  if (chipRows.length) await freshStmt(db, id, false).run();
  const { results } = await db.prepare("SELECT t.ref, t.delta FROM token_log t WHERE t.player = ?1 AND t.env = 'SANDBOX' AND t.reason = 'purchase' AND NOT EXISTS (SELECT 1 FROM token_log r WHERE r.ref IN ('refund:' || substr(t.ref, 4), 'wipe:' || t.ref)) ORDER BY t.id").bind(id).all();
  let tokens = 0;
  for (const g of results) {
    const p = await player(db, id);
    if (!p) return { tokens: 0, vip: false, chips: chips };
    const back = Math.min(g.delta, p.tokens);
    if (back > 0 && await grantTokens(db, id, -back, 'wipe', 'wipe:' + g.ref)) tokens += back;
  }
  const months = (await db.prepare('SELECT env FROM purchases WHERE player = ? AND product = ? AND refunded = 0').bind(id, Catalog.VIP).all()).results;
  let vip = false;
  if (months.some(m => m.env === 'SANDBOX') && !months.some(m => m.env !== 'SANDBOX')) vip = (await db.prepare('UPDATE players SET vip_until = ?1 WHERE id = ?2 AND vip_until > ?1').bind(Date.now(), id).run()).meta.changes === 1;
  return { tokens: tokens, vip: vip, chips: chips };
}

export async function sandboxers(db) {
  return (await db.prepare("SELECT player FROM token_log WHERE env = 'SANDBOX' UNION SELECT player FROM chip_log WHERE env = 'SANDBOX' UNION SELECT player FROM purchases WHERE env = 'SANDBOX'").all()).results.map(r => r.player);
}

async function subscription(env, e) {
  const db = env.DB;
  const id = String(e.app_user_id);
  const tx = typeof e.transaction_id === 'string' ? e.transaction_id : '';
  const until = Number(e.expiration_at_ms) > 0 ? Number(e.expiration_at_ms) : 0;
  if (!ID.test(id) || !await player(db, id)) return;
  if (e.type === 'CANCELLATION') {
    if (e.cancel_reason === 'CUSTOMER_SUPPORT' && tx) await endNow(db, await refund(db, tx, id, Catalog.VIP, until), tx, until);
  } else if (e.type === 'INITIAL_PURCHASE' || e.type === 'RENEWAL') {
    if (tx && until) await take(env, id, Catalog.VIP, tx, { env: e.environment, until: until, paid: paid(e), country: e.country_code, store: e.store, orig: e.original_transaction_id });
  } else if (e.type === 'SUBSCRIPTION_EXTENDED') {
    // the month now ends later, which a refund of it has to know
    if (until && tx) await db.prepare('UPDATE purchases SET until = MAX(until, ?1) WHERE tx = ?2 AND product = ?3').bind(until, tx, Catalog.VIP).run();
    if (until) await extend(db, id, until);
  } else if (e.type === 'PRODUCT_CHANGE' || e.type === 'UNCANCELLATION') {
    if (until) await extend(db, id, until);
  } else if (e.type === 'REFUND_REVERSED') {
    if (tx) await reverse(env, tx);
  } else if (e.type === 'BILLING_ISSUE') {
    // the store keeps trying for a while and the player keeps VIP meanwhile
    const grace = Number(e.grace_period_expiration_at_ms);
    if (grace > 0) await extend(db, id, grace);
  } else if (e.type === 'EXPIRATION') await lapse(db, id, until);
  else console.log('rc: ' + e.type + ' needs nothing');
}

const digest = async s => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));

async function same(a, b) {
  return crypto.subtle.timingSafeEqual(await digest(a), await digest(b));
}

async function pack(env, e) {
  const db = env.DB;
  const tx = typeof e.transaction_id === 'string' ? e.transaction_id : '';
  const id = String(e.app_user_id);
  const product = strip(e.product_id);
  const chips = Catalog.chipsOf(product);
  if (!tx || !(Catalog.amount(product) || chips || product === Catalog.PASS) || !ID.test(id)) return;
  // a refund of a chip pack can come after the account is gone
  if (!await player(db, id) && !(chips && e.type === 'CANCELLATION')) return;
  if (e.type === 'INITIAL_PURCHASE' || e.type === 'NON_RENEWING_PURCHASE') await take(env, id, product, tx, { env: e.environment, country: e.country_code, store: e.store, orig: e.original_transaction_id, at: Number(e.purchased_at_ms) || 0 });
  else if (e.type === 'CANCELLATION' && e.cancel_reason === 'CUSTOMER_SUPPORT') await (chips ? refundChips(db, tx, id, product, envOf(e.environment)) : refund(db, tx, id, product));
  else if (e.type === 'REFUND_REVERSED') await reverse(env, tx);
  else console.log('rc: ' + e.type + ' needs nothing');
}

// RevenueCat's webhook; everything it sends that is not a token purchase, the subscription, a transfer or their refunds is acknowledged and left alone
async function hook(env, request) {
  const auth = request.headers.get('Authorization');
  if (!env.RC_WEBHOOK_AUTH || !auth || !await same(auth, env.RC_WEBHOOK_AUTH)) return fail('auth', 401);
  const e = (await body(request)).event;
  if (!e || typeof e !== 'object') return fail('event');
  if (e.type === 'TRANSFER') await transfer(env.DB, e);
  else if (strip(e.product_id) === Catalog.VIP || strip(e.new_product_id) === Catalog.VIP) await subscription(env, e);
  else await pack(env, e);
  return json({ ok: true });
}

// The subscriber's current VIP period, for a month or a grace period the webhook has not delivered. Without a store transaction
// id there is nothing to count the month's tokens once against, so only the webhook pays them; the month is matched to its row
// by its end date, so a restore moves it all the same.
async function resync(env, id, s) {
  const db = env.DB;
  if (!s || typeof s !== 'object' || s.refunded_at) return;
  const until = Date.parse(s.expires_date);
  const grace = Date.parse(s.grace_period_expires_date);
  if (until > 0) {
    if (typeof s.store_transaction_id === 'string' && s.store_transaction_id) {
      const normal = String(s.period_type || 'NORMAL').toUpperCase() === 'NORMAL' && s.ownership_type !== 'FAMILY_SHARED';
      await take(env, id, Catalog.VIP, s.store_transaction_id, { env: s.is_sandbox ? 'SANDBOX' : 'PRODUCTION', until: until, paid: normal, store: s.store });
    } else {
      const row = await db.prepare('SELECT tx, player, until FROM purchases WHERE product = ? AND until = ? AND player <> ? AND refunded = 0').bind(Catalog.VIP, until, id).first();
      if (row) await move(db, row.tx, row, id, until);
      else await extend(db, id, until);
    }
  }
  if (grace > Date.now()) await extend(db, id, grace);
}

// The app asks right after a purchase, so the tokens do not wait for the webhook. Without a key there is nobody to ask.
async function sync(env, p) {
  if (!env.RC_SECRET_KEY) return null;
  // every call asks RevenueCat, so one a player at a time
  const now = Date.now();
  const t0 = await env.DB.prepare('UPDATE players SET sync_at = ?1 WHERE id = ?2 AND sync_at <= ?3').bind(now, p.id, now - SYNC_GAP).run();
  if (t0.meta.changes !== 1) return fail('slow', 429);
  const r = await fetch(rcBase(env) + '/v1/subscribers/' + p.id, { headers: { Authorization: 'Bearer ' + env.RC_SECRET_KEY } });
  if (!r.ok) return fail('rc', 502);
  const sub = (await r.json()).subscriber || {};
  const list = sub.non_subscriptions || {};
  for (const key of Object.keys(list)) {
    const product = strip(key);
    if (!(Catalog.amount(product) || Catalog.chipsOf(product) || product === Catalog.PASS) || !Array.isArray(list[key])) continue;
    for (const t of list[key]) {
      // only the store's own transaction id is the one the webhook carries; RevenueCat's own would credit twice
      const tx = t && t.store_transaction_id;
      if (typeof tx !== 'string' || await env.DB.prepare('SELECT 1 FROM purchases WHERE tx = ?').bind(tx).first()) continue;
      await take(env, p.id, product, tx, { env: t.is_sandbox ? 'SANDBOX' : 'PRODUCTION', store: t.store, at: Date.parse(t.purchase_date) || 0 });
    }
  }
  const vipKey = Object.keys(sub.subscriptions || {}).find(k => strip(k) === Catalog.VIP);
  await resync(env, p.id, vipKey && sub.subscriptions[vipKey]);
  return null;
}

export async function shop(request, env) {
  const path = new URL(request.url).pathname;
  const method = request.method;
  if (path === '/api/rc' && method === 'POST') return hook(env, request);
  const p = await verify(env.DB, (request.headers.get('Authorization') || '').replace(/^Bearer /, ''));
  if (!p) return denied(env.DB, request);
  await placed(env, p, request);
  if (path === '/api/shop' && method === 'GET') return view(env, p.id);
  if (path === '/api/purchases' && method === 'GET') return purchases(env.DB, p.id);
  if (method !== 'POST') return fail('nope', 404);
  if (path === '/api/shop/check') return check(env, p, request);
  if (path === '/api/shop/told') {
    await env.DB.prepare('UPDATE purchases SET refused = 2 WHERE player = ? AND refused = 1').bind(p.id).run();
    return json({ ok: true });
  }
  let err = null;
  if (path === '/api/shop/buy') err = await buy(env, p, request);
  else if (path === '/api/shop/wear') err = await wear(env.DB, p, request);
  else if (path === '/api/shop/sync') err = await sync(env, p);
  else if (path === '/api/shop/vipchips') err = await drop(env, p);
  else return fail('nope', 404);
  return err || view(env, p.id);
}
