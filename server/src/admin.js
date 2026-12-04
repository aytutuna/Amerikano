import { json, fail, credit, player, signedIn, deleteCode, erase } from './account.js';
import { revoke } from './apple.js';
import { middle } from './flow.js';
import { releaseHeld, returnHeld } from './friend.js';
import { wipe, sandboxers } from './shop.js';
import { validAges, validBorn, youngOf, agesOf } from './age.js';
import { clock, weekOf } from './rewards.js';
import { hasPass, premiumOf } from './pass.js';
import { closeGroup } from './league.js';

const KEYS = ['strong', 'chipsoff', 'ages', 'pass', 'wheel', 'missions', 'ach', 'leagues', 'monthly', 'leaguefake', 'rewardtest', 'wheelpick', 'ads'];
const STRONG = ['100', '500', '2500', '10000', '50000', 'cup1000', 'cup5000', 'cup25000'];
const ID = /^[0-9a-f]{32}$/;
const DAY = 86400000;
const enc = s => new TextEncoder().encode(s);

export async function setting(db, key) {
  const r = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
  return r ? r.value : null;
}

export function logAdmin(db, who, action, target, detail) {
  return db.prepare('INSERT INTO admin_log (at, who, action, target, detail) VALUES (?, ?, ?, ?, ?)').bind(Date.now(), who, action, target || null, detail === undefined ? null : JSON.stringify(detail)).run();
}

// the strong-seat ladder is an object with a whole number per table, the chips-off list a comma list of country codes and US states
// (US-WA), the pass switch 0 or 1
function valid(key, value) {
  if (typeof value !== 'string') return false;
  if (key === 'chipsoff') return /^([A-Z]{2}(-[A-Z0-9]{1,3})?(,[A-Z]{2}(-[A-Z0-9]{1,3})?)*)?$/.test(value);
  if (['pass', 'wheel', 'missions', 'ach', 'leagues', 'monthly', 'rewardtest', 'ads'].includes(key)) return /^[01]$/.test(value);
  if (key === 'leaguefake') return /^(\d|1\d|2[0-4])?$/.test(value);
  if (key === 'wheelpick') return /^[0-7]?$/.test(value);
  try {
    const o = JSON.parse(value);
    if (key === 'ages') return validAges(o);
    return !!o && typeof o === 'object' && Object.keys(o).length === STRONG.length && STRONG.every(k => Number.isInteger(o[k]) && o[k] >= 0 && o[k] <= 9);
  } catch (e) {
    return false;
  }
}

async function same(a, b) {
  const [x, y] = await Promise.all([a, b].map(s => crypto.subtle.digest('SHA-256', enc(s))));
  return crypto.subtle.timingSafeEqual(x, y);
}

async function settings(request, env) {
  const db = env.DB;
  if (request.method === 'POST') {
    const b = await request.json().catch(() => ({}));
    if (!KEYS.includes(b.key) || !valid(b.key, b.value)) return fail('setting');
    const before = await setting(db, b.key);
    await db.prepare('INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = ?2').bind(b.key, b.value).run();
    await logAdmin(db, 'admin', 'setting', b.key, { from: before, to: b.value });
  }
  const rows = await db.prepare('SELECT key, value FROM settings ORDER BY key').all();
  return json({ settings: Object.fromEntries(rows.results.map(r => [r.key, r.value])) });
}

async function log(env) {
  const rows = await env.DB.prepare('SELECT id, at, who, action, target, detail FROM admin_log ORDER BY id DESC LIMIT 200').all();
  return json({ log: rows.results });
}

// who left public tables over the last week, most first, with what is still on them
async function leavers(env) {
  const now = Date.now();
  const rows = await env.DB.prepare('SELECT l.player AS id, count(*) AS n, max(l.at) AS last, p.name_seed AS seed, p.cool_until AS cool, p.cool_stake AS stake FROM leaves l LEFT JOIN players p ON p.id = l.player WHERE l.at > ? GROUP BY l.player ORDER BY n DESC, last DESC LIMIT 100').bind(now - 7 * 86400000).all();
  return json({ leavers: rows.results });
}


// newest first, with whether each counted, what its reporter has finished and whether the reported seat is a computer player
async function reports(env) {
  const rows = await env.DB.prepare('SELECT r.id, r.at, r.reporter, r.reported, r.ctx, r.match, r.counts, r.text, (SELECT games FROM players WHERE id = r.reporter) AS games, EXISTS (SELECT 1 FROM personas WHERE id = r.reported) AS fake, (SELECT mute_until FROM players WHERE id = r.reported) AS mute, (SELECT banned FROM players WHERE id = r.reported) AS banned FROM reports r ORDER BY r.id DESC LIMIT 200').all();
  return json({ reports: rows.results });
}

// chip-trade phrases newest first, with how many each player has; the lines themselves are not kept
async function trades(env) {
  const rows = await env.DB.prepare('SELECT h.id, h.player, h.ctx, h.term, h.at, (SELECT count(*) FROM trade_hits WHERE player = h.player) AS n, (SELECT mute_until FROM players WHERE id = h.player) AS mute, (SELECT banned FROM players WHERE id = h.player) AS banned FROM trade_hits h ORDER BY h.id DESC LIMIT 200').all();
  return json({ trades: rows.results });
}

