import { setting } from './admin.js';
import { signedIn, fail, json, credit, creditStmts, grantTokens, verify, denied, player } from './account.js';
import { hasPass, passView, passClaim, passWaiting } from './pass.js';
import { achCheck, achFriends, achievements, ACH_FRIEND_MATCHES } from './ach.js';
import { joinLeague, leagueView } from './league.js';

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
// after a crash changes nothing. again skips the early check, so a test can reach the guards inside the batch; 'nopay' also leaves the payout out.
export async function progress(db, ev, again) {
  const ref = ev.cup ? 'cf:' + ev.cup + ':' + ev.pid : 'm:' + ev.match + ':' + ev.pid;
  const counted = !again && await db.prepare('SELECT 1 FROM ev_done WHERE ref = ?').bind(ref).first();
  const p = await db.prepare('SELECT * FROM players WHERE id = ?').bind(ev.pid).first();
  if (!p) return;
  const now = Date.now();
  const c = await clock(db, p, now);
  // a repeat after a crash still pays what the first run counted but did not pay
  if (counted) {
    if ((await setting(db, 'missions')) !== '0') await payMissions(db, p, c);
    await achieved(db, ev);
    return;
  }
  const signed = signedIn(p);
  const missions = (await setting(db, 'missions')) !== '0';
  if (missions) await ensureMissions(db, p, c.day);
  const open = 'NOT EXISTS (SELECT 1 FROM ev_done WHERE ref = ?)';
  const mission = (key, n) => n > 0 && db.prepare('UPDATE mission SET have = MIN(have + ?, need) WHERE player = ? AND day = ? AND key = ? AND ' + open).bind(n, p.id, c.day, key, ref);
  // in its own step, so a failed join can never undo the counts below or hold up the payout
  if (signed && !ev.cup && (await setting(db, 'leagues')) !== '0') {
    try {
      await joinLeague(db, p, c, now);
    } catch (e) {
      console.error('league join', p.id, e);
    }
  }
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
      // a player who holds the pass or VIP has the month's premium right from the first match counted in it
      if (hasPass(p, now)) stmts.push(db.prepare('INSERT OR IGNORE INTO pass_seat (player, season, src) SELECT ?1, ?2, ?3 WHERE ' + open.replace('?', '?4') + ' AND EXISTS (SELECT 1 FROM players WHERE id = ?1 AND (pass_until > ?5 OR vip_until > ?5))').bind(p.id, c.season, p.pass_until > now ? 'buy' : 'vip', ref, now));
    }
  }
  stmts.push(db.prepare('INSERT OR IGNORE INTO ev_done (ref, at) VALUES (?, ?)').bind(ref, now));
  await db.batch(stmts.filter(Boolean));
  if (again === 'nopay') return;
  if (missions) await payMissions(db, p, c);
  await achieved(db, ev);
  // the friends of a player whose count of matches has just reached the line are checked too
  if (!ev.cup && p.pub_matches < ACH_FRIEND_MATCHES && p.pub_matches + 1 >= ACH_FRIEND_MATCHES) await achFriends(db, p.id);
}

// the achievements a settled seat can have moved: the counts, and for a cup seat the final it reached and the cup it won
const achieved = (db, ev) => ev.cup ? achCheck(db, ev.pid, [], ev.won ? ['cup_final', 'cup_win'] : ['cup_final']) : achCheck(db, ev.pid, ['play']);

const PAY = { easy: 150, medium: 250, hard: 400 };
const PASS_XP = 100;

