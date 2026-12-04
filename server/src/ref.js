import { verify, denied, signedIn, fail, json, credit } from './account.js';
import { agesOf, adultOf } from './age.js';
import { achCheck } from './ach.js';
import { peer } from './peer.js';

const DAY = 86400000;
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE = /^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{8}$/;
const INST = /^[\w-]{8,64}$/;
const LINK = 'https://amerikano.pages.dev/r/';
export const PAY = 1000;
// paid invites an account can earn from, finished matches and days of play an invitee needs, paid invites that give the frame
export const CAP = 5;
export const MATCHES = 10;
export const DAYS = 3;
export const FRAME = 3;
// an account that was itself invited earns from its own invites only this long after that
const WAIT = 30 * DAY;
const TRACE = 30 * DAY;

function make() {
  let out = '';
  while (out.length < 8) for (const b of crypto.getRandomValues(new Uint8Array(16))) if (b < 248 && out.length < 8) out += LETTERS[b % 31];
  return out;
}

async function codeOf(db, p) {
  if (p.invite) return p.invite;
  for (;;) {
    try {
      const code = make();
      const r = await db.prepare('UPDATE players SET invite = ?1 WHERE id = ?2 AND invite IS NULL').bind(code, p.id).run();
      return r.meta.changes === 1 ? code : (await db.prepare('SELECT invite FROM players WHERE id = ?').bind(p.id).first()).invite;
    } catch (e) {
      if (!/UNIQUE/.test(e.message)) throw e;
    }
  }
}

const minor = async (db, p) => !adultOf(p, await agesOf(db)) || p.signal === 'minor';

async function invite(env, p, request) {
  const db = env.DB;
  if (!signedIn(p)) return fail('guest', 403);
  if (await minor(db, p)) return fail('minor', 403);
  await touch(env, request, p.id);
  const code = await codeOf(db, p);
  const open = await db.prepare("SELECT count(*) AS n FROM referral WHERE inviter = ? AND (state = 'open' OR out_paid = 0 AND state = 'paid')").bind(p.id).first();
  return json({ code: code, link: LINK + code, paid: p.ref_paid, open: open.n, cap: CAP, frame: FRAME });
}

// the address a sign-in came from, cut to its first 24 bits (IPv4) or 48 (IPv6) and keyed, so the stored value cannot be looked up from an address
async function netOf(env, request) {
  const ip = peer(request, env);
  if (!ip || !env.ADMIN_KEY) return null;
  const cut = ip.includes(':') ? ip.split(':').slice(0, 3).join(':') : ip.split('.').slice(0, 3).join('.');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.ADMIN_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return Array.from(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode('net:' + cut))).subarray(0, 16), b => b.toString(16).padStart(2, '0')).join('');
}

// what one sign-in leaves for the same-device and same-network rule; kept 30 days
export async function trace(env, request, id, inst) {
  const i = typeof inst === 'string' && INST.test(inst) ? inst : null;
  const net = await netOf(env, request);
  if (i || net) await env.DB.prepare('INSERT INTO sign_trace (player, inst, net, at) VALUES (?, ?, ?, ?)').bind(id, i, net, Date.now()).run();
}

// An account that stays signed in is traced again once a day for each device and network it uses, from the install id header, so the 30 days
// always reach back from its last use
export async function touch(env, request, id) {
  const inst = request.headers.get('X-Inst');
  const i = typeof inst === 'string' && INST.test(inst) ? inst : null;
  const net = await netOf(env, request);
  if (!i && !net) return;
  if (await env.DB.prepare('SELECT 1 FROM sign_trace WHERE player = ? AND at > ? AND inst IS ? AND net IS ?').bind(id, Date.now() - DAY, i, net).first()) return;
  await env.DB.prepare('INSERT INTO sign_trace (player, inst, net, at) VALUES (?, ?, ?, ?)').bind(id, i, net, Date.now()).run();
}