// what waits for a look: pairs of accounts the detector found, and friend-table winnings above the day's cap
async function flags(env) {
  const [f, h] = await env.DB.batch([
    env.DB.prepare('SELECT id, kind, a, b, x, y, at, note FROM flags WHERE cleared IS NULL ORDER BY id DESC LIMIT 100'),
    env.DB.prepare("SELECT id, player, amount, match, at FROM held WHERE state = 'held' ORDER BY id DESC LIMIT 100")
  ]);
  return json({ flags: f.results, held: h.results });
}

async function clear(env, b) {
  if (!Number.isInteger(b.id)) return fail('id');
  const r = await env.DB.prepare('UPDATE flags SET cleared = ? WHERE id = ? AND cleared IS NULL').bind(Date.now(), b.id).run();
  if (r.meta.changes !== 1) return fail('noflag', 404);
  await logAdmin(env.DB, 'admin', 'clear', String(b.id));
  return json({ ok: true });
}

// release pays the held chips to the winner, return gives them back to the seats that lost them
async function settle(env, b, give) {
  if (!Number.isInteger(b.id)) return fail('id');
  const h = await (give ? returnHeld : releaseHeld)(env.DB, b.id);
  if (!h) {
    // a row left held because its account is gone can only be returned
    const left = !give && await env.DB.prepare("SELECT 1 FROM held WHERE id = ? AND state = 'held'").bind(b.id).first();
    return fail(left ? 'gone' : 'noheld', 409);
  }
  await logAdmin(env.DB, 'admin', give ? 'return' : 'release', h.player, { held: b.id, amount: h.amount, match: h.match, to: h.paid });
  return json({ ok: true });
}

// what tables gave people against computer players, so the ladder can be moved by hand; the daily totals keep rematch counts too
async function flow(env) {
  const days = await env.DB.prepare('SELECT * FROM persona_day ORDER BY day DESC, kind, stake LIMIT 100').all();
  return json({ flow: await middle(env, Date.now()), days: days.results });
}

// daily active players by country for the last 14 days, the count Turkey's 100,000 a day threshold for a representative is read from
async function countries(env) {
  const rows = await env.DB.prepare('SELECT day, country, n FROM stats_country WHERE day >= ? ORDER BY day DESC, n DESC LIMIT 400').bind(Math.floor(Date.now() / DAY) - 14).all();
  return json({ countries: rows.results });
}

// what the page shows, in one call: its tries are limited per address
async function overview(request, env) {
  const parts = await Promise.all([settings(request, env), log(env), leavers(env), reports(env), flow(env), flags(env), trades(env), countries(env)]);
  return json(Object.assign({}, ...await Promise.all(parts.map(r => r.json()))));
}

async function find(db, id) {
  return ID.test(id) ? db.prepare('SELECT id, mute_until, banned FROM players WHERE id = ?').bind(id).first() : null;
}

async function mute(env, b, on) {
  const p = await find(env.DB, b.id);
  if (!p) return fail('nobody', 404);
  const hours = b.hours === undefined ? 24 : b.hours;
  if (on && !(Number.isInteger(hours) && hours >= 1 && hours <= 720)) return fail('hours');
  const until = on ? Date.now() + hours * 3600000 : 0;
  await env.DB.prepare('UPDATE players SET mute_until = ? WHERE id = ?').bind(until, p.id).run();
  await logAdmin(env.DB, 'admin', on ? 'mute' : 'unmute', p.id, on ? { until: until } : undefined);
  return json({ ok: true });
}

// The account is shut out everywhere: verify refuses it (the sessions stay, so an unban restores the key), the devices go, the hub closes its sockets and a started match settles the seat
// as for a leaver. Only the account is banned, nothing about its address or its purchases.
async function ban(env, b) {
  const p = await find(env.DB, b.id);
  if (!p) return fail('nobody', 404);
  if (p.banned) return json({ ok: true });
  const now = Date.now();
  const why = typeof b.why === 'string' ? b.why.slice(0, 200) : null;
  await env.DB.batch([
    env.DB.prepare('UPDATE players SET banned = 1, banned_why = ?, banned_at = ? WHERE id = ?').bind(why, now, p.id),
    env.DB.prepare('DELETE FROM devices WHERE player = ?').bind(p.id)
  ]);
  await logAdmin(env.DB, 'admin', 'ban', p.id, { why: why });
  await env.HUB.get(env.HUB.idFromName('h')).drop(p.id, null).catch(() => {});
  // the tables it is still seated at: a started match without a result or a leave
  const { results } = await env.DB.prepare('SELECT DISTINCT code FROM match_seat WHERE player = ? AND net IS NULL AND gone = 0 AND at > ?').bind(p.id, now - 3 * 3600000).all();
  for (const x of results) await env.ROOM.get(env.ROOM.idFromName(x.code)).ban(p.id).catch(() => {});
  return json({ ok: true });
}