// Pays every finished mission that is still unpaid, of any day still kept, so one finished just before midnight is not lost. The chips, the paid mark and the pass xp are one batch behind the
// credit's ref, so a retry or a second device adds nothing twice.
export async function payMissions(db, p, c) {
  if ((await setting(db, 'missions')) === '0') return;
  // a shifted test account keeps negated days and stays among them
  const rows = await db.prepare('SELECT day, slot FROM mission WHERE player = ? AND (day < 0) = ? AND paid = 0 AND have >= need').bind(p.id, c.shift ? 1 : 0).all();
  const signed = signedIn(p);
  for (const r of rows.results) {
    const at = [p.id, r.day, r.slot];
    const season = r.day < 0 ? -seasonKey(-r.day * DAY) : seasonKey(r.day * DAY);
    const mark = 'player = ? AND day = ? AND slot = ?';
    await credit(db, p.id, PAY[r.slot], 'mission', 'mis:' + r.day + ':' + r.slot, {
      set: {},
      where: 'EXISTS (SELECT 1 FROM mission WHERE ' + mark + ' AND paid = 0 AND have >= need)',
      args: at,
      also: [
        db.prepare('UPDATE mission SET paid = 1 WHERE ' + mark + ' AND changes() > 0').bind(...at),
        ...(signed ? [db.prepare('INSERT INTO pass_xp (player, season, xp) SELECT ?1, ?2, ?3 WHERE changes() > 0 ON CONFLICT (player, season) DO UPDATE SET xp = xp + ?3').bind(p.id, season, PASS_XP)] : [])
      ]
    });
  }
}

// parts of 1,000, in the order the wheel draws its slices
export const SLICES = [
  { kind: 'chips', prize: 150, parts: 314 },
  { kind: 'chips', prize: 250, parts: 255 },
  { kind: 'chips', prize: 350, parts: 176 },
  { kind: 'chips', prize: 500, parts: 118 },
  { kind: 'chips', prize: 800, parts: 78 },
  { kind: 'chips', prize: 2000, parts: 29 },
  { kind: 'chips', prize: 5000, parts: 10 },
  { kind: 'tokens', prize: 5, parts: 20 }
];

function draw() {
  const u = new Uint32Array(1);
  // a value from the top of the range would favour the low numbers
  do crypto.getRandomValues(u); while (u[0] >= 4294967000);
  let n = u[0] % 1000;
  return SLICES.findIndex(s => (n -= s.parts) < 0);
}

// the test hook: a slice number set by a test is taken once, and only on a dev server
async function picked(env) {
  if (!env.PACE) return -1;
  const v = await setting(env.DB, 'wheelpick');
  if (!v) return -1;
  const r = await env.DB.prepare("UPDATE settings SET value = '' WHERE key = 'wheelpick' AND value = ?").bind(v).run();
  return r.meta.changes ? Number(v) : -1;
}

const wheelRow = (db, id, day, src) => db.prepare('SELECT slot, kind, prize FROM wheel WHERE player = ? AND day = ? AND src = ?').bind(id, day, src).first();

async function wheelView(db, p) {
  const c = await clock(db, p);
  const last = await db.prepare('SELECT slot, kind, prize FROM wheel WHERE player = ? AND day = ? ORDER BY at DESC LIMIT 1').bind(p.id, c.day).first();
  return json({ on: (await setting(db, 'wheel')) !== '0', odds: SLICES, free: !(await wheelRow(db, p.id, c.day, 'free')), last: last });
}

async function spin(env, p, request) {
  const db = env.DB;
  if ((await setting(db, 'wheel')) === '0') return fail('off', 503);
  const b = await request.json().catch(() => ({}));
  const src = b.src;
  if (src !== 'free' && src !== 'ad') return fail('src');
  const c = await clock(db, p);
  // the test hook: wheelrace lets a spin past this check, as a second tap that arrived at the same moment would be
  const racing = env.PACE && (await setting(db, 'wheelrace')) === '1';
  if (!racing && await wheelRow(db, p.id, c.day, src)) return fail('used', 409);
  if (src === 'ad') {
    const ad = await db.prepare('SELECT used FROM wheel_ad WHERE player = ? AND day = ?').bind(p.id, c.day).first();
    if (!ad || ad.used) return fail('noad', 409);
  }
  const pick = await picked(env);
  const slot = pick >= 0 ? pick : draw();
  const s = SLICES[slot];
  // the wheel row is the once-only guard: a second tap or a second device finds it and the payout behind it does not run
  const mark = [
    ...(src === 'ad' ? [db.prepare('UPDATE wheel_ad SET used = 1 WHERE player = ? AND day = ? AND used = 0').bind(p.id, c.day)] : []),
    db.prepare('INSERT INTO wheel (player, day, src, slot, kind, prize, at) SELECT ?, ?, ?, ?, ?, ?, ?' + (src === 'ad' ? ' WHERE changes() > 0' : ' WHERE true') + ' ON CONFLICT DO NOTHING').bind(p.id, c.day, src, slot, s.kind, s.prize, Date.now())
  ];
  if (s.kind === 'tokens') await grantTokens(db, p.id, s.prize, 'wheel', 'wheel:' + p.id + ':' + c.day + ':' + src, 0, { pre: mark, guard: 'changes() > 0' });
  else await db.batch([...mark, ...creditStmts(db, p.id, s.prize, 'wheel', 'wheel:' + c.day + ':' + src, { set: {}, where: 'changes() > 0', args: [] })]);
  const row = await wheelRow(db, p.id, c.day, src);
  const now = await player(db, p.id);
  return json({ slot: row.slot, kind: row.kind, prize: row.prize, src: src, chips: now.chips, tokens: now.tokens });
}

