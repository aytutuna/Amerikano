import { setting } from './admin.js';
import { verify, denied, signedIn, fail, json, credit, player } from './account.js';
import { clock } from './rewards.js';
import { agesOf, adultOf } from './age.js';

const KEYS = 'https://www.gstatic.com/admob/reward/verifier-keys.json';
const DAY = 86400000;
// a nonce is handed out for 30 minutes and still pays a callback that comes up to a day after it was made
const LIFE = 30 * 60000;
const LATE = DAY;
// an id that is not in the list fetches it again, at most this often
const GAP = 60000;
export const PAY = 100;
// ads a day, by what they pay: chips, or the wheel's extra spin
export const CAP = { chips: 5, spin: 1 };
const NONCE = /^[0-9a-f]{32}$/;

// Google's verifier keys by key id, kept a day
let keys = { at: 0, list: {} };
let missed = 0;

const bytes = (s, std) => Uint8Array.from(atob(std ? s : s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));

async function load(env) {
  const r = await fetch(env.ADMOB_KEYS || KEYS);
  if (!r.ok) throw new Error('admob keys ' + r.status);
  keys = { at: Date.now(), list: Object.fromEntries((await r.json()).keys.map(k => [String(k.keyId), k.base64])) };
}

// a fetch that fails leaves the old list in place
async function keyOf(env, id) {
  if (Date.now() - keys.at > DAY) await load(env).catch(() => {});
  // an id nobody has seen may be a newer key
  if (!keys.list[id] && Date.now() - missed > GAP) {
    missed = Date.now();
    await load(env).catch(() => {});
  }
  return keys.list[id];
}

// the signature is DER, WebCrypto wants the two 32-byte numbers side by side
function raw(der) {
  const out = new Uint8Array(64);
  let i = 2 + (der[1] & 0x80 ? der[1] & 0x7f : 0);
  for (const at of [0, 32]) {
    const n = der[i + 1];
    const part = der.subarray(i + 2, i + 2 + n);
    i += 2 + n;
    const tail = part.subarray(Math.max(0, part.length - 32));
    out.set(tail, at + 32 - tail.length);
  }
  return out;
}

async function signed(env, text, sig, id) {
  const pub = await keyOf(env, id);
  if (!pub) return false;
  try {
    const key = await crypto.subtle.importKey('spki', bytes(pub, true), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, raw(bytes(sig)), new TextEncoder().encode(text));
  } catch (e) {
    return false;
  }
}

const seen = (db, id, kind, day) => db.prepare('SELECT count(*) AS n FROM ad_nonce WHERE player = ? AND kind = ? AND day = ? AND used = 1').bind(id, kind, day).first().then(r => r.n);

// AdMob's callback after a watched ad. Everything but a bad signature is answered 200, so AdMob stops retrying; a signed callback whose
// nonce is not ours pays nothing, which is also what AdMob's Verify button sends.
async function ssv(env, request) {
  const db = env.DB;
  const query = new URL(request.url).search.slice(1);
  const cut = query.indexOf('&signature=');
  const a = new URLSearchParams(query);
  if (cut < 0 || !a.get('signature') || !a.get('key_id') || !await signed(env, query.slice(0, cut), a.get('signature'), a.get('key_id'))) return fail('sig', 403);
  const nonce = a.get('custom_data') || '';
  const tx = a.get('transaction_id');
  const row = NONCE.test(nonce) && tx ? await db.prepare('SELECT * FROM ad_nonce WHERE nonce = ?').bind(nonce).first() : null;
  if (!row || row.player !== a.get('user_id')) return json({ ok: true });
  if (row.used || Date.now() - row.at > LATE) return json({ ok: true });
  // The reward belongs to the day the callback arrives, on the player's own clock. The nonce is taken only while that day's count is
  // under the cap, in the same batch as the reward.
  const day = (await clock(db, await player(db, row.player))).day;
  const take = db.prepare('UPDATE ad_nonce SET used = 1, tx = ?1, at = ?2, day = ?6 WHERE nonce = ?3 AND used = 0 AND (SELECT count(*) FROM ad_nonce WHERE player = ?4 AND kind = ?5 AND day = ?6 AND used = 1) < ?7')
    .bind(tx, Date.now(), nonce, row.player, row.kind, day, CAP[row.kind]);
  if (row.kind === 'chips') await credit(db, row.player, PAY, 'ad', 'ad:' + tx, { set: {}, where: 'changes() > 0', args: [], pre: [take] });
  else {
    await db.batch([take, db.prepare('INSERT INTO wheel_ad (player, day, at) SELECT ?, ?, ? WHERE changes() > 0 ON CONFLICT DO NOTHING').bind(row.player, day, Date.now())])
      .catch(e => { if (!/UNIQUE/.test(e.message)) throw e; });
  }
  return json({ ok: true });
}

async function nonce(env, p, request) {
  const db = env.DB;
  if ((await setting(db, 'ads')) !== '1') return fail('off', 503);
  if (!signedIn(p)) return fail('guest', 403);
  const kind = (await request.json().catch(() => ({}))).kind;
  if (kind !== 'chips' && kind !== 'spin') return fail('kind');
  const c = await clock(db, p);
  const n = await seen(db, p.id, kind, c.day);
  if (n >= CAP[kind]) return fail('cap', 409);
  const made = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
  const now = Date.now();
  await db.batch([
    db.prepare('DELETE FROM ad_nonce WHERE player = ? AND used = 0 AND at < ?').bind(p.id, now - LATE),
    db.prepare('INSERT INTO ad_nonce (nonce, player, kind, day, exp, at) VALUES (?, ?, ?, ?, ?, ?)').bind(made, p.id, kind, c.day, now + LIFE, now)
  ]);
  // the store's answer can only make an account a minor, as for the chip packs
  const minor = !adultOf(p, await agesOf(db)) || p.signal === 'minor';
  return json({ nonce: made, exp: now + LIFE, npa: minor, left: CAP[kind] - n - 1 });
}

// today's counts, and whether the reward of one nonce (the latest when none is named) has arrived
async function view(env, p, url) {
  const db = env.DB;
  const c = await clock(db, p);
  const named = url.searchParams.get('nonce');
  const [chips, spin, last] = await Promise.all([seen(db, p.id, 'chips', c.day), seen(db, p.id, 'spin', c.day),
    named ? db.prepare('SELECT used FROM ad_nonce WHERE nonce = ? AND player = ?').bind(named, p.id).first() : db.prepare('SELECT used FROM ad_nonce WHERE player = ? ORDER BY rowid DESC LIMIT 1').bind(p.id).first()]);
  return json({ on: (await setting(db, 'ads')) === '1', pay: PAY, chips: { n: chips, cap: CAP.chips }, spin: { n: spin, cap: CAP.spin }, got: !!last && !!last.used });
}

export async function ads(request, env) {
  const url = new URL(request.url);
  if (url.pathname === '/api/ad/ssv' && request.method === 'GET') return ssv(env, request);
  const p = await verify(env.DB, (request.headers.get('Authorization') || '').replace(/^Bearer /, ''));
  if (!p) return denied(env.DB, request);
  if (url.pathname === '/api/ad' && request.method === 'GET') return view(env, p, url);
  if (url.pathname === '/api/ad/nonce' && request.method === 'POST') return nonce(env, p, request);
  return fail('nope', 404);
}