async function unban(env, b) {
  const p = await find(env.DB, b.id);
  if (!p) {
    // a banned account that deleted itself leaves only the hash of its identity; lifting removes that
    const k = ID.test(b.id) ? await env.DB.prepare('SELECT 1 FROM kept_ids WHERE player = ?').bind(b.id).first() : null;
    if (!k) return fail('nobody', 404);
    await env.DB.batch([
      env.DB.prepare('DELETE FROM banned_ids WHERE hash IN (SELECT hash FROM kept_ids WHERE player = ?)').bind(b.id),
      env.DB.prepare('DELETE FROM kept_ids WHERE player = ?').bind(b.id)
    ]);
    await logAdmin(env.DB, 'admin', 'unban', b.id, { deleted: true });
    return json({ ok: true });
  }
  await env.DB.prepare('UPDATE players SET banned = 0, banned_why = NULL, banned_at = NULL WHERE id = ?').bind(p.id).run();
  await logAdmin(env.DB, 'admin', 'unban', p.id);
  return json({ ok: true });
}

// Support corrects a date of birth (the only way to change it). A date that is old enough also lifts a lock; one that is too young locks the account.
async function born(env, b) {
  const p = ID.test(b.id) ? await env.DB.prepare('SELECT id, born, locked, country FROM players WHERE id = ?').bind(b.id).first() : null;
  if (!p) return fail('nobody', 404);
  const now = Date.now();
  if (!validBorn(b.born, now)) return fail('born');
  if (typeof b.reason !== 'string' || !b.reason.trim()) return fail('reason');
  const young = youngOf(b.born, await agesOf(env.DB), p.country, now);
  // a date changed after the account has bought anything shuts chip packs for good
  await env.DB.prepare('UPDATE players SET born = ?1, locked = ?2, born_moved = CASE WHEN ?4 IS NOT NULL AND ?4 <> ?1 AND EXISTS (SELECT 1 FROM purchases WHERE player = ?3 AND refused = 0) THEN 1 ELSE born_moved END WHERE id = ?3').bind(b.born, young ? p.locked || now : null, p.id, p.born).run();
  if (young && !p.locked) {
    await env.DB.prepare('DELETE FROM devices WHERE player = ?').bind(p.id).run();
    await env.HUB.get(env.HUB.idFromName('h')).drop(p.id, null).catch(() => {});
  }
  await logAdmin(env.DB, 'admin', 'born', p.id, { from: p.born, to: b.born, reason: b.reason.trim().slice(0, 200) });
  return json({ ok: true });
}

// Deletes an account on a request that came by mail. A guest proves it is theirs with the code Settings shows; a signed-in account
// has the web page for that, so support has to confirm the request itself.
async function remove(env, b) {
  const p = ID.test(b.id) ? await player(env.DB, b.id) : null;
  if (!p) return fail('nobody', 404);
  const signed = signedIn(p);
  if (signed && b.confirm !== true) return fail('confirm');
  if (!signed) {
    const given = String(b.code || '').toLowerCase().replace(/[^0-9a-f]/g, '');
    const { results } = await env.DB.prepare('SELECT secret_hash FROM sessions WHERE player = ?').bind(p.id).all();
    const codes = await Promise.all(results.map(r => deleteCode(r.secret_hash)));
    if (given.length !== 10 || !codes.includes(given)) return fail('code', 403);
  }
  await revoke(env, p.apple_refresh, p.apple_client);
  await erase(env, p);
  await env.HUB.get(env.HUB.idFromName('h')).drop(p.id, null).catch(() => {});
  await logAdmin(env.DB, 'admin', 'delete', p.id, { by: signed ? 'support' : 'code' });
  return json({ ok: true });
}

// A request or an order from an authority (a court, the BTK, a person asking for content to go): who asked, what for and what was done, kept in the log
async function order(env, b) {
  const field = k => typeof b[k] === 'string' && b[k].trim() ? b[k].trim().slice(0, 500) : null;
  const [authority, asked, done] = ['authority', 'asked', 'done'].map(field);
  if (!authority || !asked || !done) return fail('order');
  const date = b.date === undefined ? new Date().toISOString().slice(0, 10) : b.date;
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return fail('date');
  await logAdmin(env.DB, 'admin', 'order', ID.test(b.id) ? b.id : null, { date: date, authority: authority, asked: asked, done: done });
  return json({ ok: true });
}

async function unsay(env, b) {
  if (!Number.isInteger(b.id)) return fail('id');
  const r = await env.DB.prepare('DELETE FROM messages WHERE id = ?').bind(b.id).run();
  if (r.meta.changes !== 1) return fail('nomsg', 404);
  await logAdmin(env.DB, 'admin', 'unsay', String(b.id));
  return json({ ok: true });
}