// the counts behind the dots on the lobby's Today button
export async function dots(db, p) {
  const c = await clock(db, p);
  const spin = (await setting(db, 'wheel')) !== '0' && !(await wheelRow(db, p.id, c.day, 'free'));
  const done = (await setting(db, 'missions')) !== '0'
    ? (await db.prepare('SELECT count(*) AS n FROM mission WHERE player = ? AND day = ? AND (paid = 1 OR have >= need)').bind(p.id, c.day).first()).n
    : 0;
  // the missions already paid today, so the client can tell the player about one it has not announced yet
  const paid = (await setting(db, 'missions')) !== '0'
    ? (await db.prepare('SELECT slot FROM mission WHERE player = ? AND day = ? AND paid = 1').bind(p.id, c.day).all()).results.map(r => [r.slot, PAY[r.slot]])
    : [];
  return { spin: spin, done: done, day: c.day, paid: paid, pass: await passWaiting(db, p, c) };
}

async function today(db, p) {
  const c = await clock(db, p);
  const on = (await setting(db, 'missions')) !== '0';
  let rows = [];
  if (on) {
    await ensureMissions(db, p, c.day);
    await payMissions(db, p, c);
    rows = (await db.prepare("SELECT slot, key, need, have, paid FROM mission WHERE player = ? AND day = ? ORDER BY CASE slot WHEN 'easy' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END").bind(p.id, c.day).all()).results;
  }
  const signed = signedIn(p);
  const now = await player(db, p.id);
  const xp = signed ? await db.prepare('SELECT xp FROM pass_xp WHERE player = ? AND season = ?').bind(p.id, c.season).first() : null;
  return json({
    chips: now.chips, tokens: now.tokens, signed: signed, day: c.day,
    missions: { on: on, rows: rows.map(r => Object.assign(r, { chips: PAY[r.slot], xp: signed ? PASS_XP : 0 })) },
    wheel: { on: (await setting(db, 'wheel')) !== '0', free: !(await wheelRow(db, p.id, c.day, 'free')), ad: !!(await db.prepare('SELECT 1 FROM wheel_ad WHERE player = ? AND day = ? AND used = 0').bind(p.id, c.day).first()), odds: SLICES },
    pass: { season: Math.abs(c.season), xp: xp ? xp.xp : 0, waiting: await passWaiting(db, p, c) }
  });
}

export async function rewards(request, env) {
  const path = new URL(request.url).pathname;
  const p = await verify(env.DB, (request.headers.get('Authorization') || '').replace(/^Bearer /, ''));
  if (!p) return denied(env.DB, request);
  if (path === '/api/today' && request.method === 'GET') return today(env.DB, p);
  if (path === '/api/achievements' && request.method === 'GET') return achievements(request, env);
  if (path === '/api/pass' && request.method === 'GET') return passView(env.DB, p, await clock(env.DB, p), Number(new URL(request.url).searchParams.get('season')));
  if (path === '/api/pass/claim' && request.method === 'POST') return passClaim(env, p, request, await clock(env.DB, p));
  if (path === '/api/league' && request.method === 'GET') return leagueView(env, p, await clock(env.DB, p));
  if (path === '/api/wheel' && request.method === 'GET') return wheelView(env.DB, p);
  if (path === '/api/wheel/spin' && request.method === 'POST') return spin(env, p, request);
  return fail('none', 404);
}