// An invite code carried by the first sign-in that brings an identity nobody has used before. The pair is recorded once; a code that cannot
// count (unknown, one's own, a banned or minor inviter) records nothing. Sharing a device or a network with the inviter records it as 'same',
// which is never paid. The two become friends at once.
async function claim(env, id, code) {
  const db = env.DB;
  if (typeof code !== 'string' || !CODE.test(code)) return;
  const inv = await db.prepare('SELECT * FROM players WHERE invite = ?').bind(code).first();
  if (!inv || inv.id === id || inv.banned || await minor(db, inv)) return;
  const since = Date.now() - TRACE;
  const same = await db.prepare('SELECT 1 FROM sign_trace a JOIN sign_trace b ON (a.inst = b.inst OR a.net = b.net) WHERE a.player = ?1 AND b.player = ?2 AND a.at > ?3 AND b.at > ?3 LIMIT 1').bind(inv.id, id, since).first();
  // matches and days of play from before the claim do not count
  const r = await db.prepare('INSERT OR IGNORE INTO referral (invitee, inviter, at, state, base_m, base_d) SELECT ?1, ?2, ?3, ?4, pub_matches, play_days FROM players WHERE id = ?1').bind(id, inv.id, Date.now(), same ? 'same' : 'open').run();
  if (r.meta.changes !== 1) return;
  await db.prepare("INSERT INTO friends (a, b, state) SELECT ?1, ?2, 'friend' WHERE NOT EXISTS (SELECT 1 FROM friends WHERE (a = ?1 AND b = ?2) OR (a = ?2 AND b = ?1))").bind(inv.id, id).run();
  await Promise.all([achCheck(db, inv.id, ['friends']), achCheck(db, id, ['friends'])]).catch(() => {});
}

// every sign-in leaves its trace; a first one with an identity that is new also claims the invite code in the body
export async function arrive(env, request, id, b, fresh) {
  await trace(env, request, id, b.inst);
  if (fresh) await claim(env, id, b.ref);
}

// The hourly run: an invited account that has finished MATCHES public or tournament matches on DAYS different days gets its chips, and the
// inviter's share follows while the inviter is under CAP paid invites and past its own wait. Every payment is one credit with its own ref.
export async function referrals(env, now) {
  const db = env.DB;
  const due = await db.prepare("SELECT r.invitee FROM referral r JOIN players i ON i.id = r.invitee WHERE r.state = 'open' AND i.banned = 0 AND i.locked IS NULL AND i.pub_matches - r.base_m >= ?1 AND i.play_days - r.base_d >= ?2 LIMIT 100").bind(MATCHES, DAYS).all();
  for (const r of due.results) {
    const mark = db.prepare("UPDATE referral SET state = 'paid', paid_at = ?1 WHERE invitee = ?2 AND state = 'open'").bind(now, r.invitee);
    await credit(db, r.invitee, PAY, 'referral', 'ref:' + r.invitee + ':in', { set: {}, where: 'changes() > 0', args: [], pre: [mark] });
  }
  const owed = await db.prepare("SELECT r.invitee, r.inviter, q.born, q.country, q.signal FROM referral r JOIN players q ON q.id = r.inviter WHERE r.state = 'paid' AND r.out_paid = 0 AND q.banned = 0 AND q.locked IS NULL AND q.signal IS NOT 'minor' AND q.ref_paid < ?2 AND NOT EXISTS (SELECT 1 FROM referral own WHERE own.invitee = r.inviter AND own.at > ?1) ORDER BY r.paid_at LIMIT 100").bind(now - WAIT, CAP).all();
  for (const r of owed.results) {
    if (await minor(db, r)) continue;
    const mark = db.prepare('UPDATE referral SET out_paid = 1 WHERE invitee = ?1 AND out_paid = 0 AND (SELECT ref_paid FROM players WHERE id = ?2) < ?3').bind(r.invitee, r.inviter, CAP);
    const count = db.prepare('UPDATE players SET ref_paid = ref_paid + 1 WHERE id = ?1 AND changes() > 0').bind(r.inviter);
    await credit(db, r.inviter, PAY, 'referral', 'ref:' + r.invitee + ':out', { set: {}, where: 'changes() > 0', args: [], pre: [mark], also: [count] });
  }
  // a share past the cap can never be paid, so it leaves the queue
  await db.prepare("UPDATE referral SET out_paid = 2 WHERE state = 'paid' AND out_paid = 0 AND inviter IN (SELECT id FROM players WHERE ref_paid >= ?1)").bind(CAP).run();
  await db.prepare("INSERT OR IGNORE INTO owned (player, item, at) SELECT id, 'frame-ref', ?1 FROM players WHERE ref_paid >= ?2 AND banned = 0").bind(now, FRAME).run();
}

export async function ref(request, env) {
  const p = await verify(env.DB, (request.headers.get('Authorization') || '').replace(/^Bearer /, ''));
  if (!p) return denied(env.DB, request);
  return request.method === 'GET' ? invite(env, p, request) : fail('nope', 404);
}