// through the one chip function; the same ref twice changes nothing, and a balance cannot go below zero. clearDebt pays a debt off
// with a reason (the amount is the debt as it is now, and the claim fails if it moved).
async function balance(env, b) {
  const p = await find(env.DB, b.id);
  if (!p) return fail('nobody', 404);
  if (b.clearDebt === true) {
    const { debt } = await env.DB.prepare('SELECT debt FROM players WHERE id = ?').bind(p.id).first();
    if (typeof b.reason !== 'string' || !b.reason.trim()) return fail('reason');
    if (typeof b.ref !== 'string' || !/^[\w.-]{1,40}$/.test(b.ref)) return fail('ref');
    if (!debt) return fail('nodebt', 409);
    const ref = 'admin:' + b.ref;
    if (!await credit(env.DB, p.id, debt, 'admin', ref, { set: {}, where: 'debt = ?', args: [debt] })) return fail('moved', 409);
    await logAdmin(env.DB, 'admin', 'cleardebt', p.id, { debt: debt, ref: ref, reason: b.reason.trim().slice(0, 200) });
    return json({ ok: true });
  }
  if (!Number.isInteger(b.delta) || !b.delta || Math.abs(b.delta) > 1e9) return fail('delta');
  if (typeof b.ref !== 'string' || !/^[\w.-]{1,40}$/.test(b.ref)) return fail('ref');
  const ref = 'admin:' + b.ref;
  const done = await env.DB.prepare('SELECT 1 FROM chip_log WHERE player = ? AND ref = ?').bind(p.id, ref).first();
  if (!done && !await credit(env.DB, p.id, b.delta, 'admin', ref)) return fail('below', 409);
  if (!done) await logAdmin(env.DB, 'admin', 'balance', p.id, { delta: b.delta, ref: ref });
  return json({ ok: true });
}

// What the page shows about one player's chips: the balance and debt, the refund count, the store's age answer, where they were last, what
// bought chips are still held off friend tables, and every purchase with the time the buyer confirmed it
async function playerInfo(env, url) {
  const id = url.searchParams.get('id') || '';
  const p = ID.test(id) ? await env.DB.prepare('SELECT id, chips, debt, refunds, signal, signal_at, signal_src, born_moved, country, state, fresh, fresh_until, vip_until, pass_until, dshift FROM players WHERE id = ?').bind(id).first() : null;
  if (!p) return fail('nobody', 404);
  const rows = await env.DB.prepare('SELECT tx, product, kind, store, chips, tokens, env, at, refunded, refused, agreed FROM purchases WHERE player = ? ORDER BY at DESC LIMIT 100').bind(id).all();
  return json({ player: p, purchases: rows.results, rewards: await rewardsOf(env.DB, p) });
}

// What the rewards hold for one player, on the player's own clock: today's missions and wheel, the season's pass xp and claims, the
// premium right, the league tier and group, and the badges
async function rewardsOf(db, p) {
  const c = await clock(db, p);
  const [missions, wheel, xp, claims, seats, group, tier, badges, ads, refs] = await db.batch([
    db.prepare('SELECT slot, key, need, have, paid FROM mission WHERE player = ? AND day = ? ORDER BY slot').bind(p.id, c.day),
    db.prepare('SELECT src, slot, kind, prize FROM wheel WHERE player = ? AND day = ? ORDER BY src').bind(p.id, c.day),
    db.prepare('SELECT xp FROM pass_xp WHERE player = ? AND season = ?').bind(p.id, c.season),
    db.prepare('SELECT track, tier FROM pass_claim WHERE player = ? AND season = ? ORDER BY track, tier').bind(p.id, c.season),
    db.prepare('SELECT season, src FROM pass_seat WHERE player = ? ORDER BY season').bind(p.id),
    db.prepare('SELECT g.id, g.week, g.tier, g.test, g.closed, m.xp, m.matches FROM league_member m JOIN league_group g ON g.id = m.group_id WHERE m.who = ? AND m.week = ?').bind(p.id, c.week),
    db.prepare('SELECT tier FROM league_player WHERE player = ?').bind(p.id),
    db.prepare('SELECT week, tier, place FROM league_badge WHERE who = ? ORDER BY week DESC').bind(p.id),
    db.prepare('SELECT kind, count(*) AS n FROM ad_nonce WHERE player = ? AND day = ? AND used = 1 GROUP BY kind').bind(p.id, c.day),
    db.prepare('SELECT invitee, inviter, state, out_paid FROM referral WHERE inviter = ?1 OR invitee = ?1 ORDER BY at').bind(p.id)
  ]);
  return {
    day: c.day, week: c.week, season: c.season, dshift: c.shift,
    missions: missions.results, wheel: wheel.results, passXp: xp.results.length ? xp.results[0].xp : 0, claimed: claims.results.map(r => r.track + r.tier),
    seats: seats.results, premium: premiumOf(p, seats.results.some(s => s.season === c.season), true), group: group.results[0] || null, tier: tier.results.length ? tier.results[0].tier : 0, badges: badges.results, ads: ads.results, referrals: refs.results
  };
}

// The day shift of a test account, in days ahead; 0 puts it back on the real clock. Only while the rewardtest setting is on.
async function dshift(env, b) {
  const p = await find(env.DB, b.id);
  if (!p) return fail('nobody', 404);
  if (!Number.isInteger(b.days) || b.days < 0 || b.days > 400) return fail('days');
  if (b.days && (await setting(env.DB, 'rewardtest')) !== '1') return fail('rewardtest', 409);
  await env.DB.prepare('UPDATE players SET dshift = ? WHERE id = ?').bind(b.days, p.id).run();
  await logAdmin(env.DB, 'admin', 'dshift', p.id, { days: b.days });
  return json({ ok: true });
}

// Closes the test groups of the current or a later week, so the gate can see a result without waiting for it. Real groups and
// past weeks are refused, and a test close leaves the real league tier alone, so a real player's week can never be closed from here.
async function leagueClose(env, b) {
  if (!Number.isInteger(b.week) || b.week >= 0 || -b.week < Math.abs(weekOf(0))) return fail('week');
  if ((await setting(env.DB, 'leagues')) === '0') return fail('off', 409);
  const { results } = await env.DB.prepare('SELECT id, week, tier, test FROM league_group WHERE test = 1 AND week = ? AND closed = 0 ORDER BY id').bind(b.week).all();
  if (!results.length) return fail('nogroup', 404);
  for (const g of results) await closeGroup(env.DB, g);
  await logAdmin(env.DB, 'admin', 'leagueclose', null, { week: b.week, groups: results.length });
  return json({ ok: true, groups: results.length });
}

// Takes a player out of the groups they are in that have not closed, so the next counted match puts them in a new one. The group's
// place is given back.
async function leagueClear(env, b) {
  const p = await find(env.DB, b.id);
  if (!p) return fail('nobody', 404);
  const { results } = await env.DB.prepare('SELECT m.group_id AS id, m.week FROM league_member m JOIN league_group g ON g.id = m.group_id WHERE m.who = ? AND g.closed = 0').bind(p.id).all();
  if (!results.length) return fail('nomember', 404);
  await env.DB.batch(results.flatMap(g => [
    env.DB.prepare('DELETE FROM league_member WHERE group_id = ? AND who = ?').bind(g.id, p.id),
    env.DB.prepare('UPDATE league_group SET humans = humans - 1 WHERE id = ? AND changes() > 0').bind(g.id)
  ]));
  await logAdmin(env.DB, 'admin', 'leagueclear', p.id, { groups: results.map(g => g.id) });
  return json({ ok: true, groups: results.length });
}

// A stored "under 18" answer from a store stays until support clears it here, with a reason
async function clearSignal(env, b) {
  const p = await find(env.DB, b.id);
  if (!p) return fail('nobody', 404);
  if (typeof b.reason !== 'string' || !b.reason.trim()) return fail('reason');
  const r = await env.DB.prepare('UPDATE players SET signal = NULL, signal_at = NULL, signal_src = NULL WHERE id = ? AND signal IS NOT NULL').bind(p.id).run();
  if (r.meta.changes !== 1) return fail('nosignal', 409);
  await logAdmin(env.DB, 'admin', 'signal', p.id, { cleared: 'minor', reason: b.reason.trim().slice(0, 200) });
  return json({ ok: true });
}

// Sandbox purchases off one account, or off every account but the ones to keep (App Review's, Aytu's own): the tokens they gave and
// VIP that only sandbox paid for. Needs the confirmation, since it cannot be undone.
async function wipeSandbox(env, b) {
  if (b.confirm !== true) return fail('confirm');
  let ids;
  if (b.all === true) {
    const keep = Array.isArray(b.keep) ? b.keep : [];
    ids = (await sandboxers(env.DB)).filter(id => !keep.includes(id));
  } else {
    const p = await find(env.DB, b.id);
    if (!p) return fail('nobody', 404);
    ids = [p.id];
  }
  let tokens = 0;
  let vip = 0;
  let chips = 0;
  for (const id of ids) {
    const r = await wipe(env.DB, id);
    if (!r.tokens && !r.vip && !r.chips) continue;
    tokens += r.tokens;
    chips += r.chips;
    vip += r.vip ? 1 : 0;
    await logAdmin(env.DB, 'admin', 'wipe', id, r);
  }
  return json({ accounts: ids.length, tokens: tokens, vip: vip, chips: chips });
}

async function body(request) {
  const b = await request.json().catch(() => null);
  return b && typeof b === 'object' ? b : {};
}

export async function admin(request, env) {
  if (!env.ADMIN_KEY) return new Response('not set up', { status: 503 });
  const path = new URL(request.url).pathname;
  if (path === '/admin') return new Response(PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
  if (!path.startsWith('/admin/api/')) return new Response('not found', { status: 404 });
  // every call counts, so the key cannot be tried faster than this
  if (env.ADMIN && !(await env.ADMIN.limit({ key: request.headers.get('CF-Connecting-IP') || '' })).success) return fail('slow', 429);
  if (!await same((request.headers.get('Authorization') || '').replace(/^Bearer /, ''), env.ADMIN_KEY)) return fail('auth', 401);
  if (path === '/admin/api/settings') return settings(request, env);
  if (path === '/admin/api/log' && request.method === 'GET') return log(env);
  if (path === '/admin/api/leavers' && request.method === 'GET') return leavers(env);
  if (path === '/admin/api/reports' && request.method === 'GET') return reports(env);
  if (path === '/admin/api/trades' && request.method === 'GET') return trades(env);
  if (path === '/admin/api/flow' && request.method === 'GET') return flow(env);
  if (path === '/admin/api/flags' && request.method === 'GET') return flags(env);
  if (path === '/admin/api/countries' && request.method === 'GET') return countries(env);
  if (path === '/admin/api/player' && request.method === 'GET') return playerInfo(env, new URL(request.url));
  if (path === '/admin/api/overview' && request.method === 'GET') return overview(request, env);
  if (request.method === 'POST') {
    const act = { mute: b => mute(env, b, true), unmute: b => mute(env, b, false), ban: b => ban(env, b), unban: b => unban(env, b), born: b => born(env, b), delete: b => remove(env, b), order: b => order(env, b), unsay: b => unsay(env, b), balance: b => balance(env, b), signal: b => clearSignal(env, b), wipe: b => wipeSandbox(env, b), dshift: b => dshift(env, b), leagueclose: b => leagueClose(env, b), leagueclear: b => leagueClear(env, b), clear: b => clear(env, b), release: b => settle(env, b, false), return: b => settle(env, b, true) }[path.slice(11)];
    if (act) return act(await body(request));
  }
  return fail('nope', 404);
}

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Admin</title>
<style>
body{font:15px system-ui,sans-serif;margin:0;padding:12px;background:#f4f1ea;color:#222}
h2{margin:18px 0 6px;font-size:17px}
input,textarea,button{font:inherit;padding:8px;box-sizing:border-box}
textarea,input{width:100%;margin:4px 0}
button{background:#2b5d3a;color:#fff;border:0;border-radius:6px}
table{border-collapse:collapse;width:100%;font-size:13px}
td,th{border-bottom:1px solid #ccc;padding:4px;text-align:left;vertical-align:top;word-break:break-all}
.err{color:#a00}
</style></head><body>
<h1>Admin</h1>
<div id="msg" class="err"></div>
<div id="in"><input id="key" type="password" placeholder="Key"><button id="go">Open</button></div>
<div id="main" hidden>
<h2>Reports</h2><table id="reports"></table>
<h2>Chip trade phrases</h2><table id="trades"></table>
<h2>Player</h2>
<input id="pid" placeholder="Player id">
<button data-do="mute">Mute 24 h</button> <button data-do="unmute">Unmute</button> <button data-do="ban">Ban</button> <button data-do="unban">Unban</button> <button data-do="born">Set birth date</button> <button data-do="delete">Delete account</button>
<input id="amount" placeholder="Chips to add or take (negative)" inputmode="numeric">
<input id="ref" placeholder="Reference, one use only">
<button data-do="balance">Correct balance</button> <button data-do="cleardebt">Clear debt</button>
<button data-do="signal">Clear store age answer</button> <button data-do="show">Show chips and purchases</button>
<pre id="pinfo"></pre>
<input id="mid" placeholder="Message id" inputmode="numeric">
<button data-do="unsay">Delete message</button>
<h2>Request or order from an authority</h2>
<input id="oauth" placeholder="Who asked (court, BTK, parent)">
<textarea id="oasked" rows="2" placeholder="What was asked"></textarea>
<textarea id="odone" rows="2" placeholder="What was done"></textarea>
<input id="odate" placeholder="Date, YYYY-MM-DD (today if empty)">
<button id="order">Log it</button> The player id above is written on the entry if it is filled in.
<h2>Rewards testing</h2>
<p id="rtwarn" class="err" hidden>The test clock is on: accounts with a day shift keep their missions, wheel, pass and league under negative days, weeks and seasons.</p>
<input id="dsdays" placeholder="Days ahead for the player above, 0 puts it back" inputmode="numeric">
<button data-do="dshift">Set day shift</button>
<button data-do="leagueclear">Clear league place</button>
<input id="lweek" placeholder="Test league week to close, a negative number" inputmode="numeric">
<button data-do="leagueclose">Close test league week</button>
<h2>Sandbox purchases</h2>
<button data-do="wipe">Wipe this player</button>
<input id="keep" placeholder="Player ids to keep, separated by commas">
<button data-do="wipeall">Wipe every sandbox account</button>
<h2>Settings</h2>
<p>chipsoff is a comma list of country codes and US states, such as TR,US-WA,US-KY. pass, wheel, missions, ach, leagues, monthly, rewardtest and ads are 0 or 1. leaguefake is 0 to 24 or empty, wheelpick 0 to 7 or empty.</p><div id="settings"></div>
<h2>Computer players, last 14 days</h2><table id="flow"></table>
<h2>Rematches by day</h2><table id="days"></table>
<h2>Held friend-table winnings</h2><table id="held"></table>
<h2>Flags</h2><table id="flags"></table>
<h2>Leavers, last 7 days</h2><table id="leavers"></table>
<h2>Players by country, last 14 days</h2><table id="countries"></table>
<h2>Log</h2><table id="log"></table>
</div>
<script>
const $ = id => document.getElementById(id);
let key = sessionStorage.getItem('adminKey');
async function api(path, body) {
  const r = await fetch('/admin/api/' + path, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.status);
  return j;
}
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => '&#' + c.charCodeAt(0) + ';'); }
async function show() {
  $('msg').textContent = '';
  const o = await api('overview');
  const s = o.settings;
  $('rtwarn').hidden = s.rewardtest !== '1';
  $('settings').innerHTML = Object.keys(s).map(k => '<div><b>' + esc(k) + '</b><textarea rows="2" data-k="' + esc(k) + '">' + esc(s[k]) + '</textarea><button data-save="' + esc(k) + '">Save</button></div>').join('');
  const rp = o.reports;
  $('reports').innerHTML = '<tr><th>Report</th><th>Reporter</th><th>Reported</th><th>Where</th><th>Counted</th></tr>' + rp.map(x => '<tr><td>' + x.id + '<br>' + new Date(x.at).toISOString().slice(0, 16).replace('T', ' ') + '<br>' + esc(x.text) + '</td><td data-id="' + esc(x.reporter) + '">' + esc(x.reporter) + '<br>' + (x.games == null ? 'gone' : x.games + ' matches') + '</td><td data-id="' + esc(x.reported) + '">' + esc(x.reported) + (x.fake ? '<br>computer player' : '') + (x.banned ? '<br>banned' : x.mute > Date.now() ? '<br>muted' : '') + '</td><td>' + esc(x.ctx) + '</td><td>' + (x.counts ? 'yes' : 'no') + '</td></tr>').join('');
  $('trades').innerHTML = '<tr><th>Time</th><th>Player</th><th>Where</th><th>Phrase</th><th>Hits</th></tr>' + o.trades.map(x => '<tr><td>' + new Date(x.at).toISOString().slice(0, 16).replace('T', ' ') + '</td><td data-id="' + esc(x.player) + '">' + esc(x.player) + (x.banned ? '<br>banned' : x.mute > Date.now() ? '<br>muted' : '') + '</td><td>' + esc(x.ctx) + '</td><td>' + esc(x.term) + '</td><td>' + x.n + '</td></tr>').join('');
  $('held').innerHTML = '<tr><th>Player</th><th>Chips</th><th>Match</th><th></th></tr>' + o.held.map(x => '<tr><td data-id="' + esc(x.player) + '">' + esc(x.player) + '</td><td>' + x.amount + '</td><td>' + esc(x.match) + '<br>' + new Date(x.at).toISOString().slice(0, 16).replace('T', ' ') + '</td><td><button data-row="release" data-n="' + x.id + '">Release</button> <button data-row="return" data-n="' + x.id + '">Return</button></td></tr>').join('');
  $('flags').innerHTML = '<tr><th>Kind</th><th>Accounts</th><th>Numbers</th><th>Time</th><th></th></tr>' + o.flags.map(x => '<tr><td>' + esc(x.kind) + '</td><td data-id="' + esc(x.a) + '">' + esc(x.a) + '<br>' + esc(x.b) + (x.note ? '<br>' + esc(x.note) : '') + '</td><td>' + x.x + ' / ' + x.y + '</td><td>' + new Date(x.at).toISOString().slice(0, 16).replace('T', ' ') + '</td><td><button data-row="clear" data-n="' + x.id + '">Clear</button></td></tr>').join('');
  const v = o.leavers;
  $('leavers').innerHTML = '<tr><th>Player</th><th>Leaves</th><th>Last</th><th>Cooling until</th></tr>' + v.map(x => '<tr><td>' + esc(x.id) + '</td><td>' + x.n + '</td><td>' + new Date(x.last).toISOString().slice(0, 16).replace('T', ' ') + '</td><td>' + (x.cool > Date.now() ? new Date(x.cool).toISOString().slice(0, 16).replace('T', ' ') + ' from ' + x.stake : '') + '</td></tr>').join('');
  $('flow').innerHTML = '<tr><th>Table</th><th>Matches</th><th>Players</th><th>Middle half, units of the stake</th><th>Sharp seats</th></tr>' + o.flow.map(x => '<tr><td>' + esc(x.kind) + ' ' + x.stake + '</td><td>' + x.matches + '</td><td>' + x.players + '</td><td>' + (x.mid == null ? '' : x.mid.toFixed(2)) + '</td><td>' + x.sharp.toFixed(1) + '</td></tr>').join('');
  $('days').innerHTML = '<tr><th>Day</th><th>Table</th><th>Matches</th><th>Units</th><th>Wins</th><th>People stayed</th><th>Computer players stayed</th></tr>' + o.days.map(x => '<tr><td>' + new Date(x.day * 86400000).toISOString().slice(0, 10) + '</td><td>' + esc(x.kind) + ' ' + x.stake + '</td><td>' + x.matches + '</td><td>' + x.units.toFixed(2) + '</td><td>' + x.wins + '</td><td>' + x.rm_human_yes + ' of ' + x.rm_human + '</td><td>' + x.rm_fake_yes + ' of ' + x.rm_fake + '</td></tr>').join('');
  const top = {};
  const lastDay = Math.max(0, ...o.countries.map(x => x.day));
  for (const x of o.countries) {
    const c = top[x.country] || (top[x.country] = { last: 0, most: 0 });
    c.most = Math.max(c.most, x.n);
    if (x.day === lastDay) c.last = x.n;
  }
  $('countries').innerHTML = '<tr><th>Country</th><th>Latest day' + (lastDay ? ' (' + new Date(lastDay * 86400000).toISOString().slice(0, 10) + ')' : '') + '</th><th>Most in one day</th></tr>' + Object.keys(top).sort((a, b) => top[b].most - top[a].most).map(k => '<tr><td>' + esc(k) + '</td><td>' + top[k].last + '</td><td>' + top[k].most + '</td></tr>').join('');
  const l = o.log;
  $('log').innerHTML = '<tr><th>Time</th><th>Who</th><th>Action</th><th>Target</th><th>Detail</th></tr>' + l.map(x => '<tr><td>' + new Date(x.at).toISOString().slice(0, 16).replace('T', ' ') + '</td><td>' + esc(x.who) + '</td><td>' + esc(x.action) + '</td><td>' + esc(x.target) + '</td><td>' + esc(x.detail) + '</td></tr>').join('');
}
async function open() {
  try {
    await show();
    sessionStorage.setItem('adminKey', key);
    $('in').hidden = true;
    $('main').hidden = false;
  } catch (e) {
    sessionStorage.removeItem('adminKey');
    $('in').hidden = false;
    $('msg').textContent = e.message;
  }
}
$('go').onclick = () => { key = $('key').value; open(); };
$('settings').onclick = async e => {
  const k = e.target.dataset.save;
  if (!k) return;
  try {
    await api('settings', { key: k, value: document.querySelector('textarea[data-k="' + k + '"]').value.trim() });
    await show();
  } catch (err) {
    $('msg').textContent = 'Not saved: ' + err.message;
  }
};
document.body.addEventListener('click', async e => {
  const what = e.target.dataset.row;
  if (!what) return;
  try {
    await api(what, { id: Number(e.target.dataset.n) });
    $('msg').textContent = '';
    await show();
  } catch (err) {
    $('msg').textContent = what + ': ' + err.message;
  }
});
$('reports').onclick = $('trades').onclick = e => {
  const id = e.target.closest('td[data-id]');
  if (id) $('pid').value = id.dataset.id;
};
document.querySelector('[data-do=mute]').parentNode.addEventListener('click', async e => {
  const what = e.target.dataset.do;
  if (!what) return;
  const body = what === 'unsay' ? { id: Number($('mid').value) } : what === 'leagueclose' ? { week: Number($('lweek').value) } : { id: $('pid').value.trim() };
  if (what === 'dshift') body.days = Number($('dsdays').value);
  if (what === 'balance') Object.assign(body, { delta: Number($('amount').value), ref: $('ref').value.trim() });
  if (what === 'ban') body.why = prompt('Why?') || undefined;
  if (what === 'cleardebt') Object.assign(body, { clearDebt: true, ref: $('ref').value.trim(), reason: prompt('Why?') });
  if (what === 'signal') body.reason = prompt('Why?');
  if (what === 'born') {
    body.born = prompt('Date of birth, YYYY-MM-DD');
    body.reason = prompt('Why?');
  }
  if (what === 'delete') {
    const code = prompt('The deletion code from Settings of the guest. Leave empty for a signed-in account.');
    if (code === null) return;
    if (code.trim()) body.code = code.trim();
    else if (confirm('Delete this signed-in account? Do it only when its owner has asked for it.')) body.confirm = true;
    else return;
  }
  if (what === 'wipe' || what === 'wipeall') {
    if (!confirm(what === 'wipe' ? 'Wipe the sandbox purchases of this player?' : 'Wipe the sandbox purchases of every account except the ones kept?')) return;
    body.confirm = true;
    if (what === 'wipeall') Object.assign(body, { all: true, keep: $('keep').value.split(',').map(x => x.trim()).filter(Boolean) });
  }
  if (what === 'show') {
    try {
      $('pinfo').textContent = JSON.stringify(await api('player?id=' + encodeURIComponent(body.id)), null, 1);
    } catch (err) {
      $('msg').textContent = what + ': ' + err.message;
    }
    return;
  }
  try {
    const done = await api(what === 'wipeall' ? 'wipe' : what === 'cleardebt' ? 'balance' : what, body);
    await show();
    if (what.startsWith('wipe')) $('msg').textContent = done.accounts + ' account(s), ' + done.tokens + ' tokens, ' + done.chips + ' chips, ' + done.vip + ' VIP';
  } catch (err) {
    $('msg').textContent = what + ': ' + err.message;
  }
});
$('order').onclick = async () => {
  try {
    await api('order', { authority: $('oauth').value, asked: $('oasked').value, done: $('odone').value, date: $('odate').value.trim() || undefined, id: $('pid').value.trim() || undefined });
    for (const k of ['oauth', 'oasked', 'odone', 'odate']) $(k).value = '';
    $('msg').textContent = '';
    await show();
  } catch (err) {
    $('msg').textContent = 'order: ' + err.message;
  }
};
if (key) open();
</script></body></html>`;
