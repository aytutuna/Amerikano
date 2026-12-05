// Run it with `npm test` (test/run.js): free ports, throwaway keys, a fresh database and the dev server, all stopped after.
// By hand, start `wrangler dev --env-file <file> --test-scheduled` with the variables devVars() in run.js writes, and set URL, PERSIST and PORT_<name> to match.
// Plays whole matches through the socket API; the fakes of Apple, APNs, FCM, Google, RevenueCat and the Realtime SFU listen on the ports given.
const assert = require('assert');
const WebSocket = require('ws');
const Game = require('../../www/js/game.js');
const Chat = require('../../www/js/chat.js');

const { execFileSync } = require('child_process');
const fs = require('fs');
const Names = require('../../www/js/names.js');
const crypto = require('crypto');
const Catalog = require('../../www/js/catalog.js');
const httpServer = require('http');
let payout, gainOf, hold, feeFor, maxLoss, barred, cupBarred, strongFor, canStake;
// what a seat's chips change by over a whole match: the payout less what was held and the fee
const change = (stake, games, chips) => payout(stake, games, chips) - hold(stake, games) - feeFor(stake);

// A fake of someone else's server: whatever a handler throws becomes a 500, and a port that is taken stops the run with its name.
function fake(name, port, fn) {
  const s = httpServer.createServer(async (q, r) => {
    try {
      await fn(q, r);
    } catch (e) {
      console.error(name + ' fake: ' + q.method + ' ' + q.url + ': ' + e.message);
      if (!r.headersSent) r.writeHead(500, { 'content-type': 'application/json' });
      r.end('{}');
    }
  });
  s.on('error', e => {
    console.error(name + ' fake cannot listen on ' + port + ': ' + e.message);
    process.exit(1);
  });
  s.listening$ = new Promise(res => s.listen(port, res));
  return s;
}

// a run that stops without reaching the end must not look like a pass
let reached = false;
process.on('exit', code => {
  if (code === 0 && !reached) {
    console.error('the run stopped before the end');
    process.exitCode = 1;
  }
});

// run.js hands over its free ports and database; by hand the old fixed ones apply
const port = (k, d) => +process.env['PORT_' + k] || d;
const PERSIST = process.env.PERSIST;
const WATCHDOG = (+process.env.WATCHDOG_MIN || 75) * 60000;
const base = process.env.URL || 'ws://localhost:' + port('WORKER', 8787);
const http = base.replace(/^ws/, 'http');
const TOP = new Set(['t', 'lb', 'n', 'auto', 'stake', 'pub', 'fee', 'hold', 'res', 'games', 'gameNo', 'pot', 'phase', 'task', 'tasksLeft', 'turn', 'cutter',
  'chooser', 'clock', 'rm', 'cup', 'turns', 'justOpened', 'stock', 'discard', 'melds', 'claim', 'players', 'result', 'stats', 'lastFin', 'final', 'log']);
const RM = new Set(['left', 'want', 'mine']);
const CUP = new Set(['round', 'buy', 'prizes', 'place', 'through']);
const SEAT = new Set(['name', 'pid', 'seed', 'av', 'level', 'bank', 'away', 'n', 'opened', 'claims', 'chips', 'score', 'hand', 'wear', 'vip']);

let ips = 0;
// a date of birth that is old enough everywhere
const BORN = '1990-01-01';

async function call(method, path, acc, body, origin, extra) {
  // an account link() made has no Apple token to answer with, so it goes back to a guest before it is deleted
  if (method === 'DELETE' && path === '/api/me' && acc) sql("UPDATE players SET apple = NULL WHERE id = '" + acc.id + "' AND apple LIKE 'test-%'");
  // a call is made from Canada unless it says otherwise; an empty object says it comes from nowhere known
  const here = extra && Object.keys(extra).length === 0 || extra && 'X-Country' in extra ? {} : { 'X-Country': 'CA' };
  const headers = Object.assign({ 'Content-Type': 'application/json' }, here, extra);
  if (acc) headers.Authorization = 'Bearer ' + acc.id + '.' + acc.secret;
  if (origin) headers.Origin = origin;
  // guests are rate limited per address
  if (path === '/api/guest' || path === '/api/apple' || path === '/api/google') headers['CF-Connecting-IP'] = '10.0.0.' + (++ips % 250);
  const go = () => fetch(http + path, { method: method, headers: headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30000) });
  // the dev server drops idle connections while sql() runs
  const r = await go().catch(go).catch(e => { throw new Error(method + ' ' + path + ': ' + e.message); });
  return { status: r.status, body: await r.json().catch(() => null), headers: r.headers };
}

// a guest: no Apple or Google identity behind the key
async function guest() {
  const r = await call('POST', '/api/guest', null, { born: BORN });
  assert.strictEqual(r.status, 200, 'guest ' + r.status);
  return Object.assign(r.body, { auth: r.body.id + '.' + r.body.secret });
}

// an account with an Apple identity, which is what friends, messages and invites need; no bonus is paid, as when the test makes it by hand
async function member() {
  const r = await call('POST', '/api/guest', null, { born: BORN }, undefined, { 'X-Test-Signed': '1' });
  assert.strictEqual(r.status, 200, 'member ' + r.status);
  return Object.assign(r.body, { auth: r.body.id + '.' + r.body.secret });
}

// friend tables with a stake are for accounts with an Apple identity and 10 public matches; this gives each of these both
function link(...accs) {
  sql("UPDATE players SET apple = coalesce(apple, 'test-' || id), pub_games = 10 WHERE id IN (" + accs.map(a => "'" + a.id + "'").join(', ') + ')');
  return accs[0];
}

// the tables from 500 up need a level; this gives these accounts one
function level(n, ...accs) {
  sql('UPDATE players SET level = ' + n + " WHERE id IN (" + accs.map(a => "'" + a.id + "'").join(', ') + ')');
  return accs[0];
}

// the dev server and this script share the local database
// accounts whose balance a test set by hand, which the run-wide ledger check leaves out
const raw = new Set();
function sql(q) {
  if (/\b(UPDATE|INSERT|REPLACE)\b[^;]*\bplayers\b/i.test(q) && /\b(chips|debt)\b/i.test(q)) (q.match(/[0-9a-f]{32}/g) || ['*']).forEach(id => raw.add(id));
  const args = [__dirname + '/../node_modules/wrangler/bin/wrangler.js', 'd1', 'execute', 'amerikano', '--local', '--json'].concat(PERSIST ? ['--persist-to', PERSIST] : [], ['--command', q]);
  const run = () => execFileSync(process.execPath, args, { cwd: __dirname + '/..', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000, killSignal: 'SIGKILL' });
  // wrangler occasionally dies on a busy machine; a real sql error fails the same way each time
  let out;
  for (let i = 0; ; i++) {
    try { out = run(); break; } catch (e) {
      if (i === 2) throw new Error('sql failed: ' + q.slice(0, 100) + '\n' + (e.stderr || e.stdout || e.message).toString().slice(-1500));
    }
  }
  return JSON.parse(out)[0].results;
}

// extra is for headers only the dev server honours: X-Addr is the address a limit counts, X-Hello how long a silent socket may stay
function client(path, origin, extra) {
  const c = { handlers: [], log: [], errors: [], seen: 0, recent: [] };
  // a table socket gets a long hello window: the test pace gives it under a second, which a run blocked in sql() misses
  const hello = path === '/ws/hub' ? {} : { 'X-Hello': '15000' };
  c.ws = new WebSocket(base + path, { headers: Object.assign(hello, origin ? { Origin: origin } : {}, extra) });
  c.ready = new Promise((res, rej) => {
    c.ws.on('open', res);
    c.ws.on('unexpected-response', (q, r) => rej(new Error('http ' + r.statusCode)));
    c.ws.on('error', rej);
    c.ws.on('close', () => rej(new Error(path + ': closed before it opened')));
  });
  c.ready.catch(() => {});
  // a closed socket fails every wait at once
  c.down = null;
  const fail = why => {
    if (c.down) return;
    c.down = new Error(path + ': ' + why);
    for (const h of c.handlers.slice()) if (h.fail) h.fail(c.down);
  };
  c.ws.on('close', (code, reason) => fail('closed (' + code + (reason && reason.length ? ' ' + reason : '') + ')'));
  c.ws.on('error', e => fail('error ' + e.message));
  c.ws.on('message', d => {
    const m = JSON.parse(d);
    c.seen++;
    c.recent = c.recent.concat(d.toString().slice(0, 120)).slice(-12);
    for (const h of c.handlers.slice()) h(m);
  });
  // a join for a seat nobody invited the account to is let in by the dev server when the test says so; a test of the invite rule sends pass: false
  c.send = o => c.ws.send(JSON.stringify(o.t === 'join' && o.pass === undefined ? Object.assign({ pass: true }, o) : o));
  c.next = (pred, ms) => {
    const what = String(pred).replace(/\s+/g, ' ').slice(0, 90);
    const p = new Promise((res, rej) => {
      if (c.down) return rej(new Error('waiting for ' + what + ' on ' + c.down.message));
      const done = () => {
        clearTimeout(timer);
        const i = c.handlers.indexOf(h);
        if (i >= 0) c.handlers.splice(i, 1);
      };
      const timer = setTimeout(() => { done(); rej(new Error(path + ': no message for ' + what + ' within ' + (ms || 90000) / 1000 + ' s, last seen ' + c.recent.join(' | '))); }, ms || 90000);
      const h = m => {
        if (!pred(m)) return;
        done();
        res(m);
      };
      h.fail = e => { done(); rej(new Error('waiting for ' + what + ' on ' + e.message)); };
      c.handlers.push(h);
    });
    // a wait nobody reaches must not crash the run when it fails
    p.catch(() => {});
    return p;
  };
  return c;
}

function leakCheck(m) {
  for (const k of Object.keys(m)) assert(TOP.has(k), 'unexpected key ' + k);
  assert.strictEqual(typeof m.stock, 'number');
  if (m.rm) for (const k of Object.keys(m.rm)) assert(RM.has(k), 'unexpected rematch key ' + k);
  if (m.cup) for (const k of Object.keys(m.cup)) assert(CUP.has(k), 'unexpected tournament key ' + k);
  if (m.clock) assert(m.clock.p >= 0 && m.clock.p < m.n && m.clock.left >= 0 && m.clock.left <= m.clock.span, 'bad clock');
  m.players.forEach((p, k) => {
    for (const x of Object.keys(p)) assert(SEAT.has(x), 'unexpected player key ' + x);
    assert.strictEqual('hand' in p, k === 0, 'hand on seat ' + k);
    assert.strictEqual(typeof p.wear, 'object', 'every seat carries wear, bots too');
    assert.strictEqual(typeof p.vip, 'boolean', 'and a vip flag, bots too');
  });
}

function mine(m) {
  return m.phase === 'claim' ? m.claim.queue[m.claim.i] === 0 : m.phase !== 'gameend' && m.turn === 0;
}

function choose(m, pick) {
  const hand = m.players[0].hand.map(i => Game.CARDS[i]);
  if (m.phase === 'choose') return { a: 'choose', id: m.tasksLeft[0] };
  if (m.phase === 'draw') return m.discard.length && (pick || Math.random() < 0.3) ? { a: 'take' } : { a: 'draw' };
  if (m.phase === 'claim') return Math.random() < 0.3 ? { a: 'claim' } : { a: 'pass' };
  const p = m.players[0];
  const fake = { phase: 'play', turn: 0, task: Game.TASKS.find(t => t.id === m.task), players: [{ hand: hand, opened: p.opened }] };
  if (!p.opened) {
    const ms = Game.openPlan(fake);
    if (ms) return { a: m.task === 'ara' ? 'finish' : 'open', melds: ms.map(x => ({ t: x.t, ids: x.cards.map(c => c.id) })) };
  } else if (!m.justOpened) {
    const ms = Game.partition(hand).melds;
    if (ms.length) return { a: 'lay', ids: ms[0].cards.map(c => c.id) };
  }
  return { a: 'discard', id: hand[0].id };
}

function play(c, o) {
  let last = '';
  let hold = false;
  const h = m => {
    if (m.t === 'joined') Object.assign(c, { seat: m.seat, token: m.token, code: m.code });
    if (m.t === 'error') {
      c.errors.push(m.k);
      if (c.st && c.st.phase === 'play' && m.k !== 'turn') c.send({ t: 'act', a: 'discard', id: c.st.players[0].hand[0] });
    }
    if (m.t !== 'state') return;
    leakCheck(m);
    if (m.lb === 0) c.log = [];
    assert.strictEqual(m.lb, c.log.length, 'log gap');
    c.log = c.log.concat(m.log);
    c.st = m;
    if (m.phase === 'matchend') return o.finish(c);
    if (hold) return;
    react(m);
  };
  // a socket that closes before the match ends fails the finish promise instead of leaving it open
  h.fail = e => { if (o.abort) o.abort(e); };
  c.handlers.push(h);

  function react(m) {
    const key = [m.gameNo, m.phase, m.turn, c.log.length, m.claim && m.claim.i, m.players[0].hand.length].join();
    if (key === last) return;
    if (m.phase === 'gameend') {
      last = key;
      return c.send({ t: 'act', a: 'next' });
    }
    if (!mine(m)) return;
    if (o.stall && m.gameNo === 2 && m.phase === 'draw') {
      o.stall = false;
      hold = true;
      const from = c.log.length;
      setTimeout(() => {
        hold = false;
        const gone = c.log.slice(from).filter(e => e.p === 0 && (e.k === 'draw' || e.k === 'take'));
        assert(gone.length, 'idle player was not covered');
        console.log('idle: bot drew for the stalled player while connected');
        react(c.st);
      }, 1500);
      return;
    }
    if (o.drop && m.gameNo === 1 && m.phase === 'draw') {
      o.drop = false;
      last = key;
      return o.dropped(c);
    }
    last = key;
    c.send(Object.assign({ t: 'act' }, choose(m, o.pick)));
  }
  return c;
}

async function friends() {
  const done = {};
  const finished = new Promise(res => { done.res = res; });
  const fin = [];
  const o = { finish: c => { if (!fin.includes(c)) fin.push(c); if (fin.length === 2) done.res(); } };

  const accA = await member();
  const accB = await member();
  link(accA, accB);
  sql("UPDATE players SET xp = 95 WHERE id = '" + accA.id + "'");
  const a = client('/ws/new', 'https://amerikano.pages.dev');
  await a.ready;
  a.send({ t: 'create', auth: accA.auth, players: 5, games: 5, stake: 100 });
  const ja = await a.next(m => m.t === 'joined');
  const code = ja.code;
  assert(/^[A-HJKMNP-Z]{4}$/.test(code), 'code ' + code);
  const room = await a.next(m => m.t === 'room');
  const me = (await call('GET', '/api/me', accA)).body;
  assert.strictEqual(room.seats[0].seed, me.seed);
  assert.deepStrictEqual(room.seats[0].av, me.avatar);
  console.log('room', code, 'host seat:', JSON.stringify(room.seats[0]));

  const b = client('/ws/' + code, 'capacitor://localhost');
  await b.ready;
  b.send({ t: 'join', auth: accB.auth });
  Object.assign(b, await b.next(m => m.t === 'joined'));
  b.send({ t: 'start' });
  assert.strictEqual((await b.next(m => m.t === 'error')).k, 'host');
  a.send({ t: 'act', a: 'draw' });
  assert.strictEqual((await a.next(m => m.t === 'error')).k, 'phase');

  const bad = client('/ws/' + code, 'https://evil.example');
  await bad.ready.then(() => assert.fail('bad origin accepted'), e => assert.strictEqual(e.message, 'http 403'));
  console.log('foreign origin refused');
  const nope = client('/ws/ZZZZ');
  await nope.ready;
  nope.send({ t: 'join', auth: accA.auth });
  assert.strictEqual((await nope.next(m => m.t === 'error')).k, 'nocode');
  const anon = client('/ws/' + code);
  await anon.ready;
  anon.send({ t: 'join', name: 'Typed' });
  assert.strictEqual((await anon.next(m => m.t === 'error')).k, 'auth');
  const forged = client('/ws/' + code);
  await forged.ready;
  forged.send({ t: 'join', auth: accA.id + '.' + '0'.repeat(64) });
  assert.strictEqual((await forged.next(m => m.t === 'error')).k, 'auth');
  console.log('join without a valid account refused');

  Object.assign(a, { seat: ja.seat, token: ja.token });
  play(a, Object.assign({ stall: true }, o));
  let b2 = null;
  play(b, Object.assign({
    drop: true,
    dropped: async c => {
      const dropLen = c.log.length;
      const { token } = c;
      c.ws.terminate();
      await new Promise(r => setTimeout(r, 700));
      b2 = client('/ws/' + code);
      await b2.ready;
      b2.send({ t: 'join', token: token });
      play(b2, o);
      const first = await b2.next(m => m.t === 'state');
      assert.strictEqual(first.lb, 0);
      assert.strictEqual(b2.seat === undefined, false);
      const covered = b2.log.slice(dropLen).filter(e => e.p === 0 && (e.k === 'draw' || e.k === 'take'));
      assert(covered.length, 'bot did not move for the dropped player');
      console.log('reconnect: same seat, own hand back (' + first.players[0].hand.length + ' cards), bot covered', covered.length, 'draw while away');
    }
  }, o));

  a.send({ t: 'start' });
  await Promise.race([finished, new Promise((r, j) => setTimeout(() => j(new Error('timeout')), 120000))]);
  console.log('match over for both. games:', a.st.gameNo, 'of', a.st.games, 'log entries', a.log.length, (b2 || b).log.length);
  assert.strictEqual(a.log.length, (b2 || b).log.length);
  assert.deepStrictEqual(a.st.players.map(p => p.name).sort(), (b2 || b).st.players.map(p => p.name).sort());
  const names = a.st.players.map(p => p.name);
  const bs = b2 || b;
  const meB = (await call('GET', '/api/me', accB)).body;
  assert.strictEqual(a.st.players[(bs.seat - a.seat + 5) % 5].seed, meB.seed);
  assert.strictEqual(bs.st.players[0].seed, meB.seed);
  assert.strictEqual(bs.st.players[0].level, 1);
  await new Promise(r => setTimeout(r, 500));
  for (const [acc, who] of [[accA, 'host'], [accB, 'guest']]) {
    const p = (await call('GET', '/api/me', acc)).body;
    assert.strictEqual(p.games, 1, who + ' games');
    const rounds = a.st.gameNo;
    assert(p.xp >= 10 * rounds, who + ' xp ' + p.xp);
    assert.strictEqual((p.xp - 10 * rounds - p.wins * 30) % 5, 0, who + ' xp parts');
    const view = (acc === accA ? a : bs).st;
    const net = change(100, 5, view.players[0].chips);
    const bonus = acc === accA ? 400 : 0;
    assert.strictEqual(p.chips, 5000 + net + bonus, who + ' chips after escrow, fee and payout');
    assert.strictEqual(view.res.net, net, who + ' result in the view');
    assert.deepStrictEqual([p.tokens, view.res.tok], [0, undefined], who + ' earned no tokens at a friend table');
    if (acc === accA) {
      assert.strictEqual(p.level, 2, 'level up');
      assert.strictEqual(sql("SELECT count(*) AS n FROM chip_log WHERE reason = 'level' AND player = '" + acc.id + "'")[0].n, 1);
    }
    console.log(who, 'after the match: games', p.games, 'wins', p.wins, 'xp', p.xp, 'level', p.level, 'chips', p.chips);
  }
  console.log('players seen by host (rotated, seat 0 = host):', names.join(', '));
  console.log('final pay for host view:', JSON.stringify(a.st.final.pay), 'low:', a.st.final.low);
  console.log('errors seen: host', a.errors.join() || '-', 'guest', bs.errors.join() || '-');
  a.ws.close();
  bs.ws.close();
}

async function math() {
  ({ payout, gainOf, hold, feeFor, maxLoss, barred, cupBarred, strongFor, canStake } = await import('../src/account.js'));
  // what is held is the stake plus a tenth of it for each chip the match can cost: 10 + 4 per game
  assert.strictEqual(maxLoss(4), 26);
  assert.strictEqual(maxLoss(15), 70);
  assert.strictEqual(hold(100, 4), 260);
  assert.strictEqual(hold(500, 3), 1100);
  assert.strictEqual(hold(0, 4), 0);
  assert.strictEqual(payout(100, 4, 0), 260);
  assert.strictEqual(payout(100, 4, 25), 510);
  assert.strictEqual(payout(500, 4, -10), 800);
  assert.strictEqual(payout(500, 4, -26), 0, 'the worst match pays nothing back');
  assert.strictEqual(payout(2500, 4, 40), 16500);
  assert.strictEqual(payout(50000, 5, -30), 0);
  // chips lost by a seat nobody paid for are not paid out to the winners
  assert.strictEqual(gainOf(6, [6, -6], 0, 100), 60, 'no ghost keeps the gain');
  // the seats of a real match sum to zero, the seat that could not be charged included (the ghost is minus its chips)
  assert.deepStrictEqual([6, -2].map(c => gainOf(c, [6, -2], 4, 100)), [20, -20], 'a ghost loss comes off the gains');
  assert.deepStrictEqual([6, 2].map(c => gainOf(c, [6, 2], 8, 100)), [0, 0], 'a ghost that lost what the others won pays nothing');
  assert.deepStrictEqual([6, -4].map(c => gainOf(c, [6, -4], 2, 100)), [40, -40], 'a loss is never cut');
  assert.deepStrictEqual([5, 3, -4].map(c => gainOf(c, [5, 3, -4], 4, 100)), [25, 15, -40], 'the winners share the cut');
  assert.strictEqual([5, 3, -4].reduce((n, c) => n + gainOf(c, [5, 3, -4], 4, 100), 0), 0, 'and the charged seats together are paid no more than they lost');
  assert.deepStrictEqual([100, 500, 2500, 10000, 50000, 3000, 70, 20, 0].map(feeFor), [5, 25, 125, 700, 4000, 125, 3, 1, 0], 'the fee of the highest public stake at or below, 5 % under 100');
  // whole matches between computer players: nobody ends below what is held, and the chips only move around
  let least = 0;
  for (let k = 0; k < 120; k++) {
    const n = 3 + k % 3;
    const opts = [];
    for (let g = n; g <= 16; g += n) opts.push(g);
    const games = opts[k % opts.length];
    const st = Game.newMatch({ players: n, games: games, level: k % 2 ? 'sharp' : 'relaxed', allBots: true });
    for (let guard = 0; st.phase !== 'matchend'; guard++) {
      assert(guard < 200000, 'a match that does not end');
      if (st.phase === 'gameend') Game.nextGame(st);
      else assert(Game.botStep(st), 'stuck in ' + st.phase);
    }
    assert.strictEqual(st.players.reduce((x, p) => x + p.chips, 0), 0, 'the match chips only change hands');
    for (const p of st.players) least = Math.min(least, p.chips + maxLoss(games));
  }
  assert.strictEqual(least, 0, 'a seat never loses more than maxLoss(games)');
  // a seat's own level beats the match's: only a relaxed seat ever slips, and the level survives dump and load
  const slips = relaxed => {
    let st = Game.newMatch({ players: 4, games: 4, level: 'sharp', allBots: true });
    if (relaxed) st.players[2].level = 'relaxed';
    st = Game.load(Game.dump(st));
    assert.strictEqual(st.players[2].level, relaxed ? 'relaxed' : undefined);
    let draws = 0;
    st.rnd = () => { draws++; return 0.5; };
    for (let guard = 0; st.phase !== 'matchend'; guard++) {
      assert(guard < 200000, 'a match that does not end');
      if (st.phase === 'gameend') {
        const was = draws;
        Game.nextGame(st);
        draws = was;
      } else assert(Game.botStep(st), 'stuck in ' + st.phase);
    }
    return draws;
  };
  assert.strictEqual(slips(false), 0, 'a sharp table never slips');
  assert(slips(true) > 0, 'one relaxed seat does');
  const p = (level, apple) => ({ level: level, apple: apple ? 'x' : null });
  assert.deepStrictEqual(barred(p(1, false), 0, false), { k: 'guest' }, 'a guest never sits at a friend table, with or without a stake');
  assert.strictEqual(barred(p(1, true), 0, false), null, 'a table for nothing is open to a signed-in account of any level');
  assert.strictEqual(barred(Object.assign(p(1, false), { google: 'x', apple: null }), 0, false), null, 'a Google account counts as signed in');
  assert.deepStrictEqual(barred(p(1, true), 500, true), { k: 'level', need: 4 });
  assert.strictEqual(barred(p(4, true), 500, true), null);
  assert.deepStrictEqual(barred(p(30, false), 100, false), { k: 'guest' }, 'a guest never plays a friend table with a stake');
  assert.deepStrictEqual(barred(p(30, false), 2500, true), { k: 'guest' });
  assert.strictEqual(barred(p(30, false), 500, true), null);
  assert.deepStrictEqual(barred(p(9, true), 3000, false), { k: 'level', need: 10 }, 'a friend table takes the gate below its stake');
  assert.strictEqual(barred(p(1, true), 90, false), null, 'and none under the lowest table');
  const cool = Object.assign(p(30, true), { cool_until: Date.now() + 60000, cool_stake: 500 });
  assert.strictEqual(barred(cool, 500, true).k, 'cool');
  assert.strictEqual(barred(cool, 2500, true).k, 'cool', 'and every larger table');
  assert.strictEqual(barred(cool, 100, true), null, 'a smaller one is open');
  assert.strictEqual(barred(cool, 500, false), null, 'friend tables are not covered');
  assert.strictEqual(barred(Object.assign({}, cool, { cool_until: Date.now() - 1 }), 500, true), null, 'and it ends');
  assert.deepStrictEqual([cupBarred(p(1, true), 1000), cupBarred(p(10, true), 5000), cupBarred(p(20, true), 25000)], [null, null, null]);
  assert.deepStrictEqual(cupBarred(p(19, true), 25000), { k: 'level', need: 20 });
  assert.deepStrictEqual(cupBarred(p(30, false), 1000), { k: 'guest' });
  const g = { level: 30, apple: null, google: 'x', pub_games: 10 };
  assert.strictEqual(barred(g, 2500, false), null, 'a Google account is signed in for a friend table with a stake');
  assert.strictEqual(barred(g, 10000, true), null);
  assert.strictEqual(cupBarred(g, 5000), null, 'and for a cup');
  console.log('payout: the held amount back plus chips at stake/10, the worst loss is covered');
}

// the dev clock gives a socket 200 ms to say hello, which a busy machine can miss, so a closed socket is tried again
async function hello(msg, pred) {
  for (let i = 0; ; i++) {
    const c = client('/ws/hub');
    try {
      await c.ready;
      const w = c.next(pred);
      c.send(Object.assign({ t: 'hello' }, msg));
      return [c, await w];
    } catch (e) {
      c.ws.terminate();
      if (i === 2) throw e;
    }
  }
}

async function hub(acc) {
  const [c, m] = await hello({ auth: acc.auth }, m => m.t === 'hub');
  assert.deepStrictEqual(m.stakes, [100, 500, 2500, 10000, 50000]);
  return c;
}

function seated(m) {
  const c = client('/ws/' + m.code);
  c.ready.then(() => c.send({ t: 'join', token: m.token }));
  return c;
}

async function tables() {
  const [, err] = await hello({ auth: '0'.repeat(32) + '.' + '0'.repeat(64) }, m => m.t === 'error');
  assert.strictEqual(err.k, 'auth');

  const accA = await guest();
  const accB = await guest();
  const poor = level(4, await guest());
  sql("UPDATE players SET chips = 4999 WHERE id = '" + poor.id + "'");
  const p = await hub(poor);
  const no = p.next(m => m.t === 'error');
  p.send({ t: 'quick', stake: 500 });
  assert.strictEqual((await no).k, 'poor');
  p.ws.close();

  const a = await hub(accA);
  const b = await hub(accB);
  const sa = a.next(m => m.t === 'seated');
  a.send({ t: 'quick', stake: 100 });
  const A = await sa;
  // join at once: in the test pace a seat nobody takes up is freed within a fraction of a second
  const ra = seated(A);
  const roomA = ra.next(m => m.t === 'room');
  const sb = b.next(m => m.t === 'seated');
  b.send({ t: 'quick', stake: 100 });
  const B = await sb;
  const rb = seated(B);
  const fin = [];
  const finished = new Promise(res => { fin.res = res; });
  const o = { finish: c => { if (!fin.includes(c)) fin.push(c); if (fin.length === 2) fin.res(); } };
  play(ra, o);
  play(rb, o);
  assert.strictEqual(B.code, A.code, 'quick play sits at the fullest open table');
  assert.notStrictEqual(B.seat, A.seat);
  console.log('hub: two quick plays share table', A.code, 'seats', A.seat, B.seat);

  const direct = client('/ws/' + A.code);
  await direct.ready;
  direct.send({ t: 'join', auth: accA.auth });
  assert.strictEqual((await direct.next(m => m.t === 'error')).k, 'nocode');
  console.log('a public table cannot be joined around the hub');

  const room = await roomA;
  assert.strictEqual(room.pub, true);
  assert.strictEqual(room.stake, 100);
  assert(!('left' in room), 'no countdown at a table that fills itself');
  await Promise.race([finished, new Promise((r, j) => setTimeout(() => j(new Error('timeout')), 120000))]);
  assert.strictEqual(ra.st.stake, 100);
  assert([accA.id, accB.id].every(id => ra.st.players.some(x => x.pid === id)));
  await new Promise(r => setTimeout(r, 600));
  for (const [acc, c, who] of [[accA, ra, 'A'], [accB, rb, 'B']]) {
    const back = payout(100, 4, c.st.players[0].chips);
    const me = (await call('GET', '/api/me', acc)).body;
    assert.strictEqual(me.chips, 5000 - 5 + back - 260, who + ' chips');
    assert.strictEqual(c.st.res.net, back - 265);
    const rows = sql("SELECT reason, delta FROM chip_log WHERE player = '" + acc.id + "' AND reason IN ('escrow', 'fee', 'match') ORDER BY id");
    assert.deepStrictEqual(rows.map(x => x.reason), back ? ['escrow', 'fee', 'match'] : ['escrow', 'fee']);
    assert.deepStrictEqual([rows[0].delta, rows[1].delta], [-260, -5]);
    console.log(who, 'stake 100, payout', back, 'chips', me.chips, 'xp', me.xp);
  }
  const keys = sql("SELECT ref FROM chip_log WHERE player = '" + accA.id + "' AND reason = 'escrow'");
  assert.throws(() => sql("INSERT INTO chip_log (player, delta, reason, at, ref) VALUES ('" + accA.id + "', -100, 'escrow', 0, '" + keys[0].ref + "')"));
  console.log('a second escrow with the same ref is refused');
  ra.ws.close();
  rb.ws.close();
  a.ws.close();
  b.ws.close();
}

async function lone() {
  const acc = level(4, await guest());
  const h = await hub(acc);
  const s = h.next(m => m.t === 'seated');
  h.send({ t: 'quick', stake: 500 });
  const sat = await s;
  const began = Date.now();
  const r = seated(sat);
  const st = await r.next(m => m.t === 'state');
  assert(Date.now() - began <= 8000 * 0.02 + 1500, 'a lone player starts inside the window: ' + (Date.now() - began) + 'ms');
  leakCheck(st);
  assert.strictEqual(st.players.filter(p => p.pid && personaIds([p.pid]) === 1).length, 3);
  assert.strictEqual(st.stake, 500);
  await new Promise(x => setTimeout(x, 300));
  assert.strictEqual((await call('GET', '/api/me', acc)).body.chips, 5000 - 1300 - 25);
  console.log('lone player: bots fill the table after the wait, 1,300 held and the 25 fee taken');
  r.ws.close();
  h.ws.close();
  // With nobody connected the bots still finish the match and the stake is settled. A match that
  // ends level pays nothing back and leaves no log row, so the personas being freed is the sign.
  const held = () => sql("SELECT count(*) AS n FROM personas WHERE busy = '" + sat.code + "'")[0].n;
  const t0 = Date.now();
  for (let i = 0; i < 240 && held(); i++) await new Promise(x => setTimeout(x, 500));
  assert.strictEqual(held(), 0, 'an abandoned match settles');
  const me = (await call('GET', '/api/me', acc)).body;
  assert.strictEqual(me.chips, sql("SELECT sum(delta) AS n FROM chip_log WHERE player = '" + acc.id + "'")[0].n, 'every chip change is logged');
  assert.strictEqual(sql("SELECT count(*) AS n FROM chip_log WHERE player = '" + acc.id + "' AND reason = 'escrow'")[0].n, 1);
  console.log('abandoned match: the bots played it out and the stake was settled in ' + Math.round((Date.now() - t0) / 1000) + 's');
}

async function busy() {
  const acc = level(4, await guest());
  const poor = level(4, await guest());
  sql("UPDATE players SET chips = 4999 WHERE id = '" + poor.id + "'");
  const h = await hub(poor);
  const no = h.next(m => m.t === 'error');
  h.send({ t: 'quick', stake: 500 });
  assert.strictEqual((await no).k, 'poor');
  h.ws.close();

  const a = await hub(acc);
  const s = a.next(m => m.t === 'seated');
  // a stretched window keeps the table from starting, and holding the stake, before the second ask on a loaded machine
  a.send({ t: 'quick', stake: 100, scale: 10 });
  const r = seated(await s);
  await r.next(m => m.t === 'room');
  const again = a.next(m => m.t === 'error');
  a.send({ t: 'quick', stake: 500 });
  assert.strictEqual((await again).k, 'busy');
  console.log('one seat per account');
  r.ws.close();
  a.ws.close();
}

async function forfeit() {
  const accA = await guest();
  const accB = await guest();
  link(accA, accB);
  level(4, accA, accB);
  const a = client('/ws/new');
  await a.ready;
  a.send({ t: 'create', auth: accA.auth, players: 3, games: 3, stake: 500 });
  const ja = await a.next(m => m.t === 'joined');
  const b = client('/ws/' + ja.code);
  await b.ready;
  b.send({ t: 'join', auth: accB.auth });
  await b.next(m => m.t === 'joined');
  const poor = level(4, link(await guest()));
  sql("UPDATE players SET chips = 4999 WHERE id = '" + poor.id + "'");
  const c = client('/ws/' + ja.code);
  await c.ready;
  c.send({ t: 'join', auth: poor.auth });
  assert.strictEqual((await c.next(m => m.t === 'error')).k, 'poor');
  const fin = played(Object.assign(a, { seat: ja.seat }));
  a.send({ t: 'start' });
  await b.next(m => m.t === 'state');
  const before = sql('SELECT xp, tokens, games, wins, week_won FROM players WHERE id = ' + who(accB))[0];
  b.send({ t: 'leave' });
  await within(fin, 120000, 'match end');
  await sleep(800);
  // the seat is settled by its real result, as if the player had stayed: the hold is paid back with the chips the stand-in won or lost
  const seatB = a.st.players.find(p => p.pid === accB.id);
  const back = payout(500, 3, seatB.chips);
  assert.strictEqual((await call('GET', '/api/me', accB)).body.chips, 5000 - 1100 - 25 + back, 'the leaver gets the real payout');
  assert.deepStrictEqual(sql("SELECT reason FROM chip_log WHERE player = " + who(accB) + " AND reason <> 'start' ORDER BY id").map(x => x.reason), back ? ['escrow', 'fee', 'match'] : ['escrow', 'fee']);
  assert.deepStrictEqual(sql('SELECT xp, tokens, games, wins, week_won FROM players WHERE id = ' + who(accB))[0], before, 'a match left early gives no xp, tokens or wins');
  const rows = seatsOf(ja.code);
  assert.deepStrictEqual(rows.find(x => x.player === accB.id).gone, 1);
  assert.strictEqual(rows.find(x => x.player === accB.id).net, back - 1125);
  assert.strictEqual(rows.reduce((n, x) => n + x.net, 0), -75, 'the seats together lose only the fees');
  assert.strictEqual((await call('GET', '/api/me', accA)).body.chips, 5000 - 1125 + payout(500, 3, a.st.players[0].chips));
  console.log('forfeit: the leaver is settled by the real result,', back, 'back of the 1,100 held, nothing credited');

  // a leave once the match is over changes nothing
  const mine = sql('SELECT chips, xp FROM players WHERE id = ' + who(accA))[0];
  a.send({ t: 'leave' });
  await sleep(600);
  assert.deepStrictEqual(sql('SELECT chips, xp FROM players WHERE id = ' + who(accA))[0], mine);
  assert.strictEqual(seatsOf(ja.code).find(x => x.player === accA.id).gone, 0, 'a leave after the end is not recorded');
  a.ws.close();
}

async function lobby() {
  const acc = await member();
  const a = client('/ws/new');
  await a.ready;
  a.send({ t: 'create', auth: acc.auth, players: 3, games: 3 });
  const ja = await a.next(m => m.t === 'joined');
  a.ws.close();
  await new Promise(r => setTimeout(r, 100));
  const b = client('/ws/' + ja.code);
  await b.ready;
  b.send({ t: 'join', token: ja.token });
  const back = await b.next(m => m.t === 'joined');
  assert.strictEqual(back.seat, ja.seat);
  const room = await b.next(m => m.t === 'room');
  assert.strictEqual(room.host, ja.seat);
  b.ws.close();
  console.log('lobby: host token reconnect keeps the seat');
}

async function races() {
  const acc = await guest();
  sql("UPDATE players SET chips = 0 WHERE id = '" + acc.id + "'");
  const rs = await Promise.all([call('POST', '/api/daily', acc), call('POST', '/api/bailout', acc), call('POST', '/api/daily', acc)]);
  assert.strictEqual([rs[0], rs[2]].filter(x => x.status === 200).length, 1, 'one daily: ' + rs.map(x => x.status));
  // the bailout's claim holds the balance it read, so a daily landing in between makes it miss, and the next try gets it
  if (rs[1].status !== 200) {
    assert.deepStrictEqual([rs[1].status, rs[1].body.error], [409, 'claimed']);
    assert.strictEqual((await call('POST', '/api/bailout', acc)).status, 200, 'the bailout after a miss');
  }
  const chips = (await call('GET', '/api/me', acc)).body.chips;
  const sum = sql("SELECT sum(delta) AS n FROM chip_log WHERE player = '" + acc.id + "'")[0].n;
  assert.strictEqual(sum, 5000 + chips, 'every chip change is logged');
  // the daily pays 500 on day 1: bailout first is 0, 1000, 1500; daily first is 0, 500, then the retry tops up to 1000
  assert(chips === 1000 || chips === 1500, 'chips ' + chips);
  const fresh = await guest();
  const names = await Promise.all(Array.from({ length: 40 }, () => call('POST', '/api/name', fresh)));
  assert.strictEqual(names.filter(x => x.status === 200).length, 20);
  console.log('parallel daily, bailout and rerolls stay within their limits');
}

async function solo() {
  const acc = link(await guest());
  const c = client('/ws/new');
  await c.ready;
  c.send({ t: 'create', auth: acc.auth, players: 3, games: 3, stake: 100 });
  await c.next(m => m.t === 'joined');
  const rooms = [];
  c.handlers.push(m => { if (m.t === 'room') rooms.push(m); });
  c.send({ t: 'start' });
  await c.next(m => m.t === 'state' && m.phase === 'matchend');
  await new Promise(r => setTimeout(r, 500));
  const p = (await call('GET', '/api/me', acc)).body;
  assert.strictEqual(p.games + p.xp + p.tokens, 0, 'a player who never moved earns nothing');
  assert.strictEqual(sql("SELECT week_won AS n FROM players WHERE id = '" + acc.id + "'")[0].n, 0, 'nor weekly chips');
  assert(rooms.some(m => m.finding === 2), 'the waiting view says two seats are being filled');
  c.ws.close();
  console.log('solo room: the empty seat is looked for, an idle player earns nothing');
}

async function accounts() {
  const bad = await call('GET', '/api/me', { id: '0'.repeat(32), secret: '0'.repeat(64) });
  assert.strictEqual(bad.status, 401);
  assert.strictEqual((await call('GET', '/api/me')).status, 401);
  assert.strictEqual((await call('GET', '/api/me', null, null, 'https://evil.example')).status, 403);
  const pre = await fetch(http + '/api/me', { method: 'OPTIONS', headers: { Origin: 'http://localhost:8080', 'Access-Control-Request-Method': 'GET' }, signal: AbortSignal.timeout(30000) });
  assert.strictEqual(pre.status, 204);
  assert.strictEqual(pre.headers.get('access-control-allow-origin'), 'http://localhost:8080');

  const acc = await guest();
  assert(/^[0-9a-f]{32}$/.test(acc.id) && /^[0-9a-f]{64}$/.test(acc.secret));
  const me = (await call('GET', '/api/me', acc)).body;
  assert.strictEqual(me.chips, 5000);
  assert.strictEqual(me.level, 1);
  assert.strictEqual(me.to, 100);
  assert.deepStrictEqual(me.daily, { ready: true, streak: 0, day: 1, reward: 500, next: [700, 900, 1100, 1300, 1500, 1700] });
  assert.strictEqual(me.bailout, false);
  assert.strictEqual(me.avatar.length, 4);
  console.log('guest', acc.id.slice(0, 8), 'seed', me.seed, 'avatar', me.avatar.join());

  const back = days => sql("UPDATE players SET daily_at = daily_at - " + days * 86400000 + " WHERE id = '" + acc.id + "'");
  let r = await call('POST', '/api/daily', acc);
  assert.strictEqual(r.body.chips, 5500);
  assert.strictEqual(r.body.daily.ready, false);
  assert.strictEqual(r.body.daily.streak, 1);
  assert.strictEqual((await call('POST', '/api/daily', acc)).status, 409);
  console.log('daily claimed once, second claim refused');
  back(1);
  r = await call('POST', '/api/daily', acc);
  assert.strictEqual(r.body.chips, 5500 + 700);
  assert.strictEqual(r.body.daily.streak, 2);
  back(3);
  r = await call('POST', '/api/daily', acc);
  assert.strictEqual(r.body.daily.streak, 1, 'two missed days take four days back, never below day 1');
  assert.strictEqual(r.body.chips, 5500 + 700 + 500);
  sql("UPDATE players SET streak = 7 WHERE id = '" + acc.id + "'");
  back(1);
  r = await call('POST', '/api/daily', acc);
  assert.strictEqual(r.body.daily.streak, 7);
  assert.strictEqual(r.body.chips, 5500 + 700 + 500 + 1700);
  sql("UPDATE players SET streak = 5 WHERE id = '" + acc.id + "'");
  back(2);
  r = await call('POST', '/api/daily', acc);
  assert.strictEqual(r.body.daily.streak, 4, 'claimed day 5, skipped one day: day 4');
  sql("UPDATE players SET streak = 7 WHERE id = '" + acc.id + "'");
  back(4);
  r = await call('POST', '/api/daily', acc);
  assert.strictEqual(r.body.daily.streak, 2, 'three missed days from day 7 land on day 2');
  assert.strictEqual(r.body.chips, 5500 + 700 + 500 + 1700 + 1100 + 700);
  console.log('streak grows, loses two days for each missed day, caps at 7');

  assert.strictEqual((await call('POST', '/api/bailout', acc)).status, 409);
  sql("UPDATE players SET chips = 200 WHERE id = '" + acc.id + "'");
  assert.strictEqual((await call('GET', '/api/me', acc)).body.bailout, true);
  r = await call('POST', '/api/bailout', acc);
  assert.strictEqual(r.body.chips, 1000);
  sql("UPDATE players SET chips = 10 WHERE id = '" + acc.id + "'");
  assert.strictEqual((await call('POST', '/api/bailout', acc)).status, 409);
  console.log('bailout tops up to 1,000 once a day');

  // the same claim fired at once pays once and writes one log row
  const racer = await guest();
  const count = reason => sql("SELECT count(*) AS n FROM chip_log WHERE player = '" + racer.id + "' AND reason = '" + reason + "'")[0].n;
  let race = await Promise.all(Array.from({ length: 6 }, () => call('POST', '/api/daily', racer)));
  assert.strictEqual(race.filter(x => x.status === 200).length, 1);
  sql("UPDATE players SET chips = 200 WHERE id = '" + racer.id + "'");
  race = await Promise.all(Array.from({ length: 6 }, () => call('POST', '/api/bailout', racer)));
  assert.strictEqual(race.filter(x => x.status === 200).length, 1);
  assert.deepStrictEqual([count('daily'), count('bailout')], [1, 1]);
  assert.strictEqual((await call('GET', '/api/me', racer)).body.chips, 1000);
  assert.strictEqual(sql("SELECT sum(delta) AS n FROM chip_log WHERE player = '" + racer.id + "' AND reason <> 'start'")[0].n, 500 + 800);
  console.log('daily and bailout fired together pay once');

  r = await call('POST', '/api/avatar', acc, { avatar: [8, 6, 15, 8] });
  assert.deepStrictEqual(r.body.avatar, [8, 6, 15, 8]);
  for (const v of [[9, 0, 0, 0], [0, 0, 0], [0, 0, 0, -1], 'x', [0, 0, 0, 1.5]]) {
    assert.strictEqual((await call('POST', '/api/avatar', acc, { avatar: v })).status, 400);
  }
  console.log('avatar saved, out of range parts refused');

  const seed = (await call('GET', '/api/me', acc)).body.seed;
  r = await call('POST', '/api/name', acc);
  assert.notStrictEqual(r.body.seed, seed);
  for (let i = 1; i < 20; i++) assert.strictEqual((await call('POST', '/api/name', acc)).status, 200);
  assert.strictEqual((await call('POST', '/api/name', acc)).status, 429);
  console.log('name reroll stops after 20 a day');

  const rolls = await Promise.all(Array.from({ length: 40 }, () => call('POST', '/api/name', acc)));
  assert.strictEqual(rolls.filter(x => x.status === 200).length, 0);

  const rows = sql("SELECT delta, reason FROM chip_log WHERE player = '" + acc.id + "' ORDER BY id");
  assert.deepStrictEqual(rows.map(x => x.reason), ['start', 'daily', 'daily', 'daily', 'daily', 'daily', 'daily', 'bailout']);
  assert.deepStrictEqual(rows.map(x => x.delta), [5000, 500, 700, 500, 1700, 1100, 700, 800]);

  assert.strictEqual((await call('DELETE', '/api/me', acc)).status, 200);
  assert.strictEqual((await call('GET', '/api/me', acc)).status, 401);
  assert.strictEqual(sql("SELECT count(*) AS n FROM chip_log WHERE player = '" + acc.id + "'")[0].n, 0);
  console.log('account deleted with its rows');

  // the old column opens nothing any more; migration 0015 copies it into a session before it is emptied, so no tester is locked out
  const old = { id: crypto.randomBytes(16).toString('hex'), secret: crypto.randomBytes(32).toString('hex') };
  const oh = crypto.createHash('sha256').update(old.secret).digest('hex');
  sql("INSERT INTO players (id, secret_hash, name_seed, avatar, chips, created) VALUES ('" + old.id + "', '" + oh + "', 1, '0,0,0,0', 5000, 0)");
  assert.strictEqual((await call('GET', '/api/me', old)).status, 401, 'the old column is not a login');
  const migration = fs.readFileSync(__dirname + '/../migrations/0015_foundations.sql', 'utf8');
  const copy = /INSERT OR IGNORE INTO sessions[^;]*;/.exec(migration)[0].replace('WHERE secret_hash', "WHERE id = '" + old.id + "' AND secret_hash").replace(/\s+/g, ' ');
  sql(copy);
  sql("UPDATE players SET secret_hash = '' WHERE id = '" + old.id + "'");
  assert.strictEqual((await call('GET', '/api/me', old)).status, 200, 'a guest the migration copied still gets in');
  assert.strictEqual(sql("SELECT secret_hash AS h FROM players WHERE id = '" + old.id + "'")[0].h, '');
  const fresh = await guest();
  assert.strictEqual(sql("SELECT secret_hash AS h FROM players WHERE id = '" + fresh.id + "'")[0].h, '', 'a new guest keeps no secret in the old column');
  assert.strictEqual(sql("SELECT count(*) AS n FROM sessions WHERE player = '" + fresh.id + "'")[0].n, 1);
  console.log('the old secret column opens nothing, the migration copy keeps old guests in');
}

const b64u = x => Buffer.from(x).toString('base64url');

// The age rule is one function: completed years from a date of birth, so no one gets in early.
async function age() {
  const { adultOf, youngOf, ageOn, limits, validAges, validBorn } = await import('../src/age.js');
  const ages = { min: { '*': 13 }, adult: { '*': 18, KR: 19 } };
  const now = Date.UTC(2026, 5, 1);
  assert.deepStrictEqual([limits(ages, 'CA'), limits(ages, 'KR'), limits(ages, null)], [{ min: 13, adult: 18 }, { min: 13, adult: 19 }, { min: 13, adult: 18 }]);
  const adult = (born, country, at = now) => adultOf({ born, country }, ages, at);
  assert.strictEqual(adult(null, 'CA'), false, 'no date, not an adult');
  assert.deepStrictEqual(['2008-05-31', '2008-06-01', '2008-06-02'].map(b => adult(b, 'CA')), [true, true, false], 'adult on the 18th birthday, not the day before it');
  assert.deepStrictEqual(['2007-06-01', '2007-06-02', '2008-06-01'].map(b => adult(b, 'KR')), [true, false, false], 'and 19 in South Korea, counted the same way');
  assert.deepStrictEqual(['2013-06-01', '2013-06-02', '2014-01-01'].map(b => youngOf(b, ages, 'CA', now)), [false, true, true], 'playing from the 13th birthday');
  assert.strictEqual(youngOf('2026-01-01', ages, 'TR', now), true);
  assert.strictEqual(youngOf('2013-06-02', ages, 'TR', now + DAY), false, 'the day turns with the clock');
  const leap = (at, b = '2008-02-29') => adult(b, 'CA', Date.UTC(...at));
  assert.deepStrictEqual([leap([2026, 1, 27]), leap([2026, 1, 28]), leap([2026, 2, 1]), leap([2028, 1, 28]), leap([2028, 1, 29])], [false, false, true, true, true], 'a 29 February birthday counts from 1 March in a common year');
  assert.deepStrictEqual([[2025, 1, 28], [2025, 2, 1]].map(at => youngOf('2012-02-29', ages, 'CA', Date.UTC(...at))), [true, false]);
  assert.deepStrictEqual([ageOn('2008-02-29', Date.UTC(2026, 1, 28)), ageOn('2008-02-29', Date.UTC(2026, 2, 1)), ageOn('1990-12-31', Date.UTC(2026, 11, 31)), ageOn('1990-12-31', Date.UTC(2026, 11, 30))], [17, 18, 36, 35]);
  const good = ['2011-04-05', '2024-02-29', '2026-06-01', '1900-01-01'];
  const bad = ['2011-02-29', '2026-06-02', '2027-01-01', '1899-12-31', '2011-1-1', '2011-13-01', '2011-00-10', '20110405', 2011, null, undefined, {}, '2011-04-05 '];
  assert.deepStrictEqual([good.map(g => validBorn(g, now)), bad.map(g => validBorn(g, now))], [good.map(() => true), bad.map(() => false)]);
  assert.deepStrictEqual([ages, { min: { '*': 15 }, adult: { '*': 18, TR: 21 } }, { min: { '*': 13 }, adult: { '*': 19 } }].map(validAges), [true, true, true]);
  for (const bad of [null, {}, { min: { '*': 13 } }, { min: { '*': 12 }, adult: { '*': 18 } }, { min: { '*': 13 }, adult: { '*': 17 } }, { min: { KR: 13 }, adult: { '*': 18 } }, { min: { '*': 13 }, adult: { '*': 18, kr: 19 } }, { min: { '*': 13 }, adult: { '*': 18.5 } }, { min: { '*': 13 }, adult: { '*': 18 }, x: 1 }]) {
    assert.strictEqual(validAges(bad), false, JSON.stringify(bad));
  }
  console.log('age: adult and playing limits from a date of birth, per country');

  // the setting is read on every request, so an edit works for the next player
  const a = await guest();
  sql("UPDATE players SET born = '" + (new Date().getUTCFullYear() - 19) + "-01-01', country = 'TR' WHERE id = " + who(a));
  const prof = async () => (await call('GET', '/api/me', a, undefined, undefined, where('TR'))).body;
  assert.deepStrictEqual([(await prof()).born, (await prof()).minor], [true, false]);
  const set = v => adm('POST', 'settings', ADMIN, { key: 'ages', value: JSON.stringify(v) }, '10.9.3.1');
  assert.strictEqual((await set({ min: { '*': 13 }, adult: { '*': 18, TR: 21 } })).status, 200);
  assert.strictEqual((await prof()).minor, true, 'Turkey moved to 21 without a restart');
  assert.strictEqual((await set({ min: { '*': 13 } })).status, 400, 'a bad shape is refused');
  assert.strictEqual((await adm('POST', 'settings', ADMIN, { key: 'ages', value: 'x' }, '10.9.3.1')).status, 400);
  assert.strictEqual((await prof()).minor, true, 'and changes nothing');
  assert.strictEqual((await set({ min: { '*': 13 }, adult: { '*': 18, KR: 19 } })).status, 200);
  assert.strictEqual((await prof()).minor, false);
  const blank = await guest();
  sql('UPDATE players SET born = NULL WHERE id = ' + who(blank));
  const fresh = (await call('GET', '/api/me', blank)).body;
  assert.deepStrictEqual([fresh.born, fresh.minor, fresh.signed, fresh.google], [false, true, false, false], 'an account with no date counts as a minor');
  console.log('age: the admin setting changes the limits at once');

  // a Google identity is as good as an Apple one
  const gg = await guest();
  sql("UPDATE players SET google = 'g-" + gg.id + "' WHERE id = " + who(gg));
  const gme = (await call('GET', '/api/me', gg)).body;
  assert.deepStrictEqual([gme.signed, gme.google, gme.apple], [true, true, false]);

  // a banned account with both identities that deletes itself keeps both hashes, and one unban lifts both
  const both = await guest();
  sql("UPDATE players SET apple = 'a-" + both.id + "', apple_refresh = 'rt.both', apple_client = 'x', google = 'g-" + both.id + "' WHERE id = " + who(both));
  assert.strictEqual((await adm('POST', 'ban', ADMIN, { id: both.id }, '10.9.3.2')).status, 200);
  assert.strictEqual((await call('DELETE', '/api/me', both)).status, 200);
  const ids = () => sql('SELECT count(*) AS n FROM kept_ids WHERE player = ' + who(both))[0].n;
  const hashes = sql('SELECT hash FROM kept_ids WHERE player = ' + who(both)).map(r => "'" + r.hash + "'").join(', ');
  const banned = () => sql('SELECT count(*) AS n FROM banned_ids WHERE hash IN (' + hashes + ')')[0].n;
  assert.deepStrictEqual([ids(), banned()], [2, 2], 'one hash for each identity');
  const T = Date.UTC(2031, 5, 21, 3, 5);
  sql("UPDATE kept SET until = " + (T - DAY) + " WHERE player = " + who(both));
  await tick(T);
  assert.strictEqual(sql('SELECT count(*) AS n FROM kept WHERE player = ' + who(both))[0].n, 1, 'the row stays while a hash is left');
  assert.strictEqual((await adm('POST', 'unban', ADMIN, { id: both.id }, '10.9.3.2')).status, 200);
  assert.deepStrictEqual([ids(), banned()], [0, 0]);
  await tick(T + DAY);
  assert.strictEqual(sql('SELECT count(*) AS n FROM kept WHERE player = ' + who(both))[0].n, 0, 'and goes once none is');
  console.log('age: a Google account is signed in, both identities of a banned account are kept and lifted together');
}

// the date n years ago today, moved ahead by some days: bornAge(13, 1) turns 13 tomorrow
const bornAge = (n, ahead = 0) => {
  const t = new Date();
  return new Date(Date.UTC(t.getUTCFullYear() - n, t.getUTCMonth(), t.getUTCDate() + ahead)).toISOString().slice(0, 10);
};

const bornYoung = () => bornAge(12);

const count1 = acc => sql('SELECT count(*) AS n FROM players WHERE id = ' + who(acc))[0].n;

async function birth() {
  const count = () => sql('SELECT count(*) AS n FROM players')[0].n;
  const make = (b, extra) => call('POST', '/api/guest', null, b === undefined ? {} : { born: b }, null, extra);
  const col = (acc, c) => sql('SELECT ' + c + ' AS v FROM players WHERE id = ' + who(acc))[0].v;

  // a new account needs a real date that is old enough for the country the call came from
  const before = count();
  for (const [b, k, s] of [[undefined, 'born', 400], [2011, 'born', 400], ['20110405', 'born', 400], ['2011-02-30', 'born', 400], [bornAge(0, 1), 'born', 400], [bornAge(12), 'young', 403], [bornAge(13, 1), 'young', 403]]) {
    const r = await make(b);
    assert.deepStrictEqual([r.status, r.body.error], [s, k], 'refused: ' + b);
  }
  assert.strictEqual(count(), before, 'a refusal makes no account');
  const ok = await make(bornAge(13));
  assert.strictEqual(ok.status, 200, 'on the 13th birthday');
  assert.strictEqual(col(ok.body, 'born'), bornAge(13));
  const set = v => adm('POST', 'settings', ADMIN, { key: 'ages', value: JSON.stringify(v) }, '10.9.3.3');
  assert.strictEqual((await set({ min: { '*': 13, TR: 15 }, adult: { '*': 18, KR: 19 } })).status, 200);
  assert.strictEqual((await make(bornAge(14), { 'X-Country': 'TR' })).body.error, 'young', 'a country with a higher limit refuses a date that passes elsewhere');
  assert.strictEqual((await make(bornAge(14), { 'X-Country': 'CA' })).status, 200);
  assert.strictEqual((await make(bornAge(15), { 'X-Country': 'TR' })).status, 200);
  assert.strictEqual((await set({ min: { '*': 13 }, adult: { '*': 18, KR: 19 } })).status, 200);
  console.log('born: a new account needs a real date old enough for its country, and a refusal makes nothing');

  // an account made before the date was asked for answers once
  const old = await guest();
  sql('UPDATE players SET born = NULL WHERE id = ' + who(old));
  const me = async () => (await call('GET', '/api/me', old)).body;
  assert.deepStrictEqual([(await me()).born, (await me()).minor], [false, true]);
  for (const b of [undefined, 1990, '1990-02-30', bornAge(0, 1)]) assert.strictEqual((await call('POST', '/api/born', old, { born: b })).body.error, 'born');
  assert.strictEqual(col(old, 'born'), null);
  const set1 = await call('POST', '/api/born', old, { born: bornAge(30) });
  assert.deepStrictEqual([set1.status, set1.body.born, set1.body.minor], [200, true, false]);
  const again = await call('POST', '/api/born', old, { born: bornAge(14) });
  assert.deepStrictEqual([again.status, again.body.error, col(old, 'born')], [409, 'set', bornAge(30)], 'it locks once set');
  console.log('born: an old account is asked once and the answer locks');

  // too young: locked at once, shut out like a ban, and deleted when the 30 days are up
  const kid = await guest();
  sql('UPDATE players SET born = NULL WHERE id = ' + who(kid));
  await call('POST', '/api/device', kid, { kind: 'fcm', token: 'fcm-' + crypto.randomBytes(40).toString('base64url'), lang: 'en', tz: 0 });
  const r = await call('POST', '/api/born', kid, { born: bornAge(12) });
  assert.deepStrictEqual([r.status, r.body.error], [403, 'young']);
  assert.strictEqual(col(kid, 'locked') > 0, true);
  assert.strictEqual(sql('SELECT count(*) AS n FROM devices WHERE player = ' + who(kid))[0].n, 0);
  for (const [m, p] of [['GET', '/api/me'], ['POST', '/api/daily'], ['GET', '/api/shop']]) {
    const x = await call(m, p, kid);
    assert.deepStrictEqual([x.status, x.body.error], [403, 'locked'], p);
  }
  assert.strictEqual((await call('POST', '/api/born', kid, { born: bornAge(30) })).body.error, 'locked', 'the player cannot change it');
  const kid2 = await guest();
  sql('UPDATE players SET born = NULL WHERE id = ' + who(kid2));
  await call('POST', '/api/born', kid2, { born: bornAge(12) });
  assert.strictEqual((await call('DELETE', '/api/me', kid2)).status, 200, 'a locked account can delete itself');
  assert.strictEqual(count1(kid2), 0);
  console.log('born: a player too young is locked and shut out');

  // support sets the date: a good one lifts the lock, a young one locks
  const fix = body => adm('POST', 'born', ADMIN, body, '10.9.3.4');
  assert.strictEqual((await fix({ id: kid.id, born: bornAge(30) })).body.error, 'reason');
  assert.strictEqual((await fix({ id: kid.id, born: bornAge(30), reason: '  ' })).body.error, 'reason');
  assert.strictEqual((await fix({ id: kid.id, born: '2011-02-30', reason: 'x' })).body.error, 'born');
  assert.strictEqual((await fix({ id: 'f'.repeat(32), born: bornAge(30), reason: 'x' })).status, 404);
  assert.strictEqual((await fix({ id: kid.id, born: bornAge(12), reason: 'checked with the parent' })).status, 200);
  assert.strictEqual((await call('GET', '/api/me', kid)).body.error, 'locked', 'still too young');
  assert.strictEqual((await fix({ id: kid.id, born: bornAge(30), reason: 'parent wrote in, typo in the year' })).status, 200);
  assert.deepStrictEqual([col(kid, 'born'), col(kid, 'locked')], [bornAge(30), null]);
  const back = await call('GET', '/api/me', kid);
  assert.deepStrictEqual([back.status, back.body.minor], [200, false], 'the key works again');
  const logged = sql("SELECT detail FROM admin_log WHERE action = 'born' AND target = " + who(kid) + ' ORDER BY id').map(x => JSON.parse(x.detail));
  assert.deepStrictEqual(logged.map(x => x.reason), ['checked with the parent', 'parent wrote in, typo in the year']);
  assert.strictEqual(logged[1].from, bornAge(12));
  const adult = await guest();
  await call('POST', '/api/device', adult, { kind: 'fcm', token: 'fcm-' + crypto.randomBytes(40).toString('base64url'), lang: 'en', tz: 0 });
  assert.strictEqual(sql('SELECT count(*) AS n FROM devices WHERE player = ' + who(adult))[0].n, 1);
  const open = await hub(adult);
  const closed = new Promise(res => open.ws.on('close', res));
  assert.strictEqual((await fix({ id: adult.id, born: bornAge(12), reason: 'wrong year' })).status, 200);
  assert.strictEqual(sql('SELECT count(*) AS n FROM devices WHERE player = ' + who(adult))[0].n, 0, 'a young date ends the pushes');
  await closed;
  assert.strictEqual((await call('GET', '/api/me', adult)).body.error, 'locked', 'a young date locks an adult account');
  console.log('born: support can set the date, and every change is logged with its reason');

  // the nightly job deletes accounts whose 30 days are up
  const [due, early] = [await guest(), await guest()];
  const T = Date.UTC(2032, 5, 21, 3, 5);
  sql('UPDATE players SET locked = ' + (T - 31 * DAY) + ' WHERE id = ' + who(due));
  sql('UPDATE players SET locked = ' + (T - 29 * DAY) + ' WHERE id = ' + who(early));
  await tick(T);
  assert.deepStrictEqual([count1(due), count1(early)], [0, 1], 'only the account past 30 days goes');
  console.log('born: a locked account is deleted after 30 days');
}

// One signing key and key id per fake identity provider for the whole run: the Worker keeps the keys it fetched for a minute, so a
// section that came up with its own would be refused until they expire.
const signers = {};
const signer = kind => signers[kind] = signers[kind] || { key: crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }), kid: kind + Date.now() };

async function apple() {
  const pair = () => crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const good = signer('apple').key;
  const kid = signer('apple').kid;
  const jwk = Object.assign(good.publicKey.export({ format: 'jwk' }), { kid: kid, alg: 'RS256', use: 'sig' });
  const spent = new Set();
  const revoked = [];
  const form = req => new Promise(res => { let d = ''; req.on('data', c => { d += c; }); req.on('end', () => res(Object.fromEntries(new URLSearchParams(d)))); });
  const stub = fake('apple', port('APPLE', 8791), async (q, r) => {
    if (q.url === '/auth/keys') return r.end(JSON.stringify({ keys: [jwk] }));
    if (q.method !== 'POST' || !/^\/auth\/(token|revoke)$/.test(q.url)) {
      r.statusCode = 404;
      return r.end('{}');
    }
    const f = await form(q);
    if (!f.client_secret || f.client_secret.split('.').length !== 3) r.statusCode = 400;
    else if (q.url === '/auth/revoke') revoked.push({ token: f.token, client: f.client_id });
    else if (!f.code || spent.has(f.code) || f.code.startsWith('bad') || (f.client_id === 'com.aytutuna.amerikano.web') !== (f.redirect_uri === 'https://amerikano.pages.dev/')) r.statusCode = 400;
    else {
      spent.add(f.code);
      return r.end(JSON.stringify({ refresh_token: 'rt.' + f.code }));
    }
    r.end('{}');
  });
  await stub.listening$;
  const sha = raw => crypto.createHash('sha256').update(raw).digest('hex');
  const mint = (o, key) => {
    o = Object.assign({ iss: 'https://appleid.apple.com', aud: 'com.aytutuna.amerikano', exp: Math.floor(Date.now() / 1000) + 600 }, o);
    const head = b64u(JSON.stringify({ alg: 'RS256', kid: kid })) + '.' + b64u(JSON.stringify(o));
    return head + '.' + crypto.sign('RSA-SHA256', Buffer.from(head), (key || good).privateKey).toString('base64url');
  };
  // what the client sends once Apple has signed the nonce the server handed out
  const cred = async (o, key, code) => {
    o = Object.assign({ sub: 'sub.' + crypto.randomBytes(6).toString('hex') }, o);
    const n = (await call('POST', '/api/apple/nonce')).body.nonce;
    return { token: mint(Object.assign({ nonce: sha(n) }, o), key), nonce: n, code: code, sub: o.sub };
  };
  const post = (path, acc, c) => call('POST', path, acc, { token: c.token, nonce: c.nonce, code: c.code, born: BORN });
  const row = id => sql("SELECT apple, apple_refresh, apple_client FROM players WHERE id = '" + id + "'")[0];
  const sessions = id => sql("SELECT count(*) AS n FROM sessions WHERE player = '" + id + "'")[0].n;
  const APP = 'com.aytutuna.amerikano';
  const WEB = APP + '.web';

  const t = await cred({}, null, 'c1');
  let r = await post('/api/apple', null, t);
  assert.strictEqual(r.status, 200);
  const acc = r.body;
  const me = (await call('GET', '/api/me', acc)).body;
  assert.strictEqual(me.chips, 7500, 'the start grant and the linking bonus');
  assert.strictEqual(me.apple, true);
  assert.deepStrictEqual(row(acc.id), { apple: t.sub, apple_refresh: 'rt.c1', apple_client: APP });
  assert.strictEqual((await post('/api/apple', null, t)).status, 401);
  const again = await post('/api/apple', null, await cred({ sub: t.sub }, null, 'c2'));
  assert.strictEqual(again.body.id, acc.id);
  assert.notStrictEqual(again.body.secret, acc.secret);
  assert.strictEqual((await call('GET', '/api/me', acc)).status, 200);
  assert.strictEqual((await call('GET', '/api/me', again.body)).status, 200);
  assert.strictEqual(row(acc.id).apple_refresh, 'rt.c2');
  assert.strictEqual(sessions(acc.id), 2);
  // the date of birth is asked of a new account only: a bad one or a young one makes nothing, and a second sign-in cannot change it
  const peopleBefore = sql('SELECT count(*) AS n FROM players')[0].n;
  let k = 0;
  for (const [b, e, s] of [[undefined, 'born', 400], ['2011-02-30', 'born', 400], [bornYoung(), 'young', 403]]) {
    const c = await cred({}, null, 'by' + ++k);
    const x = await call('POST', '/api/apple', null, { token: c.token, nonce: c.nonce, code: c.code, born: b });
    assert.deepStrictEqual([x.status, x.body.error], [s, e]);
    assert.strictEqual(sql("SELECT count(*) AS n FROM players WHERE apple = '" + c.sub + "'")[0].n, 0);
  }
  assert.strictEqual(sql('SELECT count(*) AS n FROM players')[0].n, peopleBefore);
  const c3 = await cred({ sub: t.sub });
  const x3 = await call('POST', '/api/apple', null, { token: c3.token, nonce: c3.nonce, code: c3.code, born: bornYoung() });
  assert.deepStrictEqual([x3.status, x3.body.id, sql("SELECT born FROM players WHERE id = '" + acc.id + "'")[0].born], [200, acc.id, BORN]);
  const web = await post('/api/apple', null, await cred({ aud: WEB }, null, 'w1'));
  assert.strictEqual(web.status, 200);
  assert.deepStrictEqual(row(web.body.id).apple_client, WEB);
  assert.deepStrictEqual(row(web.body.id).apple_refresh, 'rt.w1');
  console.log('apple sign-in makes an account, the same subject gets it back, every device stays signed in');

  // a banned account cannot sign in again, and can once it is unbanned
  const bn = await post('/api/apple', null, await cred({}, null, 'ban1'));
  assert.strictEqual(bn.status, 200);
  assert.strictEqual((await adm('POST', 'ban', ADMIN, { id: bn.body.id }, '10.9.2.1')).status, 200);
  assert.strictEqual((await call('GET', '/api/me', bn.body)).status, 403);
  const had = sessions(bn.body.id);
  const barred = await post('/api/apple', null, await cred({ sub: row(bn.body.id).apple }, null, 'ban2'));
  assert.deepStrictEqual([barred.status, barred.body.error], [403, 'banned']);
  assert.strictEqual(sessions(bn.body.id), had, 'no session was made');
  assert.strictEqual((await adm('POST', 'unban', ADMIN, { id: bn.body.id }, '10.9.2.1')).status, 200);
  assert.strictEqual((await post('/api/apple', null, await cred({ sub: row(bn.body.id).apple }, null, 'ban3'))).status, 200);
  console.log('apple: a banned account is refused until it is unbanned');

  // a banned player can sign out, and deleting the account does not lift the ban for the same Apple ID
  const bo = await post('/api/apple', null, await cred({}, null, 'bo1'));
  assert.strictEqual((await adm('POST', 'ban', ADMIN, { id: bo.body.id }, '10.9.2.1')).status, 200);
  assert.strictEqual((await call('POST', '/api/signout', bo.body, {})).status, 200, 'a banned key can sign out');
  assert.strictEqual(sessions(bo.body.id), 0, 'and the session is gone on the server');
  const bd = await post('/api/apple', null, await cred({}, null, 'bd1'));
  const bdSub = row(bd.body.id).apple;
  assert.strictEqual((await adm('POST', 'ban', ADMIN, { id: bd.body.id }, '10.9.2.1')).status, 200);
  const evidence = id => ['chip_log', 'match_seat', 'leaves', 'trade_hits'].map(t => sql('SELECT count(*) AS n FROM ' + t + " WHERE player = '" + id + "'")[0].n).concat(sql("SELECT count(*) AS n FROM reports WHERE reported = '" + id + "'")[0].n);
  sql("INSERT INTO trade_hits (player, ctx, term, at) VALUES ('" + bd.body.id + "', 'dm', 'iban', " + Date.now() + ")");
  sql("INSERT INTO reports (reporter, reported, text, ctx, at) VALUES ('" + '1'.repeat(32) + "', '" + bd.body.id + "', 'rude', 'dm', " + Date.now() + ")");
  sql("INSERT INTO held (player, amount, match, at) VALUES ('" + bd.body.id + "', 500, 'bdm', " + Date.now() + ')');
  const heldRows = () => sql("SELECT count(*) AS n FROM held WHERE player = '" + bd.body.id + "'")[0].n;
  const before = evidence(bd.body.id);
  assert(before[0] > 0 && before[3] === 1 && before[4] === 1);
  assert.strictEqual((await call('DELETE', '/api/me', bd.body)).status, 200);
  assert.strictEqual(sql("SELECT count(*) AS n FROM players WHERE id = '" + bd.body.id + "'")[0].n, 0);
  assert.deepStrictEqual(evidence(bd.body.id), before, 'the records behind the ban stay');
  assert.strictEqual(heldRows(), 1, 'so do the chips held for the admin');
  // with nobody left to credit, Release fails and the row stays held; Return still settles it
  const bdHeld = () => sql("SELECT state FROM held WHERE player = '" + bd.body.id + "'")[0].state;
  const bdId = sql("SELECT id FROM held WHERE player = '" + bd.body.id + "'")[0].id;
  const rel = await adm('POST', 'release', ADMIN, { id: bdId }, '10.9.2.2');
  assert.strictEqual(rel.status, 409, 'release of a deleted account fails');
  assert.strictEqual(rel.body.error, 'gone', 'saying the account is gone');
  assert.strictEqual(bdHeld(), 'held', 'and leaves the row held');
  assert.strictEqual(sql("SELECT count(*) AS n FROM admin_log WHERE action = 'release' AND target = '" + bd.body.id + "'")[0].n, 0, 'with nothing logged');
  assert.strictEqual(sql("SELECT count(*) AS n FROM chip_log WHERE ref = 'held:" + bdId + "'")[0].n, 0, 'and nothing credited');
  const loser = await guest();
  sql("INSERT INTO match_seat (match, code, kind, stake, player, fake, seat, at, net) VALUES ('bdm', 'BDBD', 'friend', 100, '" + loser.id + "', 0, 1, " + Date.now() + ', -105)');
  assert.strictEqual((await adm('POST', 'return', ADMIN, { id: bdId }, '10.9.2.3')).status, 200, 'return gives it to the one who lost it');
  assert.strictEqual(bdHeld(), 'returned');
  sql("DELETE FROM match_seat WHERE match = 'bdm'");
  assert.strictEqual(sql("SELECT count(*) AS n FROM sessions WHERE player = '" + bd.body.id + "'")[0].n, 0, 'the rest is gone');
  const relog = await post('/api/apple', null, await cred({ sub: bdSub }, null, 'bd2'));
  assert.deepStrictEqual([relog.status, relog.body.error], [403, 'banned'], 'the same Apple ID cannot start over');
  const fresh = await post('/api/apple', null, await cred({}, null, 'bd3'));
  assert.strictEqual(fresh.status, 200, 'another Apple ID still can');
  // it cannot come back through a guest either
  const gl = await guest();
  const glink = await post('/api/apple/link', gl, await cred({ sub: bdSub }, null, 'bd4'));
  assert.deepStrictEqual([glink.status, glink.body.error], [403, 'banned'], 'a guest cannot link the banned Apple ID');
  assert.strictEqual(row(gl.id).apple, null);
  // an old ban's records outlive the daily cleanup until their year is up, then go
  const dayStart = Math.floor(Date.now() / DAY) * DAY;
  await tick(dayStart + DAY + 3 * 3600000);
  assert.deepStrictEqual(evidence(bd.body.id), before, 'a day later they are still there');
  sql("UPDATE kept SET until = " + (Date.now() - 1000) + " WHERE player = '" + bd.body.id + "'");
  await tick(dayStart + 2 * DAY + 3 * 3600000);
  assert.deepStrictEqual(evidence(bd.body.id), [0, 0, 0, 0, 0], 'after a year they are purged');
  assert.strictEqual(heldRows(), 0, 'and the held chips');
  assert.strictEqual(sql("SELECT count(*) AS n FROM kept WHERE player = '" + bd.body.id + "'")[0].n, 1, 'the ban itself stays until it is lifted');
  assert.strictEqual((await adm('POST', 'unban', ADMIN, { id: bd.body.id }, '10.9.2.1')).status, 200, 'and can still be lifted after the year');
  assert.strictEqual((await post('/api/apple', null, await cred({ sub: bdSub }, null, 'bd5'))).status, 200, 'the same Apple ID can start over');
  await tick(dayStart + 3 * DAY + 3 * 3600000);
  assert.strictEqual(sql("SELECT count(*) AS n FROM kept WHERE player = '" + bd.body.id + "'")[0].n, 0, 'a lifted ban leaves nothing behind');
  // lifting the ban of a deleted account takes the hash away, and is logged
  const bl = await post('/api/apple', null, await cred({}, null, 'bl1'));
  const blSub = row(bl.body.id).apple;
  assert.strictEqual((await adm('POST', 'ban', ADMIN, { id: bl.body.id }, '10.9.2.1')).status, 200);
  assert.strictEqual((await call('DELETE', '/api/me', bl.body)).status, 200);
  assert.strictEqual((await post('/api/apple', null, await cred({ sub: blSub }, null, 'bl2'))).status, 403);
  assert.strictEqual((await adm('POST', 'unban', ADMIN, { id: '2'.repeat(32) }, '10.9.2.1')).status, 404, 'an id that was never kept');
  assert.strictEqual((await adm('POST', 'unban', ADMIN, { id: bl.body.id }, '10.9.2.1')).status, 200);
  assert.strictEqual((await post('/api/apple', null, await cred({ sub: blSub }, null, 'bl3'))).status, 200, 'the same Apple ID can start over');
  assert.strictEqual(sql("SELECT count(*) AS n FROM admin_log WHERE action = 'unban' AND target = '" + bl.body.id + "'")[0].n, 1);
  console.log('apple: a banned player can sign out, and deleting does not lift the ban');

  // sign-out ends that device's session, its device row and its hub socket, and nothing else
  const so = 'out.' + t.sub;
  const au = b => Object.assign(b, { auth: b.id + '.' + b.secret });
  const s1 = au((await post('/api/apple', null, await cred({ sub: so }, null, 'o1'))).body);
  const s2 = au((await post('/api/apple', null, await cred({ sub: so }, null, 'o2'))).body);
  const s3 = au((await post('/api/apple', null, await cred({ sub: so }, null, 'o3'))).body);
  const k1 = fcmTok();
  const k2 = fcmTok();
  await reg(s1, 'fcm', k1, 'en', 0);
  await reg(s2, 'fcm', k2, 'en', 0);
  const h2 = await hub(s2);
  const shut = c => new Promise(res => c.ws.on('close', (code, why) => res([code, String(why)])));
  const closed2 = shut(h2);
  assert.strictEqual((await call('POST', '/api/signout')).status, 401);
  assert.strictEqual((await call('POST', '/api/signout', s2)).status, 200);
  assert.strictEqual((await call('GET', '/api/me', s2)).status, 401, 'the signed-out secret is dead');
  assert.deepStrictEqual(await within(closed2, 5000, 'the hub socket of the signed-out device closes'), [4001, 'signout']);
  assert.strictEqual((await call('GET', '/api/me', s1)).status, 200);
  assert.deepStrictEqual(devs(s1).map(d => d.token), [k1], 'only the signed-out device row went');
  assert.strictEqual(sessions(s1.id), 2);
  const h3 = await hub(s3);
  const closed3 = shut(h3);
  assert.strictEqual((await call('POST', '/api/signout', s1, { all: true })).status, 200);
  assert.strictEqual(sessions(s1.id), 0);
  assert.strictEqual((await call('GET', '/api/me', s3)).status, 401, 'all: true ends every session');
  assert.strictEqual(devs(s1).length, 0);
  await within(closed3, 5000, 'and every socket');
  console.log('sign-out ends one session or all of them, with the device rows and hub sockets');

  const racer = 'race.' + t.sub;
  const burst = await Promise.all([1, 2, 3, 4].map(async i => post('/api/apple', null, await cred({ sub: racer }, null, 'r' + i))));
  assert.strictEqual(new Set(burst.map(x => x.body.id)).size, 1);
  assert.ok(row(burst[0].body.id).apple_refresh);
  assert.strictEqual(sessions(burst[0].body.id), 4);
  for (let i = 0; i < 12; i++) await post('/api/apple', null, await cred({ sub: racer }, null, 'm' + i));
  assert.strictEqual(sessions(burst[0].body.id), 10);
  console.log('parallel first sign-ins keep the token, a player keeps at most 10 devices');

  const first = await post('/api/apple', null, await cred({ sub: 'dev.' + t.sub }, null, 'p0'));
  await reg(first.body, 'fcm', fcmTok(), 'en', 0);
  const held = () => sql("SELECT count(*) AS n FROM devices WHERE player = '" + first.body.id + "'")[0].n;
  let newest;
  for (let i = 1; i < 10; i++) newest = await post('/api/apple', null, await cred({ sub: 'dev.' + t.sub }, null, 'p' + i));
  assert.strictEqual(held(), 1, 'ten sessions keep their devices');
  await reg(newest.body, 'fcm', fcmTok(), 'en', 0);
  await post('/api/apple', null, await cred({ sub: 'dev.' + t.sub }, null, 'p10'));
  assert.strictEqual((await call('GET', '/api/me', first.body)).status, 401);
  assert.strictEqual(held(), 1, 'the eleventh sign-in prunes the oldest session and its device, and only that');
  console.log('a pruned session takes its device with it');

  const g = await guest();
  await call('POST', '/api/daily', g);
  const chips = (await call('GET', '/api/me', g)).body.chips;
  assert.strictEqual((await call('GET', '/api/me', g)).body.apple, false);
  const mine = await cred({}, null, 'l1');
  r = await post('/api/apple/link', g, mine);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.apple, true);
  assert.strictEqual(r.body.chips, chips + 2500, 'linking pays the bonus');
  assert.deepStrictEqual(sql("SELECT delta, ref FROM chip_log WHERE player = '" + g.id + "' AND reason = 'link'"), [{ delta: 2500, ref: 'link:' + sha('apple:' + mine.sub) }]);
  assert.strictEqual(row(g.id).apple_refresh, 'rt.l1');
  assert.strictEqual((await post('/api/apple/link', g, mine)).status, 401);
  const back = await post('/api/apple', null, await cred({ sub: mine.sub }, null, 'l2'));
  assert.strictEqual(back.body.id, g.id);
  r = await post('/api/apple/link', back.body, await cred({ sub: mine.sub }));
  assert.strictEqual(r.status, 200);
  assert.strictEqual(sql("SELECT count(*) AS n FROM chip_log WHERE player = '" + g.id + "' AND reason = 'link'")[0].n, 1, 'linking the same identity again pays nothing');
  r = await post('/api/apple/link', back.body, await cred({}));
  assert.strictEqual(r.status, 409);
  assert.deepStrictEqual(r.body, { k: 'linked' });
  console.log('a guest keeps its chips when linking');

  const other = await guest();
  r = await post('/api/apple/link', other, await cred({ sub: t.sub }));
  assert.strictEqual(r.status, 409);
  assert.deepStrictEqual(r.body, { k: 'taken' });
  assert.strictEqual((await call('GET', '/api/me', other)).body.apple, false);
  const left = (await call('GET', '/api/me', other)).body.chips;
  assert.strictEqual((await post('/api/apple', null, await cred({ sub: t.sub }))).status, 200, 'the app then signs in to the account that has the identity');
  assert.deepStrictEqual([(await call('GET', '/api/me', other)).status, (await call('GET', '/api/me', other)).body.chips], [200, left], 'and the guest is left as it was, its key still good');
  assert.strictEqual((await post('/api/apple/link', null, await cred({ sub: t.sub }))).status, 401);
  console.log('a subject owned by another account is refused, nothing merged');

  const now = Math.floor(Date.now() / 1000);
  const bad = [
    await cred({ aud: 'com.example.other' }), await cred({ iss: 'https://evil.example' }), await cred({ exp: now - 10 }),
    await cred({ nonce: sha('n2') }), await cred({}, pair()), { token: 'x.y.z', nonce: 'n1' }, { token: t.token }, {}
  ];
  for (const b of bad) assert.strictEqual((await call('POST', '/api/apple', null, b)).status, 401, JSON.stringify(b).slice(0, 60));
  const wrong = await cred({});
  assert.strictEqual((await call('POST', '/api/apple', null, { token: wrong.token, nonce: 'n1' })).status, 401);
  const stale = await cred({});
  sql("UPDATE nonces SET exp = 1 WHERE raw = '" + stale.nonce + "'");
  assert.strictEqual((await post('/api/apple', null, stale)).status, 401);
  assert.strictEqual(sql("SELECT count(*) AS n FROM players WHERE apple IN ('" + wrong.sub + "', '" + stale.sub + "')")[0].n, 0);
  console.log('bad audience, issuer, expiry, nonce and signature are refused, a nonce works once');

  const none = await post('/api/apple', null, await cred({}, null, 'bad1'));
  assert.strictEqual(none.status, 200);
  assert.strictEqual(row(none.body.id).apple_refresh, null);
  r = await call('DELETE', '/api/me', none.body);
  assert.strictEqual(r.status, 409);
  assert.strictEqual(r.body.error, 'reauth');
  r = await call('DELETE', '/api/me', none.body, await cred({}, null, 'd1'));
  assert.strictEqual(r.status, 409);
  assert.strictEqual((await call('GET', '/api/me', none.body)).status, 200);
  const sub = row(none.body.id).apple;
  assert.strictEqual((await call('DELETE', '/api/me', none.body, await cred({ sub: sub }, null, 'bad2'))).status, 502);
  assert.strictEqual((await call('GET', '/api/me', none.body)).status, 200);
  assert.strictEqual((await call('DELETE', '/api/me', none.body, await cred({ sub: sub }, null, 'd2'))).status, 200);
  assert.deepStrictEqual(revoked.pop(), { token: 'rt.d2', client: APP });
  assert.strictEqual(sessions(none.body.id), 0);

  assert.strictEqual((await call('DELETE', '/api/me', web.body)).status, 200);
  assert.deepStrictEqual(revoked.pop(), { token: 'rt.w1', client: WEB });
  assert.strictEqual((await call('DELETE', '/api/me', acc)).status, 200);
  assert.deepStrictEqual(revoked.pop(), { token: 'rt.c2', client: APP });
  assert.strictEqual((await call('GET', '/api/me', again.body)).status, 401);
  assert.strictEqual((await call('DELETE', '/api/me', g)).status, 200);
  assert.strictEqual((await call('DELETE', '/api/me', other)).status, 200);
  console.log('deleting an account revokes its Apple token with the client it came from');
  for (const a of burst) await call('DELETE', '/api/me', a.body);
  stub.close();
}

async function googleSignIn() {
  const pair = () => crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const good = signer('google').key;
  const kid = signer('google').kid;
  const jwk = Object.assign(good.publicKey.export({ format: 'jwk' }), { kid: kid, alg: 'RS256', use: 'sig' });
  const stub = fake('google', port('GOOGLE', 8795), (q, r) => r.end(JSON.stringify({ keys: q.url === '/oauth2/v3/certs' ? [jwk] : [] })));
  await stub.listening$;
  const sha = raw => crypto.createHash('sha256').update(raw).digest('hex');
  const WEB = 'web.apps.googleusercontent.com';
  const IOS = 'ios.apps.googleusercontent.com';
  const mint = (o, key) => {
    o = Object.assign({ iss: 'https://accounts.google.com', aud: WEB, exp: Math.floor(Date.now() / 1000) + 600 }, o);
    const head = b64u(JSON.stringify({ alg: 'RS256', kid: kid })) + '.' + b64u(JSON.stringify(o));
    return head + '.' + crypto.sign('RSA-SHA256', Buffer.from(head), (key || good).privateKey).toString('base64url');
  };
  const cred = async (o, key) => {
    o = Object.assign({ sub: '1' + crypto.randomBytes(8).toString('hex') }, o);
    const n = (await call('POST', '/api/google/nonce')).body.nonce;
    return { token: mint(Object.assign({ nonce: sha(n) }, o), key), nonce: n, sub: o.sub };
  };
  const post = (path, acc, c) => call('POST', path, acc, { token: c.token, nonce: c.nonce, born: BORN });
  const row = id => sql("SELECT apple, google FROM players WHERE id = '" + id + "'")[0];

  const t = await cred({});
  let r = await post('/api/google', null, t);
  assert.strictEqual(r.status, 200);
  const acc = r.body;
  const me = (await call('GET', '/api/me', acc)).body;
  assert.strictEqual(me.chips, 7500, 'the start grant and the linking bonus');
  assert.strictEqual(me.google, true);
  assert.strictEqual(me.apple, false);
  assert.deepStrictEqual(row(acc.id), { apple: null, google: t.sub });
  assert.strictEqual((await post('/api/google', null, t)).status, 401);
  const peopleBefore = sql('SELECT count(*) AS n FROM players')[0].n;
  for (const [b, e, s] of [[undefined, 'born', 400], ['2011-02-30', 'born', 400], [bornYoung(), 'young', 403]]) {
    const c = await cred({});
    const x = await call('POST', '/api/google', null, { token: c.token, nonce: c.nonce, born: b });
    assert.deepStrictEqual([x.status, x.body.error], [s, e]);
    assert.strictEqual(sql("SELECT count(*) AS n FROM players WHERE google = '" + c.sub + "'")[0].n, 0);
  }
  assert.strictEqual(sql('SELECT count(*) AS n FROM players')[0].n, peopleBefore);
  const c3 = await cred({ sub: t.sub });
  const x3 = await call('POST', '/api/google', null, { token: c3.token, nonce: c3.nonce, born: bornYoung() });
  assert.deepStrictEqual([x3.status, x3.body.id, sql("SELECT born FROM players WHERE id = '" + acc.id + "'")[0].born], [200, acc.id, BORN]);
  const again = await post('/api/google', null, await cred({ sub: t.sub, iss: 'accounts.google.com' }));
  assert.strictEqual(again.body.id, acc.id);
  assert.notStrictEqual(again.body.secret, acc.secret);
  assert.strictEqual((await call('GET', '/api/me', acc)).status, 200);
  const ios = await post('/api/google', null, await cred({ aud: IOS }));
  assert.strictEqual(ios.status, 200);
  assert.strictEqual((await call('POST', '/api/apple/nonce')).status, 200);
  console.log('google sign-in makes an account, the same subject gets it back, the apple nonce route still works');

  const g = await guest();
  await call('POST', '/api/daily', g);
  const chips = (await call('GET', '/api/me', g)).body.chips;
  assert.strictEqual((await call('GET', '/api/me', g)).body.google, false);
  const mine = await cred({});
  r = await post('/api/google/link', g, mine);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.google, true);
  assert.strictEqual(r.body.chips, chips + 2500, 'linking pays the bonus');
  assert.strictEqual((await post('/api/google/link', g, mine)).status, 401);
  r = await post('/api/google/link', g, await cred({ sub: mine.sub }));
  assert.strictEqual(r.status, 200);
  r = await post('/api/google/link', g, await cred({}));
  assert.strictEqual(r.status, 409);
  assert.deepStrictEqual(r.body, { k: 'linked' });
  const other = await guest();
  r = await post('/api/google/link', other, await cred({ sub: t.sub }));
  assert.strictEqual(r.status, 409);
  assert.deepStrictEqual(r.body, { k: 'taken' });
  assert.strictEqual((await call('GET', '/api/me', other)).body.google, false);
  assert.strictEqual((await post('/api/google/link', null, await cred({}))).status, 401);
  console.log('a guest keeps its chips when linking google, a subject owned by another account is refused');

  // the bonus: once per identity, and it outlives the account
  const refOf = (kind, sub) => 'link:' + crypto.createHash('sha256').update(kind + ':' + sub).digest('hex');
  const paid = acc => sql("SELECT delta, ref FROM chip_log WHERE player = '" + acc.id + "' AND reason = 'link'");
  assert.deepStrictEqual(paid(g), [{ delta: 2500, ref: refOf('google', mine.sub) }], 'one row, even after the same identity was linked again');
  assert.strictEqual((await call('GET', '/api/me', g)).body.linkBonus, 2500, 'the profile says what it is');
  const [x, y] = [await guest(), await guest()];
  const sub = await cred({});
  assert.strictEqual((await post('/api/google/link', x, sub)).status, 200);
  assert.strictEqual(paid(x).length, 1);
  assert.strictEqual((await call('DELETE', '/api/me', x)).status, 200);
  const before = (await call('GET', '/api/me', y)).body.chips;
  r = await post('/api/google/link', y, await cred({ sub: sub.sub }));
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual([r.body.chips, paid(y)], [before, []], 'deleting the account and linking the identity again pays nothing');
  const both = await guest();
  const one = await cred({});
  const racing = await Promise.all([post('/api/google/link', both, one), post('/api/google/link', both, await cred({ sub: one.sub }))]);
  assert.deepStrictEqual(racing.map(c => c.status), [200, 200]);
  assert.strictEqual(paid(both).length, 1, 'two calls fired together pay once');
  const member2 = await member();
  const second = await cred({});
  assert.strictEqual((await post('/api/google/link', member2, second)).status, 200);
  assert.deepStrictEqual(paid(member2), [{ delta: 2500, ref: refOf('google', second.sub) }], 'a second identity on an account pays for itself');

  // the script that records the identities of existing accounts: nothing is paid for them
  const old = 'google-old-' + crypto.randomBytes(4).toString('hex');
  sql("INSERT INTO players (id, secret_hash, name_seed, avatar, chips, created, google) VALUES ('" + crypto.randomBytes(16).toString('hex') + "', '', 1, '0,0,0,0', 0, 0, '" + old + "')");
  const dump = require('os').tmpdir() + '/amk-players-' + crypto.randomBytes(4).toString('hex') + '.json';
  fs.writeFileSync(dump, JSON.stringify([{ results: sql("SELECT apple, google FROM players WHERE google = '" + old + "'") }]));
  const out = execFileSync(process.execPath, [__dirname + '/../scripts/backfill-linked.mjs', dump]).toString().trim();
  fs.unlinkSync(dump);
  assert.strictEqual(out.split(/\r?\n/).length, 1);
  sql(out);
  assert.strictEqual(sql("SELECT hash FROM linked_ids WHERE hash = '" + refOf('google', old).slice(5) + "'").length, 1, 'the script wrote the hash the Worker uses');
  sql("DELETE FROM players WHERE google = '" + old + "'");
  const late = await guest();
  const lateChips = (await call('GET', '/api/me', late)).body.chips;
  r = await post('/api/google/link', late, await cred({ sub: old }));
  assert.deepStrictEqual([r.status, r.body.chips, paid(late)], [200, lateChips, []], 'a backfilled identity pays nothing');
  const kept = 'google-kept-' + crypto.randomBytes(4).toString('hex');
  sql("INSERT INTO players (id, secret_hash, name_seed, avatar, chips, created, google) VALUES ('" + crypto.randomBytes(16).toString('hex') + "', '', 1, '0,0,0,0', 0, 0, '" + kept + "')");
  const back = await post('/api/google', null, await cred({ sub: kept }));
  assert.strictEqual(back.status, 200);
  assert.strictEqual(sql("SELECT hash FROM linked_ids WHERE hash = '" + refOf('google', kept).slice(5) + "'").length, 1, 'signing in an old account records its identity');
  assert.strictEqual((await call('DELETE', '/api/me', back.body)).status, 200);
  const fresh = await guest();
  const freshChips = (await call('GET', '/api/me', fresh)).body.chips;
  r = await post('/api/google/link', fresh, await cred({ sub: kept }));
  assert.deepStrictEqual([r.status, r.body.chips, paid(fresh)], [200, freshChips, []], 'an identity recorded at sign-in pays nothing later');
  console.log('the linking bonus is paid once per identity, whatever happens to the account');

  const now = Math.floor(Date.now() / 1000);
  const bad = [
    await cred({ aud: 'other.apps.googleusercontent.com' }), await cred({ iss: 'https://evil.example' }), await cred({ exp: now - 10 }),
    await cred({ nonce: sha('n2') }), await cred({}, pair()), { token: 'x.y.z', nonce: 'n1' }, { token: t.token }, {}
  ];
  for (const b of bad) assert.strictEqual((await call('POST', '/api/google', null, b)).status, 401, JSON.stringify(b).slice(0, 60));
  const stale = await cred({});
  sql("UPDATE nonces SET exp = 1 WHERE raw = '" + stale.nonce + "'");
  assert.strictEqual((await post('/api/google', null, stale)).status, 401);
  assert.strictEqual(sql("SELECT count(*) AS n FROM players WHERE google = '" + stale.sub + "'")[0].n, 0);
  console.log('bad audience, issuer, expiry, nonce and signature are refused, a nonce works once');

  const ban = await cred({});
  const doomed = (await post('/api/google', null, ban)).body;
  sql("UPDATE players SET banned = 1 WHERE id = '" + doomed.id + "'");
  assert.strictEqual((await post('/api/google', null, await cred({ sub: ban.sub }))).status, 403);
  assert.strictEqual((await call('DELETE', '/api/me', doomed)).status, 200);
  r = await post('/api/google', null, await cred({ sub: ban.sub }));
  assert.deepStrictEqual([r.status, r.body.error], [403, 'banned']);
  assert.strictEqual((await post('/api/google/link', g, await cred({ sub: ban.sub }))).status, 403);
  console.log('a banned google identity cannot sign in or link again, even after the account is deleted');

  assert.strictEqual((await call('DELETE', '/api/me', acc)).status, 200);
  assert.strictEqual((await call('GET', '/api/me', again.body)).status, 401);
  assert.strictEqual(sql("SELECT count(*) AS n FROM players WHERE google = '" + t.sub + "'")[0].n, 0);
  for (const a of [ios.body, g, other]) assert.strictEqual((await call('DELETE', '/api/me', a)).status, 200);
  console.log('deleting a google account needs no token');
  stub.close();
}

// The page that deletes an account from the web signs in with `existing`: that never makes an account, a banned or locked account
// gets a session that deletes and nothing else, and a guest is deleted by support against the code its own Settings shows.
async function deletion() {
  const jwk = kind => Object.assign(signer(kind).key.publicKey.export({ format: 'jwk' }), { kid: signer(kind).kid, alg: 'RS256', use: 'sig' });
  const kids = { apple: signer('apple').kid, google: signer('google').kid };
  const revoked = [];
  const form = req => new Promise(res => { let d = ''; req.on('data', c => { d += c; }); req.on('end', () => res(Object.fromEntries(new URLSearchParams(d)))); });
  const stubs = [
    fake('apple', port('APPLE', 8791), async (q, r) => {
      if (q.url === '/auth/keys') return r.end(JSON.stringify({ keys: [jwk('apple')] }));
      const f = await form(q);
      if (q.url === '/auth/revoke') revoked.push({ token: f.token, client: f.client_id });
      else return r.end(JSON.stringify({ refresh_token: 'rt.' + f.code }));
      r.end('{}');
    }),
    fake('google', port('GOOGLE', 8795), (q, r) => r.end(JSON.stringify({ keys: q.url === '/oauth2/v3/certs' ? [jwk('google')] : [] })))
  ];
  await Promise.all(stubs.map(s => s.listening$));
  const sha = raw => crypto.createHash('sha256').update(raw).digest('hex');
  const mint = (kind, o) => {
    o = Object.assign(kind === 'apple'
      ? { iss: 'https://appleid.apple.com', aud: 'com.aytutuna.amerikano.web' }
      : { iss: 'https://accounts.google.com', aud: 'web.apps.googleusercontent.com' }, { exp: Math.floor(Date.now() / 1000) + 600 }, o);
    const head = b64u(JSON.stringify({ alg: 'RS256', kid: kids[kind] })) + '.' + b64u(JSON.stringify(o));
    return head + '.' + crypto.sign('RSA-SHA256', Buffer.from(head), signer(kind).key.privateKey).toString('base64url');
  };
  // what the page sends: a credential for this identity, and existing on top of it
  const signIn = async (kind, sub, extra) => {
    const n = (await call('POST', '/api/' + kind + '/nonce')).body.nonce;
    return call('POST', '/api/' + kind, null, Object.assign({ token: mint(kind, { sub: sub, nonce: sha(n) }), nonce: n }, extra));
  };
  const sub = () => 'del' + crypto.randomBytes(6).toString('hex');
  const gone = id => sql("SELECT count(*) AS n FROM players WHERE id = '" + id + "'")[0].n === 0;
  const sessions = id => sql("SELECT count(*) AS n FROM sessions WHERE player = '" + id + "'")[0].n;

  // an identity with no account makes nothing, and its nonce is spent
  const people = sql('SELECT count(*) AS n FROM players')[0].n;
  const none = sub();
  const n0 = (await call('POST', '/api/google/nonce')).body.nonce;
  const miss = await call('POST', '/api/google', null, { token: mint('google', { sub: none, nonce: sha(n0) }), nonce: n0, existing: true, born: BORN });
  assert.deepStrictEqual([miss.status, miss.body.error], [404, 'noaccount']);
  const again = await call('POST', '/api/google', null, { token: mint('google', { sub: none, nonce: sha(n0) }), nonce: n0, born: BORN });
  assert.strictEqual(again.status, 401, 'the nonce is gone');
  const apple0 = await signIn('apple', sub(), { existing: true, born: BORN });
  assert.deepStrictEqual([apple0.status, apple0.body.error], [404, 'noaccount']);
  assert.strictEqual(sql('SELECT count(*) AS n FROM players')[0].n, people, 'nothing was made');
  assert.strictEqual(sql("SELECT count(*) AS n FROM players WHERE google = '" + none + "'")[0].n, 0);

  // an account that exists gets a session, and the session deletes it (Google keeps no token)
  const gsub = sub();
  const made = (await signIn('google', gsub, { born: BORN })).body;
  const web = await signIn('google', gsub, { existing: true });
  assert.deepStrictEqual([web.status, web.body.id], [200, made.id]);
  assert.strictEqual(sessions(made.id), 2);
  assert.strictEqual((await call('DELETE', '/api/me', web.body)).status, 200);
  assert(gone(made.id));
  assert.strictEqual(sessions(made.id), 0);

  // an Apple account the server holds no token for: the page's code is exchanged on the way in, so no second sign-in is asked for
  const asub = sub();
  const am = (await signIn('apple', asub, { code: 'first', born: BORN })).body;
  sql("UPDATE players SET apple_refresh = NULL WHERE id = '" + am.id + "'");
  const aweb = await signIn('apple', asub, { existing: true, code: 'web1' });
  assert.strictEqual(aweb.status, 200);
  assert.strictEqual((await call('DELETE', '/api/me', aweb.body)).status, 200);
  assert.deepStrictEqual(revoked.pop(), { token: 'rt.web1', client: 'com.aytutuna.amerikano.web' });
  assert(gone(am.id));
  console.log('deletion: an existing sign-in makes nothing, and the session it gives deletes the account');

  // banned and locked accounts get the session, which works for the deletion only
  const bsub = sub();
  const ban = (await signIn('google', bsub, { born: BORN })).body;
  sql("UPDATE players SET banned = 1 WHERE id = '" + ban.id + "'");
  assert.strictEqual((await signIn('google', bsub, { born: BORN })).body.error, 'banned', 'a plain sign-in is still refused');
  const bs = await signIn('google', bsub, { existing: true });
  assert.strictEqual(bs.status, 200);
  for (const [m, path] of [['GET', '/api/me'], ['POST', '/api/daily'], ['GET', '/api/me/code'], ['GET', '/api/shop'], ['POST', '/api/name']]) {
    const x = await call(m, path, bs.body, m === 'POST' ? {} : undefined);
    assert.deepStrictEqual([path, x.status, x.body.error], [path, 403, 'banned']);
  }
  assert.strictEqual((await call('DELETE', '/api/me', bs.body)).status, 200);
  assert(gone(ban.id));
  assert.strictEqual(sql("SELECT count(*) AS n FROM kept_ids WHERE player = '" + ban.id + "'")[0].n, 1, 'the rows of the ban are kept as for any deletion');
  assert.strictEqual(sql("SELECT count(*) AS n FROM kept WHERE player = '" + ban.id + "'")[0].n, 1);
  assert.strictEqual((await signIn('google', bsub, { born: BORN })).body.error, 'banned', 'and the identity still cannot start over');
  assert.strictEqual((await signIn('google', bsub, { existing: true })).status, 404, 'but there is no account left to delete');
  const lsub = sub();
  const lock = (await signIn('google', lsub, { born: BORN })).body;
  sql('UPDATE players SET locked = ' + Date.now() + " WHERE id = '" + lock.id + "'");
  assert.strictEqual((await signIn('google', lsub, { born: BORN })).body.error, 'locked');
  const ls = await signIn('google', lsub, { existing: true });
  assert.strictEqual((await call('GET', '/api/me', ls.body)).body.error, 'locked');
  assert.strictEqual((await call('DELETE', '/api/me', ls.body)).status, 200);
  assert(gone(lock.id));
  console.log('deletion: a banned or locked account deletes itself and does nothing else');
  stubs.forEach(s => s.close());

  // a guest: the code is the one this session's hash gives, and support deletes against it
  const g = await guest();
  const code = (await call('GET', '/api/me/code', g)).body.code;
  assert.strictEqual((await call('GET', '/api/me/code')).status, 401);
  assert(/^[0-9a-f]{10}$/.test(code));
  assert.strictEqual(code, sha('delete:' + sha(g.secret)).slice(0, 10));
  assert.strictEqual((await call('GET', '/api/me/code', g)).body.code, code, 'it does not change');
  const del = (body, ip) => adm('POST', 'delete', ADMIN, body, ip || '10.9.7.1');
  assert.strictEqual((await adm('POST', 'delete', null, { id: g.id, code }, '10.9.7.1')).status, 401);
  assert.strictEqual((await del({ id: 'x', code })).status, 404);
  assert.strictEqual((await del({ id: 'f'.repeat(32), code })).status, 404);
  for (const wrong of [undefined, '', 'abc', '0'.repeat(10), code.slice(0, 9), 7]) assert.strictEqual((await del({ id: g.id, code: wrong })).status, 403, 'code ' + wrong);
  assert.strictEqual((await call('GET', '/api/me', g)).status, 200, 'nothing was deleted');
  // a second session of the account has its own code, and either one works
  const other = crypto.randomBytes(32).toString('hex');
  sql("INSERT INTO sessions (player, secret_hash, created) VALUES ('" + g.id + "', '" + sha(other) + "', " + Date.now() + ')');
  const g2 = Object.assign({}, g, { secret: other });
  assert.notStrictEqual((await call('GET', '/api/me/code', g2)).body.code, code);

  // the same rows go as for a self-deletion: every table that names a player holds nothing for either
  const [x, y, z] = [await member(), await member(), await member()];
  await befriend(x, z);
  await befriend(y, z);
  for (const a of [x, y]) {
    sql("INSERT INTO token_log (player, delta, reason, at) VALUES ('" + a.id + "', 5, 'test', " + Date.now() + ')');
    sql("INSERT INTO owned (player, item, at) VALUES ('" + a.id + "', 'x', " + Date.now() + ')');
    sql("INSERT INTO messages (sender, recipient, text, at) VALUES ('" + a.id + "', '" + z.id + "', 'hi', " + Date.now() + ')');
    sql("INSERT INTO active (player, day) VALUES ('" + a.id + "', 1)");
  }
  const cols = sql("SELECT m.name AS t, p.name AS c FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.type = 'table' AND p.name IN ('player', 'a', 'b', 'sender', 'recipient', 'reporter', 'reported', 'id') AND m.name NOT IN ('personas', 'admin_log', 'sqlite_sequence')");
  // one statement, since the database takes only a few terms in a compound select
  const left = id => {
    const [row] = sql('SELECT ' + cols.map((k, i) => '(SELECT count(*) FROM ' + k.t + ' WHERE ' + k.c + " = '" + id + "') AS c" + i).join(', '));
    return cols.map((k, i) => [k.t + '.' + k.c, row['c' + i]]).filter(r => r[1]);
  };
  assert(left(x.id).length > 5, 'there is something to delete: ' + JSON.stringify(left(x.id)));
  assert.strictEqual((await call('DELETE', '/api/me', x)).status, 200);
  const need = await del({ id: y.id, code: 'x' }, '10.9.7.2');
  assert.deepStrictEqual([need.status, need.body.error], [400, 'confirm'], 'a signed-in account needs support to confirm');
  assert.strictEqual((await del({ id: y.id, confirm: true }, '10.9.7.2')).status, 200);
  assert.deepStrictEqual([left(x.id), left(y.id)], [[], []]);
  assert(gone(y.id));
  assert.strictEqual((await del({ id: g.id, code: (await call('GET', '/api/me/code', g2)).body.code }, '10.9.7.2')).status, 200, 'the code of any session works');
  assert(gone(g.id));
  assert.strictEqual((await call('GET', '/api/me', g)).status, 401);
  const logged = sql("SELECT who, detail FROM admin_log WHERE action = 'delete' AND target IN ('" + g.id + "', '" + y.id + "') ORDER BY id").map(r => [r.who, JSON.parse(r.detail).by]);
  assert.deepStrictEqual(logged, [['admin', 'support'], ['admin', 'code']]);
  console.log('deletion: support deletes a guest against its code and a signed-in account on its confirmation, with the same rows gone as a self-deletion');

  // a request or order from an authority is only written down
  const ord = (body, ip) => adm('POST', 'order', ADMIN, body, ip || '10.9.7.3');
  for (const bad of [{}, { authority: 'BTK', asked: 'remove a post' }, { authority: ' ', asked: 'x', done: 'y' }, { authority: 'BTK', asked: 'x', done: 'y', date: '29.11.2026' }, { authority: 'BTK', asked: 'x', done: 'y', date: 5 }]) {
    assert.strictEqual((await ord(bad)).status, 400, JSON.stringify(bad));
  }
  assert.strictEqual((await adm('POST', 'order', 'wrong', { authority: 'a', asked: 'b', done: 'c' }, '10.9.7.3')).status, 401);
  assert.strictEqual((await ord({ authority: 'Istanbul court', asked: 'remove a name', done: 'name changed', date: '2026-11-20', id: z.id })).status, 200);
  assert.strictEqual((await ord({ authority: 'a parent', asked: 'remove a message', done: 'message deleted' })).status, 200);
  const rows = sql("SELECT who, target, detail FROM admin_log WHERE action = 'order' ORDER BY id").map(r => [r.who, r.target, JSON.parse(r.detail)]);
  assert.deepStrictEqual(rows[0], ['admin', z.id, { date: '2026-11-20', authority: 'Istanbul court', asked: 'remove a name', done: 'name changed' }]);
  assert.deepStrictEqual([rows[1][1], rows[1][2].date], [null, new Date().toISOString().slice(0, 10)], 'the date defaults to today');
  assert.strictEqual((await call('DELETE', '/api/me', z)).status, 200);
  console.log('deletion: an order or request is logged with its date, who asked, what for and what was done');
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const WEEK = () => Math.floor((Date.now() - 4 * 86400000) / (7 * 86400000));
const who = acc => "'" + acc.id + "'";

// two humans in a private room; begin() starts it
async function pair(n, games, accs, stake = 100) {
  const accA = accs ? accs[0] : await member();
  const accB = accs ? accs[1] : await member();
  if (stake) link(accA, accB);
  const a = client('/ws/new');
  await a.ready;
  a.send({ t: 'create', auth: accA.auth, players: n, games: games, stake: stake });
  const ja = await a.next(m => m.t === 'joined');
  const b = client('/ws/' + ja.code);
  await b.ready;
  b.send({ t: 'join', auth: accB.auth });
  const jb = await b.next(m => m.t === 'joined');
  return { accA, accB, a, b, ja, jb, code: ja.code };
}

async function begin(g) {
  const sa = g.a.next(m => m.t === 'state');
  const sb = g.b.next(m => m.t === 'state');
  // a refusal (held, host, elsewhere) shows as itself, not as a missing state
  const no = g.a.next(m => m.t === 'error').then(m => { throw new Error('start refused: ' + m.k); });
  no.catch(() => {});
  g.a.send({ t: 'start' });
  return Promise.race([Promise.all([sa, sb]), no]);
}

// What a guest cannot do on the social side, what stays open to it, and what happens to rows a guest had before.
async function guests() {
  const g = await guest();
  const [m, n] = [await member(), await member()];
  const gone = k => (k.status === 403 ? k.body.error : k.status);

  // friend tables: none for a guest, one for nothing is open to any signed-in account
  const make = async (acc, stake) => {
    const c = client('/ws/new');
    await c.ready;
    const r = c.next(m => m.t === 'joined' || m.t === 'error');
    c.send({ t: 'create', auth: acc.auth, players: 3, games: 3, stake: stake });
    const x = await r;
    c.ws.close();
    return x;
  };
  assert.strictEqual((await make(g, 0)).k, 'guest', 'a guest cannot make a table for nothing');
  assert.strictEqual((await make(m, 0)).t, 'joined', 'a new signed-in account can, with no level and no public matches');
  assert.strictEqual((await make(m, 10)).k, 'games', 'a stake still has its gates');
  console.log('guests: no friend table, not even for nothing');

  // the friend routes are closed to a guest
  assert.strictEqual(gone(await call('GET', '/api/friends', g)), 'guest');
  assert.strictEqual(gone(await call('POST', '/api/friend', g, { id: m.id })), 'guest');
  assert.strictEqual(gone(await call('DELETE', '/api/friend/' + m.id, g)), 'guest');
  assert.strictEqual(gone(await call('POST', '/api/dm', g, { to: m.id, text: 'hi' })), 'guest');
  assert.strictEqual(gone(await call('GET', '/api/dm/' + m.id, g)), 'guest');
  // and what is meant for safety or for looking stays open
  assert.strictEqual((await call('POST', '/api/block/' + m.id, g)).status, 200, 'a guest can block');
  assert.strictEqual((await call('DELETE', '/api/block/' + m.id, g)).status, 200);
  assert.strictEqual((await call('POST', '/api/report', g, { pid: m.id, ctx: 'profile', text: 'rude' })).status, 200, 'and report');
  assert.strictEqual((await call('GET', '/api/top', g)).status, 200);
  assert.strictEqual((await call('GET', '/api/player/' + m.id, g)).body.rel, 'none');
  console.log('guests: the friend routes are closed, blocking, reporting and the boards are not');

  // a friend who writes to a guest is told no, and nothing is rung
  const rows = sql("SELECT count(*) AS n FROM push_log WHERE target = '" + g.id + "'");
  sql("INSERT INTO friends (a, b, state) VALUES ('" + m.id + "', '" + g.id + "', 'friend'), ('" + g.id + "', '" + m.id + "', 'friend')");
  const dm = await call('POST', '/api/dm', m, { to: g.id, text: 'hello' });
  assert.deepStrictEqual([dm.status, dm.body.error], [403, 'nodm'], 'an old friendship does not reach a guest');
  assert.strictEqual((await call('GET', '/api/dm/' + g.id, m)).status, 403);
  assert.strictEqual((await call('GET', '/api/player/' + g.id, m)).body.rel, 'none', 'the guest is a stranger');
  assert.deepStrictEqual((await call('GET', '/api/friends', m)).body.friends, [], 'and is not in the list');
  assert.deepStrictEqual(sql("SELECT count(*) AS n FROM push_log WHERE target = '" + g.id + "'"), rows, 'no push goes to a guest');

  // a request to a guest gets the answer any request gets, and waits
  const same = await call('POST', '/api/friend', m, { id: n.id });
  sql("DELETE FROM friends WHERE a IN ('" + m.id + "', '" + g.id + "') AND state = 'friend'");
  const ask = await call('POST', '/api/friend', m, { id: g.id });
  assert.deepStrictEqual([ask.status, ask.body], [same.status, same.body], 'the sender cannot tell');
  assert.strictEqual(sql("SELECT count(*) AS n FROM friends WHERE a = '" + m.id + "' AND b = '" + g.id + "' AND state = 'req'")[0].n, 1);
  assert.deepStrictEqual((await call('GET', '/api/friends', m)).body.outgoing.map(x => x.id), [n.id], 'it is not listed while the guest is one');
  assert.deepStrictEqual(sql("SELECT count(*) AS n FROM push_log WHERE target = '" + g.id + "'"), rows);

  // the day the guest signs in the rows are there
  sql("UPDATE players SET apple = 'test-' || id WHERE id = '" + g.id + "'");
  assert.deepStrictEqual((await call('GET', '/api/friends', g)).body.incoming.map(x => x.id), [m.id], 'the request is waiting');
  assert.strictEqual((await call('GET', '/api/player/' + g.id, m)).body.rel, 'sent');
  console.log('guests: nothing reaches a guest, and what was kept for it is there once it signs in');
}

async function friendRules() {
  const [a, b, c, d] = [await member(), await member(), await member(), await member()];
  const list = async acc => (await call('GET', '/api/friends', acc)).body;
  const ids = xs => xs.map(x => x.id);
  const rows = (x, y) => sql('SELECT count(*) AS n FROM friends WHERE (a = ' + who(x) + ' AND b = ' + who(y) + ') OR (a = ' + who(y) + ' AND b = ' + who(x) + ')')[0].n;
  assert.strictEqual((await call('POST', '/api/friend', a, { id: a.id })).status, 400);
  assert.strictEqual((await call('POST', '/api/friend', a, { id: 'x' })).status, 400);
  assert.strictEqual((await call('POST', '/api/friend', a, { id: '0'.repeat(32) })).status, 404);
  assert.strictEqual((await call('GET', '/api/friends')).status, 401);
  assert.strictEqual((await call('POST', '/api/friend', a, { id: b.id })).status, 200);
  assert.strictEqual((await call('POST', '/api/friend', a, { id: b.id })).status, 200);
  assert.deepStrictEqual(ids((await list(a)).outgoing), [b.id]);
  assert.deepStrictEqual(ids((await list(b)).incoming), [a.id]);
  assert.strictEqual((await list(a)).friends.length, 0);
  assert.strictEqual(rows(a, b), 1, 'asking twice keeps one row');
  assert.strictEqual((await call('POST', '/api/friend', b, { id: a.id })).status, 200);
  assert.deepStrictEqual(ids((await list(a)).friends), [b.id]);
  assert.deepStrictEqual(ids((await list(b)).friends), [a.id]);
  assert.strictEqual((await list(b)).incoming.length, 0);
  const prof = (await call('GET', '/api/player/' + b.id, a)).body;
  assert.strictEqual(prof.rel, 'friend');
  assert.strictEqual(prof.games, 0);
  assert.strictEqual('chips' in prof, false, 'the public profile shows no chips');
  assert.strictEqual((await call('GET', '/api/player/' + a.id, a)).body.rel, 'you');
  console.log('friends: request, accept, public profile');

  await call('DELETE', '/api/friend/' + a.id, b);
  assert.strictEqual(rows(a, b), 0, 'either side can remove a friend');
  await call('POST', '/api/friend', a, { id: b.id });
  await call('DELETE', '/api/friend/' + a.id, b);
  assert.strictEqual((await list(a)).outgoing.length, 0, 'a declined request is gone');
  await call('POST', '/api/friend', a, { id: b.id });
  await call('POST', '/api/friend', b, { id: a.id });

  await call('POST', '/api/block/' + b.id, a);
  assert.strictEqual((await list(a)).friends.length, 0, 'blocking ends the friendship');
  assert.deepStrictEqual(ids((await list(a)).blocked), [b.id]);
  assert.strictEqual((await list(b)).blocked.length, 0, 'the blocked player is not told');
  assert.strictEqual((await call('POST', '/api/friend', b, { id: a.id })).status, 200, 'the blocked player is not told');
  assert.strictEqual((await list(a)).incoming.length, 0, 'and nothing reaches the blocker');
  assert.strictEqual((await call('POST', '/api/friend', a, { id: b.id })).status, 403);
  assert.strictEqual((await call('GET', '/api/player/' + a.id, b)).body.rel, 'none');
  await call('DELETE', '/api/block/' + b.id, a);
  assert.strictEqual((await call('POST', '/api/friend', b, { id: a.id })).status, 200);
  sql("INSERT INTO friends (a, b, state) VALUES (" + who(a) + ", " + who(b) + ", 'req')");
  assert.strictEqual((await call('POST', '/api/friend', a, { id: b.id })).status, 200);
  assert.strictEqual(rows(a, b), 1, 'requests that crossed become one friendship');
  assert.deepStrictEqual(ids((await list(a)).friends), [b.id]);
  console.log('friends: remove, decline, block stops requests, unblock, crossed requests');

  sql("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 199) INSERT INTO friends (a, b, state) SELECT " + who(c) + ", substr('00000000000000000000000000000000' || i, -32), 'friend' FROM n");
  assert.strictEqual((await call('POST', '/api/friend', c, { id: d.id })).status, 200, 'the 200th is allowed');
  assert.strictEqual((await call('POST', '/api/friend', c, { id: a.id })).status, 409, 'the 201st is not');
  console.log('friends: capped at 200');

  assert.strictEqual((await call('DELETE', '/api/me', b)).status, 200);
  assert.strictEqual((await list(a)).incoming.length, 0, 'a deleted account leaves no requests');
  assert.strictEqual(rows(a, b), 0);
}

async function chat() {
  const g = await pair(3, 3);
  const [sa, sb] = await begin(g);
  assert.strictEqual(sa.players[0].pid, g.accA.id);
  assert.strictEqual(sb.players[0].pid, g.accB.id);
  assert.strictEqual(sa.players.filter(p => p.pid).length, 3);
  assert.strictEqual(sa.players.filter(p => personaIds([p.pid])).length, 1);
  const got = [];
  const seatA = sb.players.findIndex(p => p.pid === g.accA.id);
  g.b.handlers.push(m => { if (m.t === 'said' && m.p === seatA) got.push(m); });
  const mine = g.a.next(m => m.t === 'said' && m.p === 0);
  g.a.send({ t: 'say', k: 'nope' });
  g.a.send({ t: 'say', k: 'hello' });
  const e = await mine;
  assert.deepStrictEqual([e.p, e.k], [0, 'hello']);
  await sleep(200);
  assert.strictEqual(got.length, 1, 'an unknown phrase is dropped');
  assert.deepStrictEqual([got[0].p, got[0].k], [seatA, 'hello'], 'the other player sees the seat as theirs');
  g.a.send({ t: 'say', k: 'smile' });
  for (let i = 0; i < 6; i++) g.a.send({ t: 'say', k: 'luck' });
  await sleep(500);
  assert.strictEqual(got.length, 3, 'a burst of 3 passes, the rest is dropped: ' + got.length);
  console.log('chat: relayed with the seat rotated, unknown keys and floods dropped');
  g.a.ws.close();
  g.b.ws.close();
}

async function words() {
  const { mask, clean, typed, contact, LANGS } = await import('../src/filter.js');
  for (const [from, to] of [['You are a Fuck', 'You are a ****'], ['what the sh1t', 'what the ****'], ['FUUUUCK you', '******* you'], ['ŞİKTİR git', '****** git'],
    ['a$$hole', '*******'], ['Scheiße', '*******'], ['ПИЗДЕЦ тут', '****** тут'], ['хуй тебе', '*** тебе'], ['كسمك', '****'], ['씨발 뭐야', '** 뭐야'], ['他妈的真烦', '***真烦']]) {
    assert.strictEqual(mask(from, LANGS), to, from);
  }
  for (const ok of ['I got a pass at the class', 'Scunthorpe assess classic', 'send pic', 'Amina says hi', 'as is', 'sikayet var', 'I have 500 chips and 2500', 'やくそく', 'go to the park.']) {
    assert.strictEqual(mask(ok), ok, ok);
  }
  // contact details are only flagged, never changed
  for (const from of ['visit www.evil.com now', 'mail bob@mail.com ok', 'call 416-555-1234 now', '(555) 123-4567', '+90 (532) 123 45 67', '555/123/4567', 'call 416.555.1234.',
    'ｗｗｗ．ｅｘａｍｐｌｅ．ｃｏｍ', 'example。com ok', 'see foo.xyz/a', 'add @bobby now', 'a@b.com', 'go to x.de now']) {
    assert.strictEqual(contact(from), true, from);
    assert.strictEqual(mask(from), from.normalize('NFKC'), from);
  }
  for (const ok of ['12.500.000 chips', 'I have 1,250,000 chips', 'pay 25.000 now', 'I have 500 chips and 2500', 'me @ home', 'so e.g. this', 'go to the park.', 'sık sık']) {
    assert.strictEqual(contact(ok), false, ok);
  }
  for (const ok of ['Fukuoka', 'sık sık', 'siktir git', 'the pede']) assert.strictEqual(mask(ok), ok, ok);
  assert.strictEqual(typed('f\u00adu\u2060c\ufe0fk exam\u00adple.com', 120), '**** example.com', 'format characters do not hide a word');
  assert.strictEqual(contact(clean('exam\u00adple\u2060.com', 120)), true, 'nor a link');
  assert.strictEqual(mask('siktir git', ['tr']), '****** git', 'a language list applies when that language is in play');
  assert.strictEqual(mask('on pede', ['pt']), 'on pede');
  assert.strictEqual(mask('on pede', ['fr']), 'on ****');
  assert.strictEqual(mask('kurwa mac', ['pl', 'tr']), '***** mac');
  assert.strictEqual(clean('  a\x00b\x07 \n\t c  ', 120), 'ab c');
  assert.strictEqual(clean('x'.repeat(200), 120).length, 120);
  assert.strictEqual(clean(5, 120), '');
  console.log('filter: case, accents, look-alikes, repeats, words masked, contact details only flagged, amounts left alone');
}

async function talk() {
  const g = await pair(3, 3);
  const out = await pair(3, 3);
  const [sa, sb] = await begin(g);
  await begin(out);
  const seatA = sb.players.findIndex(p => p.pid === g.accA.id);
  const seatB = sa.players.findIndex(p => p.pid === g.accB.id);
  const line = (c, from) => c.next(m => m.t === 'typed' && m.p === from);
  const heard = [];
  for (const c of [out.a, out.b]) c.handlers.push(m => { if (m.t === 'typed') heard.push(m); });
  const atB = line(g.b, seatA);
  const own = line(g.a, 0);
  g.a.send({ t: 'text', x: '  hello\x00 there\n\n  all   ' + 'x'.repeat(200) });
  const e = await atB;
  assert.strictEqual(e.x.length, 120, 'cut to 120 characters');
  assert(e.x.startsWith('hello there all x'), 'control characters dropped and whitespace collapsed: ' + e.x);
  assert.strictEqual((await own).x, e.x, 'the sender sees it too');
  g.a.send({ t: 'text', x: 'ok ' });
  assert.strictEqual((await line(g.b, seatA)).x, 'ok');
  g.a.send({ t: 'text', x: '   ' });
  g.a.send({ t: 'text', x: 5 });
  g.a.send({ t: 'text' });
  await sleep(300);
  assert.deepStrictEqual(heard, [], 'another table hears nothing');
  console.log('table chat: reaches the table, trimmed, cleaned and cut; nothing for other tables or empty text');

  await sleep(4100);
  const tail = 'you sh1t, see www.example.com or mail me@x.org';
  const ask = g.a.next(m => m.t === 'confirm');
  const early = [];
  g.b.handlers.push(m => { if (m.t === 'typed') early.push(m); });
  g.a.send({ t: 'text', x: tail });
  assert.strictEqual((await ask).k, 'contact', 'contact details need a yes first');
  await sleep(300);
  assert.deepStrictEqual(early, [], 'and nothing is delivered before it');
  const masked = line(g.b, seatA);
  g.a.send({ t: 'text', x: tail, ok: true });
  const shown = await masked;
  assert.deepStrictEqual([shown.x, shown.c], ['you ****, see www.example.com or mail me@x.org', true], 'words masked, contact details kept and flagged');
  console.log('table chat: filtered, and contact details confirmed then delivered with a flag');

  // a burst of 3, then one every 2 seconds; phrases have a budget of their own
  const flood = await pair(3, 3);
  await begin(flood);
  const got = [];
  flood.b.handlers.push(m => { if (m.t === 'typed') got.push(m.x); });
  for (let i = 0; i < 8; i++) flood.a.send({ t: 'text', x: 'n' + i });
  flood.a.send({ t: 'say', k: 'hello' });
  const said = flood.b.next(m => m.t === 'said');
  await said;
  await sleep(400);
  assert.deepStrictEqual(got, ['n0', 'n1', 'n2'], 'the rate limit keeps the first three');
  console.log('table chat: rate limited, phrases unaffected');
  flood.a.ws.close();
  flood.b.ws.close();

  // a player who reconnects gets the recent lines back, marked old
  const jb = g.jb;
  g.b.ws.close();
  await sleep(200);
  const b2 = client('/ws/' + g.code);
  await b2.ready;
  const old = [];
  b2.handlers.push(m => { if (m.t === 'typed') old.push(m); });
  b2.send({ t: 'join', token: jb.token });
  await b2.next(m => m.t === 'state');
  await sleep(400);
  assert.strictEqual(old.length, 3, 'three lines kept');
  assert(old.every(m => m.old && m.p === seatA));
  assert.deepStrictEqual([old[2].x, old[2].c], ['you ****, see www.example.com or mail me@x.org', true]);
  assert.strictEqual(old[0].c, false, 'a plain line carries no flag');
  console.log('table chat: recent lines replayed on rejoin');

  // a block hides typed chat both ways
  await call('POST', '/api/block/' + g.accB.id, g.accA);
  await sleep(2100);
  const mineA = line(g.a, 0);
  const mineB = line(b2, 0);
  const lost = [];
  g.a.handlers.push(m => { if (m.t === 'typed' && m.p === seatB) lost.push(m); });
  b2.handlers.push(m => { if (m.t === 'typed' && m.p === seatA) lost.push(m); });
  g.a.send({ t: 'text', x: 'blocked one' });
  b2.send({ t: 'text', x: 'blocked two' });
  assert.strictEqual((await mineA).x, 'blocked one');
  assert.strictEqual((await mineB).x, 'blocked two');
  await sleep(400);
  assert.deepStrictEqual(lost, [], 'neither side sees the other');
  const b3 = client('/ws/' + g.code);
  await b3.ready;
  const again = [];
  b3.handlers.push(m => { if (m.t === 'typed') again.push(m); });
  b3.send({ t: 'join', token: jb.token });
  await b3.next(m => m.t === 'state');
  await sleep(400);
  assert.deepStrictEqual(again.map(m => m.x), ['blocked two'], 'the replay leaves out a blocked sender');
  console.log('table chat: a block hides typed lines both ways, live and replayed');
  for (const c of [g.a, g.b, b2, b3, out.a, out.b]) c.ws.close();
}

async function tongues() {
  const g = await pair(3, 3);
  const [sa, sb] = await begin(g);
  const seatA = sb.players.findIndex(p => p.pid === g.accA.id);
  const seatB = sa.players.findIndex(p => p.pid === g.accB.id);
  assert.strictEqual((await call('POST', '/api/lang', g.accA, { lang: 'xx' })).status, 400);
  assert.strictEqual((await call('POST', '/api/lang', g.accA, {})).status, 400);
  assert.strictEqual((await call('POST', '/api/lang', g.accA, { lang: 'en' })).body.lang, 'en');
  assert.strictEqual((await call('POST', '/api/lang', g.accB, { lang: 'tr' })).body.lang, 'tr');
  // English only checks English; a Turkish reader or sender brings the Turkish list in
  const atB = g.b.next(m => m.t === 'typed' && m.p === seatA);
  const mine = g.a.next(m => m.t === 'typed' && m.p === 0);
  g.a.send({ t: 'text', x: 'siktir git' });
  assert.strictEqual((await atB).x, '****** git', 'the Turkish reader gets it masked');
  assert.strictEqual((await mine).x, 'siktir git', 'the English sender sees their own line');
  const atA = g.a.next(m => m.t === 'typed' && m.p === seatB);
  g.b.send({ t: 'text', x: 'siktir git' });
  assert.strictEqual((await atA).x, '****** git', 'a Turkish sender is masked for everyone');
  console.log('languages: table lines are masked per reader with the sender language and their own');

  await befriend(g.accA, g.accB);
  const dm = (from, to) => call('POST', '/api/dm', from, { to: to.id, text: 'siktir git' });
  assert.strictEqual((await dm(g.accA, g.accB)).body.message.text, '****** git');
  const c = await member();
  await befriend(g.accA, c);
  assert.strictEqual((await dm(g.accA, c)).body.message.text, 'siktir git', 'two English players share no Turkish list');
  g.a.ws.close();
  g.b.ws.close();
  console.log('languages: private messages are masked for the pair');
}

async function gifts() {
  const g = await pair(3, 3);
  await begin(g);
  const sent = [];
  g.b.handlers.push(m => { if (m.t === 'gifted') sent.push(m); });
  const chips = async acc => (await call('GET', '/api/me', acc)).body.chips;
  assert.strictEqual(await chips(g.accA), 4775);
  const seen = g.a.next(m => m.t === 'gifted');
  const bank = g.a.next(m => m.t === 'state' && m.players[0].bank === 4725);
  g.a.send({ t: 'gift', to: 1, k: 'tea' });
  const e = await seen;
  assert.deepStrictEqual([e.from, e.to, e.k, e.fx], [0, 1, 'tea', undefined]);
  await bank;
  await sleep(100);
  // B sits after A, so B counts A as the last seat and itself as 0
  assert.deepStrictEqual([sent[0].from, sent[0].to], [2, 0], 'the target sees the gift as sent to them');
  assert.strictEqual(await chips(g.accA), 4725);
  assert.strictEqual(await chips(g.accB), 4775, 'nobody receives the chips');
  assert.deepStrictEqual(sql('SELECT delta, reason FROM chip_log WHERE player = ' + who(g.accA) + " AND reason = 'gift'"), [{ delta: -50, reason: 'gift' }]);
  console.log('gift: 50 chips charged once, shown to both, not paid to the target');

  g.a.send({ t: 'gift', to: 0, k: 'tea' });
  g.a.send({ t: 'gift', to: 3, k: 'tea' });
  g.a.send({ t: 'gift', to: 1, k: 'gold' });
  await sleep(300);
  assert.strictEqual(sent.length, 1, 'self, out of range and unknown gifts are dropped');
  assert.strictEqual(await chips(g.accA), 4725);
  // the season gift animation is not worn: owning it is enough, and the whole table sees it
  sql('INSERT INTO owned (player, item, at) VALUES (' + who(g.accA) + ", 'gift-s1', 1)");
  const bot = g.a.next(m => m.t === 'gifted' && m.to === 2);
  const fx = g.b.next(m => m.t === 'gifted' && m.to === 1);
  g.a.send({ t: 'gift', to: 2, k: 'tea' });
  assert.strictEqual((await bot).fx, 'gift-s1');
  assert.strictEqual((await fx).fx, 'gift-s1', 'the other players see the effect too');
  assert.strictEqual(await chips(g.accA), 4675, 'a bot seat is charged too');

  await sleep(2100);
  await call('POST', '/api/block/' + g.accB.id, g.accA);
  const no = g.a.next(m => m.t === 'error');
  g.a.send({ t: 'gift', to: 1, k: 'tea' });
  assert.strictEqual((await no).k, 'blocked');
  await call('DELETE', '/api/block/' + g.accB.id, g.accA);
  sql('UPDATE players SET chips = 40 WHERE id = ' + who(g.accA));
  const poor = g.a.next(m => m.t === 'error');
  g.a.send({ t: 'gift', to: 1, k: 'tea' });
  assert.strictEqual((await poor).k, 'broke');
  assert.strictEqual(await chips(g.accA), 40);
  console.log('gift: refused to a player who blocked the sender, refused when poor');
  g.a.ws.close();
  g.b.ws.close();
}

// a join as a player the table has not admitted: the dev server's let-through is switched off
async function tryJoin(code, acc) {
  const c = client('/ws/' + code);
  await c.ready;
  const e = c.next(m => m.t === 'error' || m.t === 'joined');
  c.send({ t: 'join', auth: acc.auth, pass: false });
  const m = await e;
  return [m.k || m.t, c];
}

// a seat through the hub by code
async function sitBy(acc, code) {
  const h = await hub(acc);
  const e = h.next(m => m.t === 'error' || m.t === 'seated');
  h.send({ t: 'sit', code: code });
  const m = await e;
  h.ws.close();
  return m.k || m.t;
}

// who may sit at a friend table: the host, a friend a seated player invited (the app open or closed), and nobody else
async function invites() {
  const g = await pair(5, 5);
  const [f, p, u, v, n] = [link(await member()), link(await member()), link(await member()), link(await member()), await member()];
  for (const y of [f, p, u, v]) await befriend(g.accA, y);
  const hf = await hub(f);
  const hu = await hub(u);
  const fl = (await call('GET', '/api/friends', g.accA)).body.friends;
  assert.deepStrictEqual(fl.map(y => y.id).sort(), [f.id, p.id, u.id, v.id].sort());
  assert.deepStrictEqual(fl.find(y => y.id === f.id).at, { w: 'lobby' });
  hf.send({ t: 'at', at: 'training' });
  await sleep(100);
  assert.deepStrictEqual((await call('GET', '/api/friends', g.accA)).body.friends.find(y => y.id === f.id).at, { w: 'training' });

  sql('UPDATE players SET chips = 500 WHERE id = ' + who(f));
  const poor = g.a.next(m => m.t === 'sent');
  g.a.send({ t: 'invite', to: f.id });
  assert.strictEqual((await poor).ok, false, 'a friend who cannot cover the stake is not invited');
  sql('UPDATE players SET chips = 5000 WHERE id = ' + who(f));
  assert.strictEqual((await tryJoin(g.code, f))[0], 'nocode', 'a refused invitation lets nobody in');
  await sleep(2100);

  const inv = hf.next(m => m.t === 'invited');
  const ack = g.a.next(m => m.t === 'sent');
  g.a.send({ t: 'invite', to: f.id });
  const m = await inv;
  assert.deepStrictEqual([m.code, m.stake, m.pub, m.from.pid], [g.code, 100, false, g.accA.id]);
  assert.deepStrictEqual(await ack, { t: 'sent', to: f.id, ok: true });
  let twice = 0;
  hf.handlers.push(y => { if (y.t === 'invited') twice++; });
  const dup = g.a.next(y => y.t === 'sent');
  g.a.send({ t: 'invite', to: f.id });
  assert.deepStrictEqual(await dup, { t: 'sent', to: f.id, ok: true });
  assert.strictEqual(twice, 0, 'the same friend is not invited twice within a few seconds');

  // the inviter hears the same from a stranger and from a friend whose app is closed
  const miss = g.a.next(y => y.t === 'sent');
  g.a.send({ t: 'invite', to: n.id });
  assert.strictEqual((await miss).ok, false, 'a stranger gets nothing');
  // a seat's messages are paced
  await sleep(2500);
  const closed = g.a.next(y => y.t === 'sent');
  g.a.send({ t: 'invite', to: p.id });
  assert.deepStrictEqual(await closed, { t: 'sent', to: p.id, ok: false }, 'a friend with a closed app looks like a stranger to the inviter');

  // the code alone opens nothing: a stranger, a friend nobody invited and a code nobody made get the same answer, by join and by sit
  assert.strictEqual((await tryJoin(g.code, n))[0], 'nocode', 'a stranger');
  assert.strictEqual((await tryJoin(g.code, v))[0], 'nocode', 'a friend who was not invited');
  assert.strictEqual((await tryJoin(unknownCode(), v))[0], 'nocode', 'a code nobody made');
  assert.strictEqual(await sitBy(v, g.code), 'nocode', 'through the hub');
  assert.strictEqual(await sitBy(n, g.code), 'nocode');
  assert.deepStrictEqual((await call('GET', '/api/friends', g.accA)).body.friends.find(y => y.id === f.id).at, { w: 'training' });

  // the invited friend and the one invited by push both get in
  const [jf, cf] = await tryJoin(g.code, f);
  assert.strictEqual(jf, 'joined', 'a friend invited with the app open');
  const [jp, cp] = await tryJoin(g.code, p);
  assert.strictEqual(jp, 'joined', 'a friend invited by push while the app was closed');
  await sleep(150);
  assert.deepStrictEqual((await call('GET', '/api/friends', g.accA)).body.friends.find(y => y.id === f.id).at, { w: 'table', pub: false }, 'a private table gives no code to the friends list');
  console.log('invite: delivered to a friend in training, pushed to a closed app, a code opens nothing');

  // the invitation stops once the table starts
  await sleep(2500);
  const ia = g.a.next(y => y.t === 'sent');
  g.a.send({ t: 'invite', to: u.id });
  assert.strictEqual((await ia).ok, true);
  const four = link(await member());
  const c4 = client('/ws/' + g.code);
  await c4.ready;
  const e4 = c4.next(y => y.t === 'joined');
  c4.send({ t: 'join', auth: four.auth });
  await e4;
  const sa = g.a.next(y => y.t === 'state');
  g.a.send({ t: 'start' });
  await sa;
  assert.strictEqual((await tryJoin(g.code, u))[0], 'nocode', 'an invitation does not outlive the start');
  for (const c of [g.a, g.b, cf, cp, c4, hf, hu]) c.ws.close();
  console.log('invite: nothing after the start');
}

function personaIds(ids) {
  return sql('SELECT count(*) AS n FROM personas WHERE id IN (' + ids.map(x => "'" + x + "'").join(',') + ')')[0].n;
}

// a lone human at a stake table: personas fill the seats one at a time and the match settles as before
async function personas() {
  // a pool that is there already, so a fresh database does not make the first fills slow
  sql('WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 15) INSERT INTO personas (id, name_seed, avatar, level, xp, games, wins, chips, topup, busy, busy_at, created) ' +
    "SELECT lower(hex(randomblob(16))), 500 + i, '1,1,1,0', 4, 400, 8, 2, 100000, " + Date.now() + ', NULL, 0, 2 FROM n');
  const acc = level(4, await member());
  const h = await hub(acc);
  const t0 = Date.now();
  const s = h.next(m => m.t === 'seated');
  // the window is stretched, so a persona claimed from the database never takes longer than the gap to the next one
  h.send({ t: 'quick', stake: 500, scale: 10 });
  const sat = await s;
  const r = seated(sat);
  const all = [];
  const stamps = [];
  r.handlers.push(m => {
    all.push(m);
    if (m.t === 'state') stamps.push([Date.now(), m]);
  });
  const fin = played(r);
  const counts = [];
  const first = r.next(m => m.t === 'room');
  first.then(m => assert.strictEqual(m.finding, 3, 'the waiting view counts the seats being filled'));
  r.handlers.push(m => { if (m.t === 'room') counts.push([Date.now(), m.seats.filter(Boolean).length]); });
  await Promise.race([fin, new Promise((x, j) => setTimeout(() => j(new Error('timeout')), 120000))]);
  assert(!all.some(m => /bot|fake|persona/i.test(JSON.stringify(m))), 'nothing at the table says bot');
  const steps = counts.map(x => x[1]);
  assert.deepStrictEqual(steps.filter((n, i) => i === 0 || n !== steps[i - 1]), [1, 2, 3, 4], 'seats fill one at a time, the last one when the window ends');
  const two = counts.find(x => x[1] === 2)[0];
  assert(two - t0 <= 8000 * 0.02 * 10 + 1500, 'the first fill comes inside the window: ' + (two - t0) + 'ms');
  const st = r.st;
  assert.strictEqual(st.players.length, 4);
  const others = st.players.slice(1);
  assert.strictEqual(personaIds(others.map(p => p.pid)), 3);
  for (const p of others) {
    const row = sql("SELECT vip, wear FROM personas WHERE id = '" + p.pid + "'")[0];
    assert(!row.vip, 'a computer player is never a VIP: ' + row.vip);
    assert.strictEqual(p.vip, false, 'the seat shows no badge');
    const card = (await call('GET', '/api/player/' + p.pid, acc)).body;
    assert.strictEqual(card.vip, false, 'nor does the card');
    assert(![...Object.values(JSON.parse(row.wear)), ...Object.values(p.wear), ...Object.values(card.wear)].some(id => Catalog.item(id).vip), 'and none wears an item for subscribers');
  }
  for (const p of others) {
    assert(p.level >= 1 && p.level <= 7, 'level near the human (4): ' + p.level);
    assert(p.bank >= 500 * 10 - 1325, 'plausible chips: ' + p.bank);
    assert.strictEqual(p.away, false);
  }
  assert.strictEqual(new Set(others.map(p => p.seed)).size, 3, 'no name twice at a table');
  // a persona never reads as instant: the gaps between moves it makes
  const gaps = [];
  for (let i = 1; i < stamps.length; i++) {
    const [at, m] = stamps[i];
    const prev = stamps[i - 1][1];
    if (m.lb > 0 && m.log.length && prev.phase === m.phase && prev.turn !== 0 && prev.phase !== 'claim' && prev.phase !== 'gameend') gaps.push(at - stamps[i - 1][0]);
  }
  // messages that queue up on a loaded machine arrive together, so the middle gap says it, not the smallest
  const mid = gaps.sort((x, y) => x - y)[gaps.length >> 1];
  assert(gaps.length > 8 && mid >= 15, 'bot moves are paced: ' + mid + ' (smallest ' + gaps[0] + ')');
  assert(!all.some(m => m.t === 'said' || m.t === 'typed'), 'no computer player says or types anything');
  await sleep(600);
  const me = (await call('GET', '/api/me', acc)).body;
  assert.strictEqual(me.chips, 5000 - 1300 - 25 + payout(500, 4, st.players[0].chips));
  assert.strictEqual(sql("SELECT count(*) AS n FROM chip_log WHERE player IN (SELECT id FROM personas)")[0].n, 0, 'personas never touch the chip log');
  assert.strictEqual(sql("SELECT count(*) AS n FROM players WHERE id IN (SELECT id FROM personas)")[0].n, 0);
  assert(me.xp >= 40 && me.games === 1, 'a match against personas counts: xp ' + me.xp);
  assert.strictEqual(me.xp, 40 + (st.final.low === 0 ? 30 : 0) + 5 * st.stats.filter(x => x.fin === 0).length);
  const board = (await call('GET', '/api/player/' + acc.id, acc)).body;
  assert.strictEqual(board.won, Math.max(0, payout(500, 4, st.players[0].chips) - hold(500, 4)), 'and so does the weekly board');
  console.log('personas: a lone human got a full table, silent, ' + gaps.length + ' paced moves, settled');

  // profile, friend request and the lists look the same as for a real player
  const pid = others[0].pid;
  const real = (await call('GET', '/api/player/' + (await member()).id, acc)).body;
  const pr = await call('GET', '/api/player/' + pid, acc);
  assert.strictEqual(pr.status, 200);
  assert.deepStrictEqual(Object.keys(pr.body).sort(), Object.keys(real).sort());
  assert.strictEqual(pr.body.rel, 'none');
  assert.strictEqual(pr.body.avatar.length, 4);
  assert.strictEqual((await call('POST', '/api/friend', acc, { id: pid })).status, 200);
  assert.strictEqual((await call('GET', '/api/player/' + pid, acc)).body.rel, 'sent');
  const l = (await call('GET', '/api/friends', acc)).body;
  assert.deepStrictEqual(l.outgoing.map(x => x.id), [pid]);
  assert.strictEqual(l.friends.length + l.incoming.length, 0);
  assert.deepStrictEqual(Object.keys(l.outgoing[0]).sort(), ['avatar', 'id', 'level', 'seed']);
  assert.strictEqual((await call('DELETE', '/api/friend/' + pid, acc)).status, 200);
  assert.strictEqual((await call('GET', '/api/player/' + pid, acc)).body.rel, 'none');
  assert.strictEqual((await call('GET', '/api/friends', acc)).body.outgoing.length, 0);
  console.log('persona profile: same shape, friend request stays pending and can be cancelled');
  // a row from before: a subscriber badge and gold items on a computer player show nowhere, and the migration strips them
  const old = 'f'.repeat(32);
  sql("INSERT INTO personas (id, name_seed, avatar, level, xp, games, wins, chips, topup, busy_at, created, wear, owns, vip) VALUES ('" + old + "', 55, '1,1,1,0', 3, 300, 9, 3, 5000, 0, 0, 0, '{\"frame\":\"frame-gold\",\"plate\":\"plate-oak\",\"back\":\"back-vip\"}', '[]', 1)");
  const shown = (await call('GET', '/api/player/' + old, acc)).body;
  assert.strictEqual(shown.vip, false);
  assert.deepStrictEqual(shown.wear, { plate: 'plate-oak' }, 'only the item anyone can buy is shown');
  const text = fs.readFileSync(__dirname + '/../migrations/0018_computers.sql', 'utf8');
  for (const q of text.split('\n').filter(l => /^UPDATE personas SET (vip|wear) /.test(l))) sql(q);
  const row = sql("SELECT vip, wear FROM personas WHERE id = '" + old + "'")[0];
  assert.strictEqual(row.vip, 0);
  assert.deepStrictEqual(JSON.parse(row.wear), { plate: 'plate-oak' }, 'the migration strips the subscriber items');
  sql("DELETE FROM personas WHERE id = '" + old + "'");
  sql('DELETE FROM personas WHERE created = 2');
  console.log('personas: no subscriber badge or items, in the seats, the cards or the old rows');
  r.ws.close();
  h.ws.close();

  // a second hub socket for the same account replaces the first
  const one = await hub(acc);
  const gone = new Promise(res => one.ws.on('close', code => res(code)));
  const msg = one.next(m => m.t === 'error');
  const two2 = await hub(acc);
  assert.strictEqual((await msg).k, 'replaced');
  assert.strictEqual(await within(gone, 5000, 'the old hub socket closing'), 4000);
  two2.ws.close();
  console.log('hub: the newest socket of an account wins');
}

// where friends are, an invite to a player who is not in the lobby, and joining a friend's table
async function whereabouts() {
  const [a, f, c, poor] = [await member(), await member(), await member(), await member()];
  level(4, a, f, c, poor);
  for (const x of [f, c, poor]) {
    await call('POST', '/api/friend', a, { id: x.id });
    await call('POST', '/api/friend', x, { id: a.id });
  }
  sql("UPDATE players SET chips = 1000 WHERE id = '" + poor.id + "'");
  const at = async id => (await call('GET', '/api/friends', a)).body.friends.find(x => x.id === id).at;
  assert.strictEqual(await at(f.id), null);
  const hf = await hub(f);
  const hp = await hub(poor);
  assert.deepStrictEqual(await at(f.id), { w: 'lobby' });
  hf.send({ t: 'at', at: 'training' });
  await sleep(100);
  assert.deepStrictEqual(await at(f.id), { w: 'training' });

  // a public table, in a region no other test plays quick play in, so a seat left waiting elsewhere can't take a place
  assert.strictEqual((await call('POST', '/api/region', a, { region: 'mea' })).body.region, 'mea');
  const ha = await hub(a);
  const sa = ha.next(m => m.t === 'seated');
  // the window is stretched, so the table is still open for the invite and the two sits below on a loaded machine
  ha.send({ t: 'quick', stake: 500, scale: 10 });
  const A = await sa;
  const ra = seated(A);
  await ra.next(m => m.t === 'room');
  const seen = (await call('GET', '/api/friends', f)).body.friends.find(x => x.id === a.id).at;
  // computer players may already have sat down by the time a slow machine asks
  assert.deepStrictEqual(Object.assign({}, seen, { free: 0, started: false }), { w: 'table', code: A.code, pub: true, stake: 500, free: 0, started: false });
  assert(seen.free >= 0 && seen.free <= 3, 'free seats: ' + seen.free);

  // an invite reaches a friend who is in training, and carries what is needed to sit
  const inv = hf.next(m => m.t === 'invited');
  ra.send({ t: 'invite', to: f.id });
  const m = await inv;
  assert.deepStrictEqual([m.code, m.stake, m.pub, m.from.pid], [A.code, 500, true, a.id]);
  console.log('invite: reached a friend in training');

  // joining: too poor is refused, a friend sits at the host's table
  const no = hp.next(m => m.t === 'error');
  hp.send({ t: 'sit', code: A.code });
  assert.strictEqual((await no).k, 'poor');
  const sf = hf.next(m => m.t === 'seated');
  hf.send({ t: 'sit', code: m.code });
  const F = await sf;
  assert.strictEqual(F.code, A.code);
  assert.notStrictEqual(F.seat, A.seat);
  const rf = seated(F);
  await rf.next(m => m.t === 'room');
  ra.ws.close();
  rf.ws.close();
  ha.ws.close();
  hf.ws.close();
  hp.ws.close();
  console.log('join a friend: poor refused, public table sat through the hub');
  // the public table can start before the sockets close, and leaving then costs the stake
  sql("UPDATE players SET chips = 5000 WHERE id IN ('" + a.id + "', '" + f.id + "')");

  // a seat at a private room keeps the chip check
  link(a, f, poor);
  const host = client('/ws/new');
  await host.ready;
  host.send({ t: 'create', auth: a.auth, players: 3, games: 3, stake: 500 });
  const ja = await host.next(m => m.t === 'joined');
  await sleep(100);
  const w = (await call('GET', '/api/friends', f)).body.friends.find(x => x.id === a.id).at;
  assert.deepStrictEqual(w, { w: 'table', pub: false }, 'a private table is listed without its code');
  const hub2 = await hub(f);
  const no2 = hub2.next(m => m.t === 'error');
  hub2.send({ t: 'sit', code: ja.code });
  assert.strictEqual((await no2).k, 'nocode', 'a private room is not sat through the hub');
  const lowc = client('/ws/' + ja.code);
  await lowc.ready;
  lowc.send({ t: 'join', auth: poor.auth });
  assert.strictEqual((await lowc.next(m => m.t === 'error')).k, 'poor');
  const fc = client('/ws/' + ja.code);
  await fc.ready;
  fc.send({ t: 'join', auth: f.auth });
  await fc.next(m => m.t === 'joined');
  await sleep(100);
  assert.strictEqual((await call('GET', '/api/friends', c)).body.friends.length, 1);
  assert.deepStrictEqual((await call('GET', '/api/friends', a)).body.friends.find(x => x.id === f.id).at, { w: 'table', pub: false });
  // the host starts with an empty seat and it is looked for in the pool
  const st = host.next(m => m.t === 'state');
  const finding = host.next(m => m.t === 'room' && m.finding === 1);
  // the public table it left may have started before the socket closed, and then it holds the account until its
  // match is over; ask again only when told so
  for (let i = 0; i < 180; i++) {
    const no = host.next(m => m.t === 'error' && m.k === 'held');
    host.send({ t: 'start' });
    const r = await Promise.race([finding.then(() => 'ok'), no.then(() => 'held')]);
    if (r === 'ok') break;
    await sleep(500);
  }
  await finding;
  const view = await st;
  assert.strictEqual(personaIds(view.players.map(p => p.pid)), 1);
  leakCheck(view);
  assert.deepStrictEqual((await call('GET', '/api/friends', a)).body.friends.find(x => x.id === f.id).at, { w: 'table', pub: false });
  console.log('join a friend: private room, host start fills the empty seat');
  host.ws.close();
  fc.ws.close();
  hub2.ws.close();
}


async function board() {
  const [a, b, c, old] = [await guest(), await guest(), await guest(), await guest()];
  const w = WEEK();
  const base = Math.floor(Date.now() / 1000) * 10;
  const set = (x, wk, won, lv) => sql('UPDATE players SET week = ' + wk + ', week_won = ' + won + ', xp = ' + (base + lv) + ', level = ' + (base + lv) + ' WHERE id = ' + who(x));
  set(a, w, base + 5, 5);
  set(b, w, base + 3, 3);
  set(c, w, base + 1, 1);
  set(old, w - 1, base + 9, 0);
  const top = (await call('GET', '/api/top', c)).body;
  assert.deepStrictEqual(top.week.slice(0, 3).map(x => x.id), [a.id, b.id, c.id]);
  assert(!top.week.some(x => x.id === old.id), 'last week does not count');
  assert.deepStrictEqual(top.you, { won: base + 1, rank: 3 });
  assert.strictEqual(top.week[0].won, base + 5);
  assert.strictEqual(top.week[0].avatar.length, 4);
  assert.strictEqual('secret_hash' in top.week[0], false);
  assert.deepStrictEqual(top.level.slice(0, 3).map(x => x.id), [a.id, b.id, c.id]);
  assert.strictEqual(top.up, 3);
  assert(top.week.length <= 50 && top.level.length <= 50);
  assert.deepStrictEqual((await call('GET', '/api/top', old)).body.you, { won: 0, rank: null });
  assert.strictEqual((await call('GET', '/api/player/' + old.id, a)).body.rank, null);
  console.log('leaderboard: ordered by chips won this week and by level, last week left out, own rank');

  // two humans at a friend table: whoever wins, it counts for nobody and an old week is left as it was
  const g = await pair(3, 3);
  sql('UPDATE players SET week = ' + (w - 1) + ', week_won = 999 WHERE id IN (' + who(g.accA) + ', ' + who(g.accB) + ')');
  const fin = [];
  const finished = new Promise(res => { fin.res = res; });
  const o = { finish: x => { if (!fin.includes(x)) fin.push(x); if (fin.length === 2) fin.res(); } };
  Object.assign(g.a, { seat: g.ja.seat });
  play(g.a, o);
  play(g.b, o);
  g.a.send({ t: 'start' });
  await Promise.race([finished, new Promise((r, j) => setTimeout(() => j(new Error('timeout')), 60000))]);
  await sleep(600);
  for (const [acc, x] of [[g.accA, g.a], [g.accB, g.b]]) {
    const net = x.st.res.net;
    const p = (await call('GET', '/api/player/' + acc.id, acc)).body;
    assert.strictEqual(p.won, 0, 'weekly chips ' + p.won + ' for net ' + net);
    assert.strictEqual(sql('SELECT week AS n FROM players WHERE id = ' + who(acc))[0].n, w - 1);
    const pv = sql('SELECT prev_week, prev_won FROM players WHERE id = ' + who(acc))[0];
    assert.deepStrictEqual([pv.prev_week, pv.prev_won], [0, 0], 'nothing rolled over');
    console.log('two humans: net', net, 'counted', p.won);
  }
  g.a.ws.close();
  g.b.ws.close();
}

// computer players are on the boards like anyone: what they win at public tables counts, a friend table counts for nobody, and the
// hourly job adds what keeps them looking like players who play every week
async function boards() {
  const w = WEEK();
  const big = 2e9;
  const hex = c => c.repeat(32);
  const bot = (c, won, level, xp, factor = 1) => sql("INSERT INTO personas (id, name_seed, avatar, level, xp, games, wins, chips, topup, busy_at, created, week, week_won, factor) VALUES ('" + hex(c) + "', 950, '1,1,1,0', " + level + ', ' + xp + ', 9, 3, 5000, 0, ' + (Date.now() - 86400000) + ', 6, ' + w + ', ' + won + ', ' + factor + ')');
  sql('DELETE FROM personas WHERE created = 6');
  const me = await guest();
  const set = n => sql('UPDATE players SET week = ' + w + ', week_won = ' + n + ', xp = 5, level = 1 WHERE id = ' + who(me));
  set(big + 100);
  bot('a', big + 500, 100000, 1e12);
  bot('b', big + 200, 3, 300);
  bot('c', big + 100, 3, 300);
  let top = (await call('GET', '/api/top', me)).body;
  assert.deepStrictEqual(top.week.slice(0, 2).map(x => x.id), [hex('a'), hex('b')], 'computer players are on the weekly board');
  assert.strictEqual(top.week[0].won, big + 500);
  assert.deepStrictEqual(top.you, { won: big + 100, rank: 3 }, 'a human rank counts them');
  assert.strictEqual(top.level[0].id, hex('a'), 'and on the level board, with their level');
  assert.strictEqual(top.level[0].level, 100000);
  assert(top.up >= 2, 'the level rank counts them too: ' + top.up);
  assert.deepStrictEqual(Object.keys(top.week[0]).sort(), ['avatar', 'id', 'level', 'seed', 'won'], 'the same fields as a person');
  const card = (await call('GET', '/api/player/' + hex('b'), me)).body;
  assert.deepStrictEqual([card.won, card.rank], [big + 200, 2], 'the card has real numbers');
  sql('DELETE FROM personas WHERE created = 6');
  top = (await call('GET', '/api/top', me)).body;
  assert.deepStrictEqual(top.you, { won: big + 100, rank: 1 });
  console.log('boards: computer players rank on both boards and in a human rank');

  // a match at a public table counts for them; one at a friend table counts for nobody
  const [a, b] = [link(level(4, await guest())), link(level(4, await guest()))];
  sql('UPDATE players SET chips = 50000 WHERE id IN (' + who(a) + ', ' + who(b) + ')');
  const pub = await quickAt(a, 100);
  const fr = await friendAt(b, 4, 100);
  const [sp, sf] = await Promise.all([pub.first, fr.first]);
  const bots = m => m.players.slice(1).map(p => p.pid);
  const snap = ids => sql("SELECT id, week, week_won, week_xp FROM personas WHERE id IN ('" + ids.join("','") + "')");
  const before = snap(bots(sf));
  const start = snap(bots(sp));
  await Promise.all([within(pub.done, 240000, 'public match'), within(fr.done, 240000, 'friend match')]);
  await sleep(1000);
  assert.deepStrictEqual(snap(bots(sf)), before, 'a friend table counts for no computer player');
  assert.deepStrictEqual(sql('SELECT week, week_won FROM players WHERE id = ' + who(b))[0], { week: 0, week_won: 0 }, 'nor for a person');
  const st = pub.r.st;
  st.players.slice(1).forEach((p, j) => {
    const k = j + 1;
    const row = snap([p.pid])[0];
    const was = start.find(x => x.id === p.pid);
    // a computer player may already have a week behind it from the hourly job or an earlier table
    const base = was.week === w ? was : { week_won: 0, week_xp: 0 };
    const win = st.final.low === k;
    const fin = st.stats.filter(f => f.fin === k).length;
    const gain = Math.max(0, payout(100, 4, p.chips) - hold(100, 4));
    assert.strictEqual(row.week, w);
    assert.strictEqual(row.week_won - base.week_won, gain, 'a computer player counts what it won at the table');
    assert.strictEqual(row.week_xp - base.week_xp, 40 + (win ? 30 : 0) + 5 * fin, 'and the xp of the match');
  });
  assert.strictEqual(sp.players.length, 4);
  console.log('boards: a public table counts for the computer players, a friend table for nobody');
  for (const x of [pub, fr]) {
    x.r.ws.close();
    if (x.h) x.h.ws.close();
  }

  // the hourly job: a free computer player gains inside its band, one at a table nothing; the rate can be set by a test
  sql("INSERT OR REPLACE INTO settings (key, value) VALUES ('simrate', '{\"won\":1000,\"xp\":400}')");
  bot('d', 0, 3, 300, 0.5);
  sql("UPDATE personas SET week = 0, week_won = 77, week_xp = 5 WHERE id = '" + hex('d') + "'");
  bot('e', 0, 3, 300, 1.5);
  sql("UPDATE personas SET busy = 'table', busy_at = " + Date.now() + " WHERE id = '" + hex('e') + "'");
  bot('f', 0, 3, 300, 1);
  bot('g', 0, 3, 300, 1);
  sql("UPDATE personas SET busy_at = 0 WHERE id = '" + hex('g') + "'");
  const hour = Math.floor(Date.now() / 3600000) * 3600000;
  await tick(hour);
  const row = c => sql("SELECT week, week_won, week_xp, prev_week, prev_won FROM personas WHERE id = '" + hex(c) + "'")[0];
  const d = row('d');
  assert.strictEqual(d.week, w, 'the week turns over');
  assert.deepStrictEqual([d.prev_week, d.prev_won], [0, 77], 'last week moves to the prev columns');
  assert(d.week_won >= 1000 * 0.5 * 0.7 && d.week_won <= 1000 * 0.5 * 1.3, 'inside the band of its factor: ' + d.week_won);
  const dg = sql("SELECT games - 9 AS g, wins - 3 AS w FROM personas WHERE id = '" + hex('d') + "'")[0];
  assert(d.week_xp >= 40 * dg.g + 30 * dg.w && d.week_xp <= 60 * dg.g + 30 * dg.w, 'xp too, paid as a real match pays: ' + d.week_xp);
  assert.strictEqual(d.week_xp % 5, 0, 'in steps of 5, as real xp is');
  assert.strictEqual(sql("SELECT xp FROM personas WHERE id = '" + hex('d') + "'")[0].xp, 300 + d.week_xp, 'the profile gains what the week does');
  assert.deepStrictEqual(row('e'), { week: w, week_won: 0, week_xp: 0, prev_week: 0, prev_won: 0 }, 'not while it is at a table');
  assert.deepStrictEqual(row('g'), { week: w, week_won: 0, week_xp: 0, prev_week: 0, prev_won: 0 }, 'nor one nobody has claimed for two weeks');
  const gw = c => sql("SELECT games, wins FROM personas WHERE id = '" + hex(c) + "'")[0];
  assert.deepStrictEqual(gw('g'), { games: 9, wins: 3 }, 'its games and wins stay too');
  assert(gw('f').games >= 16 && gw('f').games <= 17 && gw('f').wins >= 3 && gw('f').wins <= gw('f').games, 'a free one gains the games and wins that go with its xp: ' + JSON.stringify(gw('f')));
  const fr1 = row('f');
  assert(fr1.week_won >= 700 && fr1.week_won <= 1300 && fr1.week_xp >= 7 * 40 && fr1.week_xp <= 8 * 75, 'a factor of one: ' + fr1.week_won + ' ' + fr1.week_xp);
  await tick(hour);
  assert(row('f').week_won > fr1.week_won, 'every hour adds');
  // many of them: a win never comes without a game, xp stays in steps of 5, and a match has about one first finish
  sql('WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 199) INSERT INTO personas (id, name_seed, avatar, level, xp, games, wins, chips, topup, busy, busy_at, created, week, week_won, week_xp, factor) ' +
    "SELECT lower(hex(randomblob(16))), 950, '1,1,1,0', 3, 300, 0, 0, 5000, 0, NULL, " + (Date.now() - 86400000) + ', 6, ' + w + ', 0, 0, 1 FROM n');
  await tick(hour);
  const many = sql('SELECT games, wins, week_xp FROM personas WHERE created = 6 AND games > 0 AND id NOT IN (' + ['d', 'e', 'f', 'g'].map(c => "'" + hex(c) + "'").join(',') + ')');
  assert(many.length >= 150, 'most moved: ' + many.length);
  assert(many.every(x => x.wins <= x.games && x.week_xp % 5 === 0), 'no win without a game, xp in steps of 5');
  const games = many.reduce((n, x) => n + x.games, 0);
  const firsts = many.reduce((n, x) => n + (x.week_xp - 40 * x.games - 30 * x.wins) / 5, 0);
  assert(firsts / games > 0.9 && firsts / games < 1.1, 'about one first finish a match: ' + firsts / games);
  sql("DELETE FROM settings WHERE key = 'simrate'");
  sql('DELETE FROM personas WHERE created = 6');
  console.log('boards: the hourly job adds wins and xp inside the band, and skips a table');
}

// A computer player is now and then away for a while and plays only safe moves then, and between matches it stays for a rematch at
// the rates the daily totals count. The odds of an away match can be raised by a setting only a test can use.
async function rematchPersona() {
  const { stays } = await import('../src/persona.js');
  let won = 0;
  let lost = 0;
  const N = 6000;
  for (let i = 0; i < N; i++) {
    won += stays(true, true) ? 1 : 0;
    lost += stays(false, true) ? 1 : 0;
  }
  assert(won / N > 0.67 && won / N < 0.73, 'a winner stays about 0.7 of the time: ' + won / N);
  assert(lost / N > 0.47 && lost / N < 0.53, 'a loser about 0.5: ' + lost / N);
  assert(!stays(true, false) && !stays(false, false), 'one that cannot cover entry and fee never stays');
  console.log('rematch: stay rates ' + (won / N).toFixed(2) + ' after a win and ' + (lost / N).toFixed(2) + ' after a loss');

  sql("INSERT OR REPLACE INTO settings (key, value) VALUES ('awayodds', '1')");
  const acc = link(level(4, await guest()));
  sql('UPDATE players SET chips = 50000 WHERE id = ' + who(acc));
  const day = Math.floor(Date.now() / DAY);
  const total = () => sql("SELECT coalesce(sum(rm_human), 0) AS h, coalesce(sum(rm_human_yes), 0) AS hy, coalesce(sum(rm_fake), 0) AS f, coalesce(sum(rm_fake_yes), 0) AS fy FROM persona_day WHERE day = " + day)[0];
  const before = total();
  const run = await quickAt(acc, 100);
  const away = [];
  let first = true;
  let flagged = 0;
  const forbidden = ['take', 'claim', 'open', 'lay', 'add', 'finish'];
  run.r.handlers.push(m => {
    if (m.t !== 'state') return;
    const aw = m.players.map(p => p.away);
    if (first) {
      first = false;
      assert(!aw.some(Boolean), 'nobody is away in the first state');
    }
    aw.forEach((x, k) => {
      if (k && x) {
        flagged++;
        assert(!(m.clock && m.clock.p === k), 'an away computer player shows no turn clock, as an away person never does');
        for (const e of m.log) if (e.p === k) assert(!forbidden.includes(e.k), 'an away seat makes only safe moves: ' + e.k);
      }
    });
    away.push(aw.slice(1).some(Boolean));
  });
  await within(run.done, 240000, 'match end');
  await sleep(1500);
  assert(away.includes(true), 'a computer player was shown away');
  assert(away.lastIndexOf(true) < away.length - 1 && away.slice(away.indexOf(true)).includes(false), 'and it came back');
  assert(flagged > 0 && run.r.st.phase === 'matchend', 'the match went on to its end');
  const after = total();
  assert(after.f - before.f >= 3 && after.fy <= after.f && after.fy - before.fy <= after.f - before.f, 'the computer players\' rematch offers are counted: ' + JSON.stringify([before, after]));
  assert(after.h - before.h >= 1 && after.hy - before.hy <= after.h - before.h, 'and the person\'s');
  sql("DELETE FROM settings WHERE key = 'awayodds'");
  console.log('rematch: a computer player went away and came back inside a match, the totals count the offers');
  run.r.ws.close();
  run.h.ws.close();
}

// requests to computer players: some are declined after a while, the rest never answered, and they never accept
async function computerFriends() {
  const me = await member();
  const human = await guest();
  sql("DELETE FROM personas WHERE created = 7");
  sql('WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 60) INSERT INTO personas (id, name_seed, avatar, level, xp, games, wins, chips, topup, busy, busy_at, created) ' +
    "SELECT lower(printf('%02x', i)) || lower(printf('%02x', i)) || '0000000000000000000000000000', 300 + i, '1,1,1,0', 3, 300, 9, 3, 5000, 0, 'parked', 0, 7 FROM n");
  const pids = sql('SELECT id FROM personas WHERE created = 7 ORDER BY name_seed').map(x => x.id);
  const mine = await call('POST', '/api/friend', me, { id: human.id });
  assert.deepStrictEqual([mine.status, mine.body], [200, { ok: true }]);
  const t0 = Date.now();
  for (const id of pids) {
    const r = await call('POST', '/api/friend', me, { id: id });
    assert.deepStrictEqual([r.status, r.body], [mine.status, mine.body], 'the answer is the one a person would get');
  }
  const rows = sql("SELECT b, decide FROM friends WHERE a = " + who(me) + " AND b IN (SELECT id FROM personas WHERE created = 7)");
  assert.strictEqual(rows.length, 60);
  const timed = rows.filter(x => x.decide !== null);
  assert(timed.length >= 10 && timed.length <= 38, 'about 40 percent get a time: ' + timed.length + ' of 60');
  assert(timed.every(x => x.decide >= t0 + 600000 && x.decide <= Date.now() + 3 * DAY), 'between ten minutes and three days away');
  assert.strictEqual(sql('SELECT decide FROM friends WHERE a = ' + who(me) + ' AND b = ' + who(human))[0].decide, null, 'a person\'s request has no time');

  // the sweep removes what is due and nothing else
  const [due, later] = [timed[0].b, timed[1].b];
  const never = rows.find(x => x.decide === null).b;
  const hour = Math.floor(Date.now() / 3600000) * 3600000;
  sql("UPDATE friends SET decide = " + (hour - 1000) + " WHERE a = " + who(me) + " AND b = '" + due + "'");
  await tick(hour);
  const left = sql('SELECT b FROM friends WHERE a = ' + who(me)).map(x => x.b);
  assert(!left.includes(due), 'a request whose time has passed is gone, like a decline');
  assert(left.includes(later) && left.includes(never) && left.includes(human.id), 'the others are still waiting');
  assert.strictEqual((await call('GET', '/api/player/' + due, me)).body.rel, 'none');
  assert.strictEqual((await call('GET', '/api/player/' + never, me)).body.rel, 'sent');
  assert.strictEqual(sql("SELECT count(*) AS n FROM friends WHERE state = 'friend' AND (a IN (SELECT id FROM personas) OR b IN (SELECT id FROM personas))")[0].n, 0, 'they never accept');
  assert.deepStrictEqual((await call('GET', '/api/friends', me)).body.friends, []);
  sql('DELETE FROM personas WHERE created = 7');
  sql('DELETE FROM friends WHERE a = ' + who(me));
  console.log('friends: ' + timed.length + ' of 60 requests got a time, the due one was swept, none accepted, answers match a person\'s');
}

function schema() {
  const text = require('fs').readFileSync(__dirname + '/../migrations/0004_personas.sql', 'utf8');
  assert(!/insert/i.test(text), 'the migration only creates the table');
  console.log('personas: nothing seeded, they are made when a table needs one');
}

async function silent() {
  const c = client('/ws/hub');
  await c.ready;
  // the local dev server can leave the socket half closed after the server's close frame, so closing counts
  for (let i = 0; c.ws.readyState === 1; i++) {
    assert(i < 200, 'a socket that never said hello is still open');
    await sleep(100);
  }
  console.log('hub: a socket without hello is closed');

  // the lobby list that a watch message used to ask for is gone, and the message is ignored
  const h = await hub(await guest());
  const seen = [];
  h.handlers.push(m => seen.push(m.t));
  h.send({ t: 'watch', stake: 100 });
  await sleep(500);
  assert(!seen.includes('tables') && h.ws.readyState === 1, 'a watch message does nothing: ' + seen);
  h.ws.close();
  console.log('hub: an old watch message is ignored');
}

// personas are shared by id: busy at one table, chips and stats settled, only the ones who can cover the stake
async function pool() {
  fairPlay();
  const day = 86400000;
  const now = Date.now();
  sql('DELETE FROM personas WHERE created = 1');
  sql('UPDATE personas SET chips = 100, topup = ' + now + ', busy = NULL');
  sql('WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 19) INSERT INTO personas (id, name_seed, avatar, level, xp, games, wins, chips, topup, busy, busy_at, created) ' +
    "SELECT lower(hex(randomblob(16))), i, '1,1,1,0', 10, 0, 0, 0, 100000, " + (now - 3 * day) + ', NULL, 0, 1 FROM n');
  const rich = sql('SELECT id FROM personas WHERE created = 1').map(x => x.id);
  assert.strictEqual(rich.length, 20);

  const stakes = [100, 500, 2500];
  const accs = [await guest(), await guest(), await guest()];
  link(...accs);
  level(10, ...accs);
  sql('UPDATE players SET chips = 100000 WHERE id IN (' + accs.map(who).join(',') + ')');
  const runs = [];
  for (const [n, stake] of stakes.entries()) {
    const acc = accs[n];
    const h = await hub(acc);
    const s = h.next(m => m.t === 'seated');
    h.send({ t: 'quick', stake: stake });
    const r = seated(await s);
    const run = { stake, acc, h, r, first: null, done: null };
    run.first = r.next(m => m.t === 'state');
    run.done = played(r);
    runs.push(run);
  }
  const firsts = await Promise.all(runs.map(x => x.first));
  const ids = [];
  firsts.forEach((m, n) => {
    for (const p of m.players.slice(1)) {
      assert(rich.includes(p.pid), 'only personas with enough chips are picked');
      assert.strictEqual(p.bank, 100000 + 3 * 1700 - hold(runs[n].stake, 4) - feeFor(runs[n].stake), 'the days since the last top-up are paid before what is held and the fee are taken');
      ids.push(p.pid);
    }
  });
  assert.strictEqual(new Set(ids).size, 9, 'a persona is at one table at a time');
  assert.strictEqual(sql('SELECT count(*) AS n FROM personas WHERE busy IS NOT NULL')[0].n, 9);
  const tops = sql("SELECT topup FROM personas WHERE id IN ('" + ids.join("','") + "')");
  assert(tops.every(x => x.topup === now), 'the top-up date moves by whole days');
  await within(Promise.all(runs.map(x => x.done)), 120000, 'match end');
  await sleep(800);
  assert.strictEqual(sql('SELECT count(*) AS n FROM personas WHERE busy IS NOT NULL')[0].n, 0, 'they are free again after the match');

  runs.forEach((x, n) => {
    const st = x.r.st;
    st.players.slice(1).forEach((p, j) => {
      const k = j + 1;
      const row = sql("SELECT * FROM personas WHERE id = '" + p.pid + "'")[0];
      const win = st.final.low === k;
      const fin = st.stats.filter(f => f.fin === k).length;
      assert.strictEqual(row.chips, Math.max(firsts[n].players[k].bank + payout(x.stake, 4, p.chips), 0), 'chips settled like a player');
      assert.deepStrictEqual([row.games, row.wins, row.xp], [1, win ? 1 : 0, 40 + (win ? 30 : 0) + 5 * fin]);
    });
  });
  assert.strictEqual(sql("SELECT count(*) AS n FROM chip_log WHERE player IN (SELECT id FROM personas)")[0].n, 0);
  for (const x of runs) {
    x.r.ws.close();
    x.h.ws.close();
  }
  sql('DELETE FROM personas WHERE created = 1');
  console.log('personas: busy while seated, topped up by day, chips games wins and xp settled');

  // entry plus the table fee: a computer player 5 chips short of it is passed over, one with exactly enough is taken
  sql("UPDATE personas SET busy = 'hold', busy_at = " + Date.now() + ' WHERE busy IS NULL');
  const each = (chips, mark) => sql('WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 19) INSERT INTO personas (id, name_seed, avatar, level, xp, games, wins, chips, topup, busy, busy_at, created) ' +
    "SELECT lower(hex(randomblob(16))), " + mark + " + i, '1,1,1,0', 1, 0, 0, 0, " + chips + ', ' + Date.now() + ', NULL, 0, 3 FROM n');
  each(1000, 700);
  each(1005, 800);
  const short = sql('SELECT id FROM personas WHERE created = 3 AND chips = 1000').map(x => x.id);
  const fit = sql('SELECT id FROM personas WHERE created = 3 AND chips = 1005').map(x => x.id);
  const poor = await guest();
  const hp = await hub(poor);
  const sp = hp.next(m => m.t === 'seated');
  hp.send({ t: 'quick', stake: 100 });
  const rp = seated(await sp);
  const first = rp.next(m => m.t === 'state');
  const done = played(rp);
  const st0 = await first;
  const seats = st0.players.slice(1);
  assert(seats.every(x => fit.includes(x.pid)) && !seats.some(x => short.includes(x.pid)), 'only computer players who cover entry and fee are picked');
  assert(seats.every(x => x.bank === 1005 - hold(100, 4) - feeFor(100)), 'their bank pays the stake held and the fee: ' + seats.map(x => x.bank));
  await within(done, 120000, 'match end');
  await sleep(500);
  const after = sql("SELECT chips FROM personas WHERE id IN ('" + seats.map(x => x.pid).join("','") + "')");
  assert(after.every(x => x.chips >= 0), 'a bank does not floor at zero, it simply never needs to');
  sql('DELETE FROM personas WHERE created = 3');
  sql("UPDATE personas SET busy = NULL WHERE busy = 'hold'");
  rp.ws.close();
  hp.ws.close();
  console.log('personas: entry plus fee decides who is picked, the bank pays what is held and the fee');
}

// A sharp seat decides from what it can see: its own hand, the discard, the melds and the task. Cards that are hidden from it, the
// stock and the other hands, are shuffled between them and the move must come out the same.
function fairPlay() {
  const lcg = seed => () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  let steps = 0;
  const kinds = new Set();
  for (let seed = 1; seed <= 12; seed++) {
    const rnd = lcg(seed);
    const st = Game.newMatch({ players: 4, games: 4, level: 'sharp', allBots: true, rnd: rnd });
    for (let i = 0; i < 1500 && st.phase !== 'matchend'; i++) {
      if (st.phase === 'gameend') {
        Game.nextGame(st);
        continue;
      }
      const alt = Game.load(Game.dump(st), { rnd: lcg(seed + 1000) });
      const me = st.phase === 'claim' ? Game.claimer(st) : st.turn;
      const hidden = [...alt.stock];
      const others = alt.players.filter((p, k) => k !== me);
      for (const p of others) hidden.push(...p.hand);
      for (let k = hidden.length - 1; k > 0; k--) {
        const j = Math.floor(lcg(seed * 7919 + k + i)() * (k + 1));
        [hidden[k], hidden[j]] = [hidden[j], hidden[k]];
      }
      alt.stock = hidden.splice(0, alt.stock.length);
      for (const p of others) p.hand = hidden.splice(0, p.hand.length);
      const n = st.log.length;
      Game.botStep(st);
      Game.botStep(alt);
      assert.deepStrictEqual(alt.log.slice(n), st.log.slice(n), 'the move does not depend on cards the seat cannot see (phase ' + st.phase + ')');
      steps++;
      kinds.add(st.log.slice(n).map(e => e.k).join());
    }
  }
  assert(steps > 1000 && kinds.size >= 5, 'enough different moves were compared: ' + steps + ' steps, ' + kinds.size + ' kinds');
  console.log('fair play: ' + steps + ' sharp moves identical with the hidden cards shuffled');
}

// a quick match at this stake, played to the end by one human against computer players
async function quickAt(acc, stake) {
  const h = await hub(acc);
  const s = h.next(m => m.t === 'seated');
  h.send({ t: 'quick', stake: stake });
  const sat = await s;
  const r = seated(sat);
  const first = r.next(m => m.t === 'state');
  return { h: h, r: r, code: sat.code, first: first, done: played(r) };
}

// a friend room the host opens to the pool with its empty seats and plays to the end
async function friendAt(acc, players, stake) {
  const c = client('/ws/new');
  await c.ready;
  const room = c.next(m => m.t === 'room');
  c.send({ t: 'create', auth: acc.auth, players: players, games: players, stake: stake });
  const j = await c.next(m => m.t === 'joined');
  assert(!('level' in await room), 'the table sheet carries no table level');
  const first = c.next(m => m.t === 'state');
  Object.assign(c, { seat: j.seat });
  const done = played(c);
  c.send({ t: 'start' });
  return { r: c, code: j.code, first: first, done: done };
}

const sharpRows = acc => sql('SELECT kind, stake, sharp, fakes, humans, net, units, won, fake_net, day FROM persona_flow WHERE player = ' + who(acc));

// which computer seats play sharp comes from the ladder in the settings, by stake, buy-in or friend table stake
async function strong() {
  // the ladder as a function: a public table by its stake, a cup by its buy-in, a friend table by the stake at or below it
  const ladder = { 100: 0, 500: 1, 2500: 2, 10000: 9, 50000: 9, cup1000: 1, cup5000: 2, cup25000: 9 };
  const want = [[[0], 0], [[50], 0], [[100], 0], [[499], 0], [[500], 1], [[700], 1], [[3000], 2], [[20000], 9], [[60000], 9], [[0, 1000], 1], [[0, 5000], 2], [[0, 25000], 9]];
  for (const [args, n] of want) assert.strictEqual(strongFor(ladder, ...args), n, 'ladder at ' + args);
  assert.strictEqual(strongFor({}, 500), 0, 'a ladder with no entry gives none');

  // one seat of a match has its own level: only a relaxed seat slips, and the level survives a dump and a load
  let calls = 0;
  const rnd = () => { calls++; return Math.random(); };
  const st = Game.newMatch({ players: 4, games: 2, level: 'sharp', allBots: true, rnd: rnd });
  st.players.forEach((p, i) => { p.level = i === 1 ? 'relaxed' : 'sharp'; });
  const slipped = { sharp: 0, relaxed: 0 };
  for (let i = 0; i < 3000 && st.phase !== 'matchend'; i++) {
    if (st.phase === 'gameend') {
      Game.nextGame(st);
      continue;
    }
    const me = st.phase === 'claim' ? Game.claimer(st) : st.turn;
    const before = calls;
    const copy = Game.load(Game.dump(st));
    assert.deepStrictEqual(copy.players.map(p => p.level), st.players.map(p => p.level), 'a seat keeps its level through dump and load');
    Game.botStep(st);
    slipped[st.players[me].level] += calls - before;
  }
  assert.strictEqual(slipped.sharp, 0, 'a sharp seat never asks for a chance');
  assert(slipped.relaxed > 5, 'a relaxed seat among sharp ones does: ' + slipped.relaxed);
  console.log('strong: the ladder reads right, a relaxed seat slips among sharp ones');

  // a human alone at each table gets the computer seats the ladder asks for
  const mk = async () => {
    const a = link(level(30, await guest()));
    sql('UPDATE players SET chips = 300000 WHERE id = ' + who(a));
    return a;
  };
  // the accounts come first: sql() blocks this process, and a socket that waits to join is closed after a moment
  const accs = [];
  for (let i = 0; i < 7; i++) accs.push(await mk());
  const quick = [];
  for (const stake of [100, 500, 2500, 10000]) quick.push({ acc: accs[quick.length], stake: stake, want: quick.length, run: await quickAt(accs[quick.length], stake) });
  // a friend table opened to others is at a public stake, and follows the ladder of that stake
  const f2500 = { acc: accs[4], stake: 2500, want: 2 };
  f2500.run = await friendAt(f2500.acc, 4, 2500);
  const f100 = { acc: accs[5], stake: 100, want: 0 };
  f100.run = await friendAt(f100.acc, 3, 100);
  const all = [...quick, f2500, f100];
  const states = await Promise.all(all.map(x => x.run.first));
  for (const m of states) {
    leakCheck(m);
    assert(!('level' in m), 'the table state carries no table level');
  }
  // the ladder is edited on the admin page and the next table reads it
  const rung = JSON.parse(sql("SELECT value FROM settings WHERE key = 'strong'")[0].value);
  assert.strictEqual((await adm('POST', 'settings', ADMIN, { key: 'strong', value: JSON.stringify(Object.assign({}, rung, { 100: 9 })) })).status, 200);
  const edited = { acc: accs[6], stake: 100, want: 3 };
  edited.run = await friendAt(edited.acc, 4, 100);
  const room = await edited.run.first;
  assert(!('level' in room));
  assert.strictEqual((await adm('POST', 'settings', ADMIN, { key: 'strong', value: JSON.stringify(rung) })).status, 200);
  const ran = [...all, edited];
  await Promise.all(ran.map(x => within(x.run.done, 240000, 'match end at ' + x.stake)));
  await sleep(800);
  for (const x of ran) {
    const [row] = sharpRows(x.acc);
    assert(row, 'a flow row at ' + x.stake);
    assert.strictEqual(row.sharp, x.want, 'sharp seats at ' + x.stake + ': ' + row.sharp);
    assert.strictEqual(row.fakes, x.run.r.st.players.filter(p => personaIds([p.pid]) === 1).length);
  }
  console.log('strong: 0, 1, 2 and all computer seats sharp at 100, 500, 2,500 and 10,000, the same at an opened friend table, and the ladder is editable');
  for (const x of ran) {
    x.run.r.ws.close();
    if (x.run.h) x.run.h.ws.close();
  }
}

// what each human's match against computer players is worth is written down, with daily totals that outlive the rows
async function flow() {
  const mk = async () => {
    const a = link(level(4, await guest()));
    sql('UPDATE players SET chips = 50000 WHERE id = ' + who(a));
    return a;
  };
  const [a, b] = [await mk(), await mk()];
  const full = await quickAt(a, 100);
  const early = await quickAt(b, 500);
  await Promise.all([early.first, full.first]);
  // a seat that leaves a started match is not counted
  early.r.send({ t: 'leave' });
  await within(full.done, 120000, 'match end');
  for (let i = 0; i < 240 && sql("SELECT count(*) AS n FROM personas WHERE busy = '" + early.code + "'")[0].n; i++) await sleep(500);
  await sleep(1500);
  const rows = sharpRows(a);
  assert.strictEqual(rows.length, 1, 'one row for the match');
  const st = full.r.st;
  const net = st.res.net;
  const fakeNet = st.players.slice(1).reduce((n, p) => n + change(100, 4, p.chips), 0);
  assert.deepStrictEqual(rows[0], { kind: 'pub', stake: 100, sharp: 0, fakes: 3, humans: 1, net: net, units: net / 100, won: st.final.low === 0 ? 1 : 0, fake_net: fakeNet, day: Math.floor(Date.now() / DAY) });
  assert.strictEqual(net, change(100, 4, st.players[0].chips), 'the net is what the chips show, fee included');
  sql("INSERT OR IGNORE INTO persona_flow SELECT match, player, day, kind, stake, 3, fakes, humans, net + 1, units, won, fake_net, at FROM persona_flow WHERE player = " + who(a));
  assert.deepStrictEqual(sharpRows(a), rows, 'settling again writes nothing more');
  assert.strictEqual(sharpRows(b).length, 0, 'a match left early writes none');
  console.log('flow: a match with three computer players wrote one row with the right net and sharp count, a left match none');

  // the daily total appears once the day is over, and stays when the rows go
  sql('UPDATE persona_flow SET day = day - 1 WHERE player = ' + who(a));
  const hour = Math.floor(Date.now() / 3600000) * 3600000;
  await tick(hour);
  const day = Math.floor(Date.now() / DAY) - 1;
  const total = sql("SELECT matches, units, wins, fake_net FROM persona_day WHERE day = " + day + " AND kind = 'pub' AND stake = 100")[0];
  assert(total && total.matches >= 1, 'the total is there after the rollup');
  const mine = sql("SELECT count(*) AS n, sum(units) AS u, sum(won) AS w, sum(fake_net) AS f FROM persona_flow WHERE day = " + day + " AND kind = 'pub' AND stake = 100")[0];
  assert.deepStrictEqual([total.matches, total.units, total.wins, total.fake_net], [mine.n, mine.u, mine.w, mine.f]);
  await tick(hour);
  assert.strictEqual(sql("SELECT matches FROM persona_day WHERE day = " + day + " AND kind = 'pub' AND stake = 100")[0].matches, mine.n, 'a second run leaves it as it is');
  // the admin page shows each table's matches and the middle half's average result
  sql('UPDATE persona_flow SET day = day + 1 WHERE player = ' + who(a));
  const shown = (await adm('GET', 'flow', ADMIN)).body;
  const t100 = shown.flow.find(x => x.kind === 'pub' && x.stake === 100);
  assert(t100 && t100.matches >= 1 && t100.players >= 1 && typeof t100.mid === 'number' && t100.sharp === 0, 'the table is listed: ' + JSON.stringify(t100));
  assert(shown.days.some(x => x.day === day && x.kind === 'pub' && x.stake === 100 && x.matches === mine.n), 'and so are the day totals');
  // two people at one table are one match
  const ins = p => sql("INSERT INTO persona_flow (match, player, day, kind, stake, sharp, fakes, humans, net, units, won, fake_net, at) VALUES ('two', '" + p + "', " + Math.floor(Date.now() / DAY) + ", 'pub', 7, 0, 2, 2, 0, 0, 0, 0, " + Date.now() + ')');
  ins('p1');
  ins('p2');
  const two = (await adm('GET', 'flow', ADMIN)).body.flow.find(x => x.kind === 'pub' && x.stake === 7);
  assert.deepStrictEqual([two.matches, two.players], [1, 2], 'one match with two players: ' + JSON.stringify(two));
  sql("DELETE FROM persona_flow WHERE match = 'two'");
  sql('UPDATE persona_flow SET day = day - 1 WHERE player = ' + who(a));
  assert.strictEqual((await call('DELETE', '/api/me', a)).status, 200);
  assert.strictEqual(sql("SELECT count(*) AS n FROM persona_flow WHERE player = " + who(a))[0].n, 0, 'the account takes its rows with it');
  assert.strictEqual(sql("SELECT matches FROM persona_day WHERE day = " + day + " AND kind = 'pub' AND stake = 100")[0].matches, mine.n, 'the day total stays');
  console.log('flow: the day total is written once and outlives the rows and the account');

  // rows are kept 90 days
  // a time of its own: a run for tomorrow would write today's stats row before the metrics section does
  const T = Date.UTC(2032, 2, 9, 3, 5);
  const old = (id, at) => sql("INSERT INTO persona_flow (match, player, day, kind, stake, sharp, fakes, humans, net, units, won, fake_net, at) VALUES ('" + id + "', 'purge', " + Math.floor(at / DAY) + ", 'pub', 100, 0, 3, 1, 0, 0, 0, 0, " + at + ')');
  old('old', T - 91 * DAY);
  old('new', T - 89 * DAY);
  await tick(T);
  assert.deepStrictEqual(sql("SELECT match FROM persona_flow WHERE player = 'purge'").map(x => x.match), ['new'], 'rows older than 90 days go');
  sql("DELETE FROM persona_flow WHERE player = 'purge'");
  console.log('flow: kept 90 days');
  for (const x of [full, early]) {
    x.r.ws.close();
    x.h.ws.close();
  }
}

// a private room whose host starts with empty seats is found by quick play, and the match counts for both humans
async function openRoom() {
  const [host, x] = [await guest(), await guest()];
  link(host, x);
  level(4, host, x);
  const c = client('/ws/new');
  await c.ready;
  c.send({ t: 'create', auth: host.auth, players: 4, games: 4, stake: 500 });
  const ja = await c.next(m => m.t === 'joined');
  const rooms = [];
  c.handlers.push(m => { if (m.t === 'room') rooms.push(m); });
  await sleep(400);
  assert(rooms.every(m => m.finding === 0 && m.seats.filter(Boolean).length === 1), 'nobody comes before the host starts');
  const hx = await hub(x);
  const open = c.next(m => m.t === 'room' && m.finding === 3);
  c.send({ t: 'start' });
  await open;
  const sx = hx.next(m => m.t === 'seated');
  hx.send({ t: 'quick', stake: 500 });
  const S = await sx;
  assert.strictEqual(S.code, ja.code, 'quick play lands in the opened room');
  const fin = [];
  const finished = new Promise(res => { fin.res = res; });
  const o = { finish: z => { if (!fin.includes(z)) fin.push(z); if (fin.length === 2) fin.res(); } };
  Object.assign(c, { seat: ja.seat });
  const rx = seated(S);
  play(c, o);
  play(rx, o);
  await Promise.race([finished, new Promise((r, j) => setTimeout(() => j(new Error('timeout')), 120000))]);
  assert.strictEqual(c.st.players.filter(p => p.pid && personaIds([p.pid]) === 1).length, 2, 'the other two seats were filled by the pool');
  await sleep(600);
  for (const acc of [host, x]) {
    const p = (await call('GET', '/api/me', acc)).body;
    assert(p.games === 1 && p.xp >= 40, 'the match counts: games ' + p.games + ' xp ' + p.xp);
  }
  console.log('open friend room: strangers via quick play, personas for the rest, both humans credited');
  c.ws.close();
  rx.ws.close();
  hx.ws.close();
}

async function fixes() {
  const [a, b] = [await member(), await member()];
  await call('POST', '/api/friend', a, { id: b.id });
  await call('POST', '/api/friend', b, { id: a.id });
  const [h] = await hello({ auth: a.auth, at: 'training' }, m => m.t === 'hub');
  const at = async () => (await call('GET', '/api/friends', b)).body.friends.find(x => x.id === a.id).at;
  assert.deepStrictEqual(await at(), { w: 'training' }, 'hello carries where the player is');

  // a seat at a public table keeps the account out of an opened room too
  const s = h.next(m => m.t === 'seated');
  h.send({ t: 'quick', stake: 100 });
  const mine = seated(await s);
  await mine.next(m => m.t === 'room');
  link(a, b);
  const host = client('/ws/new');
  await host.ready;
  host.send({ t: 'create', auth: b.auth, players: 4, games: 4, stake: 100 });
  const ja = await host.next(m => m.t === 'joined');
  const open = host.next(m => m.t === 'room' && m.finding === 3);
  host.send({ t: 'start' });
  await open;
  const late = client('/ws/' + ja.code);
  await late.ready;
  late.send({ t: 'join', auth: a.auth });
  assert.strictEqual((await late.next(m => m.t === 'error')).k, 'busy');
  console.log('hello carries the whereabouts, an opened room refuses an account seated at a public table');
  for (const c of [mine, host, h]) c.ws.close();
}

// the host's start is refused without closing the host's socket, and the seated player is told why
async function held() {
  const [a, b] = [await guest(), await guest()];
  const h = await hub(a);
  const s = h.next(m => m.t === 'seated');
  h.send({ t: 'quick', stake: 100 });
  const mine = seated(await s);
  await mine.next(m => m.t === 'room');
  link(a, b);
  const host = client('/ws/new');
  await host.ready;
  host.send({ t: 'create', auth: b.auth, players: 4, games: 4, stake: 100 });
  const ja = await host.next(m => m.t === 'joined');
  const guestSock = client('/ws/' + ja.code);
  await guestSock.ready;
  guestSock.send({ t: 'join', auth: a.auth });
  const gj = await guestSock.next(m => m.t === 'joined');
  const no = host.next(m => m.t === 'error');
  const why = guestSock.next(m => m.t === 'error');
  host.send({ t: 'start' });
  const e = await no;
  assert.strictEqual(e.k, 'held');
  assert.strictEqual(e.seat, gj.seat);
  assert.strictEqual((await why).k, 'elsewhere');
  await sleep(300);
  assert.strictEqual(host.ws.readyState, 1, 'the host stays connected');
  for (const c of [mine, host, guestSock, h]) c.ws.close();

  // a started private room holds its players too
  const g = await pair(3, 3);
  await begin(g);
  const hx = await hub(g.accB);
  const busy = hx.next(m => m.t === 'error');
  hx.send({ t: 'quick', stake: 100 });
  assert.strictEqual((await busy).k, 'busy');
  console.log('start refused with held and the socket kept, a started private room counts as a seat');
  for (const c of [g.a, g.b, hx]) c.ws.close();
}

// the pace switch is gone: a stray fast flag makes an ordinary table, and nothing says fast or counts it apart
async function pace() {
  const [a, b] = [await guest(), await guest()];
  const [ha, hb] = [await hub(a), await hub(b)];
  const sit = async (h, fastOn) => {
    const s = h.next(m => m.t === 'seated');
    h.send({ t: 'quick', stake: 100, fast: fastOn });
    const sat = await s;
    const r = seated(sat);
    const room = await r.next(m => m.t === 'room');
    assert(!('fast' in room), 'the table sheet has no fast flag');
    return [sat, r];
  };
  const rooms = ha.next(m => m.t === 'rooms' && m.n[100] > 0, 10000);
  const [sa, ra] = await sit(ha, true);
  const [sb, rb] = await sit(hb, false);
  assert.strictEqual(sa.code, sb.code, 'a stray fast flag sits at the same table as everybody');
  assert(!('f' in await rooms), 'the room counts are one list');
  const st = await ra.next(m => m.t === 'state' && m.clock);
  leakCheck(st);
  assert(!('fast' in st));
  const k = st.clock.span / 30000;
  assert(k > 0 && k < 1, 'the clock is the normal one');
  console.log('pace: a fast flag from an old client is ignored, one table pool, normal clock');
  const host = link(await guest());
  const c = client('/ws/new');
  await c.ready;
  c.send({ t: 'create', auth: host.auth, players: 3, games: 3, stake: 100, fast: true, level: 'sharp' });
  const room = await c.next(m => m.t === 'room');
  assert(!('fast' in room));
  assert(!('level' in room), 'the server stops reading the level a client asks for, and a table has none');
  for (const x of [ra, rb, c, ha, hb]) x.ws.close();
}

// friend tables: 3 to 5 players, any stake in tens (0 moves no chips), guests only for nothing
async function friendTables() {
  const host = level(30, link(await member()));
  const visitor = level(4, await guest());
  const made = async (acc, o) => {
    const c = client('/ws/new');
    await c.ready;
    const r = c.next(m => m.t === 'joined' || m.t === 'error');
    c.send(Object.assign({ t: 'create', auth: acc.auth }, o));
    return [await r, c];
  };
  const refused = async (acc, o, k) => {
    const [m, c] = await made(acc, o);
    assert.strictEqual(m.k, k, JSON.stringify(o) + ' gave ' + (m.k || m.t));
    c.ws.close();
  };
  const allowed = async (acc, o) => {
    const [m, c] = await made(acc, o);
    assert.strictEqual(m.t, 'joined', JSON.stringify(o) + ' gave ' + m.k);
    return c;
  };
  for (const n of [2, 6]) await refused(host, { players: n, games: n === 2 ? 2 : 6, stake: 0 }, 'opts');
  for (const n of [3, 4, 5]) (await allowed(host, { players: n, games: n, stake: 0 })).ws.close();
  (await allowed(host, { players: 3, games: 3, stake: 10 })).ws.close();
  for (const stake of [15, -10, 5, 1e9 + 10, 1.5, '100']) await refused(host, { players: 3, games: 3, stake: stake }, 'opts');
  await refused(host, { players: 3, games: 3, stake: 1e9 }, 'poor');
  await refused(host, { players: 3, games: 3, stake: 3000 }, 'poor');
  (await allowed(host, { players: 3, games: 3, stake: 500 })).ws.close();
  console.log('friend tables: 3 to 5 players, stakes in tens from 0, nothing else');

  // a guest sits at no friend table, with a stake or without
  await refused(visitor, { players: 3, games: 3, stake: 10 }, 'guest');
  await refused(visitor, { players: 3, games: 3 }, 'guest');
  const [paid, pc] = await made(host, { players: 5, games: 5, stake: 500 });
  const g1 = client('/ws/' + paid.code);
  await g1.ready;
  const no = g1.next(m => m.t === 'error' || m.t === 'joined');
  g1.send({ t: 'join', auth: visitor.auth });
  assert.strictEqual((await no).k, 'guest', 'a guest cannot join a table with a stake');
  const [free, fc] = await made(host, { players: 3, games: 3, stake: 0 });
  const g2 = client('/ws/' + free.code);
  await g2.ready;
  g2.send({ t: 'join', auth: visitor.auth });
  assert.strictEqual((await g2.next(m => m.t === 'joined' || m.t === 'error')).k, 'guest', 'nor join one for nothing');
  console.log('friend tables: a guest is refused with a stake and without');
  for (const c of [g1, g2, fc]) c.ws.close();

  // the table stays a friend table when it is opened to others: a guest is not seated through quick play, and no code seats anyone
  const hv = await hub(visitor);
  const hg = await hub(await guest());
  const hs = await hub(level(4, link(await member())));
  const open = pc.next(m => m.t === 'room' && m.finding === 4);
  pc.send({ t: 'start' });
  await open;
  // all three at once, while the computer players are still arriving
  const sat = hv.next(m => m.t === 'seated');
  const e = hg.next(m => m.t === 'error');
  const sat2 = hs.next(m => m.t === 'seated');
  hg.send({ t: 'sit', code: paid.code });
  hs.send({ t: 'quick', stake: 500 });
  hv.send({ t: 'quick', stake: 500 });
  assert.strictEqual((await e).k, 'nocode', 'a code seats nobody at an opened table');
  assert.strictEqual((await sat2).code, paid.code, 'a signed-in account lands in it');
  assert.notStrictEqual((await sat).code, paid.code, 'and quick play does not seat a guest there');
  console.log('friend tables: an opened table keeps its kind on every way in');
  for (const x of [pc, hv, hg, hs]) x.ws.close();

  // for nothing: no chips move, no xp, no tokens; such a table cannot be opened to others, so every seat is a person
  const [a, b, c3] = [link(await member()), await member(), await member()];
  const ca = client('/ws/new');
  await ca.ready;
  ca.send({ t: 'create', auth: a.auth, players: 3, games: 3, stake: 0 });
  const ja = await ca.next(m => m.t === 'joined');
  const cb = client('/ws/' + ja.code);
  await cb.ready;
  cb.send({ t: 'join', auth: b.auth });
  await cb.next(m => m.t === 'joined');
  const cc = client('/ws/' + ja.code);
  await cc.ready;
  cc.send({ t: 'join', auth: c3.auth });
  await cc.next(m => m.t === 'joined');
  const fin = [played(Object.assign(ca, { seat: ja.seat })), played(cb), played(cc)];
  ca.send({ t: 'start' });
  await within(Promise.all(fin), 120000, 'match end');
  await sleep(800);
  assert.strictEqual(personaIds(ca.st.players.map(p => p.pid)), 0, 'no computer player at a table that was not opened');
  for (const acc of [a, b, c3]) {
    const p = (await call('GET', '/api/me', acc)).body;
    assert.deepStrictEqual([p.chips, p.xp, p.games, p.wins, p.tokens], [5000, 0, 0, 0, 0], 'nothing earned');
    assert.deepStrictEqual(sql('SELECT reason FROM chip_log WHERE player = ' + who(acc)).map(x => x.reason), ['start'], 'no chip rows');
    assert.strictEqual(sql('SELECT week_won AS n FROM players WHERE id = ' + who(acc))[0].n, 0);
  }
  assert.strictEqual(ca.st.res.xp, 0);
  const rows = seatsOf(ja.code);
  assert.deepStrictEqual(rows.map(x => [x.kind, x.stake, x.net]), [['friend', 0, 0], ['friend', 0, 0], ['friend', 0, 0]]);
  console.log('friend tables: a table for nothing moves no chips and earns nothing');
  ca.ws.close();
  cb.ws.close();
  cc.ws.close();
}

// a seat that was left is not given back to a join without its token
async function noRetake() {
  const [a, b, c] = [link(await guest()), await guest(), await guest()];
  link(b, c);
  const host = client('/ws/new');
  await host.ready;
  host.send({ t: 'create', auth: a.auth, players: 3, games: 3, stake: 100 });
  const ja = await host.next(m => m.t === 'joined');
  const join = async acc => {
    const x = client('/ws/' + ja.code);
    await x.ready;
    const r = x.next(m => m.t === 'joined' || m.t === 'error');
    x.send({ t: 'join', auth: acc.auth });
    const m = await r;
    return [m, x];
  };
  // before the start a seat is simply free again
  let [jb, xb] = await join(b);
  assert.strictEqual(jb.t, 'joined');
  xb.send({ t: 'leave' });
  await sleep(200);
  [jb, xb] = await join(b);
  assert.strictEqual(jb.t, 'joined', 'a pre-start leave frees the seat');
  const [jc, xc] = await join(c);
  assert.strictEqual(jc.t, 'joined');
  const going = [host, xb, xc].map(x => x.next(m => m.t === 'state'));
  host.send({ t: 'start' });
  await within(Promise.all(going), 20000, 'the match starts');
  xb.send({ t: 'leave' });
  await sleep(300);
  const [again] = await join(b);
  assert.strictEqual(again.k, 'left', 'the seat was left');
  // not listed again: the account can sit somewhere else
  const hb = await hub(b);
  const sat = hb.next(m => m.t === 'seated' || m.t === 'error');
  hb.send({ t: 'quick', stake: 100 });
  assert.strictEqual((await sat).t, 'seated', 'and is not held by the table it left');
  // a player who only lost the connection comes back with the token
  xc.ws.close();
  await sleep(200);
  const back = client('/ws/' + ja.code);
  await back.ready;
  const r = back.next(m => m.t === 'joined' || m.t === 'error');
  back.send({ t: 'join', token: jc.token });
  assert.strictEqual((await r).t, 'joined', 'the token still brings its owner back');
  console.log('noRetake: a left seat is refused, a dropped one is not');
  for (const x of [host, xb, back, hb]) x.ws.close();
}

const within = (p, ms, what) => {
  let t;
  const lim = new Promise((r, j) => { t = setTimeout(() => j(new Error('timeout: ' + what)), ms); });
  return Promise.race([p, lim]).finally(() => clearTimeout(t));
};
// plays a client to the end of the match; the promise fails if its socket closes first
const played = (c, o) => {
  const p = new Promise((res, rej) => play(c, Object.assign({ finish: res, abort: rej }, o)));
  p.catch(() => {});
  return p;
};

// an account whose first call came from this country, as the dev server is told by header
async function from(country, continent) {
  const acc = await member();
  const r = await call('GET', '/api/me', acc, null, null, { 'X-Country': country, 'X-Continent': continent });
  return Object.assign(acc, { region: r.body.region });
}

// quick play, the public lists and tournaments are split by region; friends, invites and joining a table are not
async function regions() {
  const { REGIONS, LEADS, regionOf, hint } = await import('../src/region.js');
  const map = [['TR', 'AS', 'tr'], ['DE', 'EU', 'eu'], ['RU', 'EU', 'eu'], ['CY', 'AS', 'eu'], ['GE', 'AS', 'eu'], ['AM', 'AS', 'eu'], ['US', 'NA', 'am'], ['MX', 'NA', 'am'],
    ['BR', 'SA', 'am'], ['EG', 'AF', 'mea'], ['ZA', 'AF', 'mea'], ['SA', 'AS', 'mea'], ['AE', 'AS', 'mea'], ['IR', 'AS', 'mea'], ['IL', 'AS', 'mea'], ['YE', 'AS', 'mea'],
    ['IN', 'AS', 'ap'], ['JP', 'AS', 'ap'], ['KZ', 'AS', 'ap'], ['AU', 'OC', 'ap'], ['NZ', 'OC', 'ap'], ['T1', 'T1', 'eu'], [undefined, undefined, 'eu']];
  for (const [c, k, r] of map) assert.strictEqual(regionOf(c, k), r, c + ' ' + k);
  assert.deepStrictEqual(hint('GABC'), { locationHint: 'eeur' });
  assert.deepStrictEqual(REGIONS.map(r => hint(LEADS[r][0] + 'AAA').locationHint), ['enam', 'weur', 'eeur', 'me', 'apac']);
  assert.strictEqual(hint('SAAA'), undefined, 'a private code has no hint');

  // the first call sets it from the country and later ones leave it; the player can change it
  const tr = await from('TR', 'AS');
  assert.strictEqual(tr.region, 'tr');
  assert.strictEqual((await call('GET', '/api/me', tr, null, null, { 'X-Country': 'JP', 'X-Continent': 'AS' })).body.region, 'tr');
  assert.strictEqual((await call('POST', '/api/region', tr, { region: 'xx' })).status, 400);
  assert.strictEqual((await call('POST', '/api/region', tr)).status, 400);
  assert.strictEqual((await call('POST', '/api/region', tr, { region: 'ap' })).body.region, 'ap');
  assert.strictEqual((await call('GET', '/api/me', tr)).body.region, 'ap');
  assert.strictEqual((await call('POST', '/api/region', { id: tr.id, secret: '0'.repeat(64) }, { region: 'am' })).status, 401);
  assert.strictEqual((await from('US', 'NA')).region, 'am');
  assert.strictEqual((await call('GET', '/api/me', await member())).body.region, 'eu', 'no country means Europe');
  console.log('regions: set from the country on the first call, changed by the player');

  // quick play never crosses regions and a public list shows its own region only
  // the table fills with computer players after 80 to 160 ms, so on a slow machine the second one can land at the next table
  let A, B;
  const hubs = [];
  for (let i = 0; ; i++) {
    const [a, c, b, w] = [await from('DE', 'EU'), await from('FR', 'EU'), await from('TR', 'AS'), await from('TR', 'AS')];
    const [ha, hc, hb, hw] = [await hub(a), await hub(c), await hub(b), await hub(w)];
    hubs.push(ha, hc, hb, hw);
    const sa = ha.next(m => m.t === 'seated');
    ha.send({ t: 'quick', stake: 100 });
    A = await sa;
    const sb = hb.next(m => m.t === 'seated');
    hb.send({ t: 'quick', stake: 100 });
    B = await sb;
    assert.notStrictEqual(A.code, B.code, 'a Turkish player does not sit at a European table');
    assert(LEADS.eu.includes(A.code[0]) && LEADS.tr.includes(B.code[0]), 'a table code carries its region');
    const sc = hc.next(m => m.t === 'seated');
    hc.send({ t: 'quick', stake: 100 });
    if ((await sc).code === A.code) break;
    assert(i < 4, 'the same region still matches');
    console.log('regions: the second player was seated at another table, trying again');
  }
  console.log('regions: quick play stays inside the region');

  // the list and the next quick play follow a change of region
  for (let i = 0; ; i++) {
    const [x, y] = [await from('DE', 'EU'), await from('TR', 'AS')];
    level(4, x, y);
    const [hx, hy] = [await hub(x), await hub(y)];
    hubs.push(hx, hy);
    const sx = hx.next(m => m.t === 'seated');
    hx.send({ t: 'quick', stake: 500 });
    const X = await sx;
    await call('POST', '/api/region', y, { region: 'eu' });
    const sy = hy.next(m => m.t === 'seated');
    hy.send({ t: 'quick', stake: 500 });
    // a table that filled up in the meantime is not the one quick play finds
    if ((await sy).code === X.code) break;
    assert(i < 4, 'quick play follows the new region');
    console.log('regions: the table filled before the second player came, trying again');
  }
  console.log('regions: changing region moves the open lobby');

  // friends meet across regions: an invite, then a seat at the friend's table
  const rooms = [];
  for (let i = 0; ; i++) {
    const [f1, f2] = [await from('GB', 'EU'), await from('JP', 'AS')];
    await befriend(f1, f2);
    const [h1, h2] = [await hub(f1), await hub(f2)];
    const s1 = h1.next(m => m.t === 'seated');
    h1.send({ t: 'quick', stake: 100 });
    const F = await s1;
    const r1 = seated(F);
    rooms.push(r1);
    hubs.push(h1, h2);
    await r1.next(m => m.t === 'room');
    const inv = h2.next(m => m.t === 'invited');
    r1.send({ t: 'invite', to: f2.id });
    assert.strictEqual((await inv).code, F.code);
    const s2 = h2.next(m => m.t === 'seated' || m.t === 'error');
    h2.send({ t: 'sit', code: F.code });
    const got = await s2;
    if (got.code === F.code) break;
    assert(got.k === 'nocode' && i < 4, 'a friend from another region sits at the table: ' + JSON.stringify(got));
    console.log('regions: the table filled before the friend came, trying again');
  }
  console.log('regions: friends invite and join across regions');

  // a tournament form is per region: a player of another region starts alone, one of the same region joins
  const [t1, t2, t3] = [await from('DE', 'EU'), await from('TR', 'AS'), await from('NL', 'EU')];
  link(t1, t2, t3);
  const [g1, g2, g3] = [await hub(t1), await hub(t2), await hub(t3)];
  const one = g1.next(m => m.t === 'cup' && m.buy === 1000);
  g1.send({ t: 'cup', buy: 1000 });
  assert.strictEqual((await one).n, 1);
  const two = g2.next(m => m.t === 'cup' && m.buy === 1000);
  g2.send({ t: 'cup', buy: 1000 });
  assert.strictEqual((await two).n, 1, 'a European form does not take a Turkish player');
  const three = g3.next(m => m.t === 'cup' && m.buy === 1000);
  g3.send({ t: 'cup', buy: 1000 });
  assert((await three).n >= 2, 'a player of the same region joins the form');
  for (const g of [g1, g2, g3]) g.send({ t: 'cup', buy: 0 });
  await sleep(300);
  console.log('regions: tournament forms stay inside the region');
  for (const h of [...hubs, g1, g2, g3]) h.ws.close();
  for (const r of rooms) r.ws.close();
}

// two humans quick-play the same table at this stake; the personas fill the rest
async function seatTwo(stake) {
  const accA = await guest();
  const accB = await guest();
  if (stake > 100) level(4, accA, accB);
  const a = await hub(accA);
  const b = await hub(accB);
  const sa = a.next(m => m.t === 'seated');
  a.send({ t: 'quick', stake: stake });
  const A = await sa;
  const sb = b.next(m => m.t === 'seated');
  b.send({ t: 'quick', stake: stake });
  const B = await sb;
  assert.strictEqual(B.code, A.code, 'two quick players share a table');
  const t = { accA, accB, a, b, A, B, ra: seated(A), rb: seated(B) };
  t.offer = [t.ra, t.rb].map(c => c.next(m => m.t === 'state' && m.rm, 150000));
  for (const c of [t.ra, t.rb]) play(c, { finish: () => {} });
  return t;
}

const escrows = acc => sql("SELECT ref FROM chip_log WHERE player = '" + acc.id + "' AND reason = 'escrow'").map(x => x.ref);
const fees = acc => sql("SELECT delta FROM chip_log WHERE player = '" + acc.id + "' AND reason = 'fee'").map(x => x.delta);

// both humans press Rematch: the same room deals again and stakes are taken again under new refs
async function rematchBoth() {
  const t = await seatTwo(100);
  const [ma, mb] = await within(Promise.all(t.offer), 120000, 'match end');
  for (const m of [ma, mb]) {
    assert.strictEqual(m.phase, 'matchend');
    assert(m.rm.left > 0 && m.rm.left <= 15000);
    assert.strictEqual(m.rm.mine, false);
  }
  const line = t.rb.next(m => m.t === 'typed');
  t.ra.send({ t: 'text', x: 'good game' });
  assert.strictEqual((await line).x, 'good game');
  const next = [t.ra, t.rb].map(c => c.next(m => m.t === 'state' && m.phase !== 'matchend'));
  t.ra.send({ t: 'rematch' });
  t.rb.send({ t: 'rematch' });
  const [na, nb] = await within(Promise.all(next), 30000, 'new match');
  for (const m of [na, nb]) {
    assert.strictEqual(m.gameNo, 1);
    assert.strictEqual(m.lb, 0);
    assert.strictEqual(m.n, 4);
  }
  assert([t.accA, t.accB].every(acc => na.players.some(p => p.pid === acc.id)));
  for (const acc of [t.accA, t.accB]) {
    const refs = escrows(acc);
    assert.strictEqual(refs.length, 2);
    assert.notStrictEqual(refs[0], refs[1]);
    assert.deepStrictEqual(fees(acc), [-5, -5], 'a rematch charges the fee again');
  }
  const again = client('/ws/' + t.B.code);
  await again.ready;
  const old = [];
  again.handlers.push(m => { if (m.t === 'typed') old.push(m); });
  again.send({ t: 'join', token: t.B.token });
  await again.next(m => m.t === 'state');
  await sleep(400);
  assert.deepStrictEqual(old, [], 'a rematch starts with an empty chat log');
  again.ws.close();
  console.log('rematch: both pressed, the room dealt again with a new escrow each');
  for (const c of [t.ra, t.rb, t.a, t.b]) c.ws.close();
}

// one presses and the other cannot cover the stake: the second is sent back and the seat is looked for again
async function rematchOne() {
  const t = await seatTwo(100);
  // the window is short, so the chips go down while the match runs; the payout cannot bring them back to 1,000
  for (let i = 0; !t.rb.st; i++) {
    assert(i < 1200, 'rematch: the second player never got a state');
    await sleep(50);
  }
  sql("UPDATE players SET chips = 100 WHERE id = '" + t.accB.id + "'");
  await within(Promise.all(t.offer), 120000, 'match end');
  const poor = t.rb.next(m => m.t === 'error');
  t.rb.send({ t: 'rematch' });
  assert.strictEqual((await poor).k, 'poor');
  const closed = new Promise(res => t.rb.ws.on('close', res));
  const room = t.ra.next(m => m.t === 'room');
  const next = t.ra.next(m => m.t === 'state' && m.phase !== 'matchend');
  t.ra.send({ t: 'rematch' });
  assert.strictEqual(await within(closed, 5000, 'sent back'), 1000);
  const r = await within(room, 5000, 'room');
  const seed = (await call('GET', '/api/me', t.accB)).body.seed;
  assert(r.seats.includes(null) && r.finding > 0);
  assert(r.seats.every(x => !x || x.seed !== seed), 'the one who did not press is not seated');
  const st = await within(next, 30000, 'new match');
  assert.strictEqual(st.players.length, 4);
  assert(st.players.every(p => p.pid !== t.accB.id));
  assert(st.players.some(p => p.pid === t.accA.id));
  assert.strictEqual(escrows(t.accA).length, 2);
  assert.strictEqual(escrows(t.accB).length, 1);
  console.log('rematch: the poor player got poor and was sent back, the seat was refilled');
  for (const c of [t.ra, t.a, t.b]) c.ws.close();
}

// a player who pressed and then lost the connection is not charged for the next match
async function rematchAway() {
  const t = await seatTwo(100);
  await within(Promise.all(t.offer), 120000, 'match end');
  const next = t.ra.next(m => m.t === 'state' && m.phase !== 'matchend');
  t.rb.send({ t: 'rematch' });
  t.ra.send({ t: 'rematch' });
  t.rb.ws.close();
  const st = await within(next, 30000, 'new match');
  assert(st.players.every(p => p.pid !== t.accB.id));
  assert.strictEqual(escrows(t.accA).length, 2);
  assert.strictEqual(escrows(t.accB).length, 1);
  console.log('rematch: a player who dropped after pressing was not charged');
  for (const c of [t.ra, t.a, t.b]) c.ws.close();
}

// nobody presses: the window closes and the personas are free again
async function rematchNone() {
  const acc = level(4, await guest());
  const h = await hub(acc);
  const s = h.next(m => m.t === 'seated');
  h.send({ t: 'quick', stake: 500 });
  const sat = await s;
  const r = seated(sat);
  const offer = r.next(m => m.t === 'state' && m.rm);
  play(r, { finish: () => {} });
  await within(offer, 120000, 'match end');
  const over = r.next(m => m.t === 'state' && m.phase === 'matchend' && !m.rm);
  await within(over, 5000, 'window closing');
  const held = () => sql("SELECT count(*) AS n FROM personas WHERE busy = '" + sat.code + "'")[0].n;
  assert.strictEqual(held(), 0);
  console.log('rematch: nobody pressed, the personas are free again');
  r.ws.close();
  h.ws.close();
}

// a friend table takes the same path; with every seat kept the match starts at once
async function rematchFriends() {
  const accA = await guest();
  const accB = await guest();
  link(accA, accB);
  const a = client('/ws/new');
  await a.ready;
  a.send({ t: 'create', auth: accA.auth, players: 3, games: 15, stake: 100 });
  const ja = await a.next(m => m.t === 'joined');
  const b = client('/ws/' + ja.code);
  await b.ready;
  b.send({ t: 'join', auth: accB.auth });
  await b.next(m => m.t === 'joined');
  // fifteen games can take longer than the default wait on a busy machine
  const offer = [a, b].map(c => c.next(m => m.t === 'state' && m.rm, 120000));
  for (const c of [a, b]) play(c, { finish: () => {} });
  const dealt = a.next(m => m.t === 'state');
  let gaveUp = false;
  a.handlers.push(m => { if (m.t === 'error' && m.k === 'dealfail') gaveUp = true; });
  a.send({ t: 'start' });
  // a failure while dealing again is retried, though the first deal is long past; set once the first deal is done, since the
  // rematch window is too short to stop for a database call
  await dealt;
  breakDeal({ kind: 'friend', n: 1, seat: 0 });
  await within(Promise.all(offer), 120000, 'match end');
  const next = [a, b].map(c => c.next(m => m.t === 'state' && m.phase !== 'matchend'));
  a.send({ t: 'rematch' });
  b.send({ t: 'rematch' });
  await within(Promise.all(next), 30000, 'new match');
  assert.strictEqual(JSON.parse(sql("SELECT value FROM settings WHERE key = 'faildeal'")[0].value).n, 0, 'the hook fired once');
  assert(!gaveUp, 'the failed deal was retried, not given up');
  mendDeal();
  assert.strictEqual(escrows(accA).length, 2);
  assert.strictEqual(escrows(accB).length, 2);
  assert.deepStrictEqual([fees(accA), fees(accB)], [[-5, -5], [-5, -5]]);
  console.log('rematch: a friend table dealt again');
  a.ws.close();
  b.ws.close();
}

// the achievements an account has earned, sorted
const achKeys = acc => sql('SELECT key FROM ach WHERE player = ' + who(acc) + ' ORDER BY key').map(r => r.key);
const cupIn = acc => sql("SELECT delta, ref FROM chip_log WHERE reason = 'cup' AND player = '" + acc.id + "' ORDER BY id");

// withdrawing, by message or by closing the app, costs nothing and frees the player
async function cupCancel() {
  const acc = level(10, link(await guest()));
  const h = await hub(acc);
  const counts = [];
  h.handlers.push(m => m.t === 'cup' && m.buy && counts.push(m.n));
  const first = h.next(m => m.t === 'cup' && m.buy === 5000);
  h.send({ t: 'cup', buy: 5000 });
  const f = await first;
  assert.strictEqual(f.n, 1);
  assert(f.left > 0 && f.left <= 20000 * 0.02 + 1);
  const no = h.next(m => m.t === 'error');
  h.send({ t: 'quick', stake: 100 });
  assert.strictEqual((await no).k, 'busy', 'a registered player is held');
  // cancel early: under the test pace the eight can be there within half a second, and a started tournament has no way out
  // counts already holds what came while the busy answer was awaited
  for (let i = 0; i < 400 && Math.max(...counts) < 3; i++) await sleep(50);
  assert(Math.max(...counts) >= 3, 'the form filled with computer players');
  const before = Math.max(...counts);
  const out = h.next(m => m.t === 'cup' && m.buy === 0);
  h.send({ t: 'cup', buy: 0 });
  await out;
  const again = h.next(m => m.t === 'cup' && m.buy === 5000);
  h.send({ t: 'cup', buy: 5000 });
  assert((await again).n >= before, 'signing straight back in finds the same count');
  h.ws.close();
  await sleep(800);
  const h2 = await hub(acc);
  const fresh = h2.next(m => m.t === 'cup' && m.buy === 5000);
  h2.send({ t: 'cup', buy: 5000 });
  assert.strictEqual((await fresh).n, 1, 'closing the app withdrew the player');
  h2.send({ t: 'cup', buy: 0 });
  await h2.next(m => m.t === 'cup' && m.buy === 0);
  assert.strictEqual(cupIn(acc).length, 0, 'nothing was taken');
  assert.strictEqual((await call('GET', '/api/me', acc)).body.chips, 5000);
  console.log('tournament: withdrawing costs nothing and frees the player');
  h2.ws.close();
}

// a hello tells a player who is in no tournament, so an app that missed the message can clear its state
async function cupHello() {
  const acc = await guest();
  const [c] = await within(hello({ auth: acc.auth }, m => m.t === 'cup' && m.buy === 0), 20000, 'a hello says there is no tournament');
  c.ws.close();
  console.log('tournament: a hello from an unregistered player gets buy 0');
}

// a failure while the buy-ins are taken leaves the form, and the repeat takes nobody's chips twice
async function cupRetry() {
  const [a, b] = await Promise.all([guest(), guest()]);
  link(a, b);
  sql("CREATE TRIGGER nopay BEFORE INSERT ON chip_log WHEN new.player = '" + b.id + "' AND new.ref LIKE '%:in' BEGIN SELECT RAISE(ABORT, 'down'); END");
  const ha = await hub(a);
  const hb = await hub(b);
  const msgs = [];
  for (const h of [ha, hb]) h.handlers.push(m => msgs.push(m));
  const ra = ha.next(m => m.t === 'cup' && m.buy === 1000);
  ha.send({ t: 'cup', buy: 1000 });
  await ra;
  const rb = hb.next(m => m.t === 'cup' && m.buy === 1000);
  hb.send({ t: 'cup', buy: 1000 });
  await rb;
  msgs.length = 0;
  for (let i = 0; i < 400 && !cupIn(a).length; i++) await sleep(50);
  assert.strictEqual(cupIn(a).length, 1, 'the first buy-in was taken before the failure');
  await sleep(300);
  assert(!msgs.some(m => m.t === 'seated' || m.t === 'cup' && m.buy === 0 || m.t === 'cup' && m.n > 8), 'the form waits');
  // the form is full and may have charged someone, so a withdraw is refused and the player is told the state again
  const back = ha.next(m => m.t === 'cup' && m.buy === 1000 && m.n === 8);
  ha.send({ t: 'cup', buy: 0 });
  await within(back, 3000, 'a refused withdraw gets the state back');
  const sa = ha.next(m => m.t === 'seated');
  const sb = hb.next(m => m.t === 'seated');
  sql('DROP TRIGGER nopay');
  assert.strictEqual((await within(sa, 10000, 'the retry seats the first')).cup, 'first');
  assert.strictEqual((await within(sb, 10000, 'the retry seats the second')).cup, 'first');
  assert.strictEqual(cupIn(a).length, 1, 'taken once');
  assert.strictEqual(cupIn(b).length, 1);
  assert.strictEqual((await call('GET', '/api/me', a)).body.chips, 4000);
  console.log('tournament: a failed start was retried without charging twice');
  ha.ws.close();
  hb.ws.close();
}

// a tournament whose humans all fail to pay at the start is dropped, not played by personas alone
async function cupGone() {
  const t0 = Date.now();
  const acc = link(await guest());
  // the account can register, but its chips never move, as if it were deleted before the start
  sql("CREATE TRIGGER frozen BEFORE UPDATE ON players WHEN old.id = '" + acc.id + "' AND new.chips < old.chips BEGIN SELECT RAISE(IGNORE); END");
  const h = await hub(acc);
  const poor = h.next(m => m.t === 'error' && m.k === 'poor');
  h.send({ t: 'cup', buy: 1000 });
  await within(poor, 10000, 'the start fails');
  await sleep(1500);
  sql('DROP TRIGGER frozen');
  assert.strictEqual(sql('SELECT count(*) AS n FROM personas WHERE busy IS NOT NULL AND busy_at >= ' + t0)[0].n, 0, 'no personas are left claimed');
  console.log('tournament: nobody paid, so nothing started');
  h.ws.close();
}

async function cupPoor() {
  const acc = level(10, link(await guest()));
  sql("UPDATE players SET chips = 999 WHERE id = '" + acc.id + "'");
  const h = await hub(acc);
  const seen = [];
  h.handlers.push(m => seen.push(m));
  const no = h.next(m => m.t === 'error');
  h.send({ t: 'cup', buy: 1000 });
  assert.strictEqual((await no).k, 'poor');
  const no2 = h.next(m => m.t === 'error');
  h.send({ t: 'cup', buy: 12 });
  h.send({ t: 'cup', buy: 5000 });
  assert.strictEqual((await no2).k, 'poor');
  await sleep(200);
  assert(!seen.some(m => m.t === 'cup' && m.buy), 'a poor player is not registered');
  assert.strictEqual(cupIn(acc).length, 0);
  console.log('tournament: a player who cannot cover the buy-in is refused');
  h.ws.close();
}

// Humans enter and personas fill the rest. Nothing moves at the first tables, and the final pays 50/25/15/10 of 90 % of eight buy-ins.
// With six humans one leaves right after the start: it is let go at once, gets no prize, and its share stays unpaid.
async function cupRun(n, buy = 1000) {
  const sharp = buy === 1000 ? 1 : 2;
  const prizes = [3600, 1800, 1080, 720].map(x => x * buy / 1000);
  const hs = [];
  const finals = new Set();
  const probes = [];
  let snap = null;
  const accs = await Promise.all(Array.from({ length: n }, async () => level(10, link(await guest()))));
  // two cup matches take a player from 8 to 10 matches, so a tournament alone can pay matches_10
  sql('UPDATE players SET pub_matches = 8 WHERE id IN (' + accs.map(a => who(a)).join(', ') + ')');
  sql("UPDATE settings SET value = '1' WHERE key = 'ach'");
  for (const acc of accs) {
    const h = await hub(acc);
    const x = { acc: acc, h: h, counts: [], msgs: [], rooms: [], round: null, leaver: n === 6 && hs.length === 5, late: n === 2 };
    x.end = new Promise(res => h.handlers.push(m => {
      x.msgs.push(m);
      if (m.t === 'cup' && m.buy) x.counts.push(m.n);
      if (m.t === 'cupout' || m.t === 'cupend') res(m);
      if (m.t !== 'seated' || !m.cup) return;
      assert.strictEqual(m.cup, x.round ? 'final' : 'first');
      assert(x.rooms.every(r => r.ws.readyState === 1), 'the first table is kept until the final opens');
      x.round = m.cup;
      // the leaver may have qualified and sit at the final as a stand-in; a join without a token must not take the seat back
      if (m.cup === 'final' && n === 6 && !x.leaver && !finals.has(m.code)) {
        finals.add(m.code);
        const lv = hs[5].acc;
        probes.push((async () => {
          const t = client('/ws/' + m.code);
          await t.ready;
          const got = t.next(z => z.t === 'error' || z.t === 'joined');
          t.send({ t: 'join', auth: lv.auth });
          const z = await got;
          t.ws.close();
          return z;
        })());
      }
      for (const r of x.rooms) r.ws.close();
      const r = seated(m);
      play(r, { finish: c => {
        if (!x.late || x.round !== 'final' || x.sent) return;
        x.sent = true;
        c.send({ t: 'leave' });
      } });
      x.rooms = [r];
      if (x.leaver) r.ready.then(() => sleep(300)).then(() => {
        r.send({ t: 'leave' });
        res({ t: 'left' });
        // the seat is a stand-in's now, and a join without its token is turned away
        x.again = sleep(400).then(async () => {
          const t = client('/ws/' + m.code);
          await t.ready;
          const got = t.next(z => z.t === 'error' || z.t === 'joined');
          t.send({ t: 'join', auth: acc.auth });
          const z = await got;
          t.ws.close();
          return z;
        });
      });
      // the personas of this tournament stay level so no match brings a bonus, and their chips are noted
      if (!snap) {
        const id = cupIn(acc)[0].ref.split(':')[0];
        sql("UPDATE personas SET level = 20, xp = 19000 WHERE busy = '" + id + "'");
        snap = { id: id, rows: sql("SELECT id, chips FROM personas WHERE busy = '" + id + "'") };
      }
    }));
    hs.push(x);
  }
  const a = hs[0];
  const t0 = Date.now();
  const first = a.h.next(m => m.t === 'cup');
  a.h.send({ t: 'cup', buy: buy });
  assert.strictEqual((await first).n, 1);
  for (const x of hs.slice(1)) {
    x.h.send({ t: 'cup', buy: buy });
    await sleep(20);
  }
  const held = a.h.next(m => m.t === 'error');
  a.h.send({ t: 'quick', stake: 100 });
  assert.strictEqual((await held).k, 'busy');
  for (let i = 0; i < 1800 && !a.counts.includes(8); i++) await sleep(50);
  assert.deepStrictEqual(a.counts, [1, 2, 3, 4, 5, 6, 7, 8], 'the count climbs one at a time');
  console.log('tournament: the count climbed to 8 in ' + (Date.now() - t0) + 'ms');

  await within(Promise.all(hs.map(x => x.end)), 400000, 'tournament');
  const ids = () => snap.rows.map(r => "'" + r.id + "'").join(',');
  for (let i = 0; i < 480 && sql("SELECT count(*) AS n FROM personas WHERE busy = '" + snap.id + "'")[0].n; i++) await sleep(500);
  assert.strictEqual(sql("SELECT count(*) AS n FROM personas WHERE busy = '" + snap.id + "'")[0].n, 0, 'the personas are free again');
  await sleep(500);

  if (n === 6) {
    const got = await Promise.all(probes);
    assert(got.length && got.every(z => z.t === 'error'), 'the leaver cannot join a final table');
    console.log('tournament: the leaver was turned away from the final: ' + got.map(z => z.k).join(','));
  }
  let paid = 0;
  let flowRows = 0;
  for (const x of hs) {
    assert(!x.msgs.some(m => /bot|fake|persona/i.test(JSON.stringify(m))), 'no hub message says bot');
    const rows = cupIn(x.acc);
    assert.deepStrictEqual(rows[0], { delta: -buy, ref: snap.id + ':in' }, 'the buy-in is taken once');
    assert.strictEqual(new Set(rows.map(r => r.ref)).size, rows.length, 'refs are unique');
    const log = sql("SELECT reason, delta FROM chip_log WHERE player = '" + x.acc.id + "'");
    assert(!log.some(r => r.reason === 'escrow' || r.reason === 'match'), 'no chips moved at a table');
    const me = (await call('GET', '/api/me', x.acc)).body;
    assert.strictEqual(me.chips, log.reduce((n, r) => n + r.delta, 0), 'every chip change is logged');
    const end = x.msgs.find(m => m.t === 'cupend');
    if (x.leaver) {
      assert(!end && rows.length === 1 && !x.msgs.some(m => m.t === 'cupout'), 'the leaver got nothing');
      assert.strictEqual((await x.again).k, 'left', 'a left seat of a tournament table is not taken back');
      const sat = x.h.next(m => m.t === 'seated');
      x.h.send({ t: 'quick', stake: 100 });
      await within(sat, 5000, 'the leaver is free');
      console.log('tournament: a human who left was let go and paid only the buy-in');
      continue;
    }
    const week = sql("SELECT week_won AS n FROM players WHERE id = '" + x.acc.id + "'")[0].n;
    if (!end) {
      assert.strictEqual(rows.length, 1);
      assert(x.msgs.some(m => m.t === 'cupout'));
      assert.strictEqual(week, 0);
      assert.deepStrictEqual([sql('SELECT cups FROM players WHERE id = ' + who(x.acc))[0].cups >= 1, sql("SELECT count(*) AS n FROM ev_done WHERE ref = 'cf:" + snap.id + ':' + x.acc.id + "'")[0].n], [true, 0], 'a knocked out seat counted its match but not a final');
      const out = sql('SELECT pub_matches, cups FROM players WHERE id = ' + who(x.acc))[0];
      assert.deepStrictEqual(achKeys(x.acc).filter(k => /^(first_match|first_cup|matches_10|cup_final|cup_win)$/.test(k)), out.pub_matches >= 10 ? ['first_cup', 'first_match', 'matches_10'] : ['first_cup', 'first_match'], 'a cup match counts as a match, a final was not reached');
      const fl = sharpRows(x.acc);
      assert(fl.length === (n === 2 ? 1 : fl.length) && fl.length <= 1 && fl.every(r => r.kind === 'cup' && r.stake === buy && r.net === -buy && r.won === 0 && r.sharp === sharp), 'a human knocked out is logged at the buy-in');
      flowRows += fl.length;
      console.log('tournament: a human went out after the first round and paid only the buy-in');
      continue;
    }
    assert.strictEqual(x.round, 'final');
    assert.strictEqual(end.prize, prizes[end.place - 1], 'leaving after the final does not cost the prize');
    assert.deepStrictEqual(rows[1], { delta: end.prize, ref: snap.id + ':out' });
    const st = x.rooms[0].st;
    assert.strictEqual(st.cup.round, 'final');
    assert.strictEqual(st.cup.place, end.place);
    assert.strictEqual(st.stake, 0);
    assert.deepStrictEqual(st.cup.prizes, prizes);
    assert.strictEqual(week, Math.max(0, end.prize - buy));
    assert.deepStrictEqual([sql('SELECT cups FROM players WHERE id = ' + who(x.acc))[0].cups, sql("SELECT count(*) AS n FROM ev_done WHERE ref = 'cf:" + snap.id + ':' + x.acc.id + "'")[0].n], [2, 1], 'two cup matches and one final counted');
    assert.deepStrictEqual(achKeys(x.acc).filter(k => /^(first_match|first_cup|matches_10|cup_final|cup_win)$/.test(k)), ['cup_final', ...end.place === 1 ? ['cup_win'] : [], 'first_cup', 'first_match', 'matches_10'], 'the final and the win are paid, and the cup matches counted as matches');
    assert.strictEqual(sql("SELECT coalesce(sum(delta), 0) AS n FROM chip_log WHERE reason = 'achievement' AND ref IN ('ach:cup_final', 'ach:cup_win', 'ach:first_cup') AND player = " + who(x.acc))[0].n, 8500 - (end.place === 1 ? 0 : 5000));
    const fl = sharpRows(x.acc);
    assert(fl.length === (n === 2 ? 1 : fl.length) && fl.length <= 1 && fl.every(r => r.kind === 'cup' && r.stake === buy && r.net === end.prize - buy && r.won === (end.place === 1 ? 1 : 0) && r.sharp === sharp), 'a finalist is logged by place');
    flowRows += fl.length;
    paid += end.prize;
    console.log('tournament: a human placed ' + end.place + ' at the final and got ' + end.prize);
  }
  assert(flowRows >= (n === 2 ? 2 : 1), 'the tournament wrote its flow rows');
  const after = sql('SELECT sum(chips) AS n FROM personas WHERE id IN (' + ids() + ')')[0].n;
  paid += after - snap.rows.reduce((n, r) => n + r.chips, 0);
  const unpaid = 72 * buy / 10 - paid;
  assert(n === 6 ? [0, ...prizes].includes(unpaid) : unpaid === 0, 'the pool was paid out, less the share of a leaver: ' + unpaid);
  sql('UPDATE players SET chips = chips + 5000 WHERE id = ' + who(a.acc));
  const free = a.h.next(m => m.t === 'seated');
  a.h.send({ t: 'quick', stake: 100 });
  await within(free, 5000, 'free after the tournament');
  console.log('tournament: 8 x ' + buy + ' paid out by place, players held during and free after');
  for (const x of hs) {
    for (const r of x.rooms) r.ws.close();
    x.h.ws.close();
  }
  sql("UPDATE settings SET value = '0' WHERE key = 'ach'");
}

// Plays APNs (8792 production, 8793 sandbox), FCM and Google's token endpoint (8794), and records what the worker sends.
// A rule per token picks the answer: { apns: [400, 'BadDeviceToken'], sandbox: [...], fcm: [404, 'UNREGISTERED', status, message] }.
function fakePush() {
  const f = { apns: [], sandbox: [], fcm: [], exchanges: [], rules: {}, dead: new Set(), revoke: false };
  f.clear = () => { f.apns.length = f.sandbox.length = f.fcm.length = 0; };
  const serve = (name, port, fn) => fake(name, port, (req, res) => new Promise((ok, no) => {
    let b = '';
    req.on('data', d => { b += d; });
    req.on('end', () => {
      try {
        const [status, o] = fn(req, b);
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(o || {}));
        ok();
      } catch (e) { no(e); }
    });
  }));
  const servers = [['apns', 'APNS', 8792], ['sandbox', 'SANDBOX', 8793]].map(([k, p, d]) => serve(k, port(p, d), (req, b) => {
    if (!/^\/3\/device\/[^/]+$/.test(req.url)) return [404, { reason: 'BadPath' }];
    const token = req.url.split('/').pop();
    f[k].push({ token: token, url: req.url, headers: req.headers, body: JSON.parse(b) });
    const rule = (f.rules[token] || {})[k] || [200];
    return [rule[0], rule[1] && { reason: rule[1] }];
  }));
  servers.push(serve('fcm', port('FCM', 8794), (req, b) => {
    if (req.url !== '/token' && !/^\/v1\/projects\/[^/]+\/messages:send$/.test(req.url)) return [404, {}];
    if (req.url === '/token') {
      const at = 'at-' + crypto.randomBytes(8).toString('hex');
      f.exchanges.push({ form: new URLSearchParams(b), at: at });
      return [200, { access_token: at, expires_in: 3600, token_type: 'Bearer' }];
    }
    const message = JSON.parse(b).message;
    const bearer = (req.headers.authorization || '').replace('Bearer ', '');
    f.fcm.push({ token: message.token, url: req.url, bearer: bearer, message: message });
    // the worker keeps its bearer between runs of this file, so any at- one is good until it is refused
    if (f.revoke || f.dead.has(bearer) || !bearer.startsWith('at-')) {
      f.revoke = false;
      f.dead.add(bearer);
      return [401, { error: { code: 401, status: 'UNAUTHENTICATED' } }];
    }
    const rule = (f.rules[message.token] || {}).fcm;
    if (!rule) return [200, { name: 'projects/x/messages/1' }];
    return [rule[0], { error: { code: rule[0], status: rule[2] || 'X', message: rule[3], details: rule[1] ? [{ errorCode: rule[1] }] : [] } }];
  }));
  f.ready = Promise.all(servers.map(s => s.listening$));
  f.close = () => servers.forEach(s => s.close());
  return f;
}

const DAY = 86400000;
const hexTok = () => crypto.randomBytes(32).toString('hex');
const fcmTok = () => 'fcm-' + crypto.randomBytes(40).toString('base64url');
const reg = (acc, kind, token, lang, tz) => call('POST', '/api/device', acc, { kind: kind, token: token, lang: lang || 'en', tz: tz || 0 });
const devs = acc => sql('SELECT token, kind, lang, tz, sandbox, created, seen FROM devices WHERE player = ' + who(acc));
// pushes go out after the answer, so a test waits for one it expects
const settle = async fn => {
  for (let i = 0; i < 50 && !fn(); i++) await sleep(100);
};
const tick = async time => {
  // the time can only be set through this route, not through /__scheduled
  const go = () => fetch(http + '/cdn-cgi/handler/scheduled?cron=0+*+*+*+*&time=' + time, { signal: AbortSignal.timeout(30000) });
  assert.strictEqual(await (await go().catch(go)).text(), 'ok');
};

// the tz, in minutes behind UTC, whose clock reads h:30 at this moment
// the tz of a device that reads half past noon now, so a test is never inside the quiet hours of invites and messages
const noonTz = () => tzAt(Date.now(), 12);
const tzAt = (now, h) => ((Math.floor(now % DAY / 60000) - h * 60 - 30 + 720) % 1440 + 1440) % 1440 - 720;

async function befriend(a, b) {
  await call('POST', '/api/friend', a, { id: b.id });
  await call('POST', '/api/friend', b, { id: a.id });
}

function jwtOk(jwt, key, alg, kind) {
  const [h, c, s] = jwt.split('.');
  const ok = crypto.verify('sha256', Buffer.from(h + '.' + c), kind === 'ec' ? { key: key, dsaEncoding: 'ieee-p1363' } : key, Buffer.from(s, 'base64url'));
  assert(ok, 'jwt signature');
  const head = JSON.parse(Buffer.from(h, 'base64url'));
  assert.strictEqual(head.alg, alg);
  return { head: head, claims: JSON.parse(Buffer.from(c, 'base64url')) };
}

async function metrics() {
  const a = await guest();
  const day = Math.floor(Date.now() / DAY);
  await hub(a);
  await sleep(300);
  assert.strictEqual(sql("SELECT count(*) AS n FROM active WHERE player = '" + a.id + "' AND day = " + day)[0].n, 1);
  assert(sql("SELECT seen FROM players WHERE id = '" + a.id + "'")[0].seen >= day * DAY, 'opening the lobby marks the account as seen');
  sql("UPDATE players SET country = 'TR' WHERE id = '" + a.id + "'");
  await hello({ auth: 'nobody.nothing' }, m => m.t === 'error');
  assert.strictEqual(sql("SELECT count(*) AS n FROM active WHERE player = 'nobody'")[0].n, 0);
  sql("INSERT INTO active (player, day) VALUES ('old', " + (day - 100) + ")");
  // a match whose human was paid nothing writes an escrow row and no payout row, and still counts
  const played = "SELECT count(DISTINCT substr(ref, 1, length(ref) - 3)) AS n FROM chip_log WHERE reason = 'escrow' AND at >= " + day * DAY + ' AND at < ' + (day + 1) * DAY;
  sql("INSERT INTO chip_log (player, delta, reason, at, ref) VALUES ('" + a.id + "', -100, 'escrow', " + (day * DAY + 1000) + ", 'zeropay:in')");
  const before = sql(played)[0].n;
  assert(before >= 1);
  const inTr = sql("SELECT count(*) AS n FROM active a JOIN players p ON p.id = a.player WHERE a.day = " + day + " AND p.country = 'TR'")[0].n;
  assert(inTr >= 1);
  // the first run after midnight UTC writes the row for the day that just ended; a second one leaves it alone
  await tick((day + 1) * DAY + 5 * 60000);
  const [row] = sql('SELECT * FROM stats WHERE day = ' + day);
  assert(row && row.new >= 1 && row.dau >= 1, 'stats row ' + JSON.stringify(row));
  assert.strictEqual(row.matches, before);
  assert.strictEqual(sql("SELECT count(*) AS n FROM active WHERE player = 'old'")[0].n, 0);
  const byCountry = sql('SELECT country, n FROM stats_country WHERE day = ' + day);
  assert.strictEqual(byCountry.find(r => r.country === 'TR').n, inTr, 'players by the country of their last call');
  assert(byCountry.reduce((n, r) => n + r.n, 0) <= row.dau, 'no player is counted twice');
  const shown = (await adm('GET', 'countries', ADMIN, null, '10.9.4.1')).body.countries;
  assert.deepStrictEqual(shown.filter(r => r.day === day && r.country === 'TR'), [{ day: day, country: 'TR', n: inTr }]);
  assert.strictEqual((await adm('GET', 'overview', ADMIN, null, '10.9.4.2')).body.countries.length, shown.length);
  await tick((day + 2) * DAY - DAY + 3600000 + 5 * 60000);
  assert.deepStrictEqual(sql('SELECT * FROM stats WHERE day = ' + day), [row]);
  assert.strictEqual((await call('DELETE', '/api/me', a)).status, 200);
  assert.strictEqual(sql("SELECT count(*) AS n FROM active WHERE player = '" + a.id + "'")[0].n, 0);
}

// Plays RevenueCat's REST API on 8797: whatever a test puts in subs for a player id comes back as that player's purchases.
function fakeRc() {
  const f = { subs: {}, vip: {}, keys: {}, seen: [], down: false };
  f.server = fake('revenuecat', port('RC', 8797), (req, res) => {
    f.seen.push({ method: req.method, url: req.url, auth: req.headers.authorization });
    if (f.down) {
      res.writeHead(500);
      return res.end('{}');
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    const id = req.url.split('/').pop();
    res.end(JSON.stringify({ subscriber: { non_subscriptions: f.subs[id] || {}, subscriptions: f.vip[id] ? { [f.keys[id] || VIP]: f.vip[id] } : {} } }));
  });
  return f;
}

const PACK = n => 'com.aytutuna.amerikano.tokens.' + n;
const CHIP = n => 'com.aytutuna.amerikano.chips.' + n;
// the headers that stand in for the address's country and US state on the dev server
const where = (c, r) => Object.assign({ 'X-Country': c }, r ? { 'X-Region': r } : {});
const VIP = 'com.aytutuna.amerikano.vip.monthly';
const event = (type, acc, product, tx, more) => ({ api_version: '1.0', event: Object.assign({ type: type, app_user_id: acc.id, product_id: product, transaction_id: tx, environment: 'SANDBOX' }, more) });
const hook = (body, auth) => call('POST', '/api/rc', null, body, undefined, auth === null ? {} : { Authorization: auth === undefined ? 'test-hook-auth' : auth });
const shopOf = async acc => (await call('GET', '/api/shop', acc)).body;

async function shop(rc) {
  // the transaction ids below are fixed, so a rerun on the same local database starts without the last run's
  sql('DELETE FROM purchases');
  sql("DELETE FROM token_log WHERE ref LIKE 'rc:%' OR ref LIKE 'refund:%'");
  const a = await guest();
  const b = await guest();
  assert.strictEqual((await call('GET', '/api/shop')).status, 401);
  // the month is read from the server's own answer, so a run across a month end does not fail
  const first = await shopOf(a);
  const mo = first.monthly.until ? first.monthly.until - 1 : Date.now();
  assert.deepStrictEqual(first, { tokens: 0, owned: [], worn: {}, vipUntil: 0, signed: false, earned: 0, cap: 20, chips: false, vipChips: { open: true, ready: false, amount: drop() }, pass: { offer: false, until: 0, held: false }, monthly: { items: Catalog.monthly(mo), until: Catalog.monthly(mo).length ? Catalog.monthEnd(mo) : 0 } });
  link(b);
  assert.strictEqual((await shopOf(b)).signed, true, 'an account with an identity is signed in');
  sql("UPDATE players SET apple = NULL WHERE id = '" + b.id + "'");
  assert.strictEqual((await call('POST', '/api/shop/buy', a, { item: 'frame-brass' })).status, 409, 'no tokens, no frame');
  assert.strictEqual((await call('POST', '/api/shop/buy', a, { item: 'frame-brass' })).body.error, 'broke');
  assert.strictEqual((await call('POST', '/api/shop/buy', a, { item: 'chips' })).status, 400);

  // the webhook
  const ev = event('NON_RENEWING_PURCHASE', a, PACK(500), 'tx-1');
  assert.strictEqual((await hook(ev, null)).status, 401, 'no header');
  assert.strictEqual((await hook(ev, 'wrong')).status, 401, 'wrong header');
  assert.strictEqual((await hook(ev, 'test-hook-auth2')).status, 401, 'close is not equal');
  assert.strictEqual((await shopOf(a)).tokens, 0);
  assert.strictEqual((await hook(ev)).status, 200);
  assert.strictEqual((await shopOf(a)).tokens, 500);
  assert.strictEqual((await hook(ev)).status, 200);
  assert.strictEqual((await shopOf(a)).tokens, 500, 'the same transaction is credited once');
  assert.strictEqual((await hook(event('INITIAL_PURCHASE', a, PACK(80), 'tx-2'))).status, 200);
  assert.strictEqual((await shopOf(a)).tokens, 580, 'INITIAL_PURCHASE counts too');
  const ignored = [event('NON_RENEWING_PURCHASE', a, PACK(81), 'tx-3'), event('NON_RENEWING_PURCHASE', a, 'com.aytutuna.amerikano.vip.monthly', 'tx-4'),
    event('RENEWAL', a, PACK(500), 'tx-5'), event('NON_RENEWING_PURCHASE', { id: '0'.repeat(32) }, PACK(500), 'tx-6'), event('NON_RENEWING_PURCHASE', { id: 'not-an-id' }, PACK(500), 'tx-7')];
  for (const bad of ignored) assert.strictEqual((await hook(bad)).status, 200, 'ignored events are still answered');
  assert.strictEqual((await shopOf(a)).tokens, 580, 'unknown products, other events and unknown players change nothing');
  assert.strictEqual((await call('POST', '/api/rc', null, { nothing: 1 }, undefined, { Authorization: 'test-hook-auth' })).status, 400);
  console.log('shop: webhook needs its header, credits a pack once, ignores the rest');

  // buying and wearing
  assert.strictEqual((await call('POST', '/api/shop/buy', a, { item: 'nothing' })).status, 400);
  let r = await call('POST', '/api/shop/buy', a, { item: 'frame-brass' });
  assert.deepStrictEqual([r.status, r.body.tokens, r.body.owned], [200, 330, ['frame-brass']]);
  r = await call('POST', '/api/shop/buy', a, { item: 'frame-brass' });
  assert.deepStrictEqual([r.status, r.body.error], [409, 'owned']);
  assert.strictEqual((await shopOf(a)).tokens, 330, 'an owned item is not charged again');
  const wear = (acc, slot, item) => call('POST', '/api/shop/wear', acc, { slot: slot, item: item });
  assert.strictEqual((await wear(a, 'frame', 'frame-laurel')).status, 403, 'not owned');
  assert.strictEqual((await wear(a, 'plate', 'frame-brass')).status, 400, 'wrong slot');
  assert.strictEqual((await wear(a, 'emote', 'emo-cafe')).status, 400, 'packs are not worn');
  assert.strictEqual((await wear(a, 'hat', null)).status, 400);
  assert.strictEqual((await wear(a, 'frame', undefined)).status, 400);
  assert.strictEqual((await wear(b, 'frame', 'frame-brass')).status, 403, 'nobody wears what another owns');
  assert.deepStrictEqual((await wear(a, 'frame', 'frame-brass')).body.worn, { frame: 'frame-brass' });
  assert.deepStrictEqual((await call('GET', '/api/me', a)).body.wear, { frame: 'frame-brass' });
  assert.deepStrictEqual((await wear(a, 'frame', null)).body.worn, {});
  await wear(a, 'frame', 'frame-brass');
  console.log('shop: buy charges once, wear needs the right slot and an owned item');

  // tokens are not chips
  assert.strictEqual((await call('GET', '/api/me', a)).body.chips, 5000, 'buying never touches chips');
  assert.strictEqual(sql('SELECT count(*) AS n FROM chip_log WHERE player = ' + who(a))[0].n, 1, 'only the start grant is in the chip log');
  assert.deepStrictEqual(sql('SELECT delta, reason FROM token_log WHERE player = ' + who(a) + ' ORDER BY id').map(x => [x.delta, x.reason]), [[500, 'purchase'], [80, 'purchase'], [-250, 'buy']]);
  assert.strictEqual((await call('POST', '/api/bailout', a)).status, 409);
  assert.strictEqual((await call('POST', '/api/shop/convert', a, { tokens: 10 })).status, 404, 'there is no way to change tokens into chips');

  // refunds
  const cancel = (acc, tx, why) => hook(event('CANCELLATION', acc, PACK(500), tx, { cancel_reason: why }));
  assert.strictEqual((await cancel(a, 'tx-1', 'UNSUBSCRIBE')).status, 200);
  assert.strictEqual((await shopOf(a)).tokens, 330, 'only a support refund takes tokens back');
  await cancel(a, 'tx-1', 'CUSTOMER_SUPPORT');
  assert.strictEqual((await shopOf(a)).tokens, 0, 'a refund takes what is left, not below zero');
  assert.strictEqual(sql("SELECT refunded FROM purchases WHERE tx = 'tx-1'")[0].refunded, 1);
  await cancel(a, 'tx-1', 'CUSTOMER_SUPPORT');
  await hook(ev);
  assert.strictEqual((await shopOf(a)).tokens, 0, 'a repeat refund and a repeat purchase change nothing');
  await cancel(a, 'tx-unknown', 'CUSTOMER_SUPPORT');
  assert.strictEqual((await call('POST', '/api/shop/buy', a, { item: 'frame-laurel' })).body.error, 'broke');
  assert(sql('SELECT min(tokens) AS n FROM players')[0].n >= 0);
  console.log('shop: refunds take tokens back down to zero, once');

  // the app's own sync against RevenueCat's REST API
  const c = await guest();
  rc.subs[c.id] = {
    [PACK(500)]: [{ id: 'rc-a', store_transaction_id: 'tx-sync-1', is_sandbox: true }, { id: 'rc-b', store_transaction_id: 'tx-sync-2', is_sandbox: false }],
    [PACK(81)]: [{ id: 'x', store_transaction_id: 'tx-sync-3' }],
    [PACK(80)]: [{ id: 'no-store-id' }],
    other: []
  };
  assert.strictEqual((await call('POST', '/api/shop/sync')).status, 401);
  rc.down = true;
  assert.strictEqual((await call('POST', '/api/shop/sync', c)).status, 502);
  assert.strictEqual((await call('POST', '/api/shop/sync', c)).status, 429, 'one sync at a time for a player');
  const again = () => sql('UPDATE players SET sync_at = 0 WHERE id = ' + who(c));
  again();
  assert.strictEqual((await shopOf(c)).tokens, 0);
  rc.down = false;
  again();
  r = await call('POST', '/api/shop/sync', c);
  assert.deepStrictEqual([r.status, r.body.tokens], [200, 1000], 'both transactions are credited, the unknown product and an entry without a store id are not');
  assert.deepStrictEqual(rc.seen[rc.seen.length - 1], { method: 'GET', url: '/v1/subscribers/' + c.id, auth: 'Bearer sk_test' });
  again();
  assert.strictEqual((await call('POST', '/api/shop/sync', c)).body.tokens, 1000, 'sync twice credits once');
  await hook(event('NON_RENEWING_PURCHASE', c, PACK(500), 'tx-sync-1'));
  assert.strictEqual((await shopOf(c)).tokens, 1000, 'the webhook after a sync credits nothing more');
  rc.subs[c.id][PACK(80)] = [{ id: 'rc-c', store_transaction_id: 'tx-sync-9' }];
  again();
  assert.strictEqual((await call('POST', '/api/shop/sync', c)).body.tokens, 1080, 'a new transaction is picked up');
  // a refund that comes first means the purchase is never credited
  await hook(event('CANCELLATION', c, PACK(500), 'tx-early', { cancel_reason: 'CUSTOMER_SUPPORT' }));
  await hook(event('NON_RENEWING_PURCHASE', c, PACK(500), 'tx-early'));
  assert.strictEqual((await shopOf(c)).tokens, 1080, 'a purchase refunded before it arrived credits nothing');
  assert.deepStrictEqual(sql("SELECT env FROM purchases WHERE tx IN ('tx-sync-1', 'tx-sync-2') ORDER BY tx").map(x => x.env), ['SANDBOX', 'PRODUCTION']);
  console.log('shop: sync credits transactions the webhook has not delivered, once');

  // emotes and what others see
  const [x, y] = [await guest(), await guest()];
  await hook(event('NON_RENEWING_PURCHASE', x, PACK(6500), 'tx-x'));
  for (const item of ['emo-cafe', 'frame-royal', 'back-sultan', 'felt-kilim', 'plate-gilt']) assert.strictEqual((await call('POST', '/api/shop/buy', x, { item: item })).status, 200, item);
  for (const [slot, item] of [['frame', 'frame-royal'], ['back', 'back-sultan'], ['felt', 'felt-kilim'], ['plate', 'plate-gilt']]) await wear(x, slot, item);
  const g = await pair(3, 3, [x, y]);
  const [sx, sy] = await begin(g);
  const seen = { a: [], b: [] };
  // the third seat is a computer player, who may answer with an emote of its own
  g.a.handlers.push(m => { if (m.t === 'said' && m.p !== 2) seen.a.push(m.k); });
  g.b.handlers.push(m => { if (m.t === 'said' && m.p !== 1) seen.b.push(m.k); });
  assert.deepStrictEqual(sx.players[0].wear, { frame: 'frame-royal', plate: 'plate-gilt', back: 'back-sultan' }, 'worn items travel in the seat, the felt stays private');
  assert.deepStrictEqual(sy.players[2].wear, sx.players[0].wear);
  assert.deepStrictEqual(sy.players[0].wear, {});
  assert.deepStrictEqual((await call('GET', '/api/player/' + x.id, y)).body.wear, { frame: 'frame-royal', plate: 'plate-gilt', back: 'back-sultan' }, 'and the profile card');
  g.b.send({ t: 'say', k: 'tea' });
  g.a.send({ t: 'say', k: 'smile' });
  await sleep(500);
  assert.deepStrictEqual([seen.a, seen.b], [['smile'], ['smile']], 'an emote from a pack nobody bought is dropped');
  g.a.send({ t: 'say', k: 'tea' });
  g.a.send({ t: 'say', k: 'lamp' });
  g.a.send({ t: 'say', k: 'eye' });
  await sleep(500);
  assert.deepStrictEqual([seen.a, seen.b], [['smile', 'tea', 'lamp'], ['smile', 'tea', 'lamp']], 'the owner can use the pack, and only that pack');
  g.a.ws.close();
  g.b.ws.close();
  console.log('shop: emotes need their pack, worn items reach other seats and the card');

  // deleting an account takes its shop records along
  assert.strictEqual((await call('DELETE', '/api/me', x)).status, 200);
  const gone = () => rc.seen.filter(s => s.method === 'DELETE' && s.url.endsWith(x.id));
  await settle(() => gone().length);
  assert.deepStrictEqual(gone(), [{ method: 'DELETE', url: '/v1/subscribers/' + x.id, auth: 'Bearer sk_test' }], 'RevenueCat is told to forget the player');
  for (const t of ['owned', 'token_log', 'purchases']) assert.strictEqual(sql('SELECT count(*) AS n FROM ' + t + ' WHERE player = ' + who(x))[0].n, 0, t);
  console.log('shop: account deletion removes owned items, token log and purchases');
}

// the VIP subscription through RevenueCat's webhook and the app's own sync
async function vip(rc) {
  sql('DELETE FROM purchases');
  sql("DELETE FROM token_log WHERE ref LIKE 'rc:%' OR ref LIKE 'refund:%' OR ref LIKE 'reversed:%'");
  const M = 30 * DAY;
  const now = Date.now();
  const sub = (type, acc, tx, until, more) => hook(event(type, acc, VIP, tx, Object.assign({ expiration_at_ms: until }, more)));
  const me = acc => call('GET', '/api/me', acc).then(r => r.body);
  const wear = (acc, slot, item) => call('POST', '/api/shop/wear', acc, { slot: slot, item: item });
  const a = await guest();
  const u1 = now + M;
  const u2 = now + 2 * M;
  assert.strictEqual((await me(a)).vipUntil, 0);

  // a first month: the end date and 500 tokens, once, whichever of the webhook and sync comes first
  assert.strictEqual((await sub('INITIAL_PURCHASE', a, 'vtx-1', u1)).status, 200);
  let s = await shopOf(a);
  assert.deepStrictEqual([s.tokens, s.vipUntil, (await me(a)).vipUntil], [500, u1, u1]);
  await sub('INITIAL_PURCHASE', a, 'vtx-1', u1);
  rc.vip[a.id] = { expires_date: new Date(u1).toISOString(), store_transaction_id: 'vtx-1', is_sandbox: true };
  assert.deepStrictEqual([(await call('POST', '/api/shop/sync', a)).body.tokens, (await shopOf(a)).vipUntil], [500, u1], 'the same month from sync and the webhook counts once');
  assert.strictEqual(sql('SELECT count(*) AS n FROM token_log WHERE player = ' + who(a))[0].n, 1);

  // sync first, the webhook after
  const b = await guest();
  rc.vip[b.id] = { expires_date: new Date(u1).toISOString(), store_transaction_id: 'vtx-b', is_sandbox: false };
  s = (await call('POST', '/api/shop/sync', b)).body;
  assert.deepStrictEqual([s.tokens, s.vipUntil], [500, u1]);
  await sub('INITIAL_PURCHASE', b, 'vtx-b', u1);
  assert.strictEqual((await shopOf(b)).tokens, 500);
  assert.strictEqual(sql("SELECT env FROM purchases WHERE tx = 'vtx-b'")[0].env, 'PRODUCTION');
  // a subscriber without a transaction id gets the date, and the tokens come with the webhook
  const n = await guest();
  rc.vip[n.id] = { expires_date: new Date(u1 + 1234).toISOString() };
  s = (await call('POST', '/api/shop/sync', n)).body;
  assert.deepStrictEqual([s.tokens, s.vipUntil], [0, u1 + 1234]);

  // a renewal extends and pays again; an older event that arrives late neither cuts nor repeats it
  await sub('RENEWAL', a, 'vtx-2', u2);
  s = await shopOf(a);
  assert.deepStrictEqual([s.tokens, s.vipUntil], [1000, u2]);
  await sub('INITIAL_PURCHASE', a, 'vtx-1', u1);
  await sub('UNCANCELLATION', a, 'vtx-1', u1);
  await sub('PRODUCT_CHANGE', a, 'vtx-1', u1);
  s = await shopOf(a);
  assert.deepStrictEqual([s.tokens, s.vipUntil], [1000, u2], 'late events do not shorten VIP');
  await sub('RENEWAL', a, 'vtx-0', now + 1000);
  s = await shopOf(a);
  assert.deepStrictEqual([s.tokens, s.vipUntil], [1500, u2], 'a month paid earlier is paid once, without moving the end back');
  await sub('EXPIRATION', a, 'vtx-1', u1);
  assert.strictEqual((await shopOf(a)).vipUntil, u2, 'the expiry of a month that was renewed changes nothing');
  await sub('CANCELLATION', a, 'vtx-2', u2, { cancel_reason: 'UNSUBSCRIBE' });
  assert.deepStrictEqual([(await shopOf(a)).vipUntil, (await shopOf(a)).tokens], [u2, 1500], 'cancelling just lets it run out');
  await hook(event('RENEWAL', { id: '0'.repeat(32) }, VIP, 'vtx-x', { expiration_at_ms: u2 }));
  await hook(event('NON_RENEWING_PURCHASE', a, VIP, 'vtx-y', { expiration_at_ms: u2 + M }));
  assert.strictEqual((await shopOf(a)).vipUntil, u2, 'unknown players and other event types change nothing');
  console.log('vip: first month, renewal, late events, sync and webhook count once');

  // items for subscribers
  s = await shopOf(a);
  for (const id of ['frame-gold', 'plate-vip', 'back-vip']) assert(s.owned.includes(id), id + ' comes with VIP');
  assert.strictEqual((await call('POST', '/api/shop/buy', a, { item: 'frame-gold' })).body.error, 'vip', 'VIP items are not for sale');
  for (const [slot, item] of [['frame', 'frame-gold'], ['plate', 'plate-vip'], ['back', 'back-vip']]) assert.strictEqual((await wear(a, slot, item)).status, 200, item);
  const gold = { frame: 'frame-gold', plate: 'plate-vip', back: 'back-vip' };
  assert.deepStrictEqual((await me(a)).wear, gold);
  const plain = await guest();
  assert.strictEqual((await wear(plain, 'frame', 'frame-gold')).status, 403, 'nobody else wears them');
  assert.strictEqual((await wear(plain, 'frame', 'frame-gold')).body.error, 'vip');
  assert.deepStrictEqual((await shopOf(plain)).owned, []);

  // seats and the card say vip as a boolean for everybody
  const g = await pair(3, 3, [a, plain]);
  const [sa, sp] = await begin(g);
  assert.deepStrictEqual([sa.players[0].vip, sa.players[1].vip, sp.players[0].vip, sp.players[2].vip], [true, false, false, true]);
  assert.deepStrictEqual(sp.players[2].wear, gold, 'the others see the VIP items');
  const card = async (by, acc) => (await call('GET', '/api/player/' + acc.id, by)).body;
  assert.deepStrictEqual([(await card(plain, a)).vip, (await card(a, plain)).vip, (await card(a, a)).vip], [true, false, true]);
  // a closed socket keeps the seat, and a started table holds its players; leaving frees them for the next table
  const closed = [g.a, g.b].map(c => new Promise(res => c.ws.on('close', res)));
  g.a.send({ t: 'leave' });
  g.b.send({ t: 'leave' });
  await within(Promise.all(closed), 5000, 'the leavers closing');

  // when it runs out the items come off everywhere, and come back with a new month
  sql('UPDATE players SET vip_until = ' + (Date.now() - 1000) + ' WHERE id = ' + who(a));
  s = await shopOf(a);
  assert.deepStrictEqual([s.vipUntil, s.worn, s.owned], [0, {}, []]);
  const lapsed = await me(a);
  assert.deepStrictEqual([lapsed.vipUntil, lapsed.wear], [0, {}]);
  assert.strictEqual((await wear(a, 'back', 'back-vip')).status, 403);
  assert.strictEqual((await card(plain, a)).vip, false);
  assert.deepStrictEqual((await card(plain, a)).wear, {});
  const g2 = await pair(3, 3, [a, plain]);
  const [sl] = await begin(g2);
  assert.deepStrictEqual([sl.players[0].vip, sl.players[0].wear], [false, {}], 'a lapsed player sits down without them');
  g2.a.ws.close();
  g2.b.ws.close();
  await sub('RENEWAL', a, 'vtx-3', Date.now() + M);
  assert.deepStrictEqual((await me(a)).wear, gold, 'what they chose is back with the next month');
  console.log('vip: items belong to the subscription, badge travels as a boolean');

  // a refund ends VIP now and takes its month back; the refund of an older month leaves a later one alone
  const c = await guest();
  const [c1, c2] = [now + 10 * DAY, now + 40 * DAY];
  await sub('INITIAL_PURCHASE', c, 'vtx-c1', c1);
  await sub('RENEWAL', c, 'vtx-c2', c2);
  assert.deepStrictEqual([(await shopOf(c)).tokens, (await shopOf(c)).vipUntil], [1000, c2]);
  await sub('CANCELLATION', c, 'vtx-c1', c1, { cancel_reason: 'CUSTOMER_SUPPORT' });
  s = await shopOf(c);
  assert.deepStrictEqual([s.tokens, s.vipUntil], [500, c2], 'an older month refunded leaves the current one');
  sql('UPDATE players SET tokens = 100 WHERE id = ' + who(c));
  const t0 = Date.now();
  await sub('CANCELLATION', c, 'vtx-c2', c2, { cancel_reason: 'CUSTOMER_SUPPORT' });
  s = await shopOf(c);
  assert.deepStrictEqual([s.tokens, s.vipUntil], [0, 0], 'the latest month refunded ends VIP and tokens stop at zero');
  const ended = sql('SELECT vip_until FROM players WHERE id = ' + who(c))[0].vip_until;
  assert(ended >= t0 - 5000 && ended <= Date.now(), 'VIP ended now: ' + (ended - t0));
  await sub('RENEWAL', c, 'vtx-c2', c2);
  await sub('CANCELLATION', c, 'vtx-c2', c2, { cancel_reason: 'CUSTOMER_SUPPORT' });
  assert.deepStrictEqual([(await shopOf(c)).tokens, (await shopOf(c)).vipUntil], [0, 0], 'a refunded month is not granted again');
  // refund first, purchase after
  const d = await guest();
  await sub('CANCELLATION', d, 'vtx-d', now + M, { cancel_reason: 'CUSTOMER_SUPPORT' });
  await sub('INITIAL_PURCHASE', d, 'vtx-d', now + M);
  assert.deepStrictEqual([(await shopOf(d)).tokens, (await shopOf(d)).vipUntil], [0, 0]);
  console.log('vip: a refund ends VIP and takes the month back');

  // expiry, and the billing grace period
  const e = await guest();
  const past = now - 1000;
  await sub('INITIAL_PURCHASE', e, 'vtx-e', past);
  assert.strictEqual((await shopOf(e)).vipUntil, 0, 'a month that is over gives no VIP');
  await sub('BILLING_ISSUE', e, 'vtx-e', past, { grace_period_expiration_at_ms: now + 5 * DAY });
  assert.strictEqual((await shopOf(e)).vipUntil, now + 5 * DAY, 'the grace period keeps VIP');
  await sub('BILLING_ISSUE', e, 'vtx-e', past, { grace_period_expiration_at_ms: null });
  assert.strictEqual((await shopOf(e)).vipUntil, now + 5 * DAY);
  await sub('EXPIRATION', e, 'vtx-e', past, { expiration_reason: 'BILLING_ERROR' });
  s = await shopOf(e);
  assert.deepStrictEqual([s.vipUntil, s.tokens], [0, 500], 'expiration ends it, the paid month keeps its tokens');
  rc.vip[e.id] = { expires_date: new Date(past).toISOString(), grace_period_expires_date: new Date(now + 2 * DAY).toISOString(), store_transaction_id: 'vtx-e', is_sandbox: true };
  sql('UPDATE players SET sync_at = 0 WHERE id = ' + who(e));
  assert.strictEqual((await call('POST', '/api/shop/sync', e)).body.vipUntil, now + 2 * DAY, 'sync honours a grace period');
  console.log('vip: expiration and grace period');

  // a refund ends VIP whatever date it carries: the stored end of the month decides, not the refund's own time
  const sum = acc => sql('SELECT coalesce(sum(delta), 0) AS n FROM token_log WHERE player = ' + who(acc))[0].n;
  const ends = async (name, more) => {
    const x = await guest();
    await sub('INITIAL_PURCHASE', x, 'vtx-r-' + name, now + M);
    assert.strictEqual((await shopOf(x)).vipUntil, now + M, name);
    await sub('CANCELLATION', x, 'vtx-r-' + name, now + M, Object.assign({ cancel_reason: 'CUSTOMER_SUPPORT' }, more));
    s = await shopOf(x);
    assert.deepStrictEqual([s.vipUntil, s.tokens], [0, 0], name + ' ends VIP now and takes the tokens');
  };
  await ends('time', { expiration_at_ms: Date.now() });
  await ends('absent', { expiration_at_ms: undefined });
  await ends('later', { expiration_at_ms: now + 90 * DAY });
  const r1 = await guest();
  await sub('INITIAL_PURCHASE', r1, 'vtx-q1', now + 10 * DAY);
  await sub('RENEWAL', r1, 'vtx-q2', now + 40 * DAY);
  await sub('CANCELLATION', r1, 'vtx-q1', Date.now(), { cancel_reason: 'CUSTOMER_SUPPORT' });
  assert.strictEqual((await shopOf(r1)).vipUntil, now + 40 * DAY, 'an older month refunded at the refund time leaves the current one');
  // an id that is not ours leaves nothing behind, for a month and for a pack
  for (const id of ['0'.repeat(32), 'not-an-id']) {
    await hook(event('CANCELLATION', { id: id }, VIP, 'vtx-ghost-' + id.length, { cancel_reason: 'CUSTOMER_SUPPORT', expiration_at_ms: now + M }));
    await hook(event('CANCELLATION', { id: id }, PACK(500), 'ptx-ghost-' + id.length, { cancel_reason: 'CUSTOMER_SUPPORT' }));
  }
  assert.strictEqual(sql("SELECT count(*) AS n FROM purchases WHERE tx LIKE '%ghost%'")[0].n, 0, 'a refund for an unknown id is not written down');
  // a refund that cannot take the tokens back after three tries is flagged for the admin page
  const stuck = await guest();
  await sub('INITIAL_PURCHASE', stuck, 'vtx-stuck', now + M);
  sql('CREATE TRIGGER stuck BEFORE UPDATE OF tokens ON players WHEN NEW.tokens < OLD.tokens AND OLD.id = ' + who(stuck) + ' BEGIN SELECT RAISE(IGNORE); END');
  try {
    await sub('CANCELLATION', stuck, 'vtx-stuck', now + M, { cancel_reason: 'CUSTOMER_SUPPORT' });
  } finally {
    sql('DROP TRIGGER stuck');
  }
  assert.deepStrictEqual(sql("SELECT kind, a, b, x FROM flags WHERE kind = 'refund' AND a = " + who(stuck)), [{ kind: 'refund', a: stuck.id, b: 'vtx-stuck', x: 500 }]);
  assert.strictEqual(sql("SELECT refunded FROM purchases WHERE tx = 'vtx-stuck'")[0].refunded, 0, 'not marked as refunded while the tokens are still there');
  console.log('vip: a refund ends VIP by the stored end, ignores unknown ids and flags what it cannot take back');

  // a purchase and its refund at the same moment never leave tokens or VIP behind, whichever lands first
  for (let i = 0; i < 12; i++) {
    const x = await guest();
    const [t, pt] = ['vtx-race-' + i, 'ptx-race-' + i];
    await Promise.all([sub('INITIAL_PURCHASE', x, t, now + M), hook(event('NON_RENEWING_PURCHASE', x, PACK(500), pt))]);
    await Promise.all([sub('CANCELLATION', x, t, now + M, { cancel_reason: 'CUSTOMER_SUPPORT' }), hook(event('CANCELLATION', x, PACK(500), pt, { cancel_reason: 'CUSTOMER_SUPPORT' }))]);
    s = await shopOf(x);
    assert.deepStrictEqual([s.tokens, s.vipUntil, sum(x)], [0, 0, 0], 'a settled pair, round ' + i);
    const y = await guest();
    const [u, pu] = ['vtx-racing-' + i, 'ptx-racing-' + i];
    await Promise.all([sub('CANCELLATION', y, u, now + M, { cancel_reason: 'CUSTOMER_SUPPORT' }), sub('INITIAL_PURCHASE', y, u, now + M),
      hook(event('CANCELLATION', y, PACK(500), pu, { cancel_reason: 'CUSTOMER_SUPPORT' })), hook(event('NON_RENEWING_PURCHASE', y, PACK(500), pu))]);
    s = await shopOf(y);
    assert.deepStrictEqual([s.tokens, s.vipUntil, sum(y)], [0, 0, 0], 'the same at once, round ' + i);
    assert.deepStrictEqual(sql("SELECT refunded FROM purchases WHERE tx IN ('" + u + "', '" + pu + "')").map(r => r.refunded), [1, 1]);
  }
  console.log('vip: a purchase racing its refund leaves nothing behind');

  // the other events: an extension, a reversed refund, and what is only acknowledged
  const x1 = await guest();
  const e1 = now + 5 * DAY;
  await sub('INITIAL_PURCHASE', x1, 'vtx-x1', e1);
  await sub('SUBSCRIPTION_EXTENDED', x1, 'vtx-x1', e1 + 7 * DAY);
  assert.strictEqual((await shopOf(x1)).vipUntil, e1 + 7 * DAY, 'an extension moves the end');
  await sub('SUBSCRIPTION_EXTENDED', x1, 'vtx-x1', e1);
  assert.strictEqual((await shopOf(x1)).vipUntil, e1 + 7 * DAY, 'and never back');
  await sub('CANCELLATION', x1, 'vtx-x1', e1, { cancel_reason: 'CUSTOMER_SUPPORT' });
  await hook(event('NON_RENEWING_PURCHASE', x1, PACK(80), 'ptx-x1'));
  await hook(event('CANCELLATION', x1, PACK(80), 'ptx-x1', { cancel_reason: 'CUSTOMER_SUPPORT' }));
  s = await shopOf(x1);
  assert.deepStrictEqual([s.tokens, s.vipUntil], [0, 0]);
  await sub('REFUND_REVERSED', x1, 'vtx-x1', e1);
  await hook(event('REFUND_REVERSED', x1, PACK(80), 'ptx-x1'));
  s = await shopOf(x1);
  assert.deepStrictEqual([s.tokens, s.vipUntil], [580, e1 + 7 * DAY], 'a reversed refund gives the month and its tokens back, and the pack');
  await sub('REFUND_REVERSED', x1, 'vtx-x1', e1);
  await hook(event('REFUND_REVERSED', x1, PACK(80), 'ptx-x1'));
  assert.deepStrictEqual([(await shopOf(x1)).tokens, sum(x1)], [580, 580], 'twice changes nothing');
  assert.strictEqual(sql("SELECT refunded FROM purchases WHERE tx = 'vtx-x1'")[0].refunded, 0);
  // refund first, reversed, then the purchase arrives: it counts
  const x2 = await guest();
  await sub('CANCELLATION', x2, 'vtx-x2', e1, { cancel_reason: 'CUSTOMER_SUPPORT' });
  await sub('REFUND_REVERSED', x2, 'vtx-x2', e1);
  await sub('INITIAL_PURCHASE', x2, 'vtx-x2', e1);
  s = await shopOf(x2);
  assert.deepStrictEqual([s.tokens, s.vipUntil], [500, e1]);
  for (const type of ['TEST', 'SUBSCRIPTION_PAUSED', 'INVOICE_ISSUANCE', 'TEMPORARY_ENTITLEMENT_GRANT']) assert.strictEqual((await sub(type, x2, 'vtx-x2', e1 + DAY)).status, 200, type + ' is acknowledged');
  assert.deepStrictEqual([(await shopOf(x2)).tokens, (await shopOf(x2)).vipUntil], [500, e1], 'and changes nothing');
  console.log('vip: extension, reversed refund and events that are only acknowledged');

  // a trial or an offer gives access and no tokens; the renewal that is paid gives them, once
  const t1 = await guest();
  const trial = { period_type: 'TRIAL', price: 0, environment: 'PRODUCTION' };
  await sub('INITIAL_PURCHASE', t1, 'vtx-t1', now + 7 * DAY, trial);
  s = await shopOf(t1);
  assert.deepStrictEqual([s.tokens, s.vipUntil], [0, now + 7 * DAY], 'a trial is VIP without tokens');
  assert.deepStrictEqual(sql("SELECT tokens, env FROM purchases WHERE tx = 'vtx-t1'"), [{ tokens: 0, env: 'PRODUCTION' }], 'it still has its purchase row');
  const paidRenewal = { period_type: 'NORMAL', price: 4.99, environment: 'PRODUCTION' };
  await sub('RENEWAL', t1, 'vtx-t2', now + 7 * DAY + M, paidRenewal);
  await sub('RENEWAL', t1, 'vtx-t2', now + 7 * DAY + M, paidRenewal);
  s = await shopOf(t1);
  assert.deepStrictEqual([s.tokens, s.vipUntil], [500, now + 7 * DAY + M], 'the first paid month pays 500, once');
  const t2 = await guest();
  await sub('INITIAL_PURCHASE', t2, 'vtx-t3', now + M, { period_type: 'NORMAL', price: 0, environment: 'PRODUCTION' });
  await sub('RENEWAL', t2, 'vtx-t4', now + 2 * M, { period_type: 'INTRO', price: 0.99, environment: 'PRODUCTION' });
  await sub('RENEWAL', t2, 'vtx-t5', now + 3 * M, { period_type: 'NORMAL', price: 4.99, is_family_share: true, environment: 'PRODUCTION' });
  s = await shopOf(t2);
  assert.deepStrictEqual([s.tokens, s.vipUntil], [0, now + 3 * M], 'a price of 0, an intro period and a family share give no tokens');
  await sub('RENEWAL', t2, 'vtx-t6', now + 4 * M, { period_type: 'NORMAL', price: 0, environment: 'SANDBOX' });
  assert.strictEqual((await shopOf(t2)).tokens, 500, 'a sandbox month is paid whatever its price');
  const t3 = await guest();
  rc.vip[t3.id] = { expires_date: new Date(now + M).toISOString(), store_transaction_id: 'vtx-t7', is_sandbox: false, period_type: 'trial' };
  s = (await call('POST', '/api/shop/sync', t3)).body;
  assert.deepStrictEqual([s.tokens, s.vipUntil], [0, now + M], 'a trial found by sync is the same');
  console.log('vip: only paid periods pay tokens');

  // Restore on a second account moves VIP and leaves the tokens where they were paid
  const [m1, m2] = [await guest(), await guest()];
  const mu = now + 11 * DAY;
  rc.vip[m1.id] = { expires_date: new Date(mu).toISOString(), store_transaction_id: 'vtx-m1', is_sandbox: false };
  assert.strictEqual((await call('POST', '/api/shop/sync', m1)).body.tokens, 500);
  assert.strictEqual((await wear(m1, 'frame', 'frame-gold')).status, 200);
  delete rc.vip[m1.id];
  rc.vip[m2.id] = { expires_date: new Date(mu).toISOString(), store_transaction_id: 'vtx-m1', is_sandbox: false };
  s = (await call('POST', '/api/shop/sync', m2)).body;
  assert.deepStrictEqual([s.tokens, s.vipUntil], [0, mu], 'the account that restored has VIP and no tokens');
  s = await shopOf(m1);
  assert.deepStrictEqual([s.tokens, s.vipUntil, s.worn, (await me(m1)).wear], [500, 0, {}, {}], 'the first account keeps the tokens and loses VIP and its items');
  assert.strictEqual(sql("SELECT player FROM purchases WHERE tx = 'vtx-m1'")[0].player, m2.id);
  assert.strictEqual(sum(m1) + sum(m2), 500, 'the month paid tokens once');
  await sub('RENEWAL', m2, 'vtx-m1', mu);
  assert.strictEqual(sum(m1) + sum(m2), 500, 'and the webhook for it adds nothing');
  // and back again
  delete rc.vip[m2.id];
  rc.vip[m1.id] = { expires_date: new Date(mu).toISOString(), store_transaction_id: 'vtx-m1', is_sandbox: false };
  sql('UPDATE players SET sync_at = 0 WHERE id = ' + who(m1));
  s = (await call('POST', '/api/shop/sync', m1)).body;
  assert.deepStrictEqual([s.tokens, s.vipUntil, (await shopOf(m2)).vipUntil, (await shopOf(m2)).tokens], [500, mu, 0, 0], 'a move back');
  // an account that holds a later paid month keeps VIP when an earlier one leaves
  const [n1, n2] = [await guest(), await guest()];
  await sub('INITIAL_PURCHASE', n1, 'vtx-n1', now + 20 * DAY);
  await sub('RENEWAL', n1, 'vtx-n2', now + 50 * DAY);
  rc.vip[n2.id] = { expires_date: new Date(now + 20 * DAY).toISOString(), store_transaction_id: 'vtx-n1', is_sandbox: false };
  await call('POST', '/api/shop/sync', n2);
  assert.deepStrictEqual([(await shopOf(n1)).vipUntil, (await shopOf(n2)).vipUntil], [now + 50 * DAY, now + 20 * DAY]);
  // a sync that has no transaction id finds the month by its end date
  const [k1, k2] = [await guest(), await guest()];
  await sub('INITIAL_PURCHASE', k1, 'vtx-k1', now + 21 * DAY);
  rc.vip[k2.id] = { expires_date: new Date(now + 21 * DAY).toISOString() };
  s = (await call('POST', '/api/shop/sync', k2)).body;
  assert.deepStrictEqual([s.vipUntil, (await shopOf(k1)).vipUntil, s.tokens, (await shopOf(k1)).tokens], [now + 21 * DAY, 0, 0, 500]);
  // the transfer webhook: the accounts it comes from lose VIP, the one it goes to gets the months
  const [f1, f2, f3] = [await guest(), await guest(), await guest()];
  await sub('INITIAL_PURCHASE', f1, 'vtx-f1', now + 22 * DAY);
  await sub('INITIAL_PURCHASE', f2, 'vtx-f2', now + 23 * DAY);
  const transfer = (from, to) => hook({ api_version: '1.0', event: { type: 'TRANSFER', transferred_from: from, transferred_to: to, environment: 'SANDBOX' } });
  assert.strictEqual((await transfer([f1.id, f2.id, 'not-ours'], [f3.id])).status, 200);
  assert.deepStrictEqual([(await shopOf(f1)).vipUntil, (await shopOf(f2)).vipUntil, (await shopOf(f3)).vipUntil], [0, 0, now + 23 * DAY]);
  assert.deepStrictEqual([sum(f1), sum(f2), sum(f3)], [500, 500, 0], 'tokens stay with who paid');
  const f4 = await guest();
  await transfer([f3.id], ['$RCAnonymousID:abc']);
  await transfer([f4.id], [f3.id]);
  assert.strictEqual((await shopOf(f3)).vipUntil, 0, 'a transfer to an id that is not ours still ends VIP on the account it left');
  console.log('vip: a restore moves VIP and leaves the tokens, a transfer ends it where it came from');

  // the store country is kept on the purchase
  const cc = await guest();
  await sub('INITIAL_PURCHASE', cc, 'vtx-cc', now + M, { country_code: 'TR' });
  await hook(event('NON_RENEWING_PURCHASE', cc, PACK(80), 'ptx-cc', { country_code: 'tr' }));
  assert.deepStrictEqual(sql("SELECT tx, country FROM purchases WHERE tx IN ('vtx-cc', 'ptx-cc') ORDER BY tx"), [{ tx: 'ptx-cc', country: null }, { tx: 'vtx-cc', country: 'TR' }]);

  // deleting an account says whether a subscription was running, for clients that did not warn first
  const dv = await guest();
  await sub('INITIAL_PURCHASE', dv, 'vtx-del', now + M);
  assert.deepStrictEqual((await call('DELETE', '/api/me', dv)).body, { ok: true, vip: true });
  assert.deepStrictEqual((await call('DELETE', '/api/me', await guest())).body, { ok: true, vip: false });
}

// sandbox purchases are marked, and a wipe takes back only what they gave
async function sandbox() {
  const M = 30 * DAY;
  const now = Date.now();
  const prod = { environment: 'PRODUCTION' };
  const tokens = async acc => (await shopOf(acc)).tokens;
  const wipe = (body, ip) => adm('POST', 'wipe', ADMIN, body, ip);
  const sub = (type, acc, tx, until, more) => hook(event(type, acc, VIP, tx, Object.assign({ expiration_at_ms: until }, more)));
  const a = await guest();
  await hook(event('NON_RENEWING_PURCHASE', a, PACK(500), 'sbx-a1'));
  await hook(event('NON_RENEWING_PURCHASE', a, PACK(80), 'sbx-a2', prod));
  assert.deepStrictEqual(sql('SELECT ref, env FROM token_log WHERE player = ' + who(a) + ' ORDER BY id'), [{ ref: 'rc:sbx-a1', env: 'SANDBOX' }, { ref: 'rc:sbx-a2', env: 'PRODUCTION' }], 'each grant is marked with where it came from');
  assert.strictEqual(await tokens(a), 580, 'a sandbox purchase still credits');
  const bare = await wipe({ id: a.id });
  assert.deepStrictEqual([bare.status, bare.body.error], [400, 'confirm'], 'a wipe needs the confirmation');
  assert.strictEqual((await wipe({ id: '0'.repeat(32), confirm: true })).status, 404);
  assert.strictEqual((await wipe({ id: a.id, confirm: true })).status, 200);
  assert.strictEqual(await tokens(a), 80, 'only the sandbox part goes');
  assert.strictEqual((await wipe({ id: a.id, confirm: true })).status, 200);
  assert.strictEqual(await tokens(a), 80, 'a second wipe changes nothing');
  assert.deepStrictEqual(sql('SELECT delta, reason, ref FROM token_log WHERE player = ' + who(a) + " AND reason = 'wipe'"), [{ delta: -500, reason: 'wipe', ref: 'wipe:rc:sbx-a1' }]);
  assert.strictEqual(sql("SELECT count(*) AS n FROM admin_log WHERE action = 'wipe' AND target = " + who(a))[0].n, 1, 'and only the first is logged');

  // what the account spent is gone: the wipe takes what is left, and the items stay
  const b = await guest();
  await hook(event('NON_RENEWING_PURCHASE', b, PACK(500), 'sbx-b1'));
  assert.strictEqual((await call('POST', '/api/shop/buy', b, { item: 'frame-brass' })).status, 200);
  await wipe({ id: b.id, confirm: true });
  const sb = await shopOf(b);
  assert.deepStrictEqual([sb.tokens, sb.owned], [0, ['frame-brass']]);

  // a refunded sandbox purchase is not taken back twice
  const r = await guest();
  await hook(event('NON_RENEWING_PURCHASE', r, PACK(500), 'sbx-r1'));
  await hook(event('NON_RENEWING_PURCHASE', r, PACK(80), 'sbx-r2'));
  await hook(event('CANCELLATION', r, PACK(500), 'sbx-r1', { cancel_reason: 'CUSTOMER_SUPPORT' }));
  assert.strictEqual(await tokens(r), 80);
  await wipe({ id: r.id, confirm: true });
  assert.strictEqual(await tokens(r), 0);

  // VIP that only sandbox paid for ends, VIP with a production month in it stays
  const [v1, v2, v3] = [await guest(), await guest(), await guest()];
  await sub('INITIAL_PURCHASE', v1, 'sbx-v1', now + M);
  await sub('INITIAL_PURCHASE', v2, 'sbx-v2', now + M);
  await sub('RENEWAL', v2, 'sbx-v3', now + 2 * M, prod);
  await sub('INITIAL_PURCHASE', v3, 'sbx-v4', now + M, prod);
  assert.deepStrictEqual([(await shopOf(v1)).vipUntil, (await shopOf(v2)).vipUntil, (await shopOf(v3)).vipUntil], [now + M, now + 2 * M, now + M]);
  for (const x of [v1, v2, v3]) await wipe({ id: x.id, confirm: true });
  assert.deepStrictEqual([(await shopOf(v1)).vipUntil, (await shopOf(v2)).vipUntil, (await shopOf(v3)).vipUntil], [0, now + 2 * M, now + M]);
  assert.deepStrictEqual([await tokens(v1), await tokens(v2), await tokens(v3)], [0, 500, 500], 'a sandbox month loses its tokens, a production one keeps them');
  assert.strictEqual(sql('SELECT count(*) AS n FROM purchases WHERE player = ' + who(v1))[0].n, 1, 'the purchase row stays, so the month is not credited again');
  console.log('sandbox: grants are marked, a wipe takes the sandbox part once and leaves items and production months');

  // every sandbox account at once, except the ones kept
  const [w1, w2] = [await guest(), await guest()];
  await hook(event('NON_RENEWING_PURCHASE', w1, PACK(500), 'sbx-w1'));
  await hook(event('NON_RENEWING_PURCHASE', w2, PACK(500), 'sbx-w2'));
  assert.strictEqual((await wipe({ all: true })).status, 400, 'every account needs the confirmation too');
  const all = await wipe({ all: true, keep: [w2.id], confirm: true }, '10.9.0.5');
  assert.strictEqual(all.status, 200);
  assert(all.body.tokens >= 500 && all.body.accounts >= 1);
  assert.deepStrictEqual([await tokens(w1), await tokens(w2)], [0, 500]);
  assert.strictEqual((await wipe({ all: true, confirm: true }, '10.9.0.5')).body.tokens, 500, 'the kept account goes when it is chosen');
  assert.strictEqual(await tokens(w2), 0);
  console.log('sandbox: the wipe of every account skips the ones kept');
}

// where the player is and where the store charged
async function country() {
  const a = await member();
  const chips = async (acc, c, r) => (await call('GET', '/api/shop', acc, undefined, undefined, c ? where(c, r) : {})).body.chips;
  const set = list => adm('POST', 'settings', ADMIN, { key: 'chipsoff', value: list }, '10.9.0.6');
  const place = acc => sql('SELECT country, state FROM players WHERE id = ' + who(acc))[0];
  assert.strictEqual(await chips(a), false, 'chip packs are closed until the place is known');
  assert.deepStrictEqual(place(a), { country: null, state: null });
  assert.strictEqual(await chips(a, 'XX'), false, 'XX and T1 say nothing about the place');
  assert.strictEqual(await chips(a, 'TR'), true, 'and open in Turkey until the list says otherwise');
  assert.deepStrictEqual(place(a), { country: 'TR', state: null }, 'the country is taken from the call');
  assert.strictEqual((await set('TR,US-WA,US-KY')).status, 200);
  assert.strictEqual(await chips(a, 'TR'), false, 'the next call sees the list, with no restart');
  const b = await member();
  assert.strictEqual(await chips(b, 'DE'), true, 'other countries are not affected');
  assert.strictEqual((await set('TR,DE')).status, 200);
  assert.deepStrictEqual([await chips(a, 'TR'), await chips(b, 'DE')], [false, false]);
  assert.strictEqual((await set('')).status, 200);
  assert.deepStrictEqual([await chips(a, 'TR'), await chips(b, 'DE')], [true, true], 'removing it opens the packs again');
  // the player cannot move it
  assert.strictEqual((await call('POST', '/api/region', a, { region: 'am' }, undefined, where('TR'))).status, 200);
  assert.strictEqual((await call('POST', '/api/region', a, { region: 'eu', country: 'US' }, undefined, where('TR'))).status, 200);
  assert.strictEqual(place(a).country, 'TR', 'POST /api/region leaves the country alone');
  // a code that is not a country leaves the place unknown, /api/me refreshes it as well, and it follows the player on the road
  for (const x of ['XX', 'tr1', '']) {
    await call('GET', '/api/me', a, undefined, undefined, { 'X-Country': x });
    assert.deepStrictEqual(place(a), { country: null, state: null }, 'no usable country: ' + x);
  }
  await call('GET', '/api/me', a, undefined, undefined, { 'X-Country': 'CA' });
  assert.strictEqual(place(a).country, 'CA');
  // a purchase the store already took is never refused by the switch
  assert.strictEqual((await set('CA')).status, 200);
  assert.strictEqual((await hook(event('NON_RENEWING_PURCHASE', a, PACK(500), 'cty-1', { country_code: 'CA' }))).status, 200);
  assert.deepStrictEqual([(await shopOf(a)).tokens, sql("SELECT country FROM purchases WHERE tx = 'cty-1'")[0].country], [500, 'CA'], 'the switch only closes the offer, and the store country is kept on the purchase');

  // US states: the state comes with the US call, a US call without one reads as unknown, and the list takes US-XX entries
  assert.strictEqual((await set('US-WA,US-KY')).status, 200);
  assert.strictEqual(await chips(a, 'US', 'TX'), true);
  assert.deepStrictEqual(place(a), { country: 'US', state: 'US-TX' });
  assert.strictEqual(await chips(a, 'US', 'WA'), false, 'Washington is off from the start');
  assert.strictEqual(place(a).state, 'US-WA');
  assert.strictEqual(await chips(a, 'US', 'KY'), false, 'so is Kentucky');
  assert.strictEqual(await chips(a, 'US'), false, 'a US call with no state reads as unknown');
  assert.strictEqual(place(a).state, null);
  assert.strictEqual((await set('US-TX')).status, 200);
  assert.strictEqual(await chips(a, 'US', 'TX'), false, 'a state is closed by its own entry');
  assert.strictEqual(await chips(a, 'US', 'OR'), true, 'and only that state');
  assert.strictEqual(await chips(b, 'DE'), true);
  await chips(a, 'CA');
  assert.deepStrictEqual(place(a), { country: 'CA', state: null }, 'a state is dropped with the US');
  assert.strictEqual(await chips(a, 'CA'), true);
  const lost = await member();
  await call('GET', '/api/me', lost, undefined, undefined, where('US'));
  assert.deepStrictEqual(place(lost), { country: 'US', state: null });
  assert.strictEqual(await chips(lost), false, 'a US address with no known state is closed too');
  assert.strictEqual((await set('US-WA,US-KY')).status, 200);
  console.log('country: the list closes chip packs per country and US state at once, the place follows the call and not the player');
}

// what a minor, or an account with no date of birth, says and hears: contact details hidden both ways, no chip packs, no personalised ads
async function minors() {
  const setBorn = (acc, b) => sql('UPDATE players SET born = ' + (b ? "'" + b + "'" : 'NULL') + ' WHERE id = ' + who(acc));
  const raw = 'mail me@x.org or call +1 416 555 0199 or see www.example.com';
  const hidden = 'mail ******** or call ** *** *** **** or see ***************';
  const line = (c, from) => c.next(m => m.t === 'typed' && m.p === from);

  // table chat
  const g = await pair(3, 3);
  setBorn(g.accA, bornAge(15));
  const [sa, sb] = await begin(g);
  const seatA = sb.players.findIndex(p => p.pid === g.accA.id);
  const seatB = sa.players.findIndex(p => p.pid === g.accB.id);
  const asked = [];
  g.a.handlers.push(m => { if (m.t === 'confirm') asked.push(m); });
  const atB = line(g.b, seatA);
  const own = line(g.a, 0);
  g.a.send({ t: 'text', x: raw });
  const [heard, mine] = [await atB, await own];
  assert.deepStrictEqual([heard.x, heard.c, mine.x, mine.c, asked.length], [hidden, false, hidden, false, 0], 'a minor is not warned and nothing leaves unhidden');
  await sleep(2100);
  const toMinor = line(g.a, seatB);
  const toAdult = line(g.b, 0);
  const ask = g.b.next(m => m.t === 'confirm');
  g.b.send({ t: 'text', x: raw });
  assert.strictEqual((await ask).k, 'contact', 'an adult is still warned');
  g.b.send({ t: 'text', x: raw, ok: true });
  const [hearA, hearB] = [await toMinor, await toAdult];
  assert.deepStrictEqual([hearA.x, hearA.c, hearB.x, hearB.c], [hidden, false, raw, true], 'an adult\'s details reach a minor hidden and an adult as they are');
  await sleep(2100);
  setBorn(g.accA, null);
  const blank = line(g.b, seatA);
  g.a.send({ t: 'text', x: 'no date: me@x.org' });
  assert.strictEqual((await blank).x, 'no date: ********', 'no date of birth counts as a minor');
  console.log('minors: table chat hides contact details both ways');

  // a reconnecting reader gets the lines hidden as a live one would
  const jb = g.jb;
  const rejoin = async () => {
    g.b.ws.close();
    await sleep(200);
    const c = client('/ws/' + g.code);
    await c.ready;
    const got = [];
    c.handlers.push(m => { if (m.t === 'typed') got.push(m); });
    c.send({ t: 'join', token: jb.token });
    await c.next(m => m.t === 'state');
    await sleep(400);
    g.b = c;
    return got;
  };
  assert.deepStrictEqual((await rejoin()).map(m => [m.p, m.x, m.c]), [[seatA, hidden, false], [0, raw, true], [seatA, 'no date: ********', false]], 'the replay hides what the sender may not share');
  setBorn(g.accB, bornAge(16));
  assert.deepStrictEqual((await rejoin()).map(m => m.x), [hidden, hidden, 'no date: ********'], 'a reader who is a minor gets every line hidden');
  console.log('minors: replayed lines are hidden per reader');
  for (const c of [g.a, g.b]) c.ws.close();
  setBorn(g.accA, BORN);
  setBorn(g.accB, BORN);

  // direct messages: stored as typed, hidden on the way out, in both directions
  const [a, b] = [await member(), await member()];
  await befriend(a, b);
  setBorn(b, bornAge(15));
  const dm = (from, to, body) => call('POST', '/api/dm', from, Object.assign({ to: to.id, text: raw }, body));
  const thread = (me, other) => call('GET', '/api/dm/' + other.id, me);
  const hb = await hub(b);
  const live = hb.next(m => m.t === 'dm');
  const toB = await dm(a, b, { ok: true });
  assert.strictEqual(toB.status, 200);
  assert.deepStrictEqual([toB.body.message.text, toB.body.message.c, (await live).m.text], [hidden, false, hidden], 'to a minor: hidden for the live socket and in the reply');
  hb.ws.close();
  await sleep(3100);
  assert.strictEqual((await dm(a, b)).body.error, 'contact', 'an adult sender is still warned');
  const fromB = await dm(b, a);
  assert.deepStrictEqual([fromB.status, fromB.body.message.text], [200, hidden], 'a minor is not warned');
  assert.strictEqual(sql('SELECT text FROM messages WHERE sender = ' + who(b))[0].text, raw, 'the row keeps what was typed');
  for (const [reader, other] of [[a, b], [b, a]]) {
    const t = await thread(reader, other);
    assert.deepStrictEqual(t.body.messages.map(m => [m.text, m.c]), [[hidden, false], [hidden, false]], 'the history is hidden as well');
  }
  const rep = await call('POST', '/api/report', a, { pid: b.id, ctx: 'dm', mid: fromB.body.message.id });
  assert.strictEqual(rep.status, 200);
  assert.strictEqual(sql('SELECT text FROM reports WHERE reported = ' + who(b) + ' ORDER BY id DESC LIMIT 1')[0].text, raw, 'a report carries what was typed');
  setBorn(b, bornAge(30));
  assert.deepStrictEqual((await thread(a, b)).body.messages.map(m => m.text), [hidden, hidden], 'what was hidden when it was sent stays hidden after the sender grows up');
  assert.deepStrictEqual(sql('SELECT hid FROM messages WHERE sender IN (' + who(a) + ', ' + who(b) + ') ORDER BY id').map(x => x.hid), [1, 1]);
  await sleep(3100);
  assert.strictEqual((await dm(a, b, { ok: true })).status, 200);
  assert.deepStrictEqual((await thread(a, b)).body.messages.map(m => m.text), [raw, hidden, hidden], 'two adults see a new one as typed');
  setBorn(b, null);
  await sleep(3100);
  assert.strictEqual((await dm(a, b, { ok: true })).status, 200);
  assert.deepStrictEqual((await thread(a, b)).body.messages.map(m => m.text), [hidden, raw, hidden, hidden], 'no date of birth counts as a minor');
  setBorn(b, bornAge(30));
  assert.deepStrictEqual((await thread(a, b)).body.messages.map(m => m.text), [hidden, raw, hidden, hidden], 'and a date given later does not undo it');
  console.log('minors: direct messages stored as typed and hidden both ways');

  // chip packs and ads follow the same decision
  const adult = await member();
  const kid = await member();
  setBorn(kid, bornAge(15));
  const none = await member();
  setBorn(none, null);
  // chip packs also need a known place, which every call carries
  const chips = async acc => (await call('GET', '/api/shop', acc, undefined, undefined, where('CA'))).body.chips;
  const ads = async acc => (await call('GET', '/api/me', acc, undefined, undefined, where('CA'))).body.ads;
  assert.deepStrictEqual([await chips(adult), await chips(kid), await chips(none)], [true, false, false]);
  assert.deepStrictEqual([await ads(adult), await ads(kid), await ads(none)], [{ personal: true }, { personal: false }, { personal: false }]);
  setBorn(kid, bornAge(18));
  assert.strictEqual(await chips(kid), true, 'on the 18th birthday');
  setBorn(kid, bornAge(18, 1));
  assert.strictEqual(await chips(kid), false, 'not the day before');
  setBorn(adult, bornAge(10));
  assert.strictEqual(await chips(adult), false, 'a corrected date closes it');
  assert.strictEqual((await hook(event('NON_RENEWING_PURCHASE', kid, PACK(500), 'minor-1'))).status, 200);
  assert.strictEqual((await shopOf(kid)).tokens, 500, 'a charge the store took is credited whatever the age');
  console.log('minors: no chip packs and no personalised ads below the adult age or without a date');

  // the list a parent can read: this account's purchases only
  const mate = await member();
  assert.strictEqual((await call('GET', '/api/purchases')).status, 401);
  assert.strictEqual((await hook(event('NON_RENEWING_PURCHASE', mate, PACK(80), 'minor-2'))).status, 200);
  const list = (await call('GET', '/api/purchases', kid)).body.purchases;
  assert.deepStrictEqual(list.map(x => [x.product, x.refunded]), [[PACK(500), false]], 'only its own');
  assert(list[0].at > 0);
  assert.strictEqual((await call('GET', '/api/purchases', mate)).body.purchases.length, 1);
  assert.deepStrictEqual((await call('GET', '/api/purchases', await member())).body, { purchases: [] });
  console.log('parents: the purchases list holds the account\'s own rows');
}

// a player seated at a friend table that is not open to strangers keeps it listed when they ask the hub to sit there again
async function ownTable() {
  const [host, f] = [level(30, link(await member())), await member()];
  await befriend(host, f);
  const c = client('/ws/new');
  await c.ready;
  const j = c.next(m => m.t === 'joined');
  c.send({ t: 'create', auth: host.auth, players: 3, games: 3, stake: 0 });
  const { code } = await j;
  const hh = await hub(host);
  const at = async () => (await call('GET', '/api/friends', f)).body.friends.find(x => x.id === host.id).at;
  const before = await at();
  assert.deepStrictEqual(before, { w: 'table', pub: false });
  assert.strictEqual(await sitBy(host, code), 'nocode');
  assert.deepStrictEqual(await at(), before, 'the table is still listed');
  c.ws.close();
  hh.ws.close();
  console.log('hub: asking to sit at an unopened own table leaves it listed');
}

// the day's earnings stop at the cap, and a new UTC day starts again
async function cap() {
  const acc = link(await guest());
  const day = Math.floor(Date.now() / DAY);
  const match = async () => {
    const t = await quickAt(acc, 100);
    await within(t.done, 240000, 'match');
    await sleep(500);
    const end = t.r.st;
    t.h.ws.close();
    return end;
  };
  sql('UPDATE players SET earn_day = ' + day + ', earned = 20 WHERE id = ' + who(acc));
  let end = await match();
  assert.strictEqual((await shopOf(acc)).tokens, 0, 'nothing more after 20 a day');
  assert.strictEqual(end.res.tok, undefined);
  sql('UPDATE players SET earn_day = ' + (day - 1) + ', earned = 20 WHERE id = ' + who(acc));
  end = await match();
  const s = await shopOf(acc);
  assert.deepStrictEqual([s.tokens, s.earned, end.res.tok], [2, 2, 2], 'a new day starts from zero');
  assert.deepStrictEqual(sql('SELECT delta, reason FROM token_log WHERE player = ' + who(acc)), [{ delta: 2, reason: 'match' }]);
  // a friend table pays xp and chips but no tokens, with or without a stake
  sql('UPDATE players SET earn_day = ' + (day - 1) + ', earned = 0, pub_games = 10 WHERE id = ' + who(acc));
  const xp = sql('SELECT xp FROM players WHERE id = ' + who(acc))[0].xp;
  const fr = await friendAt(acc, 3, 100);
  await within(fr.done, 240000, 'friend match');
  await sleep(500);
  assert(sql('SELECT xp FROM players WHERE id = ' + who(acc))[0].xp > xp, 'the friend match paid xp');
  assert.deepStrictEqual([(await shopOf(acc)).tokens, fr.r.st.res.tok], [2, undefined], 'and no tokens');
  fr.r.ws.close();
  console.log('shop: 2 tokens a finished public match, 20 a day, none at a friend table');
}

async function dms() {
  const [a, b, c] = [await member(), await member(), await member()];
  const dm = (from, to, text) => call('POST', '/api/dm', from, { to: to.id, text: text });
  const thread = (me, other, q) => call('GET', '/api/dm/' + other.id + (q || ''), me);
  assert.strictEqual((await call('POST', '/api/dm', null, { to: b.id, text: 'hi' })).status, 401);
  await befriend(a, b);
  assert.strictEqual((await call('POST', '/api/dm', a, { to: 'x', text: 'hi' })).status, 400);
  assert.strictEqual((await dm(a, b, '  \n ')).status, 400);
  assert.strictEqual((await dm(a, c, 'hi')).status, 403, 'a stranger cannot be messaged');
  assert.strictEqual((await dm(a, a, 'hi')).status, 403);
  assert.strictEqual((await dm(c, a, 'hi')).status, 403);
  assert.strictEqual((await thread(c, a)).status, 403, 'nor read');
  assert.strictEqual((await thread(a, c)).status, 403);
  assert.strictEqual((await call('GET', '/api/dm/' + b.id)).status, 401);

  const hb = await hub(b);
  const live = hb.next(m => m.t === 'dm');
  let r = await dm(a, b, '  hello\x00 there  ');
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual([r.body.message.mine, r.body.message.text], [true, 'hello there']);
  const e = await live;
  assert.deepStrictEqual([e.from, e.m.text, e.m.id], [a.id, 'hello there', r.body.message.id], 'the open app gets it through the hub');
  assert.strictEqual(e.seed, sql('SELECT name_seed FROM players WHERE id = ' + who(a))[0].name_seed);
  hb.ws.close();
  const link = { to: b.id, text: 'you sh1t, www.example.com' };
  const ask = await call('POST', '/api/dm', a, link);
  assert.deepStrictEqual([ask.status, ask.body], [409, { error: 'contact' }], 'contact details need a yes first');
  assert.strictEqual(sql('SELECT count(*) AS n FROM messages WHERE sender = ' + who(a))[0].n, 1, 'and are not stored before it');
  const yes = await call('POST', '/api/dm', a, Object.assign({ ok: true }, link));
  assert.deepStrictEqual([yes.status, yes.body.message.text, yes.body.message.c], [200, 'you ****, www.example.com', true]);
  await dm(b, a, 'back at you');
  const waiting = async acc => (await call('GET', '/api/friends', acc)).body.friends.map(x => [x.id, x.unread]);
  assert.deepStrictEqual(await waiting(b), [[a.id, 2]], 'the friends list carries the unread count');
  assert.deepStrictEqual(await waiting(a), [[b.id, 1]]);
  r = await thread(b, a);
  assert.deepStrictEqual(r.body.messages.map(m => [m.mine, m.text]), [[true, 'back at you'], [false, 'you ****, www.example.com'], [false, 'hello there']], 'newest first');
  assert.deepStrictEqual(r.body.messages.map(m => m.c), [false, true, false], 'the flag comes with the history');
  assert.strictEqual(r.body.more, false);
  assert.deepStrictEqual(await waiting(b), [[a.id, 0]], 'reading marks the conversation read');
  assert.deepStrictEqual(await waiting(a), [[b.id, 1]], 'the other side still has theirs');
  for (const bad of ['abc', '1e400', '-5', '1.5', '']) assert.strictEqual((await thread(b, a, '?before=' + bad)).status, 400, 'before=' + bad);
  console.log('dm: friends only, cleaned and filtered, live through the hub, unread counts, read on open');

  // 5 in a burst, then one every 3 seconds
  // sent together, since one after another can take long enough on a busy machine for the next 3 seconds to come round
  const spam = (await Promise.all(Array.from({ length: 8 }, (_, i) => dm(a, b, 'n' + i)))).map(r => r.status);
  assert(spam.every(s => s === 200 || s === 429) && spam.filter(s => s === 200).length <= 2, 'flooding is cut off: ' + spam);

  // pages of 50, newest first, the older ones asked for by id
  sql("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 120) INSERT INTO messages (sender, recipient, text, at) SELECT " + who(b) + ", " + who(a) + ", 'old ' || i, 1000 + i FROM n");
  r = await thread(a, b);
  assert.strictEqual(r.body.messages.length, 50);
  assert.strictEqual(r.body.more, true);
  const last = r.body.messages[r.body.messages.length - 1].id;
  const next = await thread(a, b, '?before=' + last);
  assert.strictEqual(next.body.messages.length, 50);
  assert(next.body.messages.every(m => m.id < last));
  const rest = await thread(a, b, '?before=' + next.body.messages[49].id);
  assert(rest.body.messages.length > 0 && rest.body.messages.length <= 50);
  console.log('dm: flooding cut off, history in pages');

  // an ended friendship and a block both close the conversation
  await call('DELETE', '/api/friend/' + b.id, a);
  assert.strictEqual((await dm(b, a, 'still there?')).status, 403);
  assert.strictEqual((await thread(a, b)).status, 403);
  await befriend(a, b);
  await sleep(3100);
  assert.strictEqual((await dm(a, b, 'back')).status, 200);
  await call('POST', '/api/block/' + b.id, a);
  await sleep(3100);
  assert.strictEqual((await dm(a, b, 'x')).status, 403, 'the blocker cannot send either');
  assert.strictEqual((await dm(b, a, 'x')).status, 403, 'the blocked player gets the same answer as a stranger');
  await call('DELETE', '/api/block/' + b.id, a);
  console.log('dm: refused after unfriending and across a block');

  // account deletion takes the messages with it
  const n = id => sql('SELECT count(*) AS n FROM messages WHERE sender = ' + who(id) + ' OR recipient = ' + who(id))[0].n;
  assert(n(a) > 0);
  assert.strictEqual((await call('DELETE', '/api/me', a)).status, 200);
  assert.strictEqual(n(a), 0, 'a deleted account leaves no messages, sent or received');
  console.log('dm: account deletion removes messages');
}

async function purge() {
  const T = Date.UTC(2031, 5, 20, 3, 5);
  const [a, b] = [await guest(), await guest()];
  const add = (at, text) => sql("INSERT INTO messages (sender, recipient, text, at) VALUES (" + who(a) + ", " + who(b) + ", '" + text + "', " + at + ")");
  add(T - 31 * DAY, 'old');
  add(T - 29 * DAY, 'recent');
  await tick(T + 3600000);
  assert.strictEqual(sql('SELECT count(*) AS n FROM messages WHERE sender = ' + who(a) + " AND text = 'old'")[0].n, 1, 'the cleanup only runs at 03:00 UTC');
  await tick(T);
  assert.deepStrictEqual(sql('SELECT text FROM messages WHERE sender = ' + who(a)).map(m => m.text), ['recent'], 'messages older than 30 days are deleted');
  // a guest nobody has opened for 12 months goes (by the clock, whatever time the tick says); a signed-in account, a recent one and one with a subscription stay
  const mk = async (seen, set = '') => {
    const x = await guest();
    sql('UPDATE players SET seen = ' + seen + ', created = ' + (Date.now() - 400 * DAY) + set + ' WHERE id = ' + who(x));
    return x;
  };
  const [stale, fresh, unseen, signed, paying] = [await mk(Date.now() - 366 * DAY), await mk(Date.now() - 364 * DAY), await mk('NULL'), await mk(Date.now() - 800 * DAY, ", apple = 'test-idle'"), await mk(Date.now() - 800 * DAY, ', vip_until = ' + (Date.now() + DAY))];
  const young = await guest();
  await tick(T);
  assert.deepStrictEqual([stale, fresh, unseen, signed, paying, young].map(count1), [0, 1, 0, 1, 1, 1], 'only guests idle for a year, or never seen since a year ago, are deleted');
  assert.strictEqual(sql('SELECT count(*) AS n FROM chip_log WHERE player = ' + who(stale))[0].n, 0, 'with their rows');
  console.log('dm: the cron deletes messages after 30 days');
}

// Chip-trade phrases are recorded, never blocked: the label, the table or dm and the player, not the words.
async function trade() {
  const g = await pair(3, 3);
  const [sa, sb] = await begin(g);
  const seatA = sb.players.findIndex(p => p.pid === g.accA.id);
  const seatB = sa.players.findIndex(p => p.pid === g.accB.id);
  sql("UPDATE players SET lang = 'tr' WHERE id = " + who(g.accA));
  sql("UPDATE players SET lang = 'en' WHERE id = " + who(g.accB));
  const hits = acc => sql('SELECT ctx, term FROM trade_hits WHERE player = ' + who(acc) + ' ORDER BY id');
  const said = async (from, to, seat, lines) => {
    const got = [];
    to.handlers.push(m => { if (m.t === 'typed' && m.p === seat) got.push(m.x); });
    for (const x of lines) from.send({ t: 'text', x: x });
    await within((async () => { while (got.length < lines.length) await sleep(50); })(), 5000, 'lines arriving');
    return got;
  };

  const lines = ['çip satılık 100 tl', 'iban ver', 'papara var mı'];
  assert.deepStrictEqual(await said(g.a, g.b, seatA, lines), lines, 'the lines arrive as typed');
  assert.deepStrictEqual(hits(g.accA), [{ ctx: g.code, term: 'chip-sale tl' }, { ctx: g.code, term: 'iban' }, { ctx: g.code, term: 'papara' }]);
  const plain = ['merhaba nasılsın', 'tl', 'kaç çip kaldı?'];
  assert.deepStrictEqual(await said(g.b, g.a, seatB, plain), plain);
  assert.deepStrictEqual(hits(g.accB), [], 'ordinary lines and a lone tl record nothing');
  await sleep(2100);
  assert.deepStrictEqual(await said(g.b, g.a, seatB, ['selling chips']), ['selling chips']);
  assert.deepStrictEqual(hits(g.accB), [{ ctx: g.code, term: 'chip-sale' }], 'an English account is recorded too');
  assert.strictEqual(sql('SELECT count(*) AS n FROM trade_hits')[0].n >= 4, true);
  console.log('trade: table lines are recorded by phrase and delivered unchanged');

  await befriend(g.accA, g.accB);
  const r = await call('POST', '/api/dm', g.accA, { to: g.accB.id, text: 'iban ver' });
  assert.deepStrictEqual([r.status, r.body.message.text], [200, 'iban ver']);
  await within((async () => { while (hits(g.accA).length < 4) await sleep(50); })(), 5000, 'dm hit');
  assert.deepStrictEqual(hits(g.accA)[3], { ctx: 'dm', term: 'iban' });
  assert.strictEqual((await call('POST', '/api/dm', g.accA, { to: g.accB.id, text: 'iyi geceler' })).status, 200);
  await sleep(300);
  assert.strictEqual(hits(g.accA).length, 4);
  console.log('trade: private messages are recorded too');

  const list = (await adm('GET', 'trades', ADMIN)).body.trades;
  assert.deepStrictEqual(list.slice(0, 2).map(x => [x.player, x.term, x.n]), [[g.accA.id, 'iban', 4], [g.accB.id, 'chip-sale', 1]], 'newest first with a count per player');
  assert(list.every(x => !('text' in x)));
  assert((await adm('GET', 'overview', ADMIN)).body.trades.length >= 5);
  assert.strictEqual((await adm('GET', 'trades')).status, 401);
  console.log('trade: the admin list');

  const T = Date.UTC(2031, 5, 20, 3, 5);
  const add = at => sql("INSERT INTO trade_hits (player, ctx, term, at) VALUES (" + who(g.accB) + ", 'ZZZZ', 'iban', " + at + ")");
  add(T - 91 * DAY);
  add(T - 89 * DAY);
  await tick(T);
  assert.deepStrictEqual(sql("SELECT at FROM trade_hits WHERE ctx = 'ZZZZ'").map(x => x.at), [T - 89 * DAY], 'hits older than 90 days are purged');
  assert.strictEqual((await call('DELETE', '/api/me', g.accA)).status, 200);
  assert.strictEqual(hits(g.accA).length, 0, 'deleting the account removes its hits');
  assert(hits(g.accB).length > 0);
  console.log('trade: purge after 90 days and removal with the account');
}

async function typedOff() {
  const g = await pair(3, 3);
  const [sa, sb] = await begin(g);
  const seatA = sb.players.findIndex(p => p.pid === g.accA.id);
  const seatB = sa.players.findIndex(p => p.pid === g.accB.id);
  await befriend(g.accA, g.accB);
  assert.strictEqual((await call('POST', '/api/typed', g.accB, { typed: 'no' })).status, 400);
  assert.strictEqual((await call('GET', '/api/me', g.accB)).body.typed, true, 'on by default');
  const r = await call('POST', '/api/typed', g.accB, { typed: false });
  assert.strictEqual(r.body.typed, false);
  assert.strictEqual((await call('GET', '/api/me', g.accB)).body.typed, false);

  const dm = (from, to) => call('POST', '/api/dm', from, { to: to.id, text: 'hi' });
  assert.strictEqual((await dm(g.accA, g.accB)).status, 403, 'nobody can message a player who has typed chat off');
  const no = await dm(g.accB, g.accA);
  assert.deepStrictEqual([no.status, no.body.error], [403, 'typedoff'], 'and they cannot send');

  const heard = [];
  g.b.handlers.push(m => { if (m.t === 'typed') heard.push(m); });
  const own = g.a.next(m => m.t === 'typed' && m.p === 0);
  g.a.send({ t: 'text', x: 'anyone there' });
  await own;
  const err = g.b.next(m => m.t === 'error');
  g.b.send({ t: 'text', x: 'me too' });
  assert.strictEqual((await err).k, 'typedoff');
  const said = g.b.next(m => m.t === 'said' && m.p === seatA);
  g.a.send({ t: 'say', k: 'hello' });
  await said;
  g.b.send({ t: 'say', k: 'hello' });
  assert.strictEqual((await g.a.next(m => m.t === 'said' && m.p === seatB)).k, 'hello', 'phrases and emotes still work');
  await sleep(300);
  assert.deepStrictEqual(heard, [], 'a player with typed chat off hears none');
  await call('POST', '/api/typed', g.accB, { typed: true });
  const back = g.b.next(m => m.t === 'typed' && m.p === seatA);
  await sleep(2100);
  g.a.send({ t: 'text', x: 'welcome back' });
  assert.strictEqual((await back).x, 'welcome back');
  assert.strictEqual((await dm(g.accA, g.accB)).status, 200);
  console.log('typed chat off: no messages either way, none heard at the table, phrases still work');
  g.a.ws.close();
  g.b.ws.close();
}

// a guest that is a day old and has finished that many matches
async function agedGuest(games = 10) {
  const x = await guest();
  sql('UPDATE players SET created = created - ' + 2 * DAY + ', games = ' + games + ' WHERE id = ' + who(x));
  return x;
}

// the same, with a seat in that table's match record at the given time
async function mate(match, code, games, at) {
  const x = await agedGuest(games);
  sql("INSERT INTO match_seat (match, code, kind, stake, player, fake, seat, at) VALUES ('" + match + "', '" + code + "', 'friend', 100, " + who(x) + ', 0, 4, ' + (at || Date.now()) + ')');
  return x;
}

async function reports() {
  // a long match, so the table is still there after the many slow sql calls below
  const g = await pair(5, 15);
  const [sa, sb] = await begin(g);
  const seatB = sa.players.findIndex(p => p.pid === g.accB.id);
  await befriend(g.accA, g.accB);
  const match = sql("SELECT match FROM match_seat WHERE code = '" + g.code + "' AND player = " + who(g.accB))[0].match;
  const seated = (games, at) => mate(match, g.code, games, at);
  const rep = (from, to, o) => call('POST', '/api/report', from, Object.assign({ pid: to.id, text: 'rude words', ctx: g.code }, o));
  const rows = who => sql('SELECT reporter, reported, text, ctx, match, counts FROM reports WHERE reported = ' + who);
  const muted = acc => sql('SELECT mute_until FROM players WHERE id = ' + who(acc))[0].mute_until > Date.now();
  const u1 = await agedGuest();
  assert.strictEqual((await call('POST', '/api/report', null, { pid: g.accB.id, ctx: 'dm' })).status, 401);
  assert.strictEqual((await rep(u1, u1)).status, 400, 'not oneself');
  assert.strictEqual((await rep(u1, g.accB, { pid: 'x' })).status, 400);
  assert.strictEqual((await rep(u1, g.accB, { ctx: 'nowhere' })).status, 400);
  assert.strictEqual((await rep(u1, { id: '0'.repeat(32) })).status, 404);
  assert.strictEqual((await rep(u1, g.accB, { ctx: 'dm' })).status, 404, 'a private message has to exist');

  // someone who was never at the table is stored and counts nothing
  assert.strictEqual((await rep(u1, g.accB)).status, 200);
  assert.deepStrictEqual(rows(who(g.accB)), [{ reporter: u1.id, reported: g.accB.id, text: 'rude words', ctx: g.code, match: null, counts: 0 }]);
  const [u2, u3] = [await agedGuest(), await agedGuest()];
  assert.strictEqual((await rep(u2, g.accB, { text: 'x'.repeat(500) })).status, 200);
  assert.strictEqual((await rep(u3, g.accB)).status, 200);
  assert.strictEqual(rows(who(g.accB)).find(r => r.reporter === u2.id).text.length, 300, 'the text is cut');
  assert(rows(who(g.accB)).every(r => r.counts === 0));
  assert.strictEqual(muted(g.accB), false, 'three reporters who were never there do not mute');
  // one who was there a week ago is not there now
  const stale = await seated(10, Date.now() - 8 * DAY);
  assert.strictEqual((await rep(stale, g.accB)).status, 200);
  assert.strictEqual(rows(who(g.accB)).find(r => r.reporter === stale.id).counts, 0);
  // a profile report is stored but never counts, from anyone
  for (const x of [await seated(10), await seated(10), await seated(10)]) assert.strictEqual((await rep(x, g.accB, { ctx: 'profile', text: undefined })).status, 200);
  assert.strictEqual(rows(who(g.accB)).filter(r => r.ctx === 'profile').length, 3);
  assert(rows(who(g.accB)).filter(r => r.ctx === 'profile').every(r => r.counts === 0));
  assert.strictEqual(muted(g.accB), false, 'three profile reports do not mute');
  console.log('reports: stored with their context; strangers, old seats and profile reports count nothing');

  // table-mates with 10 finished matches count: three of them mute for a day
  sql("INSERT INTO reports (reporter, reported, text, ctx, at, counts) VALUES ('" + 'f'.repeat(32) + "', " + who(g.accB) + ", 'old', 'dm', " + (Date.now() - 8 * DAY) + ', 1)');
  assert.strictEqual(muted(g.accB), false, 'a report from outside the week does not count');
  const [s1, s2, s3, s4] = [await seated(10), await seated(9), await seated(10), await seated(10)];
  assert.strictEqual((await rep(s1, g.accB)).status, 200);
  assert.strictEqual((await rep(s1, g.accB)).status, 200);
  assert.deepStrictEqual(rows(who(g.accB)).find(r => r.reporter === s1.id), { reporter: s1.id, reported: g.accB.id, text: 'rude words', ctx: g.code, match: match, counts: 1 });
  assert.strictEqual((await rep(s2, g.accB)).status, 200);
  assert.strictEqual(rows(who(g.accB)).find(r => r.reporter === s2.id).counts, 0, 'under 10 finished matches counts nothing');
  const typing = g.b.next(m => m.t === 'typed' && m.p === 0);
  g.b.send({ t: 'text', x: 'still fine' });
  await typing;
  assert.strictEqual((await rep(s3, g.accB)).status, 200);
  assert.strictEqual(muted(g.accB), false, 'one reporter many times, two reporters and one who has played too little are not enough');
  assert.strictEqual((await rep(s4, g.accB)).status, 200);
  assert.strictEqual(muted(g.accB), true, 'three reporters who were there mute for a day');
  const left = sql('SELECT mute_until FROM players WHERE id = ' + who(g.accB))[0].mute_until - Date.now();
  assert(left > 23 * 3600000 && left <= DAY, 'for 24 hours');
  assert.strictEqual(sql("SELECT count(*) AS n FROM admin_log WHERE who = 'auto' AND action = 'mute' AND target = " + who(g.accB))[0].n, 1, 'the automatic mute is logged once');

  await sleep(2100);
  const heard = [];
  g.a.handlers.push(m => { if (m.t === 'typed' && m.p === seatB) heard.push(m); });
  const err = g.b.next(m => m.t === 'error');
  g.b.send({ t: 'text', x: 'let me in' });
  assert.strictEqual((await err).k, 'mute');
  const said = g.a.next(m => m.t === 'said' && m.p === seatB);
  g.b.send({ t: 'say', k: 'sorry' });
  assert.strictEqual((await said).k, 'sorry', 'phrases and emotes still work');
  const dm = await call('POST', '/api/dm', g.accB, { to: g.accA.id, text: 'hello' });
  assert.deepStrictEqual([dm.status, dm.body], [403, { error: 'mute' }], 'the sender is told only that they cannot type');
  assert.strictEqual((await call('POST', '/api/dm', g.accA, { to: g.accB.id, text: 'hello' })).status, 200, 'they can still be written to');
  await sleep(300);
  assert.deepStrictEqual(heard, []);
  sql('UPDATE players SET mute_until = ' + (Date.now() - 1000) + ' WHERE id = ' + who(g.accB));
  const back = g.a.next(m => m.t === 'typed' && m.p === seatB);
  g.b.send({ t: 'text', x: 'thanks' });
  assert.strictEqual((await back).x, 'thanks', 'typing works again once the day is over');
  console.log('reports: three table-mates with 10 matches mute typed chat for a day, phrases and emotes still work');

  // a private message is read back from the conversation; it counts for a recipient with 10 matches
  sql('UPDATE players SET games = 10 WHERE id = ' + who(g.accA));
  const sent = await call('POST', '/api/dm', g.accB, { to: g.accA.id, text: 'nasty one' });
  const mid = sent.body.message.id;
  assert.strictEqual((await rep(g.accA, g.accB, { ctx: 'dm', mid: mid, text: 'made up' })).status, 200);
  const dmRow = rows(who(g.accB)).filter(r => r.ctx === 'dm' && r.reporter === g.accA.id)[0];
  assert.deepStrictEqual([dmRow.text, dmRow.counts, dmRow.match], ['nasty one', 1, null], 'the stored text is the real one');
  assert.strictEqual((await rep(u1, g.accB, { ctx: 'dm', mid: mid })).status, 404, 'only the recipient can report it');
  assert.strictEqual((await rep(g.accB, g.accA, { ctx: 'dm', mid: mid })).status, 404);
  sql('WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 20) INSERT INTO reports (reporter, reported, text, ctx, at) SELECT ' + who(u1) + ", 'a', 'x', 'dm', " + Date.now() + ' FROM n');
  assert.strictEqual((await rep(u1, g.accA)).status, 429, 'at most 20 reports a day');
  console.log('reports: private messages read back from the conversation, 20 a day');

  // a computer player is reported like a person: same answer, stored, and nobody is muted
  const bot = sql("SELECT player FROM match_seat WHERE code = '" + g.code + "' AND fake = 1")[0].player;
  const [c1, c2, c3] = [await seated(10), await seated(10), await seated(10)];
  const human = await rep(c1, g.accB, { ctx: 'profile' });
  const comp = await rep(c2, { id: bot }, { ctx: 'profile' });
  assert.deepStrictEqual([comp.status, comp.body], [human.status, human.body], 'the same answer for a person and a computer player');
  assert.strictEqual((await rep(c1, { id: bot })).status, 200);
  assert.strictEqual((await rep(c2, { id: bot })).status, 200);
  assert.strictEqual((await rep(c3, { id: bot })).status, 200);
  assert.deepStrictEqual(sql("SELECT counts FROM reports WHERE reported = '" + bot + "'").map(r => r.counts), [0, 0, 0, 0], 'stored, counting nothing');
  assert.strictEqual(sql("SELECT count(*) AS n FROM admin_log WHERE action = 'mute' AND target = '" + bot + "'")[0].n, 0);
  console.log('reports: a computer player gets the same answer and is never muted');

  // new accounts do not count, and reports from before the last mute are spent
  for (const y of [await guest(), await guest(), await guest()]) {
    sql('UPDATE players SET games = 10 WHERE id = ' + who(y));
    sql("INSERT INTO match_seat (match, code, kind, stake, player, fake, seat, at) VALUES ('" + match + "', '" + g.code + "', 'friend', 100, " + who(y) + ', 0, 4, ' + Date.now() + ')');
    assert.strictEqual((await rep(y, g.accA)).status, 200);
  }
  assert.strictEqual(muted(g.accA), false, 'three accounts under a day old do not mute');
  assert.strictEqual((await rep(await seated(10), g.accB)).status, 200);
  assert.strictEqual(muted(g.accB), false, 'the reports before the last mute are not counted again');
  assert.strictEqual((await rep(await seated(10), g.accB)).status, 200);
  assert.strictEqual(muted(g.accB), false);
  assert.strictEqual((await rep(await seated(10), g.accB)).status, 200);
  assert.strictEqual(muted(g.accB), true, 'three new reporters after the mute ended mute again');
  console.log('reports: only accounts a day old count, and only reports since the last mute');

  // 180 days, and a deleted account takes the reports it made and the reports about it along
  const n = id => sql('SELECT count(*) AS n FROM reports WHERE reporter = ' + who(id))[0].n;
  const about = () => sql('SELECT count(*) AS n FROM reports WHERE reported = ' + who(g.accB))[0].n;
  const before = about();
  assert(n(s3) > 0);
  assert.strictEqual((await call('DELETE', '/api/me', s3)).status, 200);
  assert.strictEqual(n(s3), 0, 'a deleted account leaves no reports it made');
  assert.strictEqual(about(), before - 1, 'reports about someone else stay');
  const target = await agedGuest();
  assert.strictEqual((await rep(await agedGuest(), target, { ctx: 'profile' })).status, 200);
  assert.strictEqual(sql('SELECT count(*) AS n FROM reports WHERE reported = ' + who(target))[0].n, 1);
  assert.strictEqual((await call('DELETE', '/api/me', target)).status, 200);
  assert.strictEqual(sql('SELECT count(*) AS n FROM reports WHERE reported = ' + who(target))[0].n, 0, 'reports about a deleted account go with it');
  const T = Date.UTC(2031, 6, 20, 3, 5);
  sql("INSERT INTO reports (reporter, reported, text, ctx, at) VALUES ('p', 'q', 'ancient', 'dm', " + (T - 181 * DAY) + "), ('p', 'q', 'kept', 'dm', " + (T - 179 * DAY) + ')');
  await tick(T);
  assert.deepStrictEqual(sql("SELECT text FROM reports WHERE reporter = 'p'").map(r => r.text), ['kept'], 'reports are purged after 180 days');
  console.log('reports: purged after 180 days, removed with the reporter and the reported');
  g.a.ws.close();
  g.b.ws.close();
}

// the stand-in for Resend: it keeps what it is sent, and while down it hangs up
function fakeResend() {
  const f = { got: [], down: false };
  f.server = fake('resend', port('RESEND', 8798), (req, res) => new Promise(ok => {
    let b = '';
    req.on('data', d => { b += d; });
    req.on('end', () => {
      if (f.down) req.socket.destroy();
      else {
        f.got.push({ url: req.url, method: req.method, auth: req.headers.authorization, body: JSON.parse(b) });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"id":"mail"}');
      }
      ok();
    });
  }));
  return f;
}

async function reportMail(rs) {
  const waitFor = async n => {
    for (let i = 0; i < 100 && rs.got.length < n; i++) await sleep(100);
    assert.strictEqual(rs.got.length, n, 'mails: ' + JSON.stringify(rs.got.map(x => x.body.subject)));
  };
  // nothing more arrives while the Worker would be sending
  const quiet = async n => {
    await sleep(800);
    assert.strictEqual(rs.got.length, n, 'no more mail: ' + JSON.stringify(rs.got.map(x => x.body.subject)));
  };
  const code = 'MAIL';
  sql('DELETE FROM mail_log');
  rs.got.length = 0;
  const [a, b] = [await agedGuest(), await guest()];
  const rep = (from, to, o) => call('POST', '/api/report', from, Object.assign({ pid: to.id, text: 'rude words', ctx: 'profile' }, o));

  // one report, one mail with what Aytu needs to find it
  assert.strictEqual((await rep(a, b)).status, 200);
  await waitFor(1);
  const id = sql('SELECT id FROM reports WHERE reporter = ' + who(a))[0].id;
  const m = rs.got[0];
  assert.deepStrictEqual([m.method, m.url, m.auth], ['POST', '/emails', 'Bearer test-resend-key']);
  assert.deepStrictEqual([m.body.from, m.body.to], ['Amerikano reports <reports@alazy.app>', ['support@alazy.app']]);
  for (const part of ['Report ' + id, 'Context profile', 'Reporter ' + a.id, 'Reported ' + b.id, 'Counted no', 'rude words', http + '/admin']) assert(m.body.text.includes(part), part + ' in ' + m.body.text);
  assert.strictEqual(sql('SELECT sent > 0 AS sent FROM mail_log')[0].sent, 1);
  assert.strictEqual(sql('SELECT body FROM mail_log')[0].body, '', 'a sent mail keeps no text');
  console.log('reportMail: a report sends one mail with its ids, context, text and the admin link');

  // the mute sends a second one
  const seats = ["('m-mail', '" + code + "', 'friend', 100, " + who(b) + ', 0, 0, ' + Date.now() + ')'];
  const mates = [];
  for (let i = 0; i < 3; i++) {
    const x = await agedGuest();
    mates.push(x);
    seats.push("('m-mail', '" + code + "', 'friend', 100, " + who(x) + ', 0, ' + (i + 1) + ', ' + Date.now() + ')');
  }
  sql('INSERT INTO match_seat (match, code, kind, stake, player, fake, seat, at) VALUES ' + seats.join(', '));
  for (const x of mates) assert.strictEqual((await rep(x, b, { ctx: code })).status, 200);
  await waitFor(1 + 3 + 1);
  const muteMail = rs.got.find(x => x.body.subject === 'Muted ' + b.id);
  assert(muteMail, rs.got.map(x => x.body.subject).join(' | '));
  assert(muteMail.body.text.includes('3 reports'));
  await quiet(5);
  console.log('reportMail: the automatic mute sends a second mail');

  // an unreachable Resend does not fail the report, and the mail waits for the digest
  rs.down = true;
  const c = await guest();
  assert.strictEqual((await rep(a, c, { text: 'while down' })).status, 200);
  await sleep(800);
  rs.down = false;
  assert.strictEqual(rs.got.length, 5, 'nothing got through');
  assert.strictEqual(sql('SELECT count(*) AS n FROM reports WHERE reported = ' + who(c))[0].n, 1, 'the report is stored');
  assert.strictEqual(sql('SELECT count(*) AS n FROM mail_log WHERE sent = 0')[0].n, 1, 'the mail is kept');

  // the 20th mail in an hour still goes, the 21st is held for the digest
  const inHour = () => sql('SELECT count(*) AS n FROM mail_log WHERE sent > ' + (Date.now() - 3600000))[0].n;
  const fill = 19 - inHour();
  sql('WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ' + fill + ') INSERT INTO mail_log (at, kind, report, subject, body, sent) SELECT ' + Date.now() + ", 'report', 0, 'filler', '', " + Date.now() + ' FROM n');
  assert.strictEqual(inHour(), 19);
  const last = await guest();
  assert.strictEqual((await rep(a, last, { text: 'twentieth' })).status, 200);
  await waitFor(6);
  const d = await guest();
  assert.strictEqual((await rep(a, d, { text: 'over the limit' })).status, 200);
  await quiet(6);
  assert.strictEqual(sql('SELECT count(*) AS n FROM mail_log WHERE sent = 0')[0].n, 2, 'both are held');
  const T = Date.UTC(2031, 6, 20, 5, 0);
  await tick(T);
  await waitFor(7);
  const digest = rs.got[6].body;
  assert(/2 held report mails/.test(digest.subject), digest.subject);
  for (const part of ['while down', 'over the limit']) assert(digest.text.includes(part), part);
  assert.strictEqual(sql('SELECT count(*) AS n FROM mail_log WHERE sent = 0')[0].n, 0);
  assert.strictEqual(sql("SELECT count(*) AS n FROM mail_log WHERE body <> ''")[0].n, 0, 'sent mails keep no text');
  assert.strictEqual(sql('SELECT count(*) AS n FROM mail_log WHERE sent > ' + (T - 3600000))[0].n, 1, 'the digest counts as one mail');
  await tick(T + 3600000);
  await quiet(7);
  console.log('reportMail: an unreachable Resend does not fail the report, the 21st mail in an hour is held and goes out in the digest');

  // without a key nothing is sent or kept
  const { mail } = await import('../src/mail.js');
  const kept = sql('SELECT count(*) AS n FROM mail_log')[0].n;
  await mail({}, 'report', 1, 'no key', 'text');
  await quiet(7);
  assert.strictEqual(sql('SELECT count(*) AS n FROM mail_log')[0].n, kept);
  sql('DELETE FROM mail_log');
  console.log('reportMail: no key, no mail');
}

async function push() {
  const vars = Object.fromEntries(fs.readFileSync(process.env.DEV_VARS || __dirname + '/dev.vars', 'utf8').split(/\r?\n/).filter(Boolean).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  const apnsPub = crypto.createPublicKey(crypto.createPrivateKey({ key: Buffer.from(vars.APNS_KEY, 'base64'), format: 'der', type: 'pkcs8' }));
  const sa = JSON.parse(vars.FCM_KEY.slice(1, -1));
  const fcmPub = crypto.createPublicKey(sa.private_key);
  const f = fakePush();
  await f.ready;
  sql('DELETE FROM devices');
  const name = (acc, lang) => Names.text(sql('SELECT name_seed FROM players WHERE id = ' + who(acc))[0].name_seed, lang);
  const to = (list, token) => list.filter(r => r.token === token);
  const seen = [];

  // registering, refreshing and removing a device
  const a = await member();
  const b = await member();
  assert.strictEqual((await call('POST', '/api/device', null, { kind: 'fcm', token: fcmTok(), lang: 'en', tz: 0 })).status, 401);
  for (const bad of [{ kind: 'web', token: fcmTok() }, { kind: 'apns', token: 'xyz' }, { kind: 'apns', token: fcmTok() }, { kind: 'fcm', token: 'a/b' + 'x'.repeat(30) },
    { kind: 'fcm', token: fcmTok(), tz: 900 }, { kind: 'fcm', token: fcmTok(), tz: 1.5 }, { kind: 'fcm', token: 5 }]) {
    assert.strictEqual((await call('POST', '/api/device', a, Object.assign({ tz: 0, lang: 'en' }, bad))).status, 400, JSON.stringify(bad));
  }
  assert.strictEqual(devs(a).length, 0);
  const t1 = hexTok();
  let r = await reg(a, 'apns', t1.toUpperCase(), 'tr', 180);
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.body.push, { on: true, invite: true, daily: true, friend: true, week: true, dm: true });
  let d = devs(a);
  assert.deepStrictEqual([d.length, d[0].token, d[0].kind, d[0].lang, d[0].tz, d[0].sandbox, d[0].created === d[0].seen], [1, t1, 'apns', 'tr', 180, 0, true], 'an APNs token is kept in lower case');
  await sleep(20);
  await reg(a, 'apns', t1, 'es', 0);
  assert.strictEqual(devs(a)[0].lang, 'es', 'a language with push texts is kept');
  await sleep(20);
  await reg(a, 'apns', t1, 'sv', -300);
  d = devs(a);
  assert.deepStrictEqual([d.length, d[0].lang, d[0].tz, d[0].seen > d[0].created], [1, 'en', -300, true], 'a refresh updates the row, an unknown language falls back to English');
  const t2 = fcmTok();
  await reg(a, 'fcm', t2, 'tr', 60);
  assert.strictEqual(devs(a).length, 2);
  await reg(b, 'fcm', t2, 'en', 0);
  assert.deepStrictEqual([devs(a).length, devs(b).length], [1, 1], 'a token that signs in as another account moves to it');
  await call('DELETE', '/api/device', a, { token: t2 });
  assert.strictEqual(devs(b).length, 1, 'only the owner can remove a token');
  assert.strictEqual((await call('DELETE', '/api/device', b, { token: t2 })).status, 200);
  assert.strictEqual(devs(b).length, 0);
  assert.strictEqual((await call('DELETE', '/api/device', a, { token: t1.toUpperCase() })).status, 200);
  assert.strictEqual(devs(a).length, 0);
  const many = await member();
  for (let i = 0; i < 12; i++) await reg(many, 'fcm', fcmTok());
  assert.strictEqual(devs(many).length, 10, 'a player keeps at most 10 devices');
  console.log('push: devices registered, refreshed, moved, removed and capped');

  // preferences
  assert.strictEqual((await call('POST', '/api/push', a, {})).status, 400);
  assert.strictEqual((await call('POST', '/api/push', a, { invite: 'no' })).status, 400);
  r = await call('POST', '/api/push', a, { invite: false, week: false, other: true });
  assert.deepStrictEqual(r.body.push, { on: true, invite: false, daily: true, friend: true, week: false, dm: true });
  assert.deepStrictEqual((await call('GET', '/api/me', a)).body.push, r.body.push);
  r = await call('POST', '/api/push', a, { on: false, invite: true });
  assert.deepStrictEqual(r.body.push, { on: false, invite: true, daily: true, friend: true, week: false, dm: true });
  console.log('push: preferences read and updated');

  // an invite pushes only to a friend whose app is closed
  const g = await pair(3, 3);
  const [f1, f2, fo, fx, fb] = [await member(), await member(), await member(), await member(), await member()];
  link(f1, f2, fo, fx, fb);
  for (const x of [f1, f2, fo, fb]) await befriend(g.accA, x);
  const k1 = hexTok();
  const k2 = fcmTok();
  await reg(f1, 'apns', k1, 'en', noonTz());
  await reg(f2, 'fcm', k2, 'tr', noonTz());
  await reg(fo, 'apns', hexTok(), 'en', noonTz());
  await reg(fx, 'apns', hexTok(), 'en', noonTz());
  await reg(fb, 'apns', hexTok(), 'en', noonTz());
  const invite = async x => {
    const ack = g.a.next(m => m.t === 'sent');
    g.a.send({ t: 'invite', to: x.id });
    return (await ack).ok;
  };
  const host = name(g.accA, 'en');
  const hostTr = name(g.accA, 'tr');
  f.clear();
  assert.strictEqual(await invite(f1), false, 'the answer for a friend with the app closed does not say whether a push went out');
  await settle(() => to(f.apns, k1).length);
  const q = to(f.apns, k1);
  assert.strictEqual(q.length, 1);
  assert.strictEqual(q[0].url, '/3/device/' + k1);
  assert.strictEqual(q[0].headers['apns-topic'], 'com.aytutuna.amerikano');
  assert.strictEqual(q[0].headers['apns-push-type'], 'alert');
  const jw = jwtOk(q[0].headers.authorization.replace('bearer ', ''), apnsPub, 'ES256', 'ec');
  assert.deepStrictEqual([jw.head.kid, jw.claims.iss], ['testkid', '8XT2U634Z4']);
  assert(Date.now() / 1000 - jw.claims.iat < 3100, 'the JWT is at most about 50 minutes old');
  assert.deepStrictEqual(q[0].body, { aps: { alert: { title: 'Table invite', body: host + ' invited you to a table.' }, sound: 'default' }, t: 'invite', code: g.code });
  const life = q[0].headers['apns-expiration'] - Date.now() / 1000;
  assert(life <= 600 && life > 500, 'an invite goes stale after 10 minutes');
  assert.strictEqual(await invite(f1), false);
  await sleep(400);
  assert.strictEqual(to(f.apns, k1).length, 1, 'the table does not ask again within its own gap');
  assert.strictEqual(await invite(f2), false);
  await settle(() => to(f.fcm, k2).length);
  const fm = to(f.fcm, k2);
  assert.strictEqual(fm.length, 1);
  assert.strictEqual(fm[0].url, '/v1/projects/amerikano-514707/messages:send');
  assert.deepStrictEqual(fm[0].message, { token: k2, notification: { title: 'Masa daveti', body: hostTr + ' seni bir masaya davet etti.' }, data: { t: 'invite', code: g.code }, android: { priority: 'HIGH', ttl: '600s' } });
  assert(/^at-/.test(fm[0].bearer), 'FCM got the bearer the token endpoint issued');
  seen.push(...f.apns, ...f.fcm);

  await sleep(5200);
  f.clear();
  assert.strictEqual(await invite(f1), false);
  await sleep(400);
  assert.strictEqual(f.apns.length, 0, 'the same pair gets one push in ten minutes');
  assert.strictEqual(sql("SELECT count(*) AS n FROM push_log WHERE kind = 'invite' AND sender = " + who(g.accA) + ' AND target = ' + who(f1))[0].n, 1, 'the gap is kept in the database');
  sql("UPDATE push_log SET at = at - 660000 WHERE kind = 'invite' AND target = " + who(f1));
  assert.strictEqual(await invite(f1), false);
  await settle(() => f.apns.length);
  assert.strictEqual(to(f.apns, k1).length, 1, 'ten minutes later the same pair is pushed again');
  f.clear();

  const ho = await hub(fo);
  const got = ho.next(m => m.t === 'invited');
  await sleep(2100);
  assert.strictEqual(await invite(fo), true);
  assert.strictEqual((await got).code, g.code);
  assert.strictEqual(f.apns.length, 0, 'an app that is open gets the socket message and no push');
  g.a.ws.close();
  g.b.ws.close();
  ho.ws.close();

  const g2 = await pair(3, 3);
  const [fp, fm2] = [await member(), await member()];
  for (const x of [fp, fm2, fb]) await befriend(g2.accA, x);
  await reg(fp, 'apns', hexTok(), 'en', noonTz());
  await reg(fm2, 'apns', hexTok(), 'en', noonTz());
  await call('POST', '/api/push', fp, { invite: false });
  await call('POST', '/api/push', fm2, { on: false });
  await call('POST', '/api/block/' + fb.id, g2.accA);
  f.clear();
  for (const x of [fp, fm2, fx]) {
    const ack = g2.a.next(m => m.t === 'sent');
    g2.a.send({ t: 'invite', to: x.id });
    assert.strictEqual((await ack).ok, false);
  }
  await sleep(4100);
  const ack = g2.a.next(m => m.t === 'sent');
  g2.a.send({ t: 'invite', to: fb.id });
  assert.strictEqual((await ack).ok, false);
  assert.strictEqual(f.apns.length, 0, 'a switched off kind, the master switch, a stranger and a blocked friend all get nothing');
  g2.a.ws.close();
  g2.b.ws.close();
  console.log('push: invites go to offline friends only, once per pair, in the device language');

  // friend requests and accepts
  const [x, y, z] = [await member(), await member(), await member()];
  const ky = fcmTok();
  const kx = hexTok();
  await reg(y, 'fcm', ky, 'tr', 0);
  await reg(x, 'apns', kx, 'en', 0);
  f.clear();
  assert.strictEqual((await call('POST', '/api/friend', x, { id: y.id })).status, 200);
  await settle(() => to(f.fcm, ky).length);
  assert.deepStrictEqual(to(f.fcm, ky).map(m => [m.message.notification, m.message.data]), [[{ title: 'Arkadaşlık isteği', body: name(x, 'tr') + ' seninle arkadaş olmak istiyor.' }, { t: 'friend' }]]);
  await call('POST', '/api/friend', x, { id: y.id });
  await sleep(400);
  assert.strictEqual(f.fcm.length, 1, 'asking twice pushes once');
  await call('POST', '/api/friend', y, { id: x.id });
  await settle(() => to(f.apns, kx).length);
  assert.deepStrictEqual(to(f.apns, kx).map(m => m.body), [{ aps: { alert: { title: 'New friend', body: name(y, 'en') + ' accepted your friend request.' }, sound: 'default' }, t: 'friend' }]);
  await call('DELETE', '/api/friend/' + y.id, x);
  f.clear();
  await call('POST', '/api/friend', x, { id: y.id });
  await sleep(400);
  assert.strictEqual(f.fcm.length, 0, 'request, cancel and request again pushes once');
  sql("UPDATE push_log SET at = at - 3600000 WHERE kind = 'req' AND sender = " + who(x));
  await call('DELETE', '/api/friend/' + y.id, x);
  await call('POST', '/api/friend', x, { id: y.id });
  await sleep(400);
  assert.strictEqual(f.fcm.length, 0, 'an hour later is still the same day');
  sql("UPDATE push_log SET at = at - 90000000 WHERE kind = 'req' AND sender = " + who(x));
  await call('DELETE', '/api/friend/' + y.id, x);
  await call('POST', '/api/friend', x, { id: y.id });
  await settle(() => f.fcm.length);
  assert.strictEqual(f.fcm.length, 1, 'a day later the pair is pushed again');
  f.clear();
  await call('DELETE', '/api/friend/' + y.id, x);
  await call('POST', '/api/block/' + x.id, y);
  assert.strictEqual((await call('POST', '/api/friend', x, { id: y.id })).status, 200);
  await sleep(400);
  assert.strictEqual(f.fcm.length, 0, 'a blocked player cannot make the blocker\'s phone ring');
  await call('DELETE', '/api/block/' + x.id, y);
  const hz = await hub(z);
  await reg(z, 'apns', hexTok(), 'en', 0);
  await call('POST', '/api/friend', x, { id: z.id });
  await sleep(400);
  assert.strictEqual(f.apns.length, 0, 'a player with the app open is not pushed');
  hz.ws.close();
  await sleep(200);
  await call('POST', '/api/push', z, { friend: false });
  await call('POST', '/api/friend', await member(), { id: z.id });
  await sleep(400);
  assert.strictEqual(f.apns.length, 0, 'the friend switch stops requests when the app is closed');
  console.log('push: friend requests and accepts, once a day per pair, blocks, open app, switch');

  // a message pushes to a friend whose app is closed, once per ten minutes
  const [m1, m2] = [await member(), await member()];
  await befriend(m1, m2);
  const km = fcmTok();
  await reg(m2, 'fcm', km, 'tr', noonTz());
  f.clear();
  assert.strictEqual((await call('POST', '/api/dm', m1, { to: m2.id, text: 'selam' })).status, 200);
  await settle(() => to(f.fcm, km).length);
  assert.deepStrictEqual(to(f.fcm, km).map(m => [m.message.notification, m.message.data]), [[{ title: 'Yeni mesaj', body: name(m1, 'tr') + ' sana bir mesaj gönderdi.' }, { t: 'dm' }]], 'the push never carries the text');
  await call('POST', '/api/dm', m1, { to: m2.id, text: 'again' });
  await sleep(400);
  assert.strictEqual(f.fcm.length, 1, 'one push per pair in ten minutes');
  sql("DELETE FROM push_log WHERE kind = 'dm'");
  await call('POST', '/api/push', m2, { dm: false });
  await call('POST', '/api/dm', m1, { to: m2.id, text: 'third' });
  await sleep(400);
  assert.strictEqual(f.fcm.length, 1, 'the messages switch stops it');
  await call('POST', '/api/push', m2, { dm: true });
  const hm = await hub(m2);
  await call('POST', '/api/dm', m1, { to: m2.id, text: 'fourth' });
  await sleep(400);
  assert.strictEqual(f.fcm.length, 1, 'an open app is not pushed');
  hm.ws.close();
  console.log('push: messages for a closed app only, no text, once per pair, switch');

  // a persona has no account, so nothing is ever sent for one, even with a device row forced in
  const pid = crypto.randomBytes(16).toString('hex');
  const now0 = Date.now();
  sql("INSERT INTO personas (id, name_seed, avatar, level, xp, games, wins, chips, topup, busy_at, created) VALUES ('" + pid + "', 101, '0,0,0,0', 3, 300, 10, 3, 5000, " + now0 + ", 0, " + now0 + ")");
  const kp = hexTok();
  sql("INSERT INTO devices (token, player, kind, lang, tz, session, created, seen) VALUES ('" + kp + "', '" + pid + "', 'apns', 'en', " + tzAt(now0, 18) + ", '', 0, 0)");
  f.clear();
  assert.strictEqual((await call('POST', '/api/friend', x, { id: pid })).status, 200);
  await sleep(400);
  await tick(now0);
  assert.strictEqual(to(f.apns, kp).length, 0, 'no request and no daily for a persona');

  // senders: sandbox fallback, dropped tokens, failures that change nothing
  const nudge = async acc => {
    await call('POST', '/api/friend', await member(), { id: acc.id });
    await sleep(700);
  };
  const s = await member();
  const ks = hexTok();
  await reg(s, 'apns', ks, 'en', 0);
  f.rules[ks] = { apns: [400, 'BadDeviceToken'] };
  f.clear();
  await nudge(s);
  assert.deepStrictEqual([to(f.apns, ks).length, to(f.sandbox, ks).length, devs(s)[0].sandbox], [1, 1, 1], 'production said bad token, sandbox took it and it is remembered');
  f.clear();
  await nudge(s);
  assert.deepStrictEqual([to(f.apns, ks).length, to(f.sandbox, ks).length], [0, 1], 'a remembered sandbox device goes straight there');
  const bad = await member();
  const kb = hexTok();
  await reg(bad, 'apns', kb, 'en', 0);
  f.rules[kb] = { apns: [400, 'BadDeviceToken'], sandbox: [400, 'BadDeviceToken'] };
  f.clear();
  await nudge(bad);
  assert.deepStrictEqual([to(f.apns, kb).length, to(f.sandbox, kb).length, devs(bad).length], [1, 1, 0], 'a token neither side knows is dropped');
  const gone = await member();
  const kg = hexTok();
  await reg(gone, 'apns', kg, 'en', 0);
  f.rules[kg] = { apns: [410, 'Unregistered'] };
  f.clear();
  await nudge(gone);
  assert.deepStrictEqual([to(f.apns, kg).length, to(f.sandbox, kg).length, devs(gone).length], [1, 0, 0], '410 drops the device');
  const keep = await member();
  const ke = hexTok();
  await reg(keep, 'apns', ke, 'en', 0);
  f.rules[ke] = { apns: [500, 'InternalServerError'] };
  assert.strictEqual((await call('POST', '/api/friend', await member(), { id: keep.id })).status, 200);
  await sleep(700);
  assert.strictEqual(devs(keep).length, 1, 'a server error keeps the device and fails nothing');
  const badToken = [400, 'INVALID_ARGUMENT', 'INVALID_ARGUMENT', 'The registration token is not a valid FCM registration token'];
  for (const [rule, label] of [[[404, 'UNREGISTERED'], 'UNREGISTERED'], [[400, 'UNREGISTERED'], 'UNREGISTERED on a 400'], [badToken, 'INVALID_ARGUMENT for the token'],
    [[403, 'SENDER_ID_MISMATCH', 'PERMISSION_DENIED'], 'SENDER_ID_MISMATCH']]) {
    const w = await member();
    const kw = fcmTok();
    await reg(w, 'fcm', kw, 'en', 0);
    f.rules[kw] = { fcm: rule };
    await nudge(w);
    assert.strictEqual(devs(w).length, 0, 'FCM ' + label + ' drops the device');
  }
  for (const rule of [[500], [404], [400],[400, 'INVALID_ARGUMENT', 'INVALID_ARGUMENT', 'Invalid JSON payload'], [403], [403, 'PERMISSION_DENIED', 'PERMISSION_DENIED']]) {
    const fk = await member();
    const kk = fcmTok();
    await reg(fk, 'fcm', kk, 'en', 0);
    f.rules[kk] = { fcm: rule };
    await nudge(fk);
    assert.strictEqual(devs(fk).length, 1, 'an FCM error ' + JSON.stringify(rule) + ' keeps the device');
  }
  // only a refused provider token makes APNs sign a new one
  const jwts = list => new Set(list.filter(m => m.headers).map(m => m.headers.authorization)).size;
  assert.strictEqual(jwts(seen), 1, 'one APNs JWT serves every push');
  const via = async rule => {
    const acc = await member();
    const k = hexTok();
    await reg(acc, 'apns', k, 'en', 0);
    if (rule) f.rules[k] = { apns: rule };
    await nudge(acc);
    return to(f.apns, k)[0].headers.authorization;
  };
  const j1 = await via(null);
  assert.strictEqual(await via([403, 'ExpiredProviderToken']), j1, 'the refused push still carried the cached JWT');
  const j2 = await via(null);
  assert.notStrictEqual(j2, j1, 'an expired provider token is signed again');
  assert.strictEqual(await via([403, 'Forbidden']), j2);
  assert.strictEqual(await via(null), j2, 'any other 403 keeps the JWT');
  const after = seen.length;
  console.log('push: sandbox fallback, 410 and UNREGISTERED drop the device, server errors change nothing');

  // the OAuth exchange: signed with the service account, reused until it expires or is refused
  const o1 = await member();
  const ko1 = fcmTok();
  await reg(o1, 'fcm', ko1, 'en', 0);
  f.revoke = true;
  const before = f.exchanges.length;
  await nudge(o1);
  assert.strictEqual(devs(o1).length, 1, 'a refused bearer keeps the device');
  await nudge(o1);
  await nudge(o1);
  assert.strictEqual(f.exchanges.length, before + 1, 'the refused bearer was exchanged again, once, and then reused');
  const ex = f.exchanges[f.exchanges.length - 1];
  assert.strictEqual(ex.form.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
  const gj = jwtOk(ex.form.get('assertion'), fcmPub, 'RS256');
  assert.deepStrictEqual([gj.claims.iss, gj.claims.scope, gj.claims.aud, gj.claims.exp - gj.claims.iat], [sa.client_email, 'https://www.googleapis.com/auth/firebase.messaging', 'http://localhost:' + port('FCM', 8794) + '/token', 3600]);
  assert.deepStrictEqual(to(f.fcm, ko1).slice(-2).map(m => m.bearer), [ex.at, ex.at]);
  console.log('push: FCM bearer exchanged with the signed service account JWT and cached');

  // the daily bonus at 18:00 local
  const now = Date.now();
  const day = Math.floor(now / DAY) * DAY;
  const mk = async (acc, list) => {
    acc.tokens = [];
    for (const [kind, tz, lang] of list) {
      const t = kind === 'apns' ? hexTok() : fcmTok();
      await reg(acc, kind, t, lang, tz);
      acc.tokens.push(t);
    }
  };
  const evening = tzAt(now, 18);
  const noon = tzAt(now, 12);
  sql('DELETE FROM devices');
  const [d1, d2, d3, n1, n2, n3, n4, d4, n5] = [await member(), await member(), await member(), await member(), await member(), await member(), await member(), await member(), await member()];
  await mk(d4, [['apns', tzAt(now, 20), 'en']]);
  await mk(n5, [['apns', tzAt(now, 22), 'en']]);
  await mk(d1, [['apns', evening, 'tr']]);
  await mk(d2, [['fcm', evening, 'en']]);
  await mk(d3, [['apns', evening, 'en'], ['fcm', noon, 'en']]);
  await mk(n1, [['apns', evening, 'en']]);
  await mk(n2, [['apns', noon, 'en']]);
  await mk(n3, [['apns', evening, 'en']]);
  await mk(n4, [['apns', evening, 'en']]);
  sql('UPDATE players SET daily_at = ' + (day - DAY + 1000) + ', streak = 3 WHERE id = ' + who(d1));
  sql('UPDATE players SET daily_at = ' + now + ' WHERE id = ' + who(n1));
  sql('UPDATE players SET push_daily = 0 WHERE id = ' + who(n3));
  sql('UPDATE players SET push_on = 0 WHERE id = ' + who(n4));
  f.clear();
  await tick(now);
  const everyone = [d1, d2, d3, n1, n2, n3, n4, d4, n5].flatMap(p => p.tokens);
  const hit = () => [...f.apns, ...f.fcm].filter(m => everyone.includes(m.token)).map(m => m.token).sort();
  assert.deepStrictEqual(hit(), [d1.tokens[0], d2.tokens[0], d3.tokens[0], d4.tokens[0]].sort(), 'ready, evening until 22:00, switched on; only the device in its evening');
  assert.deepStrictEqual(to(f.apns, d1.tokens[0])[0].body, { aps: { alert: { title: 'Günlük bonus', body: '1.100 çiplik günlük bonusun hazır.' }, sound: 'default' }, t: 'daily' });
  assert.deepStrictEqual(to(f.fcm, d2.tokens[0])[0].message.notification, { title: 'Daily bonus', body: 'Your daily bonus of 500 chips is ready.' });
  assert.deepStrictEqual(to(f.fcm, d2.tokens[0])[0].message.data, { t: 'daily' });
  seen.push(...f.apns, ...f.fcm);
  await tick(now + 60000);
  assert.strictEqual(hit().length, 4, 'a second run in the same evening pushes nobody');
  console.log('push: daily bonus once, in the evening local, with the amount, per switch and device');

  // the weekly rank on Monday morning local time
  let T = Date.UTC(2031, 0, 6);
  while (new Date(T).getUTCDay() !== 1) T += DAY;
  const wk = t => Math.floor((t - 4 * DAY) / (7 * DAY));
  const lw = wk(T) - 1;
  // the far future week is only ours, but an earlier run of this file may have left players in it
  sql('UPDATE players SET week = 0, week_won = 0, prev_week = 0, prev_won = 0 WHERE week >= ' + (lw - 1) + ' OR prev_week >= ' + (lw - 1));
  sql('DELETE FROM devices');
  const ws = [];
  for (let i = 0; i < 9; i++) ws.push(await member());
  const [w1, w2, w3, w4, w5, w6, w7, w8, w9] = ws;
  await mk(w1, [['apns', 0, 'en']]);
  await mk(w2, [['fcm', 0, 'tr']]);
  await mk(w3, [['apns', 0, 'en']]);
  await mk(w4, [['apns', 0, 'en']]);
  await mk(w5, [['apns', 0, 'en']]);
  await mk(w6, [['apns', -720, 'en']]);
  await mk(w7, [['apns', 0, 'en']]);
  await mk(w8, [['apns', -720, 'tr']]);
  await mk(w9, [['fcm', 0, 'en']]);
  const set = (acc, week, won, extra) => sql('UPDATE players SET week = ' + week + ', week_won = ' + won + (extra || '') + ' WHERE id = ' + who(acc));
  set(w1, lw, 500);
  set(w2, lw, 500);
  set(w3, lw, 900);
  set(w4, lw - 1, 800);
  set(w5, lw, 700, ', push_week = 0');
  set(w6, lw - 1, 600);
  set(w7, lw, 0);
  set(w8, lw, 450);
  // already won this week: last week is in the prev columns
  set(w9, lw + 1, 100, ', prev_week = ' + lw + ', prev_won = 400');
  // a pair held for a look gets no weekly push and is not counted ahead of anyone
  const [h1, h2] = [await member(), await member()];
  await mk(h1, [['apns', 0, 'en']]);
  await mk(h2, [['apns', 0, 'en']]);
  set(h1, lw, 1000);
  set(h2, lw, 950);
  sql("INSERT INTO flags (kind, a, b, x, y, at) VALUES ('pair', " + who(h1) + ', ' + who(h2) + ', 0, 0, ' + Date.now() + ')');
  // computer players are on the board: one ahead of most with last week's chips in the week columns, one with them in the prev columns
  sql('DELETE FROM personas WHERE created = 5');
  const bot = (i, extra) => sql("INSERT INTO personas (id, name_seed, avatar, level, xp, games, wins, chips, topup, busy_at, created, week, week_won, prev_week, prev_won) VALUES ('" + String(i).repeat(32) + "', " + (900 + i) + ", '1,1,1,0', 3, 300, 9, 3, 5000, 0, 0, 5, " + extra + ')');
  sql('UPDATE personas SET week = 0, week_won = 0, prev_week = 0, prev_won = 0 WHERE week >= ' + (lw - 1) + ' OR prev_week >= ' + (lw - 1));
  bot(1, lw + ', 800, 0, 0');
  bot(2, (lw + 1) + ', 20, ' + lw + ', 550');
  f.clear();
  await tick(T + 10 * 3600000 + 5 * 60000);
  const wm = acc => [...f.apns, ...f.fcm].filter(m => acc.tokens.includes(m.token));
  assert.deepStrictEqual(wm(w1)[0].body, { aps: { alert: { title: 'Weekly leaderboard', body: 'You won 500 chips last week and finished #5.' }, sound: 'default' }, t: 'week' });
  assert.deepStrictEqual(wm(w2)[0].message.notification, { title: 'Haftalık sıralama', body: 'Geçen hafta 500 çip kazandın ve sıralamada 5. oldun.' });
  assert.deepStrictEqual(wm(w3)[0].body.aps.alert.body, 'You won 900 chips last week and finished #1.');
  assert.strictEqual(wm(w9)[0].message.notification.body, 'You won 400 chips last week and finished #8.', 'a player who already won this week still gets last week\'s rank, with the computer players in it');
  assert.strictEqual(wm(h1).length + wm(h2).length, 0, 'a flagged pair gets no weekly push');
  for (const [acc, why] of [[w4, 'won nothing last week'], [w5, 'switched off'], [w7, 'no chips won']]) assert.strictEqual(wm(acc).length, 0, why);
  assert.strictEqual(wm(w6).length + wm(w8).length, 0, 'in a zone ahead the clock is not Monday morning, or the UTC week has not turned');
  seen.push(...f.apns, ...f.fcm);
  const n = f.apns.length + f.fcm.length;
  await tick(T + 10 * 3600000 + 5 * 60000);
  await tick(T + 11 * 3600000 + 5 * 60000);
  assert.strictEqual(f.apns.length + f.fcm.length, n, 'sent once');
  await tick(T + 5 * 60000);
  assert.strictEqual(wm(w8).length, 1, 'once UTC is in the new week the zone ahead gets its push, in its own hours');
  assert.strictEqual(wm(w8)[0].body.aps.alert.body, 'Geçen hafta 450 çip kazandın ve sıralamada 7. oldun.');
  sql('DELETE FROM personas WHERE created = 5');
  console.log('push: weekly rank on Monday morning local, last week only, once');

  // an account that is deleted takes its devices along
  const del = await member();
  await reg(del, 'apns', hexTok(), 'en', 0);
  await reg(del, 'fcm', fcmTok(), 'en', 0);
  assert.strictEqual(devs(del).length, 2);
  assert.strictEqual((await call('DELETE', '/api/me', del)).status, 200);
  assert.strictEqual(devs(del).length, 0);
  const old = await member();
  await reg(old, 'fcm', fcmTok(), 'en', 0);
  sql('UPDATE devices SET seen = 1 WHERE player = ' + who(old));
  await tick(Date.UTC(2031, 0, 8, 3, 5));
  assert.strictEqual(devs(old).length, 0, 'a device not seen for 90 days goes at 03:00 UTC');
  console.log('push: account deletion and old devices remove their rows');

  // a run makes a limited number of subrequests; a small budget shows the players it does not reach staying unmarked, and the
  // next ticks, ten minutes apart inside the evening window, serve the rest
  sql('DELETE FROM devices');
  sql("INSERT OR REPLACE INTO settings (key, value) VALUES ('pushbudget', '40')");
  const T2 = Date.UTC(2031, 5, 10, 12, 0);
  const mine = acc => sql('SELECT daily_sent AS s FROM players WHERE id = ' + who(acc))[0].s;
  const crowd = [];
  for (let i = 0; i < 30; i++) {
    crowd.push(await member());
    await mk(crowd[i], [['apns', tzAt(T2, 18), 'en']]);
  }
  f.clear();
  await tick(T2);
  const served = crowd.filter(c => mine(c) === T2).length;
  assert(served > 5 && served < 30, 'the budget served ' + served + ' of 30');
  assert.strictEqual(f.apns.length, served, 'a player is marked only when pushed');
  await tick(T2 + 3 * 60000);
  assert.strictEqual(f.apns.length, served + crowd.filter(c => mine(c) === T2 + 3 * 60000).length, 'a run minutes later pushes new players only');
  for (let i = 2; i <= 5; i++) await tick(T2 + i * 600000);
  assert.strictEqual(crowd.filter(c => mine(c) >= T2).length, 30, 'the ticks inside the window take the rest');
  assert.strictEqual(f.apns.length, 30, 'nobody twice');
  sql("DELETE FROM settings WHERE key = 'pushbudget'");
  // a player with ten devices costs up to 31, so the second one does not fit and is handed back
  sql('DELETE FROM devices');
  sql("INSERT OR REPLACE INTO settings (key, value) VALUES ('pushbudget', '40')");
  const T3 = Date.UTC(2031, 5, 11, 12, 0);
  const [big1, big2] = [await member(), await member()];
  for (const b of [big1, big2]) await mk(b, Array.from({ length: 10 }, () => ['apns', tzAt(T3, 18), 'en']));
  f.clear();
  await tick(T3);
  assert.deepStrictEqual([big1, big2].map(b => mine(b) === T3).sort(), [false, true], 'one of two big players fits');
  assert.strictEqual(f.apns.length, 10);
  await tick(T3 + 600000);
  assert.strictEqual(f.apns.length, 20, 'the one left over is pushed on the next tick');
  sql("DELETE FROM settings WHERE key = 'pushbudget'");
  // the full budget serves a crowd in one run
  sql('DELETE FROM devices');
  const T5 = Date.UTC(2031, 5, 13, 12, 0);
  const wide = [];
  for (let i = 0; i < 30; i++) {
    wide.push(await member());
    await mk(wide[i], [['apns', tzAt(T5, 18), 'en']]);
  }
  f.clear();
  await tick(T5);
  assert.strictEqual(wide.filter(c => mine(c) === T5).length, 30, 'with 900 subrequests nobody waits');
  console.log('push: a run stays inside its subrequest budget, the next ticks of the window take the rest');

  // invites and messages are held back at night on the device's own clock; the lists in the app still have them
  const [qa, qb, qc, qd] = [await member(), await member(), await member(), await member()];
  await befriend(qa, qb);
  await befriend(qa, qc);
  await befriend(qa, qd);
  const kq = { b: hexTok(), c: hexTok(), d: hexTok() };
  const clock = h => tzAt(Date.now(), h);
  await reg(qb, 'apns', kq.b, 'en', clock(23));
  await reg(qc, 'apns', kq.c, 'en', clock(3));
  await reg(qd, 'apns', kq.d, 'en', clock(7));
  f.clear();
  for (const x of [qb, qc, qd]) assert.strictEqual((await call('POST', '/api/dm', qa, { to: x.id, text: 'hej' })).status, 200);
  await sleep(600);
  assert.deepStrictEqual([kq.b, kq.c, kq.d].map(k => to(f.apns, k).length), [0, 0, 0], 'a message at 23:30, 03:30 or 07:30 on the device does not push');
  assert.strictEqual(sql('SELECT count(*) AS n FROM messages WHERE sender = ' + who(qa))[0].n, 3, 'it is still in the list');
  await reg(qb, 'apns', kq.b, 'en', clock(8));
  await reg(qc, 'apns', kq.c, 'en', clock(21));
  await call('POST', '/api/dm', qa, { to: qb.id, text: 'morning' });
  await call('POST', '/api/dm', qa, { to: qc.id, text: 'evening' });
  await settle(() => to(f.apns, kq.b).length && to(f.apns, kq.c).length);
  assert.deepStrictEqual([kq.b, kq.c].map(k => to(f.apns, k).length), [1, 1], 'at 08:30 and 21:30 it does, and the held message left no gap behind');
  const gq = await pair(3, 3, [qa, qd]);
  await reg(qd, 'apns', kq.d, 'en', clock(2));
  f.clear();
  gq.a.send({ t: 'invite', to: qd.id });
  await gq.a.next(m => m.t === 'sent');
  await sleep(400);
  assert.strictEqual(to(f.apns, kq.d).length, 0, 'an invite at 02:30 on the device does not push');
  gq.a.ws.close();
  gq.b.ws.close();
  console.log('push: invites and messages keep quiet from 22:00 to 08:00 on the device clock');

  // a token that signs in as a second account is the second account's alone
  const [ta, tb, tc] = [await member(), await member(), await member()];
  const tk = hexTok();
  await reg(ta, 'apns', tk, 'en', noonTz());
  await reg(tb, 'apns', tk, 'en', noonTz());
  f.clear();
  await call('POST', '/api/friend', tc, { id: ta.id });
  await sleep(500);
  assert.strictEqual(to(f.apns, tk).length, 0, 'the first account no longer pushes to the token');
  await call('POST', '/api/friend', tc, { id: tb.id });
  await settle(() => to(f.apns, tk).length);
  assert.strictEqual(to(f.apns, tk).length, 1, 'the second does');
  console.log('push: a token taken by a second account stops pushing to the first');

  // one job failing does not stop the next
  const T4 = Date.UTC(2031, 5, 12, 3, 5);
  const late = await member();
  await mk(late, [['apns', tzAt(T4, 18), 'en']]);
  sql('DROP TABLE push_log');
  f.clear();
  await tick(T4);
  assert.strictEqual(to(f.apns, late.tokens[0]).length, 1, 'the daily goes out although the cleanup before it failed');
  sql('CREATE TABLE push_log (kind TEXT NOT NULL, sender TEXT NOT NULL, target TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (kind, sender, target))');
  console.log('push: the run survives a failing job');

  // no key, no request, no error
  const mod = await import('../src/push.js');
  const dv = [{ token: hexTok(), kind: 'apns', lang: 'en', sandbox: 0 }, { token: fcmTok(), kind: 'fcm', lang: 'tr', sandbox: 0 }];
  f.clear();
  const at = { PACE: '1', APNS_BASE: 'http://localhost:' + port('APNS', 8792), FCM_BASE: 'http://localhost:' + port('FCM', 8794), FCM_TOKEN_URL: 'http://localhost:' + port('FCM', 8794) + '/token' };
  for (const env of [{}, { APNS_KEY: vars.APNS_KEY, FCM_KEY: vars.FCM_KEY }, Object.assign({ APNS_KEY_ID: 'testkid', FCM_PROJECT: 'x' }, at)]) {
    assert.strictEqual(await mod.send(env, dv, 'invite', { seed: 1, code: 'ABCD' }), 0);
    await mod.cron(Object.assign({ DB: null }, env), Date.UTC(2031, 0, 6, 10, 30));
  }
  assert.strictEqual(f.apns.length + f.fcm.length, 0);
  console.log('push: a sender without its key is skipped quietly');

  // what went out says nothing about bots
  assert(seen.length > 6);
  assert(!seen.some(m => /bot|fake|persona/i.test(JSON.stringify(m.body || m.message))), 'no push mentions bots');
  assert.strictEqual(jwts(seen.slice(after)), 1, 'the new APNs JWT serves every push after it');
  f.close();
  console.log('push: nothing for personas, no hint of them in any text');
}
// plays the Realtime SFU on port 8796; REALTIME_APP_ID=testapp, REALTIME_APP_TOKEN=testtoken and RTC_BASE=http://localhost:8796 go in dev.vars
function fakeSfu() {
  const f = { log: [], sessions: {} };
  let n = 0;
  f.server = fake('sfu', port('SFU', 8796), (req, res) => new Promise((ok, no) => {
    res.on('close', ok);
    let raw = '';
    req.on('data', d => { raw += d; });
    req.on('end', () => {
      try {
      const b = raw ? JSON.parse(raw) : {};
      f.log.push({ method: req.method, path: req.url, body: b, auth: req.headers.authorization });
      const send = (o, status) => {
        res.writeHead(status || 200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(o));
      };
      const m = req.url.match(/^\/apps\/testapp\/sessions\/(new|(\w+)\/(tracks\/new|renegotiate|tracks\/close))$/);
      if (!m) return send({ errorCode: 'not_found' }, 404);
      if (m[1] === 'new') {
        const id = 's' + ++n;
        f.sessions[id] = {};
        return send({ sessionId: id });
      }
      const s = f.sessions[m[2]];
      if (!s) return send({ errorCode: 'session_error' }, 404);
      if (m[3] === 'renegotiate') return send({});
      if (m[3] === 'tracks/close') {
        for (const t of b.tracks) for (const k of Object.keys(s)) if (s[k] === t.mid) delete s[k];
        return send({ tracks: b.tracks });
      }
      const t = b.tracks[0];
      if (t.location === 'local') {
        s[t.trackName] = t.mid;
        return send({ sessionDescription: { type: 'answer', sdp: 'answer' }, tracks: [{ mid: t.mid, trackName: t.trackName }] });
      }
      const from = f.sessions[t.sessionId];
      if (!from || !(t.trackName in from)) return send({ tracks: [{ errorCode: 'not_found' }] });
      send({ requiresImmediateRenegotiation: true, sessionDescription: { type: 'offer', sdp: 'offer' }, tracks: [{ mid: String(10 + n++), trackName: t.trackName, sessionId: t.sessionId }] });
      ok();
      } catch (e) { no(e); }
    });
  }));
  f.pushed = () => f.log.filter(r => r.method === 'POST' && /tracks\/new$/.test(r.path) && r.body.tracks[0].location === 'local');
  f.pulled = () => f.log.filter(r => r.method === 'POST' && /tracks\/new$/.test(r.path) && r.body.tracks[0].location === 'remote');
  return f;
}

const SDP = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\n';

async function voice(f) {
  const vx = (acc, g, op, body) => call('POST', '/api/voice/' + op, acc, Object.assign({ scope: 'table', code: g.code }, body));
  const g = await pair(3, 3);
  const [sa] = await begin(g);
  const h = await pair(3, 3);
  await begin(h);
  const o = await member();
  const heard = { a: [], b: [] };
  g.a.handlers.push(m => { if (m.t === 'voice') heard.a.push(m); });
  g.b.handlers.push(m => { if (m.t === 'voice') heard.b.push(m); });
  const A = g.accA.id;
  const B = g.accB.id;
  const bots = sa.players.filter(p => p.pid && p.pid !== A && p.pid !== B).map(p => p.pid);
  assert.strictEqual(bots.length, 1);

  assert.strictEqual((await call('POST', '/api/voice/who', null, { scope: 'table', code: g.code })).status, 401);
  assert.strictEqual((await call('GET', '/api/voice/who', g.accA)).status, 404);
  assert.strictEqual((await call('POST', '/api/voice/who', g.accA, { scope: 'nowhere' })).status, 400);
  assert.strictEqual((await call('POST', '/api/voice/nope', g.accA, { scope: 'table', code: g.code })).status, 404);
  assert.strictEqual((await vx(o, g, 'who')).status, 403, 'someone not seated here has no voice here');
  assert.strictEqual((await vx(o, g, 'mic', { sdp: SDP, mid: '0' })).status, 403);

  assert.strictEqual((await vx(g.accA, g, 'mic', { sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n', mid: '0' })).status, 400, 'only audio');
  assert.strictEqual((await vx(g.accA, g, 'mic', { sdp: SDP + 'm=audio 9 RTP/AVP 0\r\n', mid: '0' })).status, 400, 'one track');
  assert.strictEqual((await vx(g.accA, g, 'mic', { sdp: SDP, mid: 'x' })).status, 400);
  assert.strictEqual(f.pushed().length, 0);
  const on = await vx(g.accA, g, 'mic', { sdp: SDP, mid: '0' });
  assert.deepStrictEqual([on.status, on.body], [200, { sdp: 'answer' }]);
  await sleep(200);
  assert.deepStrictEqual(heard.b, [{ t: 'voice', pid: A, on: true }], 'the table is told, the speaker is not');
  assert.deepStrictEqual(heard.a, []);
  const pub = f.pushed()[0];
  const name = pub.body.tracks[0].trackName;
  assert.strictEqual(pub.auth, 'Bearer testtoken');
  assert(/^[0-9a-f]{32}$/.test(name), 'the track name is made by the server');
  assert(!JSON.stringify(on.body).includes(name), 'and never sent to the client');

  assert.deepStrictEqual((await vx(g.accB, g, 'who')).body, { pids: [A] });
  assert.deepStrictEqual((await vx(g.accA, g, 'who')).body, { pids: [] });
  assert.strictEqual((await vx(o, g, 'pull', { pid: A })).status, 403, 'an outsider cannot pull a table track');
  assert.strictEqual((await vx(g.accA, g, 'pull', { pid: A })).status, 404, 'nor can anyone pull their own');
  assert.strictEqual((await vx(g.accB, g, 'pull', { pid: bots[0], fresh: true })).status, 404, 'a bot has no track');
  assert.strictEqual((await vx(g.accB, g, 'pull', { pid: 'zz' })).status, 404);
  assert.strictEqual(f.pulled().length, 0);
  const pull = await vx(g.accB, g, 'pull', { pid: A, fresh: true });
  assert.deepStrictEqual([pull.status, pull.body.sdp, pull.body.pid], [200, 'offer', A]);
  const got = f.pulled()[0];
  assert.deepStrictEqual([got.body.tracks[0].sessionId, got.body.tracks[0].trackName], [pub.path.split('/')[4], name], 'the pull names what was published');
  assert.notStrictEqual(got.path.split('/')[4], pub.path.split('/')[4], 'through a session of its own');
  assert.strictEqual((await vx(g.accB, g, 'answer', { sdp: 'x' })).status, 200);
  assert(f.log.some(r => r.method === 'PUT' && /renegotiate$/.test(r.path) && r.body.sessionDescription.type === 'answer'));
  assert.strictEqual((await vx(g.accA, g, 'answer', { sdp: 'x' })).status, 400, 'no listening session to answer for');

  // another table has its own tracks
  const A2 = h.accA.id;
  assert.strictEqual((await vx(h.accA, h, 'mic', { sdp: SDP, mid: '0' })).status, 200);
  assert.strictEqual(new Set(f.pushed().map(r => r.body.tracks[0].trackName)).size, 2, 'every track has its own name');
  assert.strictEqual((await vx(g.accB, h, 'pull', { pid: A2 })).status, 403, 'a player of one table cannot pull at another');
  assert.strictEqual((await vx(g.accB, g, 'pull', { pid: A2 })).status, 404, 'nor reach it by asking for the player here');
  assert.strictEqual((await vx(h.accB, h, 'pull', { pid: A })).status, 404);
  assert.deepStrictEqual((await vx(h.accB, h, 'who')).body, { pids: [A2] });

  // voice off, both ways
  assert.strictEqual((await call('POST', '/api/voice', g.accB, { voice: 'no' })).status, 400);
  assert.strictEqual((await call('POST', '/api/voice', g.accB, { voice: false })).body.voice, false);
  assert.strictEqual((await call('GET', '/api/me', g.accA)).body.voice, true, 'on by default');
  assert.strictEqual((await vx(g.accB, g, 'who')).status, 403, 'a player with voice off cannot listen');
  assert.strictEqual((await vx(g.accB, g, 'pull', { pid: A })).status, 403);
  assert.strictEqual((await vx(g.accB, g, 'mic', { sdp: SDP, mid: '0' })).status, 403, 'or talk');
  await call('POST', '/api/voice', g.accA, { voice: false });
  await call('POST', '/api/voice', g.accB, { voice: true });
  assert.strictEqual((await vx(g.accB, g, 'pull', { pid: A })).status, 404, 'and nobody hears them');
  assert.deepStrictEqual((await vx(g.accB, g, 'who')).body, { pids: [] });
  await call('POST', '/api/voice', g.accA, { voice: true });
  assert.strictEqual((await vx(g.accB, g, 'pull', { pid: A })).status, 200);

  // blocked, either way round
  assert.strictEqual((await vx(g.accB, g, 'mic', { sdp: SDP, mid: '0' })).status, 200);
  await sleep(200);
  assert.deepStrictEqual(heard.a.pop(), { t: 'voice', pid: B, on: true });
  await call('POST', '/api/block/' + B, g.accA);
  assert.strictEqual((await vx(g.accA, g, 'pull', { pid: B })).status, 404, 'a player does not hear one they blocked');
  assert.strictEqual((await vx(g.accB, g, 'pull', { pid: A })).status, 404, 'nor one who blocked them');
  assert.deepStrictEqual([(await vx(g.accA, g, 'who')).body, (await vx(g.accB, g, 'who')).body], [{ pids: [] }, { pids: [] }]);
  await vx(g.accB, g, 'stop');
  await vx(g.accB, g, 'mic', { sdp: SDP, mid: '0' });
  await sleep(200);
  assert.deepStrictEqual(heard.a, [], 'and is not told when they talk');
  await call('DELETE', '/api/block/' + B, g.accA);
  assert.strictEqual((await vx(g.accA, g, 'pull', { pid: B })).status, 200);

  // the proxy is rate limited per player
  const codes = [];
  for (let i = 0; i < 40; i++) codes.push((await vx(h.accA, h, 'who')).status);
  assert(codes.includes(429), 'a flood of requests is refused');
  assert.strictEqual(codes[0], 200);
  assert.deepStrictEqual((await vx(h.accB, h, 'who')).body, { pids: [A2] }, 'one player flooding does not touch another');

  // leaving the table ends the voice
  const before = f.log.length;
  g.a.ws.close();
  await sleep(300);
  assert.deepStrictEqual(heard.b.pop(), { t: 'voice', pid: A, on: false });
  assert(f.log.slice(before).some(r => /tracks\/close$/.test(r.path) && r.body.force === true), 'the track is closed at the SFU');
  assert.deepStrictEqual((await vx(g.accB, g, 'who')).body, { pids: [] });
  console.log('voice: tablemates only, names made by the server, blocked and voice-off kept apart, rate limited');

  // the hub says voice is available; without an app id it is off and silent
  const [hi, hm] = await hello({ auth: o.auth }, m => m.t === 'hub');
  assert.strictEqual(hm.voice, true);
  hi.ws.close();
  const { on: live, voice: api } = await import('../src/voice.js');
  assert.strictEqual(live({ REALTIME_APP_ID: '' }), false);
  assert.strictEqual(live({}), false);
  const off = await api(new Request('http://x/api/voice/who', { method: 'POST', body: '{}' }), { REALTIME_APP_ID: '' });
  assert.strictEqual(off.status, 404);
  console.log('voice: off without an app id');
  g.b.ws.close();
  h.a.ws.close();
  h.b.ws.close();
}

async function calls(f) {
  const [a, b, c, e, d] = [await member(), await member(), await member(), await member(), await member()];
  await befriend(a, b);
  await befriend(a, e);
  await befriend(b, e);
  await befriend(a, d);
  const [ha, hb, hc, he] = [await hub(a), await hub(b), await hub(c), await hub(e)];
  const ring = (x, from) => x.next(m => m.t === 'ring' && m.from.pid === from.id);
  const dial = (x, to) => x.send({ t: 'call', to: to.id });
  const ended = (x, why) => x.next(m => m.t === 'call' && m.st === 'end' && m.why === why);
  const line = (me, other) => call('GET', '/api/dm/' + other.id, me).then(r => r.body.messages.filter(m => m.k).map(m => [m.k, m.mine]));
  const gap = () => sleep(150);
  const vc = (acc, id, op, body) => call('POST', '/api/voice/' + op, acc, Object.assign({ scope: 'call', id: id }, body));
  const refuse = async (x, to, why) => {
    const n = ended(x, why);
    dial(x, to);
    await n;
    await gap();
  };

  // only a friend who is online, with voice on on both sides, can be rung
  await refuse(ha, c, 'no');
  await refuse(ha, d, 'away');
  await call('POST', '/api/voice', b, { voice: false });
  await refuse(ha, b, 'no');
  await call('POST', '/api/voice', b, { voice: true });
  await call('POST', '/api/voice', a, { voice: false });
  await refuse(ha, b, 'no');
  await call('POST', '/api/voice', a, { voice: true });

  // ringing, busy, decline
  let r = ring(hb, a);
  const mine = ha.next(m => m.t === 'call' && m.st === 'ring');
  dial(ha, b);
  const rb = await r;
  assert.strictEqual(rb.id, (await mine).id);
  assert.deepStrictEqual(Object.keys(rb.from).sort(), ['av', 'level', 'pid', 'seed', 'vip', 'wear']);
  await refuse(he, b, 'busy');
  await refuse(ha, e, 'busy');
  const dd = Promise.all([ended(ha, 'declined'), ended(hb, 'declined')]);
  hb.send({ t: 'hang', id: rb.id });
  await dd;
  assert.deepStrictEqual(await line(a, b), [['declined', true]], 'a declined call leaves a line');

  // accepted, then talk through the SFU
  await gap();
  r = ring(hb, a);
  dial(ha, b);
  const id = (await r).id;
  const on = Promise.all([ha.next(m => m.t === 'call' && m.st === 'on'), hb.next(m => m.t === 'call' && m.st === 'on')]);
  hc.send({ t: 'accept', id: id });
  he.send({ t: 'accept', id: id });
  ha.send({ t: 'accept', id: id });
  await sleep(100);
  hb.send({ t: 'accept', id: id });
  const [oa, ob] = await on;
  assert.deepStrictEqual([oa.with, ob.with, oa.id], [b.id, a.id, id], 'only the one rung can answer');
  const hear = hb.next(m => m.t === 'voice');
  assert.strictEqual((await vc(a, id, 'mic', { sdp: SDP, mid: '0' })).status, 200);
  assert.deepStrictEqual(await hear, { t: 'voice', id: id, pid: a.id, on: true });
  assert.strictEqual((await vc(c, id, 'who')).status, 403, 'a stranger cannot reach the call');
  assert.strictEqual((await vc(e, id, 'pull', { pid: a.id })).status, 403, 'nor a friend of both');
  assert.deepStrictEqual((await vc(b, id, 'who')).body, { pids: [a.id] });
  assert.strictEqual((await vc(b, id, 'pull', { pid: a.id, fresh: true })).status, 200);
  assert.strictEqual((await vc(b, id, 'answer', { sdp: 'x' })).status, 200);
  assert.strictEqual((await vc(b, id, 'pull', { pid: c.id })).status, 404);
  assert.strictEqual((await call('POST', '/api/voice/who', a, { scope: 'call', id: 'nope' })).status, 403);
  assert.strictEqual((await vc(b, id, 'mic', { sdp: SDP, mid: '0' })).status, 200);
  await call('POST', '/api/voice', b, { voice: false });
  assert.strictEqual((await vc(a, id, 'pull', { pid: b.id })).status, 404, 'a friend with voice off is not heard in a call either');
  await call('POST', '/api/voice', b, { voice: true });
  const codes = [];
  for (let i = 0; i < 40; i++) codes.push((await vc(a, id, 'who')).status);
  assert(codes.includes(429), 'the proxy is rate limited in a call too');
  const bye = Promise.all([ended(ha, 'ended'), ended(hb, 'ended')]);
  const closes = f.log.length;
  ha.send({ t: 'hang', id: id });
  await bye;
  await sleep(100);
  assert(f.log.slice(closes).some(x => /tracks\/close$/.test(x.path)), 'the tracks are closed at the SFU');
  assert.strictEqual((await vc(b, id, 'who')).status, 403, 'nothing after hanging up');
  assert.deepStrictEqual(await line(a, b), [['declined', true]], 'a call that happened leaves no line');

  // nobody answers
  await gap();
  const miss = Promise.all([ended(ha, 'missed'), ended(hb, 'missed')]);
  dial(ha, b);
  await miss;
  assert.strictEqual((await call('GET', '/api/friends', b)).body.friends.find(x => x.id === a.id).unread, 1, 'a missed call counts as unread');
  assert.deepStrictEqual(await line(b, a), [['missed', false], ['declined', false]]);

  // the caller gives up while it rings, and cannot ring again at once
  await gap();
  r = ring(hb, a);
  dial(ha, b);
  const quick = ended(ha, 'slow');
  dial(ha, b);
  const rid = (await r).id;
  await quick;
  const gave = Promise.all([ended(ha, 'missed'), ended(hb, 'missed')]);
  ha.send({ t: 'hang', id: rid });
  await gave;

  // a dropped connection ends it after a short grace
  await gap();
  r = ring(hb, a);
  dial(ha, b);
  const did = (await r).id;
  const up = hb.next(m => m.t === 'call' && m.st === 'on');
  hb.send({ t: 'accept', id: did });
  await up;
  const lost = ended(ha, 'dropped');
  hb.ws.close();
  await lost;
  console.log('calls: friends only, busy, decline, missed, accept, SFU proxy, hang up, dropped');
  for (const x of [ha, hc, he]) x.ws.close();
}
const seatsOf = code => sql("SELECT * FROM match_seat WHERE code = '" + code + "' ORDER BY seat");
const moved = (acc, match) => sql("SELECT coalesce(sum(delta), 0) AS n FROM chip_log WHERE player = " + who(acc) + " AND ref LIKE '" + match + ":%'")[0].n;

// every seat of every match is written down, computer players too, with the result and who left
async function matchlog() {
  const [accA, accB, accE] = [await guest(), await guest(), await guest()];
  link(accA, accB, accE);
  const a = client('/ws/new');
  await a.ready;
  a.send({ t: 'create', auth: accA.auth, players: 3, games: 3, stake: 100 });
  const ja = await a.next(m => m.t === 'joined');
  const b = client('/ws/' + ja.code);
  await b.ready;
  b.send({ t: 'join', auth: accB.auth });
  await b.next(m => m.t === 'joined');
  const e = client('/ws/' + ja.code);
  await e.ready;
  e.send({ t: 'join', auth: accE.auth });
  await e.next(m => m.t === 'joined');
  const fin = [a, b, e].map(c => played(c));
  a.send({ t: 'start' });
  await within(Promise.all(fin), 120000, 'match end');
  await sleep(800);
  let rows = seatsOf(ja.code);
  assert.deepStrictEqual(rows.map(x => [x.player, x.kind, x.stake, x.fake, x.seat, x.gone]), [[accA.id, 'friend', 100, 0, 0, 0], [accB.id, 'friend', 100, 0, 1, 0], [accE.id, 'friend', 100, 0, 2, 0]]);
  assert.strictEqual(rows[0].match, rows[1].match);
  for (const [i, acc] of [accA, accB, accE].entries()) {
    assert(rows[i].net !== null && rows[i].at > 0);
    assert.strictEqual(rows[i].net, moved(acc, rows[0].match), 'net is what the chip log moved');
  }
  console.log('matchlog: a friend table writes one row per seat, net equals the chip log');
  a.ws.close();
  b.ws.close();
  e.ws.close();

  // a leave in a started match sets gone; the other seat does not
  const [accC, accD] = [await guest(), await guest()];
  link(accC, accD);
  const c = client('/ws/new');
  await c.ready;
  c.send({ t: 'create', auth: accC.auth, players: 3, games: 3, stake: 100 });
  const jc = await c.next(m => m.t === 'joined');
  const d = client('/ws/' + jc.code);
  await d.ready;
  d.send({ t: 'join', auth: accD.auth });
  await d.next(m => m.t === 'joined');
  const end = played(Object.assign(c, { seat: jc.seat }));
  c.send({ t: 'start' });
  await d.next(m => m.t === 'state');
  d.send({ t: 'leave' });
  await within(end, 120000, 'match end');
  await sleep(800);
  rows = seatsOf(jc.code).filter(x => !x.fake);
  assert.deepStrictEqual(rows.map(x => [x.player, x.gone, x.gone_at > 0]), [[accC.id, 0, false], [accD.id, 1, true]]);
  assert.strictEqual(rows[1].net, moved(accD, rows[0].match), 'a leaver net is what the chip log moved, the real result');
  console.log('matchlog: a leave sets gone and the net is settled with the match');
  c.ws.close();

  // a public table: the three computer players are rows too, flagged
  const h = await hub(accA);
  const s = h.next(m => m.t === 'seated');
  h.send({ t: 'quick', stake: 100 });
  const sat = await s;
  const r = seated(sat);
  await within(played(r), 120000, 'match end');
  await sleep(800);
  rows = seatsOf(sat.code);
  assert.deepStrictEqual(rows.map(x => [x.kind, x.fake]), [['pub', 0], ['pub', 1], ['pub', 1], ['pub', 1]]);
  assert.strictEqual(rows[0].player, accA.id);
  assert(rows.every(x => x.net !== null), 'computer players settle too');
  assert.strictEqual(rows[0].net, moved(accA, rows[0].match));
  assert.strictEqual(sql('SELECT count(*) AS n FROM chip_log WHERE player IN (' + rows.slice(1).map(x => "'" + x.player + "'").join(',') + ')')[0].n, 0);
  r.ws.close();
  h.ws.close();
  console.log('matchlog: a public table writes the computer players too');

  // the nightly cleanup keeps 35 days
  const T = Date.UTC(2031, 5, 20, 3, 5);
  const old = (m, at) => sql("INSERT INTO match_seat (match, code, kind, stake, player, fake, seat, at) VALUES ('" + m + "', 'ZZZZ', 'pub', 100, " + who(accB) + ", 0, 0, " + at + ")");
  old('old', T - 36 * DAY);
  old('new', T - 34 * DAY);
  await tick(T);
  assert.deepStrictEqual(sql("SELECT match FROM match_seat WHERE code = 'ZZZZ'").map(x => x.match), ['new']);
  console.log('matchlog: rows older than 35 days are purged');

  assert.strictEqual((await call('DELETE', '/api/me', accA)).status, 200);
  assert.strictEqual(sql('SELECT count(*) AS n FROM match_seat WHERE player = ' + who(accA))[0].n, 0, 'deleting the account deletes its rows');
  console.log('matchlog: account deletion removes the rows');
}

const ADMIN = process.env.ADMIN_KEY;
const adm = (method, path, key, body, ip) => call(method, '/admin/api/' + path, null, body, null, Object.assign({ 'CF-Connecting-IP': ip || '10.9.0.1' }, key ? { Authorization: 'Bearer ' + key } : {}));

async function admin() {
  const { admin: handler } = await import('../src/admin.js');
  for (const p of ['/admin', '/admin/api/log']) assert.strictEqual((await handler(new Request('http://x' + p), {})).status, 503, 'no ADMIN_KEY, no page');
  assert(ADMIN, 'the runner sets ADMIN_KEY');

  const page = await fetch(http + '/admin');
  assert.strictEqual(page.status, 200);
  assert(/text\/html/.test(page.headers.get('content-type')) && /<title>Admin<\/title>/.test(await page.text()));
  assert.strictEqual((await adm('GET', 'log')).status, 401);
  assert.strictEqual((await adm('GET', 'log', 'wrong')).status, 401);
  assert.strictEqual((await adm('GET', 'log', ADMIN)).status, 200);
  assert.strictEqual((await call('GET', '/admin/api/log', null, null, 'https://evil.example', { Authorization: 'Bearer ' + ADMIN })).status, 403, 'only its own origin');
  assert.strictEqual((await call('GET', '/admin/api/log', null, null, http, { Authorization: 'Bearer ' + ADMIN, 'CF-Connecting-IP': '10.9.0.1' })).status, 200);
  console.log('admin: 503 without a key, 401 with a wrong one, its own origin only');

  const got = async () => (await adm('GET', 'settings', ADMIN)).body.settings;
  assert.deepStrictEqual(JSON.parse((await got()).strong), { 100: 0, 500: 1, 2500: 2, 10000: 9, 50000: 9, cup1000: 1, cup5000: 2, cup25000: 9 });
  assert.strictEqual((await got()).chipsoff, 'US-WA,US-KY', 'the two states are off from the start');
  assert.strictEqual((await got()).pass, '0');
  for (const [key, value] of [['chipsoff', 'tr'], ['chipsoff', 'TR,'], ['chipsoff', 'US-'], ['chipsoff', 'US-wa'], ['chipsoff', 'US-WASH'], ['pass', '2'], ['pass', ''], ['strong', '{}'], ['strong', 'x'], ['nope', 'TR'], ['chipsoff', 5]]) {
    assert.strictEqual((await adm('POST', 'settings', ADMIN, { key, value })).status, 400, key + ' ' + value);
  }
  assert.strictEqual((await adm('POST', 'settings', ADMIN, { key: 'chipsoff', value: 'TR,CA,US-WA' })).status, 200);
  assert.strictEqual((await got()).chipsoff, 'TR,CA,US-WA');
  assert.strictEqual(sql("SELECT value FROM settings WHERE key = 'chipsoff'")[0].value, 'TR,CA,US-WA', 'the next request reads what was saved');
  assert.strictEqual((await adm('POST', 'settings', ADMIN, { key: 'chipsoff', value: 'US-WA,US-KY' })).status, 200);
  assert.strictEqual((await adm('POST', 'settings', ADMIN, { key: 'pass', value: '1' })).status, 200);
  assert.strictEqual((await adm('POST', 'settings', ADMIN, { key: 'pass', value: '0' })).status, 200);
  const log = (await adm('GET', 'log', ADMIN)).body.log;
  assert.deepStrictEqual(log.slice(0, 4).map(x => [x.who, x.action, x.target, JSON.parse(x.detail).to]), [['admin', 'setting', 'pass', '0'], ['admin', 'setting', 'pass', '1'], ['admin', 'setting', 'chipsoff', 'US-WA,US-KY'], ['admin', 'setting', 'chipsoff', 'TR,CA,US-WA']]);
  console.log('admin: settings saved, read back and logged');

  const codes = await Promise.all(Array.from({ length: 45 }, () => adm('GET', 'log', 'guess', null, '10.9.0.2')));
  assert(codes.some(x => x.status === 429), 'tries are limited per address');
  assert.strictEqual((await adm('GET', 'log', ADMIN)).status, 200, 'another address is not affected');
  console.log('admin: repeated tries are refused');
  await adminActions();
}

// mute, ban, balance and the rest of what the admin page does to an account; each part has its own address, as the page's tries are limited
async function adminActions() {
  const act = (path, body, ip, key) => adm('POST', path, key === undefined ? ADMIN : key, body, ip);
  const rows = (action, target) => sql("SELECT who, detail FROM admin_log WHERE action = '" + action + "' AND target = '" + target + "' ORDER BY id");

  // mute and unmute
  const ip1 = '10.9.1.1';
  const a = await member();
  const b = await member();
  assert.strictEqual((await act('mute', { id: a.id }, ip1, 'wrong')).status, 401);
  assert.strictEqual((await act('mute', { id: 'x' }, ip1)).status, 404);
  assert.strictEqual((await act('mute', { id: '0'.repeat(32) }, ip1)).status, 404);
  assert.strictEqual((await act('mute', { id: a.id, hours: 0 }, ip1)).status, 400);
  assert.strictEqual((await act('mute', { id: a.id }, ip1)).status, 200);
  const left = sql('SELECT mute_until FROM players WHERE id = ' + who(a))[0].mute_until - Date.now();
  assert(left > 23 * 3600000 && left <= DAY, 'a day by default');
  const dm = await call('POST', '/api/dm', a, { to: b.id, text: 'hi' });
  assert.deepStrictEqual([dm.status, dm.body.error], [403, 'mute'], 'the muted player cannot type');
  assert.strictEqual((await act('unmute', { id: a.id }, ip1)).status, 200);
  assert.strictEqual(sql('SELECT mute_until FROM players WHERE id = ' + who(a))[0].mute_until, 0);
  assert.strictEqual((await call('POST', '/api/dm', a, { to: b.id, text: 'hi' })).body.error, 'nodm', 'the mute is over');
  assert.deepStrictEqual([rows('mute', a.id).length, rows('unmute', a.id).length, rows('mute', a.id)[0].who], [1, 1, 'admin']);
  console.log('admin: mute and unmute, logged');

  // a balance correction goes through the chip function
  const ip2 = '10.9.1.2';
  const chips = acc => sql('SELECT chips FROM players WHERE id = ' + who(acc))[0].chips;
  assert.strictEqual((await act('balance', { id: b.id, delta: 0, ref: 'r0' }, ip2)).status, 400);
  assert.strictEqual((await act('balance', { id: b.id, delta: 1.5, ref: 'r0' }, ip2)).status, 400);
  assert.strictEqual((await act('balance', { id: b.id, delta: 5, ref: 'no good' }, ip2)).status, 400, 'a reference is required');
  assert.strictEqual((await act('balance', { id: b.id, delta: 700, ref: 'r1' }, ip2)).status, 200);
  assert.strictEqual(chips(b), 5700);
  assert.deepStrictEqual(sql("SELECT delta, reason, ref FROM chip_log WHERE player = " + who(b) + " AND reason = 'admin'"), [{ delta: 700, reason: 'admin', ref: 'admin:r1' }]);
  assert.strictEqual((await act('balance', { id: b.id, delta: 700, ref: 'r1' }, ip2)).status, 200);
  assert.strictEqual(chips(b), 5700, 'the same reference changes nothing the second time');
  const below = await act('balance', { id: b.id, delta: -6000, ref: 'r2' }, ip2);
  assert.deepStrictEqual([below.status, below.body.error, chips(b)], [409, 'below', 5700], 'not below zero');
  assert.strictEqual((await act('balance', { id: b.id, delta: -700, ref: 'r3' }, ip2)).status, 200);
  assert.strictEqual(chips(b), 5000);
  assert.strictEqual(sql("SELECT count(*) AS n FROM chip_log WHERE player = " + who(b) + " AND reason = 'admin'")[0].n, 2, 'one chip_log row per correction');
  assert.deepStrictEqual(rows('balance', b.id).map(x => JSON.parse(x.detail).delta), [700, -700], 'logged once each');
  console.log('admin: balance corrections write one chip_log row each, a repeat is a no-op, below zero is refused');

  // a message can be deleted by its id
  const ip3 = '10.9.1.3';
  await befriend(a, b);
  const sent = await call('POST', '/api/dm', a, { to: b.id, text: 'nasty' });
  assert.strictEqual(sent.status, 200);
  assert.strictEqual((await call('GET', '/api/dm/' + a.id, b)).body.messages.length, 1);
  assert.strictEqual((await act('unsay', { id: 'x' }, ip3)).status, 400);
  assert.strictEqual((await act('unsay', { id: sent.body.message.id }, ip3)).status, 200);
  assert.strictEqual((await call('GET', '/api/dm/' + a.id, b)).body.messages.length, 0);
  assert.strictEqual((await act('unsay', { id: sent.body.message.id }, ip3)).status, 404);
  assert.strictEqual(rows('unsay', String(sent.body.message.id)).length, 1);
  console.log('admin: a message is deleted by its id');

  // the report list says whether each counted, what the reporter has played and which reported seat is a computer player
  const ip4 = '10.9.1.4';
  const reporter = await agedGuest(12);
  const bot = sql('SELECT id FROM personas LIMIT 1')[0];
  assert.strictEqual((await call('POST', '/api/report', reporter, { pid: b.id, ctx: 'profile', text: 'one' })).status, 200);
  if (bot) assert.strictEqual((await call('POST', '/api/report', reporter, { pid: bot.id, ctx: 'profile', text: 'two' })).status, 200);
  const list = (await adm('GET', 'reports', ADMIN, null, ip4)).body.reports;
  const mine = list.filter(x => x.reporter === reporter.id);
  assert.deepStrictEqual(mine.map(x => [x.text, x.games, x.counts, x.fake]), bot ? [['two', 12, 0, 1], ['one', 12, 0, 0]] : [['one', 12, 0, 0]], 'newest first');
  assert.strictEqual((await adm('GET', 'reports', null, null, ip4)).status, 401);
  console.log('admin: the report list');

  // a ban shuts the account out of everything, takes its seat at a public table without a leave and can be undone
  const ip5 = '10.9.1.5';
  const stamp = Date.now();
  sql('DELETE FROM personas WHERE created = 1');
  sql('UPDATE personas SET chips = 100, topup = ' + stamp + ', busy = NULL');
  sql('WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 29) INSERT INTO personas (id, name_seed, avatar, level, xp, games, wins, chips, topup, busy, busy_at, created) ' +
    "SELECT lower(hex(randomblob(16))), i, '1,1,1,0', 1, 0, 0, 0, 10000000, " + stamp + ', NULL, 0, 1 FROM n');
  const c = await member();
  const h = await hub(c);
  const sat = h.next(m => m.t === 'seated' || m.t === 'error');
  h.send({ t: 'quick', stake: 100 });
  const s = await sat;
  assert.strictEqual(s.t, 'seated', 'quick: ' + s.k);
  const r = seated(s);
  await r.next(m => m.t === 'state');
  const before = chips(c);
  assert.strictEqual((await act('ban', { id: c.id, why: 'test ban' }, ip5)).status, 200);
  await gone(h, 5000);
  await gone(r, 5000);
  const row = sql('SELECT banned, banned_why, banned_at FROM players WHERE id = ' + who(c))[0];
  assert.deepStrictEqual([row.banned, row.banned_why, row.banned_at > Date.now() - 60000], [1, 'test ban', true]);
  assert.strictEqual(sql('SELECT count(*) AS n FROM sessions WHERE player = ' + who(c))[0].n, 1, 'the session stays, so an unban restores the key');
  for (const [method, path] of [['GET', '/api/me'], ['POST', '/api/daily'], ['GET', '/api/friends'], ['GET', '/api/shop'], ['POST', '/api/report']]) assert.strictEqual((await call(method, path, c, method === 'POST' ? {} : undefined)).status, 403, path);
  const [h2, e] = await hello({ auth: c.auth }, m => m.t === 'error');
  assert.strictEqual(e.k, 'banned', 'the hub refuses it, and the client keeps its key');
  h2.ws.close();
  const n = client('/ws/new');
  await n.ready;
  const refusal = n.next(m => m.t === 'error');
  n.send({ t: 'create', auth: c.auth, players: 3, games: 3 });
  assert.strictEqual((await refusal).k, 'banned', 'so does a room');
  n.ws.close();
  assert.strictEqual(sql('SELECT count(*) AS n FROM leaves WHERE player = ' + who(c))[0].n, 0, 'no leave penalty');
  assert.strictEqual(sql('SELECT gone FROM match_seat WHERE player = ' + who(c))[0].gone, 1, 'the seat is marked left');
  assert.strictEqual(sql("SELECT count(*) AS n FROM chip_log WHERE player = " + who(c) + " AND reason = 'leave'")[0].n, 0);
  assert(chips(c) <= before, 'nothing was paid back to the banned account early');
  assert.strictEqual(rows('ban', c.id).length, 1);
  assert.strictEqual((await act('ban', { id: c.id }, ip5)).status, 200, 'banning twice is fine');
  assert.strictEqual(rows('ban', c.id).length, 1);
  assert.strictEqual((await act('unban', { id: c.id }, ip5)).status, 200);
  assert.strictEqual(sql('SELECT banned FROM players WHERE id = ' + who(c))[0].banned, 0);
  assert.strictEqual((await call('GET', '/api/me', c)).status, 200, 'unbanned');
  assert.strictEqual(rows('unban', c.id).length, 1);
  console.log('admin: a ban closes every way in, frees the seat without a leave and can be undone');

  // a banned player can still delete the account, and is told it is banned rather than that the key is dead
  const gone1 = await member();
  assert.strictEqual((await act('ban', { id: gone1.id }, ip5)).status, 200);
  const refused = await call('GET', '/api/me', gone1);
  assert.deepStrictEqual([refused.status, refused.body.error], [403, 'banned']);
  assert.strictEqual((await call('DELETE', '/api/me', gone1)).status, 200, 'a banned account can be deleted');
  assert.strictEqual(sql('SELECT count(*) AS n FROM players WHERE id = ' + who(gone1))[0].n, 0);
  console.log('admin: a banned account can still be deleted');

  // a started match settles a banned player's seat by its real result, as for a leaver
  const ip6 = '10.9.1.6';
  const accA = level(4, link(await member()));
  const accB = level(4, link(await member()));
  const x = client('/ws/new');
  await x.ready;
  x.send({ t: 'create', auth: accA.auth, players: 3, games: 3, stake: 500 });
  const jx = await x.next(m => m.t === 'joined');
  const y = client('/ws/' + jx.code);
  await y.ready;
  y.send({ t: 'join', auth: accB.auth });
  await y.next(m => m.t === 'joined');
  const fin = played(Object.assign(x, { seat: jx.seat }));
  x.send({ t: 'start' });
  await y.next(m => m.t === 'state');
  const kept = sql('SELECT xp, tokens, games, wins, week_won FROM players WHERE id = ' + who(accB))[0];
  assert.strictEqual((await act('ban', { id: accB.id }, ip6)).status, 200);
  await gone(y, 5000);
  await within(fin, 120000, 'match end');
  await sleep(800);
  const seatB = x.st.players.find(p => p.pid === accB.id);
  const back = payout(500, 3, seatB.chips);
  assert.strictEqual(chips(accB), 5000 - 1100 - 25 + back, 'the banned seat gets its real payout');
  assert.deepStrictEqual(sql('SELECT xp, tokens, games, wins, week_won FROM players WHERE id = ' + who(accB))[0], kept, 'and no xp, tokens or wins');
  const seat = seatsOf(jx.code).find(z => z.player === accB.id);
  assert.deepStrictEqual([seat.gone, seat.net], [1, back - 1125]);
  assert.strictEqual(sql('SELECT count(*) AS n FROM leaves WHERE player = ' + who(accB))[0].n, 0);
  console.log('admin: a banned player in a running match is replaced and settled by the real result');
  x.ws.close();

  // a ban while the table waits for its start: the deal takes the seat out and charges nothing
  const accC = level(4, link(await member()));
  const accD = level(4, link(await member()));
  const p = client('/ws/new');
  await p.ready;
  p.send({ t: 'create', auth: accC.auth, players: 3, games: 3, stake: 500 });
  const jp = await p.next(m => m.t === 'joined');
  const q = client('/ws/' + jp.code);
  await q.ready;
  q.send({ t: 'join', auth: accD.auth });
  await q.next(m => m.t === 'joined');
  const bankD = chips(accD);
  assert.strictEqual((await act('ban', { id: accD.id }, ip6)).status, 200);
  assert.strictEqual(sql("SELECT count(*) AS n FROM match_seat WHERE code = '" + jp.code + "'")[0].n, 0, 'nothing is recorded before the deal');
  p.send({ t: 'start' });
  await gone(q, 5000);
  await p.next(m => m.t === 'state');
  assert.strictEqual(chips(accD), bankD, 'no stake was taken');
  assert.strictEqual(sql("SELECT count(*) AS n FROM match_seat WHERE code = '" + jp.code + "' AND player = " + who(accD))[0].n, 0, 'and it never counted as seated');
  p.ws.close();
  console.log('admin: a ban before the deal keeps the player out of the match and its stake');
}

// the source scan: nothing but the one function sets chips or tokens
function chipfn() {
  const dir = __dirname + '/../src/';
  const hits = [];
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.js')) continue;
    const text = fs.readFileSync(dir + f, 'utf8');
    for (const m of text.matchAll(/UPDATE\s+(\w+)\s+SET\s[^;`'"]*?\b(chips|tokens)\s*=|INSERT\s+(?:OR\s+\w+\s+)?INTO\s+(\w+)\s*\([^)]*\b(chips|tokens)\b/gi)) if ((m[1] || m[3]) === 'players') hits.push(f + ' ' + (m[2] || m[4]) + (m[1] ? '' : ' column'));
  }
  // the new account row is made with 0 chips and the start grant follows in the same batch; takeBack is the one other place, for refunds
  assert.deepStrictEqual(hits.sort(), ['account.js chips', 'account.js chips', 'account.js chips column', 'account.js tokens', 'account.js tokens']);
  const account = fs.readFileSync(dir + 'account.js', 'utf8');
  assert.strictEqual((account.match(/UPDATE players SET chips = chips - MIN\(chips/g) || []).length, 1, 'a refund is the only thing that takes below the balance, in takeBack');
  assert.strictEqual((account.match(/debt = debt \+/g) || []).length, 1, 'and the only thing that writes debt upward');
  assert(!/\b(chips|tokens)\s*=/.test(fs.readFileSync(dir + 'rewards.js', 'utf8')), 'the rewards code sets no balance');
  const persona = fs.readFileSync(dir + 'persona.js', 'utf8');
  assert(/outside the chip function/.test(persona), 'the computer players banks are marked as separate');
  console.log('chipfn: chips and tokens are set by account.js only, the computer players banks aside');
}

// each test picks its own address, so a minute's budget is never shared; only the dev server reads X-Addr
const addr = () => '10.' + Array.from(crypto.randomBytes(3)).join('.');
// the HTTP status a connection was refused with, or 0
const refused = async c => {
  try {
    await c.ready;
    return 0;
  } catch (e) {
    return +/http (\d+)/.exec(e.message)[1];
  }
};
const gone = async (c, ms) => {
  for (let t = 0; c.ws.readyState === 1; t += 100) {
    assert(t < ms, 'the socket is still open after ' + ms + ' ms');
    await sleep(100);
  }
};
const devvars = () => Object.fromEntries(fs.readFileSync(process.env.DEV_VARS || __dirname + '/dev.vars', 'utf8').split(/\r?\n/).filter(Boolean).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const unknownCode = () => 'Z' + Array.from({ length: 3 }, () => 'ABCDEFGHJKMNPQRSTUVWXYZ'[crypto.randomInt(23)]).join('');

async function limits() {
  const { net } = await import('../src/peer.js');
  assert.strictEqual(net('1.2.3.4'), '1.2.3.4');
  assert.strictEqual(net('2001:db8:1:2:aaaa::1'), net('2001:DB8:1:2:0:0:0:ffff'));
  assert.notStrictEqual(net('2001:db8:1:2::1'), net('2001:db8:1:3::1'));
  assert.strictEqual(net('::ffff:9.8.7.6'), '9.8.7.6');
  assert.strictEqual(net('::1'), '0:0:0:0');
  assert.strictEqual(net(''), '');

  // 20 sockets that say nothing per address, counted by the /64 for IPv6
  const hold = ip => ({ 'X-Addr': ip, 'X-Hello': '30000' });
  const held = [];
  const A = addr();
  for (let i = 0; i < 20; i++) {
    const c = client('/ws/hub', null, hold(A));
    await c.ready;
    held.push(c);
  }
  assert.strictEqual(await refused(client('/ws/hub', null, hold(A))), 429, 'the 21st silent socket from one address is refused');
  const other = client('/ws/hub', null, hold(addr()));
  await other.ready;
  held.push(other);
  for (const c of held) c.ws.close();
  const p = crypto.randomBytes(4).toString('hex');
  const six = n => hold('2001:db8:' + p.slice(0, 4) + ':' + p.slice(4) + ':' + n + '::1');
  const sixHeld = [];
  for (let i = 1; i <= 20; i++) {
    const c = client('/ws/hub', null, six(i));
    await c.ready;
    sixHeld.push(c);
  }
  assert.strictEqual(await refused(client('/ws/hub', null, six(99))), 429, 'addresses of one /64 count together');
  const next = client('/ws/hub', null, hold('2001:db8:' + p.slice(0, 4) + ':ffff::1'));
  await next.ready;
  sixHeld.push(next);
  for (const c of sixHeld) c.ws.close();
  console.log('limits: 20 silent sockets per address, an IPv6 /64 as one');

  // silent sockets are closed within a second at test pace
  const quiet = client('/ws/hub', null, { 'X-Addr': addr() });
  await quiet.ready;
  await gone(quiet, 1500);
  console.log('limits: a socket that never says hello is closed');

  // a hub full of silent sockets still lets a signed-in player in: the oldest silent one goes
  const cap = +devvars().HUB_SILENT;
  assert(cap > 1 && cap <= 200, 'the dev server lowers the cap on silent sockets (HUB_SILENT)');
  const silent = [];
  for (let i = 0; i < cap; i++) {
    const c = client('/ws/hub', null, hold(addr()));
    await c.ready;
    silent.push(c);
  }
  const acc = await guest();
  const [c, m] = await hello({ auth: acc.auth }, m => m.t === 'hub');
  assert.strictEqual(m.t, 'hub');
  await gone(silent[0], 3000);
  assert.strictEqual(silent[1].ws.readyState, 1, 'only the oldest was let go');
  for (const s of silent) s.ws.close();
  c.ws.close();
  console.log('limits: a hub full of silent sockets still takes a signed-in hello');

  // the whole hub at its cap: a signed-in hello still gets in, as the oldest silent socket goes
  await sleep(1500);
  const old = client('/ws/hub', null, hold(addr()));
  await old.ready;
  const young = client('/ws/hub', null, hold(addr()));
  await young.ready;
  const full = client('/ws/hub', null, Object.assign(hold(addr()), { 'X-Max': '1' }));
  await full.ready;
  await gone(old, 3000);
  assert.strictEqual(young.ws.readyState, 1, 'only the oldest silent socket was let go');
  for (const x of [young, full]) x.ws.close();
  console.log('limits: a hub at its cap lets the oldest silent socket go');

  // signed-in sockets per address: a sixth account from one address is turned away (HUB_KNOWN is 5 here)
  const K = addr();
  const known = [];
  for (let i = 0; i < +devvars().HUB_KNOWN; i++) {
    const a = await guest();
    const c = client('/ws/hub', null, { 'X-Addr': K });
    await c.ready;
    const w = c.next(m => m.t === 'hub');
    c.send({ t: 'hello', auth: a.auth });
    await w;
    known.push(c);
  }
  const extra = await guest();
  const over = client('/ws/hub', null, { 'X-Addr': K });
  await over.ready;
  const err = over.next(m => m.t === 'error');
  over.send({ t: 'hello', auth: extra.auth });
  assert.strictEqual((await err).k, 'slow', 'one address holds at most 5 signed-in accounts here');
  for (const c of known) c.ws.close();
  console.log('limits: signed-in sockets per address are capped');

  // at a table: a socket that never joins is closed, even where no table exists; a room takes 8 of them
  // an empty X-Hello leaves the room its own short window
  const lost = client('/ws/' + unknownCode(), null, { 'X-Addr': addr(), 'X-Hello': '' });
  await lost.ready;
  await gone(lost, 4000);
  const code = unknownCode();
  const strays = [];
  for (let i = 0; i < 8; i++) {
    const s = client('/ws/' + code, null, hold(addr()));
    await s.ready;
    strays.push(s);
  }
  assert.strictEqual(await refused(client('/ws/' + code, null, hold(addr()))), 503, 'the 9th unseated socket is refused');
  for (const s of strays) s.ws.close();
  await sleep(300);
  const again = client('/ws/' + code, null, { 'X-Addr': addr() });
  await again.ready;
  again.ws.close();
  console.log('limits: a Room closes sockets that never join and takes 8 of them');

  // three create or join tries, the fourth closes the socket
  const t = client('/ws/new', null, { 'X-Addr': addr() });
  await t.ready;
  for (let i = 0; i < 3; i++) {
    const e = t.next(m => m.t === 'error');
    t.send({ t: 'create', auth: acc.auth, players: 9, games: 9 });
    assert.strictEqual((await e).k, 'opts');
  }
  const end = new Promise(res => t.ws.on('close', (code, why) => res([code, String(why)])));
  t.send({ t: 'create', auth: acc.auth, players: 9, games: 9 });
  assert.deepStrictEqual(await within(end, 3000, 'the 4th try closes the socket'), [1008, 'tries']);
  console.log('limits: the 4th join or create try closes the socket');

  // the limiter counts in windows aligned to the clock minute, so the tries must not straddle a boundary
  while (Date.now() % 60000 > 30000) await sleep(500);
  // /ws/new is the dearest path: 10 a minute per address
  const N = addr();
  for (let i = 0; i < 10; i++) {
    const c2 = client('/ws/new', null, { 'X-Addr': N });
    await c2.ready;
    c2.ws.close();
  }
  assert.strictEqual(await refused(client('/ws/new', null, { 'X-Addr': N })), 429, 'the 11th /ws/new in a minute is refused');
  const fresh = client('/ws/new', null, { 'X-Addr': addr() });
  await fresh.ready;
  fresh.ws.close();
  // and every socket is held to 300 a minute, which many phones behind one carrier address can share
  const S = addr();
  for (let i = 0; i < 300; i++) {
    const c2 = client('/ws/hub', null, { 'X-Addr': S });
    await c2.ready;
    c2.ws.close();
  }
  assert.strictEqual(await refused(client('/ws/hub', null, { 'X-Addr': S })), 429, 'the 301st socket in a minute is refused');
  console.log('limits: 10 new tables and 300 sockets a minute per address');
}

// A code is no way in. A friend table opened to strangers is reached through quick play, at one of the public stakes.
async function nocode() {
  const letters = 'ABCDEFGHJKMNPQRSTUVWXYZ';
  const made = async (acc, n, stake, scale) => {
    const a = client('/ws/new');
    await a.ready;
    a.send({ t: 'create', auth: acc.auth, players: n, games: n, stake: stake, scale: scale });
    const j = await a.next(m => m.t === 'joined');
    return [a, j.code];
  };

  // an unknown, a full and a started table answer alike, and so does one that has room but did not invite you
  const [host, p1, p2, s1, s2, s3, s4] = [await member(), await member(), await member(), await member(), await member(), await member(), await member()];
  const [a, code] = await made(host, 3);
  assert.strictEqual((await tryJoin(code, s4))[0], 'nocode', 'a table with room that did not invite you');
  const cb = client('/ws/' + code);
  await cb.ready;
  cb.send({ t: 'join', auth: p1.auth });
  await cb.next(m => m.t === 'joined');
  const cb2 = client('/ws/' + code);
  await cb2.ready;
  cb2.send({ t: 'join', auth: p2.auth });
  await cb2.next(m => m.t === 'joined');
  assert.strictEqual((await tryJoin(code, s1))[0], 'nocode', 'a full table');
  const st = a.next(m => m.t === 'state');
  a.send({ t: 'start' });
  await st;
  assert.strictEqual((await tryJoin(code, s2))[0], 'nocode', 'a started table');
  assert.strictEqual((await tryJoin(unknownCode(), s3))[0], 'nocode', 'a code nobody made');
  a.ws.close();
  cb.ws.close();
  cb2.ws.close();
  console.log('nocode: unknown, full, started and uninvited tables answer alike');

  // no budget on guesses any more: the rate limit binding is gone and a long run of misses never shuts a good seat
  assert(!/PROBES/.test(fs.readFileSync(__dirname + '/../wrangler.toml', 'utf8')), 'the PROBES binding is gone');
  const flood = await member();
  for (let i = 0; i < 12; i++) assert.strictEqual((await tryJoin(unknownCode(), flood))[0], 'nocode');
  const [h2, c2] = await made(flood, 3);
  h2.ws.close();
  console.log('nocode: a long run of misses does not shut the account out of its own table');

  // a table opened to strangers is reached through quick play only, and only at a public stake
  const owner = level(10, link(await member()));
  const [o, ocode] = await made(owner, 3, 100, 200);
  const full = o.next(m => m.t === 'room' && m.finding > 0);
  o.send({ t: 'start' });
  await full;
  // the table tells the hub after it tells its players
  await sleep(300);
  const [stranger, publess, newbie] = [level(10, link(await member())), level(10, await member()), level(1, link(await member()))];
  assert.strictEqual((await tryJoin(ocode, stranger))[0], 'nocode', 'a code does not seat anyone at an opened table');
  assert.strictEqual(await sitBy(stranger, ocode), 'nocode', 'nor does sit');
  const hs = await hub(stranger);
  const sat = hs.next(m => m.t === 'seated');
  hs.send({ t: 'quick', stake: 100 });
  assert.strictEqual((await sat).code, ocode, 'quick play fills the opened table first');
  // the friend table's own rule still holds: ten public matches are needed
  const hp = await hub(publess);
  const sat2 = hp.next(m => m.t === 'seated');
  hp.send({ t: 'quick', stake: 100 });
  assert.notStrictEqual((await sat2).code, ocode, 'an account without 10 public matches is not placed at a friend table');
  const hn = await hub(newbie);
  const no = hn.next(m => m.t === 'error');
  hn.send({ t: 'quick', stake: 500 });
  assert.strictEqual((await no).k, 'level', 'the level gate of the stake holds');
  for (const c of [o, hs, hp, hn]) c.ws.close();

  // opening needs a public stake, picked by the host when it is not the table's own
  const owner2 = link(await member());
  const [o2, o2code] = await made(owner2, 3, 0, 200);
  const e1 = o2.next(m => m.t === 'error');
  o2.send({ t: 'start' });
  assert.strictEqual((await e1).k, 'openStake', 'a table without chips cannot be opened');
  const e2 = o2.next(m => m.t === 'error');
  o2.send({ t: 'start', stake: 3000 });
  assert.strictEqual((await e2).k, 'openStake', 'nor at a stake that is no public one');
  const e3 = o2.next(m => m.t === 'error');
  o2.send({ t: 'start', stake: 500 });
  assert.strictEqual((await e3).k, 'stakeSeat', 'a seated player below the level of that stake blocks it');
  level(4, owner2);
  const open = o2.next(m => m.t === 'room' && m.stake === 500);
  o2.send({ t: 'start', stake: 500 });
  await open;
  await sleep(300);
  const buyer = level(4, link(await member()));
  const hb = await hub(buyer);
  const sat3 = hb.next(m => m.t === 'seated');
  hb.send({ t: 'quick', stake: 500 });
  assert.strictEqual((await sat3).code, o2code, 'the table opened at 500 is a 500 table to quick play');
  hb.ws.close();
  o2.ws.close();
  console.log('nocode: an opened friend table is matched like a public one at a public stake, and no code seats anyone');

  // a table can only be made at a code /ws/new handed out
  const acc = await member();
  const fake = client('/ws/' + unknownCode());
  await fake.ready;
  const e = fake.next(m => m.t === 'error');
  fake.send({ t: 'create', auth: acc.auth, players: 3, games: 3 });
  assert.strictEqual((await e).k, 'nocode');
  const forged = client('/ws/' + unknownCode(), null, { 'X-Amk-New': '1' });
  await forged.ready;
  const e2b = forged.next(m => m.t === 'error');
  forged.send({ t: 'create', auth: acc.auth, players: 3, games: 3 });
  assert.strictEqual((await e2b).k, 'nocode', 'a client cannot claim to have been handed the code');
  console.log('nocode: create at a made-up code is refused');

  // codes keep their alphabet and length, which the host still gets
  const lead = new Set();
  for (let i = 0; i < 6; i++) {
    const [t, code2] = await made(await member(), 3);
    assert(/^[A-HJKMNP-Z]{4}$/.test(code2), code2);
    assert(code2.split('').every(x => letters.includes(x)));
    lead.add(code2[0]);
    t.ws.close();
  }
  assert(lead.size > 1, 'the codes are not all alike');
  console.log('nocode: the code alphabet and length are unchanged');
}

// a computer player is never below the level the table asks of a person
async function review() {
  const t0 = Date.now();
  const low = Array.from({ length: 30 }, (x, i) => ({ id: 'floor' + crypto.randomBytes(12).toString('hex'), seed: 200 + i }));
  sql('INSERT INTO personas (id, name_seed, avatar, level, xp, games, wins, chips, topup, busy_at, created) VALUES ' +
    low.map(x => "('" + x.id + "', " + x.seed + ", '0,0,0,0', 1, 0, 0, 0, 100000000, " + t0 + ', 0, ' + t0 + ')').join(', '));
  sql("UPDATE personas SET busy = 'hold', busy_at = " + t0 + " WHERE busy IS NULL AND id NOT LIKE 'floor%'");
  const acc = link(level(4, await guest()));
  sql('UPDATE players SET chips = 5000000 WHERE id = ' + who(acc));
  const run = await quickAt(acc, 500);
  await run.first;
  const lv = sql("SELECT level FROM personas WHERE busy = '" + run.code + "'");
  assert(lv.length >= 3 && lv.every(x => x.level >= 4), 'every computer seat at the 500 table is level 4 or more: ' + JSON.stringify(lv));
  run.r.ws.close();
  run.h.ws.close();
  sql("DELETE FROM personas WHERE id LIKE 'floor%'");
  sql("UPDATE personas SET busy = NULL WHERE busy = 'hold'");
  console.log('review: computer players are not below the table gate');
}

const breakDeal = h => sql("INSERT OR REPLACE INTO settings (key, value) VALUES ('faildeal', '" + JSON.stringify(h) + "')");
const mendDeal = () => sql("DELETE FROM settings WHERE key = 'faildeal'");

// a table that cannot deal tries again, then gives every stake back
async function dealfail() {
  const rows = (acc, tail) => sql('SELECT delta FROM chip_log WHERE player = ' + who(acc) + " AND ref LIKE '%" + tail + "' ORDER BY id").map(x => x.delta);
  const chips = async acc => (await call('GET', '/api/me', acc)).body.chips;
  const state = m => m.t === 'state';

  // a third human fills the table, so it is not opened to computer players and does not start over by itself
  const full = async g => {
    const acc = link(await guest());
    const x = client('/ws/' + g.code);
    await x.ready;
    x.send({ t: 'join', auth: acc.auth });
    await x.next(m => m.t === 'joined');
    g.x = x;
    return g;
  };

  // one failure, then the retry deals, and nobody is charged twice
  let g = await full(await pair(3, 3));
  breakDeal({ kind: 'friend', n: 1, seat: 0 });
  const dealt = Promise.all([g.a.next(state), g.b.next(state)]);
  g.a.send({ t: 'start' });
  await within(dealt, 20000, 'the retry deals');
  assert.deepStrictEqual([rows(g.accA, ':in'), rows(g.accB, ':in')], [[-220], [-220]]);
  assert.strictEqual(JSON.parse(sql("SELECT value FROM settings WHERE key = 'faildeal'")[0].value).n, 0, 'the hook fired once');
  mendDeal();
  g.a.ws.close();
  g.b.ws.close();
  g.x.ws.close();
  console.log('dealfail: a failure is retried and deals');

  // a failure that stays, after the first seat was taken: both get the error, everything is returned, the table can start again
  g = await full(await pair(3, 3));
  breakDeal({ kind: 'friend', n: 99, seat: 1 });
  const off = [g.a, g.b].map(c => c.next(m => m.t === 'error' && m.k === 'dealfail'));
  g.a.send({ t: 'start' });
  await within(Promise.all(off), 20000, 'both are told the deal failed');
  assert.deepStrictEqual([rows(g.accA, ':in'), rows(g.accA, ':back'), rows(g.accB, ':in'), rows(g.accB, ':back')], [[-220], [220], [], []]);
  assert.deepStrictEqual([rows(g.accA, ':fee'), rows(g.accA, ':feeback')], [[-5], [5]], 'the fee goes back with it');
  assert.deepStrictEqual([await chips(g.accA), await chips(g.accB)], [5000, 5000]);
  mendDeal();
  const again = Promise.all([g.a.next(state), g.b.next(state)]);
  g.a.send({ t: 'start' });
  await within(again, 20000, 'the table starts again');
  assert.deepStrictEqual([rows(g.accA, ':in').length, rows(g.accA, ':back').length], [2, 1], 'the second match has its own refs');
  g.a.ws.close();
  g.b.ws.close();
  g.x.ws.close();
  console.log('dealfail: a deal that never works returns every stake and leaves the table usable');

  // a player who leaves while the deal is busy with their seat is still charged, and the stand-in plays the stake out
  g = await full(await pair(3, 3));
  breakDeal({ kind: 'friend', n: 1, seat: 1, wait: 1500 });
  const started = Promise.all([g.a.next(state), g.x.next(state)]);
  g.a.send({ t: 'start' });
  await sleep(400);
  g.b.send({ t: 'leave' });
  await within(started, 20000, 'the table deals without the leaver');
  assert.deepStrictEqual([rows(g.accB, ':in'), rows(g.accB, ':fee'), await chips(g.accB)], [[-220], [-5], 4775], 'the leaver is charged, so the stand-in plays with chips that exist');
  assert.strictEqual(sql('SELECT gone FROM match_seat WHERE player = ' + who(g.accB))[0].gone, 1, 'and the seat is marked as left');
  mendDeal();
  g.a.ws.close();
  g.b.ws.close();
  g.x.ws.close();
  console.log('dealfail: a leave during the deal is charged and settles by the real result');

  // a public table with computer players: the human is refunded, the computer players' banks come back, the table is gone
  const t0 = Date.now();
  const mine = Array.from({ length: 15 }, (x, i) => ({ id: 'dealfail' + crypto.randomBytes(12).toString('hex'), seed: 101 + i }));
  sql('INSERT INTO personas (id, name_seed, avatar, level, xp, games, wins, chips, topup, busy_at, created) VALUES ' +
    mine.map(x => "('" + x.id + "', " + x.seed + ", '0,0,0,0', 2, 100, 3, 1, 123450, " + t0 + ', 0, ' + t0 + ')').join(', '));
  sql("UPDATE personas SET busy = 'hold', busy_at = " + t0 + " WHERE busy IS NULL AND id NOT LIKE 'dealfail%'");
  breakDeal({ kind: 'pub', n: 99, seat: 2 });
  const acc = await guest();
  const h = await hub(acc);
  const sat = h.next(m => m.t === 'seated');
  h.send({ t: 'quick', stake: 100 });
  const r = seated(await sat);
  await within(r.next(m => m.t === 'error' && m.k === 'dealfail'), 30000, 'the public table gives up');
  await sleep(500);
  assert.deepStrictEqual([rows(acc, ':in'), rows(acc, ':back'), await chips(acc)], [[-260], [260], 5000]);
  const left = sql("SELECT chips, busy FROM personas WHERE id LIKE 'dealfail%'");
  assert(left.every(x => x.chips === 123450 && x.busy === null), 'banks are back and no computer player is held: ' + JSON.stringify(left.filter(x => x.chips !== 123450 || x.busy !== null)));
  assert(sql("SELECT count(*) AS n FROM personas WHERE id LIKE 'dealfail%' AND busy_at >= " + t0)[0].n >= 2, 'computer players were at the table');
  mendDeal();
  r.ws.close();
  h.ws.close();
  console.log('dealfail: a public table refunds the human and the computer players and is wiped');

  // a tournament table that cannot deal cancels the tournament: the buy-in comes back, the computer players' too
  breakDeal({ kind: 'cup', n: 99, seat: 0 });
  const cacc = link(await guest());
  const ch = await hub(cacc);
  const cupoff = ch.next(m => m.t === 'error' && m.k === 'cupoff');
  ch.send({ t: 'cup', buy: 1000 });
  await within(cupoff, 60000, 'the tournament is cancelled');
  assert.deepStrictEqual([rows(cacc, ':in'), rows(cacc, ':back'), await chips(cacc)], [[-1000], [1000], 5000]);
  const spent = sql("SELECT chips FROM personas WHERE id LIKE 'dealfail%'").filter(x => x.chips !== 123450);
  assert.strictEqual(spent.length, 0, 'the computer players got their buy-ins back');
  mendDeal();
  ch.ws.close();
  console.log('dealfail: a tournament table that cannot deal refunds the tournament');

  // a counted leave at a public table while the deal is busy with its seat is charged and struck, and a deal that then gives up takes both back
  breakDeal({ kind: 'pub', n: 1, seat: 0, wait: 10000 });
  const lacc = await guest();
  const lh = await hub(lacc);
  const lsat = lh.next(m => m.t === 'seated');
  lh.send({ t: 'quick', stake: 100 });
  const lr = seated(await lsat);
  await lr.ready;
  for (let i = 0; i < 300 && JSON.parse(sql("SELECT value FROM settings WHERE key = 'faildeal'")[0].value).n > 0; i++) await sleep(100);
  lr.send({ t: 'leave' });
  await settle(() => rows(lacc, ':in').length === 1);
  for (let i = 0; i < 100 && !sql('SELECT 1 AS x FROM leaves WHERE player = ' + who(lacc)).length; i++) await sleep(100);
  assert.deepStrictEqual(rows(lacc, ':in'), [-260], 'charged');
  assert.strictEqual(sql('SELECT count(*) AS n FROM leaves WHERE player = ' + who(lacc))[0].n, 1, 'and the leave is counted');
  mendDeal();
  lr.ws.close();
  lh.ws.close();
  console.log('dealfail: a public leave during the deal is charged and counted');

  // the same third leave of the week, but the deal then fails for good: the stake, the fee and the extra stake come back and no leave is left
  breakDeal({ kind: 'pub', n: 1, seat: 0, wait: 15000 });
  const gacc = await guest();
  const old = Date.now() - 3600000;
  sql('INSERT INTO leaves (player, match, at, code, stake, kind) VALUES (' + who(gacc) + ", 'earlier1', " + old + ", 'zz1', 100, 'pub'), (" + who(gacc) + ", 'earlier2', " + (old + 1000) + ", 'zz2', 100, 'pub')");
  const gh = await hub(gacc);
  const gsat = gh.next(m => m.t === 'seated');
  gh.send({ t: 'quick', stake: 100 });
  const gr = seated(await within(gsat, 30000, 'seated for the failing deal'));
  await gr.ready;
  for (const end = Date.now() + 60000; Date.now() < end && JSON.parse(sql("SELECT value FROM settings WHERE key = 'faildeal'")[0].value).n > 0;) await sleep(300);
  gr.send({ t: 'leave' });
  // set while the deal still waits at the seat: once it is charged, the next seat fails every time
  breakDeal({ kind: 'pub', n: 99, seat: 1 });
  for (const end = Date.now() + 150000; Date.now() < end && !rows(gacc, ':leaveback').length;) await sleep(500);
  assert.deepStrictEqual(rows(gacc, ':leave'), [-100], 'the third leave cost an extra stake');
  assert.deepStrictEqual([rows(gacc, ':back'), rows(gacc, ':feeback'), rows(gacc, ':leaveback')], [[260], [5], [100]], 'everything taken comes back');
  assert.strictEqual(sql('SELECT count(*) AS n FROM leaves WHERE player = ' + who(gacc))[0].n, 2, 'the leave of the failed match is gone');
  assert.strictEqual(sql("SELECT count(*) AS n FROM flags WHERE kind = 'leave' AND a = " + who(gacc))[0].n, 0, 'and its flag');
  assert.strictEqual(await chips(gacc), 5000, 'the balance is whole again');
  mendDeal();
  gr.ws.close();
  gh.ws.close();
  console.log('dealfail: a counted leave in a deal that gives up is taken back');
  sql("DELETE FROM personas WHERE id LIKE 'dealfail%'");
  sql("UPDATE personas SET busy = NULL WHERE busy = 'hold'");
}

// Friend tables with a stake are for accounts with 10 finished public matches, whichever way they come in.
async function friendLimits() {
  const mk = async (games, lv = 1) => {
    const x = link(level(lv, await guest()));
    sql('UPDATE players SET pub_games = ' + games + ', chips = 50000000 WHERE id = ' + who(x));
    return x;
  };
  const made = async (acc, stake, players = 3, scale) => {
    const c = client('/ws/new');
    await c.ready;
    const r = c.next(m => m.t === 'joined' || m.t === 'error');
    c.send({ t: 'create', auth: acc.auth, players: players, games: players, stake: stake, scale: scale });
    return [await r, c];
  };
  const ask = async (acc, o) => {
    const h = await hub(acc);
    const r = h.next(m => m.t === 'error' || m.t === 'seated');
    h.send(o);
    const m = await r;
    h.ws.close();
    return m;
  };

  // create and join
  const [no, nc] = await made(await mk(9), 100);
  assert.deepStrictEqual([no.k, no.need], ['games', 10], '9 public matches cannot host a table with a stake');
  nc.ws.close();
  const [free, fc] = await made(await mk(0), 0);
  assert.strictEqual(free.t, 'joined', 'a table for nothing is open to anyone');
  fc.ws.close();
  const [ok, host] = await made(await mk(10), 100);
  assert.strictEqual(ok.t, 'joined', '10 can');
  const join = async acc => {
    const j = client('/ws/' + ok.code);
    await j.ready;
    j.send({ t: 'join', auth: acc.auth });
    const m = await j.next(m => m.t === 'error' || m.t === 'joined');
    j.ws.close();
    return m;
  };
  const [j9, j0] = [await join(await mk(9)), await join(await mk(0))];
  assert.deepStrictEqual([j9.k, j9.need, j0.k], ['games', 10, 'games'], 'nor can they sit at one');
  assert.strictEqual((await join(await mk(10))).t, 'joined');
  const [gno, gc] = await made(await guest(), 100);
  assert.strictEqual(gno.k, 'guest', 'a guest has no such table');
  gc.ws.close();
  host.ws.close();
  console.log('friendLimits: create and join need 10 public matches');

  // an opened room: quick play meets the friend table's rule, a computer player does not, and a code seats nobody
  // the accounts first: the table fills with computer players a few seconds after it opens
  const [young, vet, hostAcc] = [await mk(9, 4), await mk(10, 4), await mk(10, 4)];
  // the window is stretched, so the sits below land inside it however slow the machine
  const [op, oc] = await made(hostAcc, 500, 3, 25);
  const opened = oc.next(m => m.t === 'room' && m.finding === 2);
  oc.send({ t: 'start' });
  await opened;
  const sit = await ask(young, { t: 'sit', code: op.code });
  assert.strictEqual(sit.k, 'nocode', 'sit by code');
  const old = await ask(vet, { t: 'quick', stake: 500 });
  assert.strictEqual(old.code, op.code, 'ten are placed there: ' + JSON.stringify(old));
  const quick = await ask(young, { t: 'quick', stake: 500 });
  assert.strictEqual(quick.t, 'seated');
  assert.notStrictEqual(quick.code, op.code, 'quick play finds the young account a public table, not the friend room');
  oc.ws.close();
  console.log('friendLimits: an opened room and quick play meet the same rule');

  // only a finished public match counts: not a friend table, not a seat that was left
  const [a, b] = [await mk(0), await mk(0)];
  const full = await quickAt(a, 100);
  const early = await quickAt(b, 100);
  await Promise.all([early.first, full.first]);
  early.r.send({ t: 'leave' });
  await within(full.done, 120000, 'match end');
  await sleep(1500);
  const games = acc => sql('SELECT pub_games AS n FROM players WHERE id = ' + who(acc))[0].n;
  assert.strictEqual(games(a), 1, 'a finished public match counts');
  assert.strictEqual(games(b), 0, 'a left one does not');
  sql('UPDATE players SET pub_games = 10 WHERE id = ' + who(a));
  const fr = await friendAt(a, 3, 100);
  await within(fr.done, 120000, 'friend match end');
  await sleep(1500);
  assert.strictEqual(games(a), 10, 'a friend table does not');
  console.log('friendLimits: public matches are counted when finished');
}

// Above 100,000 a day, friend-table winnings wait on the admin page: released to the winner or returned to those who lost them.
async function heldWins() {
  const mk = async () => {
    const x = link(level(30, await guest()));
    sql('UPDATE players SET pub_games = 10, chips = 100000000 WHERE id = ' + who(x));
    return x;
  };
  const [a, b, c] = [await mk(), await mk(), await mk()];
  const day = Math.floor(Date.now() / DAY);
  // a already took 150,000 today
  sql('INSERT INTO friend_day (player, day, match, net) VALUES (' + who(a) + ', ' + day + ", 'earlier', 150000)");
  const g = await pair(3, 3, [a, b], 2000000);
  const x = client('/ws/' + g.code);
  await x.ready;
  x.send({ t: 'join', auth: c.auth });
  await x.next(m => m.t === 'joined');
  const fins = [played(Object.assign(g.a, { seat: g.ja.seat })), played(g.b), played(x)];
  g.a.send({ t: 'start' });
  await within(Promise.all(fins), 180000, 'match end');
  await sleep(1500);
  const rows = seatsOf(g.code);
  const match = rows[0].match;
  assert(rows.some(r => r.net > 100000), 'somebody won more than the cap');
  const prev = { [a.id]: 150000, [b.id]: 0, [c.id]: 0 };
  const rowOf = acc => sql('SELECT * FROM held WHERE player = ' + who(acc) + " AND match = '" + match + "'");
  let first;
  for (const acc of [a, b, c]) {
    const net = rows.find(r => r.player === acc.id).net;
    const over = Math.max(0, Math.min(net, prev[acc.id] + net - 100000));
    const h = rowOf(acc);
    assert.deepStrictEqual(h.map(r => [r.amount, r.state]), over ? [[over, 'held']] : [], 'held for ' + net + ' after ' + prev[acc.id]);
    assert.strictEqual(moved(acc, match), net - over, 'the balance got the rest');
    assert.strictEqual(sql('SELECT sum(net) AS n FROM friend_day WHERE player = ' + who(acc) + ' AND day = ' + day)[0].n, prev[acc.id] + net, 'the day tally counts all of it');
    if (over && !first) first = Object.assign({ acc: acc }, h[0]);
  }
  console.log('heldWins: what a win takes above 100,000 a day is held, the rest paid');

  // the admin page lists it and releases it once
  const chips = acc => sql('SELECT chips FROM players WHERE id = ' + who(acc))[0].chips;
  const listed = (await adm('GET', 'flags', ADMIN, null, '10.9.7.1')).body.held;
  assert(listed.some(h => h.id === first.id && h.amount === first.amount), 'the page lists it');
  const before = chips(first.acc);
  assert.strictEqual((await adm('POST', 'release', ADMIN, { id: first.id }, '10.9.7.2')).status, 200);
  assert.strictEqual(chips(first.acc), before + first.amount);
  assert.deepStrictEqual(sql("SELECT delta, reason FROM chip_log WHERE ref = 'held:" + first.id + "'"), [{ delta: first.amount, reason: 'release' }]);
  assert.strictEqual(sql('SELECT state FROM held WHERE id = ' + first.id)[0].state, 'released');
  assert.strictEqual((await adm('POST', 'release', ADMIN, { id: first.id }, '10.9.7.3')).status, 409, 'a second click pays nothing');
  assert.strictEqual((await adm('POST', 'return', ADMIN, { id: first.id }, '10.9.7.4')).status, 409, 'and neither does a return after it');
  assert.strictEqual(chips(first.acc), before + first.amount);
  assert.strictEqual(sql("SELECT count(*) AS n FROM admin_log WHERE action = 'release' AND target = " + who(first.acc))[0].n, 1);
  console.log('heldWins: release pays the winner once');

  // return: split by what each seat lost, never more than that, and a computer player's share goes to its bank
  const [w, l1, l2] = [await mk(), await mk(), await mk()];
  const bot = 'f'.repeat(32);
  sql("DELETE FROM personas WHERE id = '" + bot + "'");
  sql("INSERT INTO personas (id, name_seed, avatar, level, xp, games, wins, chips, topup, busy, busy_at, created) VALUES ('" + bot + "', 7, '1,1,1,0', 1, 0, 0, 0, 1000, 0, NULL, 0, 7)");
  const seat = (p, net, fake, i) => "('mx', 'MXMX', 'friend', 100, '" + p + "', " + fake + ', ' + i + ', ' + Date.now() + ', ' + net + ')';
  sql('INSERT INTO match_seat (match, code, kind, stake, player, fake, seat, at, net) VALUES ' + [seat(w.id, 395, 0, 0), seat(l1.id, -105, 0, 1), seat(l2.id, -305, 0, 2), seat(bot, -205, 1, 3)].join(', '));
  sql('INSERT INTO held (player, amount, match, at) VALUES (' + who(w) + ", 350, 'mx', " + Date.now() + ')');
  const hid = sql("SELECT id FROM held WHERE match = 'mx'")[0].id;
  const bank = () => sql("SELECT chips FROM personas WHERE id = '" + bot + "'")[0].chips;
  const [c1, c2, wc] = [chips(l1), chips(l2), chips(w)];
  assert.strictEqual((await adm('POST', 'return', ADMIN, { id: hid }, '10.9.7.5')).status, 200);
  assert.deepStrictEqual([chips(l1) - c1, chips(l2) - c2, bank() - 1000], [58, 176, 116], 'shares of 350 by losses of 100, 300 and 200, the odd chip to the largest');
  assert.strictEqual(chips(w), wc, 'the winner gets nothing');
  assert.deepStrictEqual(sql("SELECT reason FROM chip_log WHERE ref LIKE 'held:" + hid + ":%'").map(r => r.reason), ['return', 'return']);
  assert.strictEqual(sql('SELECT state FROM held WHERE id = ' + hid)[0].state, 'returned');
  assert.strictEqual((await adm('POST', 'return', ADMIN, { id: hid }, '10.9.7.6')).status, 409);
  assert.strictEqual((await adm('POST', 'release', ADMIN, { id: hid }, '10.9.7.7')).status, 409);
  assert.deepStrictEqual([chips(l1) - c1, chips(l2) - c2, bank() - 1000, chips(w) - wc], [58, 176, 116, 0], 'a second click changes nothing');
  assert.strictEqual((await adm('POST', 'release', ADMIN, { id: 999999 }, '10.9.7.8')).status, 409);
  sql("DELETE FROM personas WHERE id = '" + bot + "'");
  sql("DELETE FROM match_seat WHERE match = 'mx'");
  console.log('heldWins: return splits by losses, capped, computer player to its bank, once');

  // an account takes its tally and held chips with it
  assert.strictEqual((await call('DELETE', '/api/me', first.acc)).status, 200);
  const left = t => sql('SELECT count(*) AS n FROM ' + t + ' WHERE player = ' + who(first.acc))[0].n;
  assert.deepStrictEqual([left('held'), left('friend_day')], [0, 0]);
  console.log('heldWins: deleting the account removes them');
}

// a deleted account takes its unsent report mail along
async function reviewMail() {
  const t0 = Date.now();
  const [a, b] = [await guest(), await guest()];
  sql("INSERT INTO reports (reporter, reported, text, ctx, at) VALUES (" + who(a) + ', ' + who(b) + ", 'x', 'table', " + t0 + ')');
  const id = sql('SELECT id FROM reports WHERE reporter = ' + who(a))[0].id;
  sql("INSERT INTO mail_log (at, kind, report, subject, body, sent) VALUES (" + t0 + ", 'report', " + id + ", 's', 'reported text', 0)");
  assert.strictEqual((await call('DELETE', '/api/me', b)).status, 200);
  assert.strictEqual(sql('SELECT count(*) AS n FROM mail_log WHERE report = ' + id)[0].n, 0, 'the waiting mail goes with the report');
  console.log('review: an unsent report mail is removed with the account');
}

// A pair that moves chips one way is flagged and held out of the rankings until the admin clears it.
async function pairs() {
  const hex = () => crypto.randomBytes(16).toString('hex');
  const NOW = Date.now();
  let n = 0;
  const seed = (kind, stake, rows, at) => {
    const m = 'pr' + ++n + '-' + NOW;
    sql('INSERT INTO match_seat (match, code, kind, stake, player, fake, seat, at, net) VALUES ' + rows.map(([p, net, fake], i) => "('" + m + "', '" + m + "', '" + kind + "', " + stake + ", '" + p + "', " + (fake ? 1 : 0) + ', ' + i + ', ' + at + ', ' + net + ')').join(', '));
  };
  const ago = i => NOW - i * 1000;
  // a loss of 10,000 at the 10,000 table is -10,700 with the fee
  const pass = (from, to, times, extra = []) => {
    for (let i = 0; i < times; i++) seed('friend', 10000, [[from, -10700], [to, 10000], ...extra], ago(i));
  };
  const [x1, y1] = [await guest(), await guest()];
  const [x2, y2, x3, y3, x4, f4, x5, y5, z5, x6, y6] = Array.from({ length: 11 }, hex);
  pass(x1.id, y1.id, 5);
  pass(x2, y2, 5);
  pass(y2, x2, 2);
  pass(x3, y3, 4);
  seed('friend', 10000, [[x3, -10700], [y3, 10000]], NOW - 8 * DAY);
  for (let i = 0; i < 10; i++) seed('friend', 10000, [[x4, -10700], [f4, 10000, 1]], ago(i));
  for (let i = 0; i < 6; i++) seed('friend', 10000, [[x5, -10700], [y5, 5000], [z5, 5000]], ago(i));
  pass(x6, y6, 5);
  // the other way of looking: most of the last 20 matches with one partner, lost to
  const run = (r, s, times, others, kind, at0 = 0) => {
    for (let i = 0; i < times; i++) seed(kind, 100, [[r, -105], [s, 100]], ago(at0 + i));
    for (let i = 0; i < others; i++) seed('pub', 100, [[r, -105], [hex(), 100]], ago(at0 + times + i));
  };
  const [r1, s1, r2, s2, r3, s3, r4, f5] = Array.from({ length: 8 }, hex);
  run(r1, s1, 16, 4, 'pub');
  run(r2, s2, 15, 5, 'pub');
  // sixteen friend matches that are older than 84 public ones are not among the last 20
  run(r3, s3, 16, 0, 'friend', 84);
  for (let i = 0; i < 84; i++) seed('pub', 100, [[r3, -105], [hex(), 100]], ago(i));
  for (let i = 0; i < 20; i++) seed('pub', 100, [[r4, -105], [f5, 100, 1]], ago(i));

  const big = 8e15;
  const me = await guest();
  sql('UPDATE players SET week = ' + WEEK() + ', week_won = ' + (big + 100) + ' WHERE id = ' + who(me));
  sql('UPDATE players SET week = ' + WEEK() + ', week_won = ' + (big + 200) + ', xp = 1e13, level = 200000 WHERE id = ' + who(x1));
  sql('UPDATE players SET week = ' + WEEK() + ', week_won = ' + (big + 150) + ', xp = 9e12, level = 190000 WHERE id = ' + who(y1));
  let top = (await call('GET', '/api/top', me)).body;
  assert.deepStrictEqual(top.week.slice(0, 2).map(r => r.id), [x1.id, y1.id]);
  assert.strictEqual(top.you.rank, 3);

  const hour = Math.floor(NOW / 3600000) * 3600000;
  await tick(hour);
  const open = sql("SELECT id, a, b, x, y FROM flags WHERE kind = 'pair' AND cleared IS NULL AND (a IN ('" + [x1.id, x2, x3, x4, x5, y5, z5, x6, r1, r2, r3, r4].join("', '") + "') OR b IN ('" + [y1.id, s1, s2, s3, y2, y3, f4, f5, y6].join("', '") + "')) ORDER BY id");
  assert.deepStrictEqual(open.map(o => o.a + ' ' + o.b).sort(), [x1.id + ' ' + y1.id, x6 + ' ' + y6, r1 + ' ' + s1].sort(), 'only the one-way pairs and the one-partner run are flagged');
  assert.deepStrictEqual(open.filter(o => o.a === x1.id).map(o => [o.x, o.y]), [[50000, 0]]);
  assert.deepStrictEqual(open.filter(o => o.a === r1).map(o => [o.x, o.y]), [[0, 16]]);
  assert.strictEqual(sql("SELECT count(*) AS n FROM admin_log WHERE who = 'auto' AND action = 'pair' AND target = " + who(x1))[0].n, 1);
  await tick(hour);
  assert.strictEqual(sql("SELECT count(*) AS n FROM flags WHERE kind = 'pair' AND a = " + who(x1))[0].n, 1, 'a second run flags nothing again');
  console.log('pairs: one-way flows and runs of lost matches are flagged, balanced pairs, computer players and mixed partners are not');

  // held out of the rankings
  top = (await call('GET', '/api/top', me)).body;
  assert(!top.week.some(r => r.id === x1.id || r.id === y1.id), 'neither is on the weekly board');
  assert(!top.level.some(r => r.id === x1.id || r.id === y1.id), 'nor on the level board');
  assert.strictEqual(top.you.rank, 1, 'and nobody counts them ahead');
  assert.deepStrictEqual((await call('GET', '/api/top', x1)).body.you, { won: 0, rank: null });
  const listed = (await adm('GET', 'flags', ADMIN, null, '10.9.8.1')).body.flags;
  assert(listed.some(f => f.a === x1.id && f.b === y1.id));

  // clearing brings them back and blocks a new flag for 30 days
  const fid = open.find(o => o.a === x1.id).id;
  assert.strictEqual((await adm('POST', 'clear', ADMIN, { id: fid }, '10.9.8.2')).status, 200);
  assert.strictEqual((await adm('POST', 'clear', ADMIN, { id: fid }, '10.9.8.3')).status, 404);
  top = (await call('GET', '/api/top', me)).body;
  assert.deepStrictEqual(top.week.slice(0, 2).map(r => r.id), [x1.id, y1.id], 'cleared, they are back');
  await tick(hour);
  assert.strictEqual(sql("SELECT count(*) AS n FROM flags WHERE kind = 'pair' AND cleared IS NULL AND a = " + who(x1))[0].n, 0, 'not flagged again soon');
  sql('UPDATE flags SET cleared = cleared - ' + 31 * DAY + ' WHERE id = ' + fid);
  await tick(hour);
  assert.strictEqual(sql("SELECT count(*) AS n FROM flags WHERE kind = 'pair' AND cleared IS NULL AND a = " + who(x1))[0].n, 1, 'after 30 days it can be');
  console.log('pairs: held out of the boards, cleared on the admin page, quiet for 30 days');
  sql("UPDATE players SET week_won = 0, xp = 0, level = 1 WHERE id IN ('" + [me.id, x1.id, y1.id].join("', '") + "')");
}

let section = 'start';
// names on the command line run alone, in the normal order
const only = process.argv.slice(2);
const names = new Set();
// what a seat paid at the deal, from the chip log
const paid = (acc, match) => sql("SELECT reason, delta, ref FROM chip_log WHERE player = " + who(acc) + " AND ref LIKE '" + match + ":%' ORDER BY id");

// the table fee is its own row at the deal, outside what is held, and only a table with a stake has one
async function fee() {
  // a table that is still running holds its players, so every table gets its own
  const mk = async () => level(4, link(await guest()));
  let [a, b, c] = [await mk(), await mk(), await mk()];
  const now = Date.now();
  const fresh = () => {
    sql('DELETE FROM personas WHERE created = 1');
    sql('WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 19) INSERT INTO personas (id, name_seed, avatar, level, xp, games, wins, chips, topup, busy, busy_at, created) ' +
      "SELECT lower(hex(randomblob(16))), i, '1,1,1,0', 1, 0, 0, 0, 100000, " + now + ', NULL, 0, 1 FROM n');
  };
  sql('UPDATE personas SET chips = 100, topup = ' + now + ', busy = NULL');
  fresh();
  const sit = async (code, acc) => {
    const x = client('/ws/' + code);
    await x.ready;
    x.send({ t: 'join', auth: acc.auth });
    await x.next(m => m.t === 'joined');
    return x;
  };
  const open = async (acc, o) => {
    const x = client('/ws/new');
    await x.ready;
    x.send(Object.assign({ t: 'create', auth: acc.auth, players: 3, games: 3 }, o));
    const j = await x.next(m => m.t === 'joined');
    return [x, j];
  };
  const matchOf = code => sql("SELECT match FROM match_seat WHERE code = '" + code + "' LIMIT 1")[0].match;

  // a friend table: each human pays what is held and the fee, the computer player's bank drops by both
  const [ha, ja] = await open(a, { stake: 100 });
  const hb = await sit(ja.code, b);
  const fins = [played(Object.assign(ha, { seat: ja.seat })), played(hb)];
  const sa = ha.next(m => m.t === 'state');
  ha.send({ t: 'start' });
  const first = await sa;
  // chips spent mid-match (gifts, say) do not matter: what was held pays the loss, so the payout lands in full.
  // Emptied first, since each sql() call below blocks the players and a loaded machine can let the match end meanwhile
  sql('UPDATE players SET chips = 0 WHERE id = ' + who(a));
  assert.deepStrictEqual([first.stake, first.fee, first.hold], [100, 5, 220]);
  const match = matchOf(ja.code);
  for (const acc of [a, b]) {
    assert.deepStrictEqual(paid(acc, match).map(x => [x.reason, x.delta, x.ref]), [['escrow', -220, match + ':in'], ['fee', -5, match + ':fee']]);
  }
  const bots = first.players.filter(p => personaIds([p.pid]) === 1);
  assert.deepStrictEqual(bots.map(p => p.bank), [100000 - 225], 'the computer player pays the same');
  await within(Promise.all(fins), 120000, 'match end');
  await sleep(800);
  const rows = seatsOf(ja.code);
  assert.strictEqual(rows.reduce((n, x) => n + x.net, 0), -15, 'the seats together lose only the fees');
  for (const x of rows.filter(x => !x.fake)) assert.strictEqual(x.net, moved({ id: x.player }, match));
  assert.strictEqual(sql('SELECT chips FROM players WHERE id = ' + who(a))[0].chips, payout(100, 3, ha.st.players[0].chips), 'an empty balance still settles in full');
  console.log('fee: a friend table takes the held amount and the fee, the nets add up to minus the fees');
  ha.ws.close();
  hb.ws.close();

  // a table under 100 pays 5 % of the stake rounded down: nothing at 10, 1 at 20, and none at a stake of 0; it cannot be opened to
  // strangers, so all three seats are people
  for (const [stake, want] of [[10, 0], [20, 1], [0, 0]]) {
    [a, b, c] = [await mk(), await mk(), await mk()];
    const [x, j] = await open(a, { stake: stake });
    const y = await sit(j.code, b);
    const z = await sit(j.code, c);
    const st = x.next(m => m.t === 'state');
    x.send({ t: 'start' });
    const f = await st;
    assert.strictEqual(f.fee, want);
    const fees = sql("SELECT delta FROM chip_log WHERE player = " + who(a) + " AND reason = 'fee' AND ref LIKE '" + matchOf(j.code) + ":%'");
    assert.deepStrictEqual(fees.map(r => r.delta), want ? [-want] : [], 'stake ' + stake);
    x.ws.close();
    y.ws.close();
    z.ws.close();
  }
  console.log('fee: 5 % of a stake under 100, rounded down, and nothing at 0');

  // one who cannot cover what is held and the fee is replaced and pays nothing; one who covers it exactly pays it
  [a, b, c] = [await mk(), await mk(), await mk()];
  const [xa, xj] = await open(a, { stake: 500 });
  const xb = await sit(xj.code, b);
  const xc = await sit(xj.code, c);
  sql('UPDATE players SET chips = 1124 WHERE id = ' + who(b));
  sql('UPDATE players SET chips = 1125 WHERE id = ' + who(c));
  const err = xb.next(m => m.t === 'error');
  const sx = xa.next(m => m.t === 'state');
  xa.send({ t: 'start' });
  assert.strictEqual((await err).k, 'poor', 'one short of 1,125 is replaced');
  await sx;
  const m2 = matchOf(xj.code);
  assert.deepStrictEqual(paid(b, m2), [], 'and pays nothing');
  assert.strictEqual(sql('SELECT chips FROM players WHERE id = ' + who(b))[0].chips, 1124);
  assert.deepStrictEqual(paid(c, m2).map(x => x.delta), [-1100, -25]);
  assert.strictEqual(sql('SELECT chips FROM players WHERE id = ' + who(c))[0].chips, 0);
  assert.deepStrictEqual(seatsOf(xj.code).filter(x => !x.fake).map(x => x.player).sort(), [a.id, c.id].sort(), 'no match row for the replaced seat');
  console.log('fee: a seat that cannot cover held and fee is replaced and pays nothing; exact cover pays');
  for (const x of [xa, xb, xc]) x.ws.close();

  // a seat emptied after sitting plays on uncharged, and what it lost is nobody's to win: the charged seats are paid no more than they put in
  [a, b, c] = [await mk(), await mk(), await mk()];
  const [ya, yj] = await open(a, { stake: 100 });
  const yb = await sit(yj.code, b);
  const yc = await sit(yj.code, c);
  sql('UPDATE players SET chips = 0 WHERE id = ' + who(b));
  const poor = yb.next(m => m.t === 'error');
  const fins3 = [played(Object.assign(ya, { seat: yj.seat })), played(yc)];
  ya.send({ t: 'start' });
  assert.strictEqual((await poor).k, 'poor');
  await within(Promise.all(fins3), 180000, 'match end');
  await sleep(1000);
  const m3 = matchOf(yj.code);
  const seats3 = seatsOf(yj.code);
  assert.strictEqual(seats3.length, 2, 'only the charged seats have a row');
  assert.deepStrictEqual(paid(b, m3), [], 'the empty seat pays nothing');
  assert(seats3.reduce((n, x) => n + x.net, 0) <= -feeFor(100) * seats3.length, 'paid out no more than was charged: ' + seats3.map(x => x.net));
  for (const x of seats3) assert.strictEqual(x.net, moved({ id: x.player }, m3), 'and the log says the same');
  for (const x of [ya, yb, yc]) x.ws.close();
  console.log('fee: a seat that could not be charged does not mint chips for the others');

  // a public table: the fee of the stake, from the human and from all three computer players
  // the earlier tables are still being played to the end by their computer players, and a payout landing on a bank set here would
  // change it, so the table gets computer players that none of them knows
  fresh();
  // the 500 table takes computer players of level 4 and up only
  sql('UPDATE personas SET chips = 100000, level = 4 WHERE created = 1');
  // an older persona of level 4 or more may be drawn too, so it needs the same bank
  sql('UPDATE personas SET chips = 100000 WHERE level >= 4');
  const hh = await hub(level(4, link(await guest())));
  const ss = hh.next(m => m.t === 'seated');
  hh.send({ t: 'quick', stake: 500 });
  const sat = await ss;
  const r = seated(sat);
  const pub = await r.next(m => m.t === 'state');
  assert.deepStrictEqual([pub.fee, pub.hold], [25, 1300]);
  assert.deepStrictEqual(pub.players.slice(1).map(p => p.bank), [100000 - 1325, 100000 - 1325, 100000 - 1325]);
  r.ws.close();
  hh.ws.close();
  console.log('fee: a public 500 table takes 25 from every seat');
}

// leaving a started public match counts, costs chips from the third in a week and cools the table down
// withdrawing a quick play before the match starts costs nothing and leaves no trace; one that starts on the sit is no leave either
async function quickCancel() {
  const rows = (acc, q) => sql('SELECT count(*) AS n FROM ' + q + ' WHERE player = ' + who(acc))[0].n;
  const acc = await guest();
  const before = sql('SELECT chips FROM players WHERE id = ' + who(acc))[0].chips;
  for (let i = 0; i < 2; i++) {
    const h = await hub(acc);
    const sat = h.next(m => m.t === 'seated' || m.t === 'error');
    h.send({ t: 'quick', stake: 100 });
    const s = await sat;
    assert.strictEqual(s.t, 'seated', 'quick again after a withdrawal: ' + s.k);
    const r = seated(s);
    const room = await r.next(m => m.t === 'room');
    assert(room.seats.some(x => !x), 'the table is still waiting');
    r.send({ t: 'leave' });
    await sleep(400);
    r.ws.close();
    h.ws.close();
  }
  assert.strictEqual(sql('SELECT chips FROM players WHERE id = ' + who(acc))[0].chips, before, 'no stake was taken');
  assert.strictEqual(sql('SELECT count(*) AS n FROM chip_log WHERE player = ' + who(acc) + " AND reason IN ('escrow', 'fee', 'match', 'leave')")[0].n, 0, 'nothing was logged');
  assert.strictEqual(rows(acc, 'leaves') + rows(acc, 'match_seat'), 0, 'no leave and no match');
  console.log('quickCancel: two quick plays withdrawn before the start left nothing behind');

  // the fourth person fills the last seat, so the match starts on the sit and nobody has left
  const four = [];
  for (let i = 0; i < 4; i++) four.push(await guest());
  const socks = [];
  const states = [];
  for (const a of four) {
    const h = await hub(a);
    const sat = h.next(m => m.t === 'seated');
    h.send({ t: 'quick', stake: 100 });
    const r = seated(await sat);
    states.push(r.next(m => m.t === 'state'));
    socks.push(h, r);
  }
  await Promise.all(states);
  for (const a of four) {
    assert.strictEqual(rows(a, 'leaves'), 0, 'no leave row');
    assert.strictEqual(rows(a, 'match_seat'), 1, 'one match');
  }
  for (const c of socks) c.ws.close();
  console.log('quickCancel: a quick play that started on the sit leaves no leave row');
}

async function leaves() {
  const stamp = Date.now();
  sql('DELETE FROM personas WHERE created = 1');
  sql('UPDATE personas SET chips = 100, topup = ' + stamp + ', busy = NULL');
  sql('WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 29) INSERT INTO personas (id, name_seed, avatar, level, xp, games, wins, chips, topup, busy, busy_at, created) ' +
    "SELECT lower(hex(randomblob(16))), i, '1,1,1,0', 1, 0, 0, 0, 10000000, " + stamp + ', NULL, 0, 1 FROM n');
  const mk = async (lv, chips) => {
    const acc = level(lv, link(await guest()));
    sql('UPDATE players SET chips = ' + chips + ' WHERE id = ' + who(acc));
    return acc;
  };
  const count = acc => sql('SELECT count(*) AS n FROM leaves WHERE player = ' + who(acc))[0].n;
  const row = acc => sql('SELECT chips, cool_until, cool_stake FROM players WHERE id = ' + who(acc))[0];
  const old = (acc, n, ago) => {
    for (let i = 0; i < n; i++) sql('INSERT INTO leaves (player, match, at, code, stake, kind) VALUES (' + who(acc) + ", 'seed-" + crypto.randomUUID() + "', " + (Date.now() - ago) + ", 'ZZZZ', 500, 'pub')");
  };
  const matchOf = (acc, code) => sql('SELECT match FROM match_seat WHERE player = ' + who(acc) + " AND code = '" + code + "'")[0].match;
  // sits at a public table, waits for the deal and presses Leave
  const quit = async (acc, stake) => {
    const h = await hub(acc);
    const sat = h.next(m => m.t === 'seated' || m.t === 'error');
    h.send({ t: 'quick', stake: stake });
    const s = await sat;
    assert.strictEqual(s.t, 'seated', 'quick at ' + stake + ': ' + s.k);
    const r = seated(s);
    const st = await r.next(m => m.t === 'state');
    r.send({ t: 'leave' });
    await sleep(700);
    r.ws.close();
    h.ws.close();
    return Object.assign({ code: s.code }, st);
  };
  const refusal = async (acc, stake) => {
    const h = await hub(acc);
    const e = h.next(m => m.t === 'seated' || m.t === 'error');
    h.send({ t: 'quick', stake: stake });
    const m = await e;
    h.ws.close();
    return m;
  };
  const penalties = acc => sql('SELECT delta, ref FROM chip_log WHERE player = ' + who(acc) + " AND reason = 'leave'");

  // the first two leaves cost nothing
  const a = await mk(10, 100000);
  await quit(a, 500);
  await quit(a, 500);
  assert.strictEqual(count(a), 2);
  assert.deepStrictEqual(penalties(a), []);
  assert.strictEqual(row(a).cool_until, 0);
  assert.strictEqual(sql("SELECT count(*) AS n FROM flags WHERE kind = 'leave' AND a = " + who(a))[0].n, 0);
  console.log('leaves: the first two cost nothing');

  // the third costs one more stake, flags the account and cools 500 and above for 15 minutes
  sql('UPDATE players SET chips = 100000 WHERE id = ' + who(a));
  const t3 = Date.now();
  const third = await quit(a, 500);
  const match = matchOf(a, third.code);
  assert.strictEqual(count(a), 3);
  assert.deepStrictEqual(penalties(a), [{ delta: -500, ref: match + ':leave' }], 'one more stake, once');
  assert.deepStrictEqual(sql("SELECT x, y FROM flags WHERE kind = 'leave' AND a = " + who(a)), [{ x: 3, y: 500 }]);
  assert.strictEqual(sql("SELECT count(*) AS n FROM admin_log WHERE who = 'auto' AND action = 'leave' AND target = " + who(a))[0].n, 1);
  const c = row(a);
  assert(c.cool_until > t3 + 14 * 60000 && c.cool_until < Date.now() + 16 * 60000, 'cooling for 15 minutes');
  assert.strictEqual(c.cool_stake, 500);
  assert.strictEqual((await call('GET', '/api/me', a)).body.cool.stake, 500);
  for (const stake of [500, 2500]) {
    sql('UPDATE players SET chips = 100000 WHERE id = ' + who(a));
    const e = await refusal(a, stake);
    assert.strictEqual(e.k, 'cool', 'sit at ' + stake);
    assert(e.left > 14 * 60000 - 5000 && e.left <= 15 * 60000, 'the time left comes with it');
  }
  assert.strictEqual((await refusal(a, 100)).t, 'seated', 'a smaller table is open');
  assert.strictEqual((await adm('GET', 'leavers', ADMIN)).body.leavers.find(x => x.id === a.id).n, 3);
  console.log('leaves: the third pays one stake, is flagged, and 500 and above cool for 15 minutes');

  // a table of friends is not covered
  const f = await pair(3, 3, [await mk(10, 100000), await mk(10, 100000)], 500);
  const going = f.a.next(m => m.t === 'state');
  f.a.send({ t: 'start' });
  await going;
  f.b.send({ t: 'leave' });
  await sleep(600);
  assert.strictEqual(count(f.accB), 0, 'friend table leaves count nothing');
  f.a.ws.close();
  f.b.ws.close();

  // the sixth in a week cools for an hour
  const b = await mk(10, 100000);
  old(b, 5, 3600000);
  const t6 = Date.now();
  await quit(b, 500);
  assert.strictEqual(count(b), 6);
  const cb = row(b);
  assert(cb.cool_until > t6 + 59 * 60000 && cb.cool_until < Date.now() + 61 * 60000, 'an hour');
  assert.deepStrictEqual(penalties(b).map(x => x.delta), [-500]);
  console.log('leaves: the sixth cools for an hour');

  // a week old leave does not count
  const d = await mk(10, 100000);
  old(d, 4, 8 * 86400000);
  old(d, 1, 3600000);
  await quit(d, 500);
  assert.deepStrictEqual(penalties(d), [], 'two leaves in the week, so nothing to pay');
  assert.strictEqual(row(d).cool_until, 0);

  // the penalty is at most 2,500, and at most what the player has
  const g = await mk(30, 700000);
  old(g, 2, 3600000);
  await quit(g, 50000);
  assert.deepStrictEqual(penalties(g).map(x => x.delta), [-2500], 'the 50,000 table charges 2,500');
  console.log('leaves: older ones do not count, the penalty is capped at 2,500');

  // a seat gone for the window counts, once; one that is back in time counts nothing
  const h1 = await mk(4, 100000);
  const hh = await hub(h1);
  const sa = hh.next(m => m.t === 'seated');
  hh.send({ t: 'quick', stake: 100 });
  const seat1 = await sa;
  let r1 = seated(seat1);
  const s1 = await r1.next(m => m.t === 'state');
  assert(s1.pub, 'the table says it is a public one');
  r1.ws.close();
  await sleep(300);
  r1 = client('/ws/' + seat1.code);
  await r1.ready;
  r1.send({ t: 'join', token: seat1.token });
  await r1.next(m => m.t === 'joined');
  await sleep(6500);
  assert.strictEqual(count(h1), 0, 'back in time, so nothing counted');
  r1.ws.close();
  for (let i = 0; i < 60 && !count(h1); i++) await sleep(300);
  assert.strictEqual(count(h1), 1, 'gone past the window counts');
  await sleep(3000);
  assert.strictEqual(count(h1), 1, 'and only once');
  assert.strictEqual(sql('SELECT gone FROM match_seat WHERE player = ' + who(h1) + " AND code = '" + seat1.code + "'")[0].gone, 1);
  hh.ws.close();
  console.log('leaves: a seat gone for the window counts once, a quick return counts nothing');

  // the same match counted again, as when a lapsed seat comes back and presses Leave: nothing moves
  const k1 = await mk(4, 100000);
  old(k1, 2, 3600000);
  const kh = await hub(k1);
  const ks = kh.next(m => m.t === 'seated');
  kh.send({ t: 'quick', stake: 100 });
  const kseat = await ks;
  let kr = seated(kseat);
  await kr.next(m => m.t === 'state');
  kr.ws.close();
  for (let i = 0; i < 60 && !penalties(k1).length; i++) await sleep(300);
  assert.strictEqual(count(k1), 3);
  const first = row(k1);
  assert(first.cool_until > 0, 'cooling after the lapse');
  kr = client('/ws/' + kseat.code);
  await kr.ready;
  kr.send({ t: 'join', token: kseat.token });
  await kr.next(m => m.t === 'joined');
  await kr.next(m => m.t === 'state');
  kr.send({ t: 'leave' });
  await sleep(1200);
  assert.strictEqual(count(k1), 3, 'one row per match');
  assert.deepStrictEqual(penalties(k1).length, 1, 'charged once');
  assert.strictEqual(row(k1).cool_until, first.cool_until, 'the cooldown does not move');
  assert.strictEqual(sql("SELECT count(*) AS n FROM flags WHERE kind = 'leave' AND a = " + who(k1))[0].n, 1);
  assert.strictEqual(sql("SELECT count(*) AS n FROM admin_log WHERE action = 'leave' AND target = " + who(k1))[0].n, 1);
  kr.ws.close();
  kh.ws.close();
  console.log('leaves: counting the same match twice changes nothing');

  // the nightly cleanup keeps 35 days, and deleting the account takes its rows
  const T = Date.UTC(2031, 5, 21, 3, 5);
  const seed = (m, at) => sql('INSERT INTO leaves (player, match, at, code, stake, kind) VALUES (' + who(d) + ", '" + m + "', " + at + ", 'PURG', 500, 'pub')");
  seed('old', T - 36 * DAY);
  seed('new', T - 34 * DAY);
  await tick(T);
  assert.deepStrictEqual(sql("SELECT match FROM leaves WHERE code = 'PURG'").map(x => x.match), ['new']);
  assert.strictEqual((await call('DELETE', '/api/me', d)).status, 200);
  assert.strictEqual(count(d), 0, 'deleting the account deletes its leaves');
  console.log('leaves: purged after 35 days, removed with the account');
}

// a seat that lapsed but came back plays the rematch as anyone does: xp for it, and it can lapse again
async function lapseRematch() {
  const t = await seatTwo(100);
  const xp = () => sql('SELECT xp FROM players WHERE id = ' + who(t.accA))[0].xp;
  await t.ra.ready;
  await t.rb.next(m => m.t === 'state');
  const before = xp();
  t.ra.ws.close();
  for (let i = 0; i < 60 && !sql('SELECT count(*) AS n FROM leaves WHERE player = ' + who(t.accA))[0].n; i++) await sleep(300);
  assert.strictEqual(sql('SELECT count(*) AS n FROM leaves WHERE player = ' + who(t.accA))[0].n, 1, 'the lapse counted');
  const back = client('/ws/' + t.A.code);
  await back.ready;
  play(back, { finish: () => {} });
  back.send({ t: 'join', token: t.A.token });
  await within(back.next(m => m.t === 'state' && m.rm, 150000), 160000, 'match end');
  const next = [back, t.rb].map(c => c.next(m => m.t === 'state' && m.phase !== 'matchend'));
  back.send({ t: 'rematch' });
  t.rb.send({ t: 'rematch' });
  await within(Promise.all(next), 30000, 'new match');
  await within(back.next(m => m.t === 'state' && m.rm, 150000), 160000, 'second match end');
  for (let i = 0; i < 30 && xp() === before; i++) await sleep(300);
  assert(xp() > before, 'the rematch gave xp');
  console.log('lapseRematch: a seat that lapsed earns in the rematch');
  for (const c of [back, t.rb, t.a, t.b]) c.ws.close();
}

// a seat that lapsed is a counted leave: from then on it plays like one that pressed Leave, not with the safe moves of a missed turn
async function lapseStandIn() {
  const t = await seatTwo(100);
  await t.rb.next(m => m.t === 'state');
  t.ra.ws.close();
  const lapses = () => sql('SELECT count(*) AS n FROM leaves WHERE player = ' + who(t.accA))[0].n;
  for (let i = 0; i < 100 && !lapses(); i++) await sleep(300);
  assert.strictEqual(lapses(), 1, 'the lapse counted');
  const mark = t.rb.log.length;
  await within(t.offer[1], 150000, 'match end');
  const i = t.rb.st.players.findIndex(p => p.pid === t.accA.id);
  const kinds = new Set(t.rb.log.slice(mark).filter(e => e.p === i && MOVES.includes(e.k)).map(e => e.k));
  assert(['open', 'lay', 'take', 'claim'].some(k => kinds.has(k)), 'the lapsed seat plays on like a leaver, not only draws and discards: ' + [...kinds]);
  console.log('lapseStandIn: a seat that lapsed plays on as a relaxed stand-in');
  for (const c of [t.ra, t.rb, t.a, t.b]) c.ws.close();
}

// no leave from a friend table or a tournament was counted anywhere in the run
function leaveKinds() {
  const n = sql("SELECT count(*) AS n FROM leaves l JOIN match_seat m ON m.match = l.match WHERE m.kind <> 'pub'")[0].n;
  assert.strictEqual(n, 0, 'only public tables count leaves');
  console.log('leaves: none counted from friend tables or cups');
}

// a seat is kept for a player who is slow to open the table's socket, as a phone on a poor connection or a loaded browser is
async function slowJoin() {
  const acc = await guest();
  const h = await hub(acc);
  const s = h.next(m => m.t === 'seated');
  h.send({ t: 'quick', stake: 100 });
  const sat = await s;
  await sleep(600);
  const r = seated(sat);
  await within(r.next(m => m.t === 'room' || m.t === 'state'), 10000, 'the seat is still there after a slow connect');
  console.log('slowJoin: a player who connects to the table late keeps the seat');
  r.ws.close();
  h.ws.close();
}

// who may sit where: level gates on every way into a table, and what a guest may do
async function gates() {
  const need = { 100: 1, 500: 4, 2500: 10, 10000: 20, 50000: 30 };
  const acct = async (lv, signed = true) => {
    const x = await (signed ? member() : guest());
    if (signed) link(x);
    sql('UPDATE players SET level = ' + lv + ', chips = 100000000 WHERE id = ' + who(x));
    return x;
  };
  const ask = async (acc, o) => {
    const h = await hub(acc);
    const r = h.next(m => m.t === 'error' || m.t === 'seated' || m.t === 'cup' && m.buy);
    h.send(o);
    const m = await r;
    h.ws.close();
    return m;
  };
  const [h0, hello0] = await hello({ auth: (await acct(1)).auth }, m => m.t === 'hub');
  assert.deepStrictEqual([hello0.gate, hello0.cupGate, hello0.fee], [need, { 1000: 1, 5000: 10, 25000: 20 }, { 100: 5, 500: 25, 2500: 125, 10000: 700, 50000: 4000 }]);
  h0.ws.close();

  // quick play: one level short is refused with the level needed, the level itself sits
  for (const stake of [500, 2500, 10000, 50000]) {
    const no = await ask(await acct(need[stake] - 1), { t: 'quick', stake: stake });
    assert.deepStrictEqual([no.k, no.need], ['level', need[stake]], 'quick at ' + stake);
    assert.strictEqual((await ask(await acct(need[stake]), { t: 'quick', stake: stake })).t, 'seated', 'level ' + need[stake] + ' sits at ' + stake);
  }
  assert.strictEqual((await ask(await acct(1), { t: 'quick', stake: 100 })).t, 'seated');
  console.log('gates: 500 needs level 4, 2,500 level 10, 10,000 level 20, 50,000 level 30');

  // cups: 1,000 any level, 5,000 level 10, 25,000 level 20
  for (const [buy, lv] of [[1000, 1], [5000, 10], [25000, 20]]) {
    if (lv > 1) {
      const no = await ask(await acct(lv - 1), { t: 'cup', buy: buy });
      assert.deepStrictEqual([no.k, no.need], ['level', lv], 'cup ' + buy);
    }
    const h = await hub(await acct(lv));
    const ok = h.next(m => m.t === 'cup' && m.buy === buy);
    h.send({ t: 'cup', buy: buy });
    await ok;
    h.send({ t: 'cup', buy: 0 });
    h.ws.close();
  }
  console.log('gates: the 5,000 cup needs level 10, the 25,000 cup level 20');

  // a friend table takes the gate of the highest public stake at or below its own
  const made = async (acc, stake) => {
    const c = client('/ws/new');
    await c.ready;
    const r = c.next(m => m.t === 'joined' || m.t === 'error');
    c.send({ t: 'create', auth: acc.auth, players: 3, games: 3, stake: stake });
    return [await r, c];
  };
  const [no, nc] = await made(await acct(9), 3000);
  assert.deepStrictEqual([no.k, no.need], ['level', 10], 'a 3,000 table uses the 2,500 gate');
  nc.ws.close();
  const [ok, host] = await made(await acct(10), 3000);
  assert.strictEqual(ok.t, 'joined');
  const nine = await acct(9);
  const j = client('/ws/' + ok.code);
  await j.ready;
  j.send({ t: 'join', auth: nine.auth });
  const jn = await j.next(m => m.t === 'error' || m.t === 'joined');
  assert.deepStrictEqual([jn.k, jn.need], ['level', 10], 'and so does a join');
  const [low, lc] = await made(await acct(1), 90);
  assert.strictEqual(low.t, 'joined', 'under 100 any level');
  lc.ws.close();
  j.ws.close();
  host.ws.close();

  // an opened friend table: quick play meets the same gate, while the computer players are still arriving
  const [hl, hk] = [await hub(await acct(3)), await hub(await acct(4))];
  const [op, oc] = await made(await acct(4), 500);
  const opened = oc.next(m => m.t === 'room' && m.finding === 2);
  oc.send({ t: 'start' });
  await opened;
  const sitNo = hl.next(m => m.t === 'error');
  const sitOk = hk.next(m => m.t === 'seated' || m.t === 'error');
  hl.send({ t: 'quick', stake: 500 });
  hk.send({ t: 'quick', stake: 500 });
  const no2 = await sitNo;
  assert.deepStrictEqual([no2.k, no2.need], ['level', 4], 'quick play');
  assert.strictEqual((await sitOk).t, 'seated');
  for (const x of [oc, hl, hk]) x.ws.close();
  console.log('gates: friend tables and opened rooms use the gate of their stake');

  // guests: the two smallest tables, nothing above, no cups, no gifts
  const gst = () => acct(30, false);
  assert.strictEqual((await ask(await gst(), { t: 'quick', stake: 100 })).t, 'seated');
  assert.strictEqual((await ask(await gst(), { t: 'quick', stake: 500 })).t, 'seated');
  for (const stake of [2500, 10000, 50000]) assert.strictEqual((await ask(await gst(), { t: 'quick', stake: stake })).k, 'guest', 'guest at ' + stake);
  assert.strictEqual((await ask(await gst(), { t: 'cup', buy: 1000 })).k, 'guest', 'guest at a cup');
  const [gf, gc] = await made(await gst(), 100);
  assert.strictEqual(gf.k, 'guest', 'guest at a friend table with a stake');
  gc.ws.close();
  const [g0, g0c] = await made(await gst(), 0);
  assert.strictEqual(g0.k, 'guest', 'and at one for nothing');
  g0c.ws.close();
  const gg = await gst();
  const q = await quickAt(gg, 100);
  await q.first;
  const err = q.r.next(m => m.t === 'error');
  q.r.send({ t: 'gift', to: 1, k: 'tea' });
  assert.strictEqual((await err).k, 'guest', 'a guest cannot send a gift');
  assert.strictEqual(sql("SELECT count(*) AS n FROM chip_log WHERE reason = 'gift' AND player = " + who(gg))[0].n, 0);
  q.r.ws.close();
  q.h.ws.close();
  console.log('gates: guests sit at 100 and 500 only, no cups, no gifts');
}

// follows a table socket: every state with its time, the log kept as play() keeps it (unless play() has the socket), and the seat counts of the waiting view
function track(c, log = true) {
  c.states = [];
  c.rooms = [];
  c.handlers.push(m => {
    if (m.t === 'room') c.rooms.push([Date.now(), m.seats.filter(Boolean).length]);
    if (m.t !== 'state') return;
    if (log) {
      if (m.lb === 0) c.log = [];
      c.log = c.log.concat(m.log);
    }
    c.st = m;
    c.states.push([Date.now(), m]);
  });
  return c;
}

// three humans at a friend table without chips: the host and two others, none of them playing yet
async function trio() {
  const g = await pair(3, 3, undefined, 0);
  const accX = await member();
  const x = client('/ws/' + g.code);
  await x.ready;
  x.send({ t: 'join', auth: accX.auth });
  g.jx = await x.next(m => m.t === 'joined');
  return Object.assign(g, { x, accX });
}

const MOVES = ['task', 'draw', 'take', 'claim', 'open', 'lay', 'add', 'finish', 'discard'];
// what the seat of a viewer (0) did, from its log
const byMe = c => c.log.filter(e => e.p === 0 && MOVES.includes(e.k)).map(e => e.k);
const discards = c => c.log.filter(e => e.k === 'discard' && e.p === 0).length;

// a missed clock is a missed turn: the stand-in plays it with safe moves and the player keeps control; the second one in a
// row sets the seat away until the player says back
async function missedClock() {
  let g = await trio();
  const a = track(g.a);
  const fins = [played(g.b), played(g.x)];
  const first = a.next(m => m.t === 'state' && discards(a) === 1);
  a.send({ t: 'start' });
  await within(first, 30000, 'the first clock runs out');
  assert.deepStrictEqual(byMe(a), ['task', 'draw', 'discard'], 'the stand-in chose, drew from the stock and discarded');
  assert.strictEqual(a.st.auto, false, 'one missed turn does not set the seat away');
  assert(a.st.players.every(p => !p.away) && g.b.st.players.every(p => !p.away), 'and nobody sees it away');
  assert.strictEqual(a.st.turn, 1, 'the turn has passed');
  const fresh = a.next(m => m.t === 'state' && m.clock && m.clock.p === 0);
  const away = g.b.next(m => m.t === 'state' && m.players.some(p => p.away));
  const clock = (await within(fresh, 30000, 'the next clock of the seat')).clock;
  assert(clock.left > 0.8 * clock.span, 'the next turn has a full clock: ' + clock.left + ' of ' + clock.span);

  // the second missed turn in a row: away for the others, and the player's own state says so
  await within(a.next(m => m.t === 'state' && m.auto), 60000, 'the second missed turn');
  const seen = (await within(away, 60000, 'the others see it away')).players.filter(p => p.away);
  assert.deepStrictEqual(seen.map(p => p.pid), [g.accA.id]);

  // back: the seat is the player's again, and the count starts over
  const before = discards(a);
  const back = a.next(m => m.t === 'state' && !m.auto);
  const rearmed = a.next(m => m.t === 'state' && !m.auto && m.clock && m.clock.p === 0);
  a.send({ t: 'back' });
  await within(back, 5000, 'back clears away');
  const again = (await within(rearmed, 60000, 'the clock of the seat runs again')).clock;
  assert(again.left > 0.8 * again.span, 'back gives a full clock: ' + again.left + ' of ' + again.span);
  await within(a.next(m => m.t === 'state' && discards(a) > before), 60000, 'the stand-in discards again');
  assert.strictEqual(a.st.auto, false, 'after back one missed turn is not away');
  await within(a.next(m => m.t === 'state' && m.auto), 60000, 'away again after two more');
  console.log('missedClock: a missed turn is played safely, the second in a row sets the seat away, back hands it over');

  // the whole match with the player idle: nothing is claimed, taken, opened or laid for them
  const end = a.next(m => m.t === 'state' && m.phase === 'matchend');
  await within(Promise.all([...fins, end]), 180000, 'the match ends');
  assert(a.states.every(([, m]) => m.players[0].claims === 0), 'claims stay 0');
  assert(byMe(a).every(k => ['task', 'draw', 'discard'].includes(k)), 'only tasks, draws and discards: ' + [...new Set(byMe(a))]);
  for (const c of [g.a, g.b, g.x]) c.ws.close();
  console.log('missedClock: a whole match with the player idle leaves no claim, take or meld');

  // a legal act between two missed turns resets the count
  g = await trio();
  const idle = track(g.a);
  const fins2 = [played(g.b), played(g.x)];
  let own = 0;
  let key = '';
  let sent = '';
  idle.handlers.push(m => {
    if (m.t !== 'state' || m.turn !== 0 || m.phase === 'claim' || m.phase === 'gameend' || m.phase === 'matchend') return;
    const k = m.gameNo + ':' + m.turns;
    if (k !== key) {
      key = k;
      own++;
    }
    if (own !== 2 || sent === k + m.phase) return;
    sent = k + m.phase;
    if (m.phase === 'choose') idle.send({ t: 'act', a: 'choose', id: m.tasksLeft[0] });
    else if (m.phase === 'draw') idle.send({ t: 'act', a: 'draw' });
    else idle.send({ t: 'act', a: 'discard', id: m.players[0].hand[0] });
  });
  const third = idle.next(m => m.t === 'state' && discards(idle) === 3);
  idle.send({ t: 'start' });
  await within(third, 90000, 'three discards');
  assert.strictEqual(idle.st.auto, false, 'a missed turn after a turn of its own is only the first');
  await within(idle.next(m => m.t === 'state' && m.auto), 90000, 'the next missed turn');
  assert.strictEqual(discards(idle), 3, 'the one after it is the second in a row');
  for (const c of [g.a, g.b, g.x]) c.ws.close();
  await Promise.all(fins2.map(p => p.catch(() => {})));
  console.log('missedClock: a legal act resets the count of missed turns');

  // a lost connection: back before any move nothing shows; later the stand-in plays and the seat is away until back
  g = await trio();
  const host = track(g.a);
  const fin3 = played(g.b);
  const started = g.x.next(m => m.t === 'state');
  host.send({ t: 'start' });
  await within(started, 20000, 'the match starts');
  g.x.ws.close();
  const x2 = track(client('/ws/' + g.code));
  await x2.ready;
  const calm = host.next(m => m.t === 'state' && m.players.every(p => !p.away));
  const joined = x2.next(m => m.t === 'state');
  x2.send({ t: 'join', token: g.jx.token });
  assert.strictEqual((await within(joined, 10000, 'the seat comes back')).auto, false, 'a quick return before any move is silent');
  await within(calm, 10000, 'and the others see nobody away');
  assert(!host.log.some(e => e.p === 2 && MOVES.includes(e.k)), 'nothing was played for the seat');
  const drawn = host.next(m => m.t === 'state' && host.log.some(e => e.k === 'draw' && e.p === 2));
  x2.ws.close();
  await within(drawn, 60000, 'the stand-in plays for the seat that is gone');
  const x3 = track(client('/ws/' + g.code));
  await x3.ready;
  const found = x3.next(m => m.t === 'state');
  x3.send({ t: 'join', token: g.jx.token });
  assert.strictEqual((await within(found, 10000, 'the seat comes back again')).auto, true, 'after a move of the stand-in the player finds the seat away');
  const cleared = x3.next(m => m.t === 'state' && !m.auto);
  x3.send({ t: 'back' });
  await within(cleared, 5000, 'back clears it');
  for (const c of [g.a, g.b, x3]) c.ws.close();
  await fin3.catch(() => {});
  console.log('missedClock: a lost connection becomes away only after a stand-in move, and back clears it');
}

// A public table fills inside one window that ends 4 to 8 seconds after the first sit and starts then; somebody of the region looking
// at the lobby stretches it, up to 15 seconds. The tables are made with a window 25 times longer, so a few hundred ms of delay is small.
async function startWindow() {
  const K = 0.02 * 25;
  // a region nobody else uses, so no sleeping lobby socket of another section stretches the window
  const player = () => from('JP', 'AS');
  const sit = async acc => {
    const h = await hub(acc);
    const s = h.next(m => m.t === 'seated');
    h.send({ t: 'quick', stake: 100, scale: 25 });
    const m = await s;
    hubs.push(h);
    return { h, m, at: Date.now() };
  };
  const done = [];
  const hubs = [];
  const join = s => {
    const r = track(seated(s.m), false);
    done.push(played(r));
    return r;
  };
  // the first state of a table, which may have come already
  const to = async r => {
    if (!r.states.length) await within(r.next(m => m.t === 'state'), 30000, 'the table starts');
    return r.states[0][1];
  };

  // alone: a persona every 1 to 2 s, never in the last seat, and the match starts when the window ends
  const A = await sit(await player());
  const ra = join(A);
  await to(ra);
  const at = n => ra.rooms.find(x => x[1] === n);
  assert.deepStrictEqual(ra.rooms.map(x => x[1]).filter((n, i, all) => !i || n !== all[i - 1]), [1, 2, 3, 4], 'one seat at a time: ' + JSON.stringify(ra.rooms.map(x => [x[0] - A.at, x[1]])));
  for (const n of [2, 3]) {
    const gap = at(n)[0] - (n === 2 ? A.at : at(2)[0]);
    assert(gap >= 1000 * K - 150 && gap <= 2000 * K + 600, 'persona ' + (n - 1) + ' comes 1 to 2 s on: ' + gap + ' ms');
  }
  const end = at(4)[0] - A.at;
  assert(end >= 4000 * K - 400 && end <= 8000 * K + 600, 'the last seat is filled when the window ends, 4 to 8 s: ' + end + ' ms');
  assert(ra.states[0][0] >= at(4)[0], 'and the match starts after it');
  console.log('startWindow: a lone player starts 4 to 8 s after sitting, the last seat filled at the end');

  // a second person inside the window sits at the same table, with no retry
  const B1 = await sit(await player());
  const rb1 = join(B1);
  const B2 = await sit(await player());
  assert.strictEqual(B2.m.code, B1.m.code, 'the second player gets the same table');
  const rb2 = join(B2);
  const st = await to(rb1);
  assert.strictEqual(st.players.filter(p => p.pid && personaIds([p.pid]) === 0).length, 2, 'two people');
  assert.strictEqual(st.players.filter(p => p.pid && personaIds([p.pid]) === 1).length, 2, 'and two computer players');
  await to(rb2);
  console.log('startWindow: a second player inside the window gets the same table');

  // somebody looking at the lobby: the start waits up to 15 s
  const L = await hub(await player());
  hubs.push(L);
  const C = await sit(await player());
  const rc = join(C);
  await to(rc);
  const late = rc.states[0][0] - C.at;
  assert(late >= 15000 * K - 600 && late <= 15000 * K + 3500, 'the window is stretched to 15 s: ' + late + ' ms');
  console.log('startWindow: a player in the lobby stretches the window up to 15 s');

  // and that player may take the last seat while it waits: the table starts at once
  const L2 = await player();
  const hl = await hub(L2);
  hubs.push(hl);
  const D = await sit(await player());
  const rd = join(D);
  await sleep(8000 * K + 700);
  assert.strictEqual(rd.states.length, 0, 'still waiting after the longest plain window');
  assert.strictEqual(rd.rooms[rd.rooms.length - 1][1], 3, 'with the last seat open');
  const t1 = Date.now();
  const ss = hl.next(m => m.t === 'seated');
  hl.send({ t: 'quick', stake: 100, scale: 25 });
  const M = await ss;
  assert.strictEqual(M.code, D.m.code, 'the player of the lobby takes the open seat');
  const r2 = join({ m: M });
  await to(rd);
  assert(rd.states[0][0] - t1 < 2500, 'and the table starts when it is full: ' + (rd.states[0][0] - t1) + ' ms');
  assert(rd.states[0][0] - D.at < 15000 * K - 500, 'before the 15 s');
  await to(r2);
  console.log('startWindow: the last seat stays open for a person until the window ends');
  await within(Promise.all(done), 240000, 'the matches end');
  for (const h of hubs) h.ws.close();
  await sleep(500);
}

// a tournament that is cancelled gives each buy-in back once, to everyone who paid it, knocked out or not; the humans only sit and
// miss their clocks, so some are knocked out in the first round
async function cupAbort() {
  const t0 = Date.now();
  const buy = 1000;
  // one withdraws before the start and so never pays
  const w = link(await guest());
  const hw = await hub(w);
  const reg = hw.next(m => m.t === 'cup' && m.buy === buy);
  hw.send({ t: 'cup', buy: buy });
  await reg;
  const out = hw.next(m => m.t === 'cup' && m.buy === 0);
  hw.send({ t: 'cup', buy: 0 });
  await out;
  const hs = [];
  for (let i = 0; i < 4; i++) {
    const acc = link(await guest());
    const h = await hub(acc);
    const x = { acc, h, msgs: [], rooms: [] };
    x.off = h.next(m => m.t === 'error' && m.k === 'cupoff');
    h.handlers.push(m => {
      x.msgs.push(m);
      if (m.t !== 'seated' || !m.cup) return;
      for (const r of x.rooms) r.ws.close();
      x.rooms = [seated(m)];
    });
    hs.push(x);
  }
  for (const x of hs) {
    x.h.send({ t: 'cup', buy: buy });
    await sleep(20);
  }
  // both first-round tables deal, then every table that tries to deal fails: the final cannot be seated
  for (let i = 0; i < 400 && sql("SELECT count(*) AS n FROM match_seat WHERE kind = 'cup' AND at >= " + t0)[0].n < 8; i++) await sleep(50);
  assert.strictEqual(sql("SELECT count(*) AS n FROM match_seat WHERE kind = 'cup' AND at >= " + t0)[0].n, 8, 'the first round is dealt: ' + JSON.stringify(hs.map(x => x.msgs.map(m => m.t + (m.k || '') + (m.n || '')))) + ' personas ' + JSON.stringify(sql('SELECT busy IS NULL AS free, count(*) AS n FROM personas GROUP BY 1')));
  // the first abort fails on every refund, as when the database is down, and is tried again until it works
  sql("CREATE TRIGGER no_back BEFORE INSERT ON chip_log WHEN NEW.ref LIKE '%:back' BEGIN SELECT RAISE(ABORT, 'down'); END");
  breakDeal({ kind: 'cup', n: 99, seat: 0 });
  await sleep(3000);
  assert(hs.every(x => !cupIn(x.acc).some(r => r.ref.endsWith(':back')) && !x.msgs.some(m => m.t === 'error' && m.k === 'cupoff')), 'nothing is refunded while the abort fails');
  sql('DROP TRIGGER no_back');
  await within(Promise.all(hs.map(x => x.off)), 400000, 'the tournament is cancelled');
  mendDeal();
  await sleep(1500);
  const id = cupIn(hs[0].acc)[0].ref.split(':')[0];
  let knocked = 0;
  for (const x of hs) {
    const rows = cupIn(x.acc);
    assert.deepStrictEqual(rows.map(r => [r.delta, r.ref]), [[-buy, id + ':in'], [buy, id + ':back']], 'one buy-in and one refund');
    assert.strictEqual((await call('GET', '/api/me', x.acc)).body.chips, 5000);
    if (x.msgs.some(m => m.t === 'cupout')) knocked++;
  }
  assert(knocked > 0, 'a human who was knocked out is among those refunded');
  assert.strictEqual(cupIn(w).length, 0, 'the player who withdrew paid and got nothing');
  assert.strictEqual(sql("SELECT count(*) AS n FROM chip_log WHERE ref = '" + id + ":back'")[0].n, 4, 'nobody was refunded twice');
  for (let i = 0; i < 100 && sql("SELECT count(*) AS n FROM personas WHERE busy = '" + id + "'")[0].n; i++) await sleep(100);
  assert.strictEqual(sql("SELECT count(*) AS n FROM personas WHERE busy = '" + id + "'")[0].n, 0, 'the computer players are free');
  console.log('cupAbort: all four buy-ins came back once after repeated aborts (' + knocked + ' of them from players who were out), nothing for the one who withdrew');
  for (const x of hs) {
    for (const r of x.rooms) r.ws.close();
    x.h.ws.close();
  }
  hw.ws.close();
}

// ---- chips for sale: where the player is, the store's age answer, debt, the places chips may go, packs, 72 hours, deleted accounts ----

// an adult with an Apple identity whose last call came from this country (and US state)
async function buyer(c = 'CA', r) {
  const acc = await member();
  await call('GET', '/api/me', acc, undefined, undefined, where(c, r));
  return acc;
}
const row = acc => sql('SELECT * FROM players WHERE id = ' + who(acc))[0];
const logSum = acc => sql('SELECT coalesce(sum(delta), 0) AS n FROM chip_log WHERE player = ' + who(acc))[0].n;
// chips lost at a table: the balance and the log move together
function lose(acc, n) {
  sql('UPDATE players SET chips = chips - ' + n + ' WHERE id = ' + who(acc));
  sql('INSERT INTO chip_log (player, delta, reason, at, ref) VALUES (' + who(acc) + ', -' + n + ", 'escrow', " + Date.now() + ", 'lose:" + crypto.randomBytes(4).toString('hex') + "')");
}
const checkOf = (acc, product, c) => call('POST', '/api/shop/check', acc, { product: product }, undefined, c || where('CA'));
const buy = (acc, n, tx, more) => hook(event('NON_RENEWING_PURCHASE', acc, CHIP(n), tx, Object.assign({ environment: 'PRODUCTION', store: 'APP_STORE', original_transaction_id: 'o-' + tx }, more)));
const refundOf = (acc, n, tx) => hook(event('CANCELLATION', acc, CHIP(n), tx, { cancel_reason: 'CUSTOMER_SUPPORT', environment: 'PRODUCTION' }));
const flagsOf = tx => sql("SELECT kind, a, x, y, note, cleared FROM flags WHERE b = '" + tx + "' ORDER BY id");
const accounted = acc => assert.strictEqual(logSum(acc), row(acc).chips - row(acc).debt, 'the log adds up to the balance less the debt');

async function signalSec() {
  const a = await buyer();
  const sig = (acc, b) => call('POST', '/api/signal', acc, b);
  const ask = async acc => (await checkOf(acc, CHIP(8000))).body;
  assert.deepStrictEqual(await ask(a), { ok: true });
  assert.strictEqual((await sig(a, { range: 'maybe' })).status, 400);
  assert.strictEqual((await sig(a, {})).status, 400);
  assert.strictEqual((await call('POST', '/api/signal', null, { range: 'minor' })).status, 401);
  assert.strictEqual((await sig(a, { range: 'adult', source: 'apple' })).status, 200);
  assert.strictEqual(row(a).signal, null, 'an answer of 18 or over is not kept');
  assert.deepStrictEqual(await ask(a), { ok: true });

  // under 18 closes the packs for an adult date of birth, and stays
  assert.strictEqual((await sig(a, { range: 'minor', source: 'apple' })).status, 200);
  const first = row(a);
  assert.deepStrictEqual([first.signal, first.signal_src, first.signal_at > 0], ['minor', 'apple', true]);
  assert.deepStrictEqual(await ask(a), { ok: false, reason: 'minor' });
  assert.strictEqual((await shopOf(a)).chips, false);
  assert.deepStrictEqual((await checkOf(a, PACK(500))).body, { ok: true }, 'tokens stay open to a minor');
  assert.deepStrictEqual((await checkOf(a, VIP)).body, { ok: true }, 'and VIP');
  await sleep(5);
  assert.strictEqual((await sig(a, { range: 'adult' })).status, 200);
  assert.strictEqual((await sig(a, { range: 'minor', source: 'google' })).status, 200);
  assert.deepStrictEqual([row(a).signal, row(a).signal_src, row(a).signal_at], ['minor', 'apple', first.signal_at], 'a later answer cannot clear or change it');
  assert.deepStrictEqual(await ask(a), { ok: false, reason: 'minor' });
  assert.strictEqual((await buy(a, 8000, 'sig-0')).status, 200);
  assert.strictEqual(row(a).chips, 5000, 'a pack bought on such an account gives nothing');

  // only the admin clears it, with a reason, and it is logged
  const clear = (id, reason) => adm('POST', 'signal', ADMIN, { id: id, reason: reason }, addr());
  assert.deepStrictEqual([(await clear(a.id)).status, (await clear(a.id, '  ')).status], [400, 400]);
  assert.strictEqual((await clear('0'.repeat(32), 'x')).status, 404);
  assert.strictEqual((await adm('POST', 'signal', null, { id: a.id, reason: 'x' }, addr())).status, 401);
  assert.strictEqual((await clear(a.id, 'a parent wrote in')).status, 200);
  assert.deepStrictEqual([row(a).signal, row(a).signal_at, row(a).signal_src], [null, null, null]);
  assert.deepStrictEqual(await ask(a), { ok: true });
  assert.strictEqual((await clear(a.id, 'again')).status, 409, 'nothing left to clear');
  assert.deepStrictEqual(JSON.parse(sql("SELECT detail FROM admin_log WHERE action = 'signal' AND target = " + who(a))[0].detail), { cleared: 'minor', reason: 'a parent wrote in' });

  // an adult answer opens nothing for a minor date of birth
  const m = await buyer();
  sql('UPDATE players SET born = ' + "'" + bornAge(15) + "'" + ' WHERE id = ' + who(m));
  assert.deepStrictEqual(await ask(m), { ok: false, reason: 'minor' });
  assert.strictEqual((await sig(m, { range: 'adult', source: 'apple' })).status, 200);
  assert.deepStrictEqual([await ask(m), row(m).signal], [{ ok: false, reason: 'minor' }, null]);

  // support changing the date of birth after a purchase shuts the packs, before any purchase it does not
  const mv = (acc, born) => adm('POST', 'born', ADMIN, { id: acc.id, born: born, reason: 'a typo' }, addr());
  const c = await buyer();
  assert.strictEqual((await buy(c, 8000, 'sig-1')).status, 200);
  assert.strictEqual((await mv(c, BORN)).status, 200);
  assert.strictEqual(row(c).born_moved, null, 'the same date changes nothing');
  assert.strictEqual((await mv(c, '1985-05-05')).status, 200);
  assert.strictEqual(row(c).born_moved, 1);
  assert.deepStrictEqual(await ask(c), { ok: false, reason: 'minor' });
  assert.strictEqual((await buy(c, 8000, 'sig-2')).status, 200);
  assert.strictEqual(row(c).chips, 13000, 'and the next pack gives nothing');
  const d = await buyer();
  assert.strictEqual((await mv(d, '1985-05-05')).status, 200);
  assert.deepStrictEqual([row(d).born_moved, await ask(d)], [null, { ok: true }]);
  // a refused pack is no purchase for this, and the admin list tells it apart
  const e = await buyer('US', 'WA');
  assert.strictEqual((await buy(e, 8000, 'sig-3')).status, 200);
  assert.strictEqual((await mv(e, '1985-05-05')).status, 200);
  assert.strictEqual(row(e).born_moved, null, 'a refused pack does not count as a purchase');
  assert.deepStrictEqual((await adm('GET', 'player?id=' + e.id, ADMIN, undefined, addr())).body.purchases.map(x => [x.tx, x.refused]), [['sig-3', 1]], 'the admin list shows it as refused');
  console.log('signal: an under-18 answer closes packs until support clears it, an adult answer opens nothing, a moved date of birth closes them');
}

async function debtSec() {
  const a = await buyer();
  lose(a, 4400);
  assert.strictEqual((await buy(a, 8000, 'd-1')).status, 200);
  assert.strictEqual(row(a).chips, 8600);
  lose(a, 8300);
  assert.strictEqual((await refundOf(a, 8000, 'd-1')).status, 200);
  let r = row(a);
  assert.deepStrictEqual([r.chips, r.debt, r.refunds], [0, 7700, 1], 'a refund larger than the balance leaves nothing and the rest owed');
  assert.deepStrictEqual(flagsOf('d-1'), [{ kind: 'refund', a: a.id, x: 8000, y: 7700, note: null, cleared: null }], 'a flag with the debt left');
  assert.strictEqual(sql("SELECT refunded FROM purchases WHERE tx = 'd-1'")[0].refunded, 1);
  assert.deepStrictEqual(sql("SELECT delta, reason FROM chip_log WHERE ref = 'refund:d-1'"), [{ delta: -8000, reason: 'refund' }], 'the whole pack is in the log');
  await refundOf(a, 8000, 'd-1');
  r = row(a);
  assert.deepStrictEqual([r.chips, r.debt, r.refunds, flagsOf('d-1').length], [0, 7700, 1, 1], 'a repeated refund counts once');
  accounted(a);
  assert.strictEqual((await call('GET', '/api/me', a)).body.debt, 7700);
  assert.deepStrictEqual([(await call('POST', '/api/bailout', a)).status, (await call('POST', '/api/bailout', a)).body.error], [409, 'debt'], 'no bailout under a debt');

  // every credit repays first, and the log keeps the whole amount
  const reward = (await call('GET', '/api/me', a)).body.daily.reward;
  assert.strictEqual((await call('POST', '/api/daily', a)).status, 200);
  r = row(a);
  assert.deepStrictEqual([r.chips, r.debt], [0, 7700 - reward], 'the daily bonus repays first');
  assert.strictEqual(sql("SELECT delta FROM chip_log WHERE player = " + who(a) + " AND reason = 'daily'")[0].delta, reward);
  assert.strictEqual((await adm('POST', 'balance', ADMIN, { id: a.id, delta: 1000, ref: 'dbt1' }, addr())).status, 200);
  assert.deepStrictEqual([row(a).chips, row(a).debt], [0, 7700 - reward - 1000], 'so does a correction from the admin page');
  const left = row(a).debt;
  assert.strictEqual((await buy(a, 8000, 'd-2')).status, 200);
  r = row(a);
  assert.deepStrictEqual([r.chips, r.debt], [8000 - left, 0], 'a chip pack repays the debt first');
  accounted(a);

  // owing again with two refunds: chips are shut but a debt can still be cleared by support
  lose(a, row(a).chips);
  await refundOf(a, 8000, 'd-2');
  r = row(a);
  assert.deepStrictEqual([r.chips, r.debt, r.refunds], [0, 8000, 2]);
  const clear = b => adm('POST', 'balance', ADMIN, Object.assign({ id: a.id, clearDebt: true, ref: 'clr1' }, b), addr());
  assert.strictEqual((await clear({})).status, 400, 'clearing needs a reason');
  assert.strictEqual((await clear({ reason: 'goodwill' })).status, 200);
  assert.deepStrictEqual([row(a).chips, row(a).debt], [0, 0]);
  assert.strictEqual((await clear({ reason: 'goodwill' })).status, 409, 'nothing left to clear');
  assert.deepStrictEqual(JSON.parse(sql("SELECT detail FROM admin_log WHERE action = 'cleardebt' AND target = " + who(a))[0].detail), { debt: 8000, ref: 'admin:clr1', reason: 'goodwill' });
  accounted(a);

  // a reversed refund pays the chips back, the debt first, and does not count
  const b = await buyer();
  await buy(b, 8000, 'd-3');
  lose(b, 12500);
  await refundOf(b, 8000, 'd-3');
  assert.deepStrictEqual([row(b).chips, row(b).debt, row(b).refunds], [0, 7500, 1]);
  assert.strictEqual((await hook(event('REFUND_REVERSED', b, CHIP(8000), 'd-3', { environment: 'PRODUCTION' }))).status, 200);
  r = row(b);
  assert.deepStrictEqual([r.chips, r.debt, r.refunds], [500, 0, 0]);
  assert.deepStrictEqual([flagsOf('d-3')[0].cleared > 0, sql("SELECT refunded FROM purchases WHERE tx = 'd-3'")[0].refunded], [true, 0]);
  await hook(event('REFUND_REVERSED', b, CHIP(8000), 'd-3', { environment: 'PRODUCTION' }));
  assert.deepStrictEqual([row(b).chips, row(b).debt, row(b).refunds], [500, 0, 0], 'a repeat changes nothing');
  accounted(b);

  // a refund that comes first blocks the grant
  const e = await buyer();
  assert.strictEqual((await refundOf(e, 8000, 'd-4')).status, 200);
  await buy(e, 8000, 'd-4');
  assert.deepStrictEqual([row(e).chips, row(e).refunds, sql("SELECT refunded FROM purchases WHERE tx = 'd-4'")[0].refunded], [5000, 0, 1]);

  // a wipe takes sandbox chips back through the same path: what was spent is owed
  const s = await buyer();
  await buy(s, 8000, 'd-5', { environment: 'SANDBOX' });
  lose(s, 12000);
  assert.strictEqual((await adm('POST', 'wipe', ADMIN, { id: s.id, confirm: true }, addr())).body.chips, 8000);
  assert.deepStrictEqual([row(s).chips, row(s).debt, row(s).refunds], [0, 7000, 0], 'a wipe is no refund');
  accounted(s);
  console.log('debt: a refund leaves what cannot be taken as debt, every credit repays it first, support clears it, a reversal repays and does not count');
}

async function stakesSec() {
  const mk = async () => link(await buyer());
  const make = async (acc, stake, extra) => {
    const c = client('/ws/new');
    await c.ready;
    const r = c.next(m => m.t === 'joined' || m.t === 'error');
    c.send(Object.assign({ t: 'create', auth: acc.auth, players: 3, games: 3, stake: stake }, extra));
    const x = await r;
    c.ws.close();
    return x;
  };
  const future = Date.now() + 3600000;
  const debtor = await mk();
  sql('UPDATE players SET chips = 0, debt = 5000 WHERE id = ' + who(debtor));
  const f = await mk();
  assert.strictEqual((await buy(f, 8000, 'st-1')).status, 200);
  lose(f, 11500);
  assert.deepStrictEqual([row(f).chips, row(f).fresh], [1500, 8000]);

  // create: a debt shuts even a table for nothing, bought chips shut a stake
  assert.strictEqual((await make(debtor, 0)).k, 'debt');
  assert.strictEqual((await make(debtor, 100)).k, 'debt');
  assert.strictEqual((await make(f, 100)).k, 'fresh', 'chips bought in the last 72 hours stay off friend tables with a stake');
  assert.strictEqual((await make(f, 0)).t, 'joined', 'a table for nothing is open to them');

  // join
  const host = await mk();
  const hc = client('/ws/new');
  await hc.ready;
  hc.send({ t: 'create', auth: host.auth, players: 3, games: 3, stake: 100 });
  const hj = await hc.next(m => m.t === 'joined');
  const enter = async acc => {
    const c = client('/ws/' + hj.code);
    await c.ready;
    const e = c.next(m => m.t === 'error' || m.t === 'joined');
    c.send({ t: 'join', auth: acc.auth, pass: true });
    const m = await e;
    c.ws.close();
    return m.k || m.t;
  };
  assert.deepStrictEqual([await enter(debtor), await enter(f)], ['debt', 'fresh'], 'joining is refused the same way');
  hc.ws.close();

  // invite: the inviter hears no from a friend who cannot sit
  const g = await pair(5, 5);
  const [n] = [link(await member())];
  await befriend(g.accA, debtor);
  await befriend(g.accA, f);
  await befriend(g.accA, n);
  const hn = await hub(n);
  const invite = async to => {
    await sleep(2300);
    const sent = g.a.next(m => m.t === 'sent' && m.to === to.id);
    g.a.send({ t: 'invite', to: to.id });
    return (await sent).ok;
  };
  assert.deepStrictEqual([await invite(debtor), await invite(f), await invite(n)], [false, false, true], 'a debtor and a holder of fresh chips are not invited, a free friend is');
  hn.ws.close();
  g.a.ws.close();
  g.b.ws.close();

  // quick play: a public table takes bought chips, a debt shuts it
  const hd = await hub(debtor);
  const no = hd.next(m => m.t === 'error');
  hd.send({ t: 'quick', stake: 100 });
  assert.strictEqual((await no).k, 'debt');
  hd.ws.close();
  const hf = await hub(f);
  const sat = hf.next(m => m.t === 'seated' || m.t === 'error');
  hf.send({ t: 'quick', stake: 100 });
  assert.strictEqual((await sat).t, 'seated', 'public tables are not covered by the 72 hours');
  hf.ws.close();

  // opening a friend table at a public stake needs every seated player to take it
  const [ho] = [await mk()];
  sql('UPDATE players SET fresh = 5000, fresh_until = ' + future + ' WHERE id = ' + who(ho));
  const oc = client('/ws/new');
  await oc.ready;
  oc.send({ t: 'create', auth: ho.auth, players: 3, games: 3, stake: 0 });
  await oc.next(m => m.t === 'joined');
  const seatErr = oc.next(m => m.t === 'error');
  oc.send({ t: 'start', stake: 100 });
  assert.strictEqual((await seatErr).k, 'stakeSeat', 'a seated player with fresh chips blocks the stake');
  sql('UPDATE players SET fresh = 0, fresh_until = NULL WHERE id = ' + who(ho));
  const opened = oc.next(m => m.t === 'room' && m.stake === 100);
  oc.send({ t: 'start', stake: 100 });
  await opened;
  oc.ws.close();

  // the deal: a seat that can no longer pay when the table starts is replaced and pays nothing
  for (const [name, hurt] of [['debt', 'chips = 0, debt = 3000'], ['fresh', 'fresh = 4800, fresh_until = ' + future]]) {
    const t = await pair(3, 3);
    sql('UPDATE players SET ' + hurt + ' WHERE id = ' + who(t.accB));
    const dealt = t.a.next(m => m.t === 'state');
    t.a.send({ t: 'start' });
    await dealt;
    assert.deepStrictEqual([escrows(t.accA).length, escrows(t.accB).length, fees(t.accB).length], [1, 0, 0], 'the deal takes nothing from a seat with ' + name);
    t.a.ws.close();
    t.b.ws.close();
  }

  // a rematch is refused the same way; the window is too short to stop for a database call, so the account is changed while the match runs
  for (const [name, hurt, k] of [['debt', 'debt = 2000', 'debt'], ['fresh', 'fresh = 4700, fresh_until = ' + future, 'fresh']]) {
    const t = await pair(3, 3);
    const offer = [t.a, t.b].map(c => c.next(m => m.t === 'state' && m.rm));
    for (const c of [t.a, t.b]) play(c, { finish: () => {} });
    const dealt = t.a.next(m => m.t === 'state');
    t.a.send({ t: 'start' });
    await dealt;
    sql('UPDATE players SET ' + hurt + ' WHERE id = ' + who(t.accB));
    await within(Promise.all(offer), 180000, 'match end');
    const e = t.b.next(m => m.t === 'error' && (m.k === k || m.k === 'poor'));
    t.b.send({ t: 'rematch' });
    assert.strictEqual((await e).k, k, 'a rematch is refused for ' + name);
    t.a.ws.close();
    t.b.ws.close();
  }

  // the pure rule
  const p = o => Object.assign({ chips: 5000, debt: 0, fresh: 0, fresh_until: null }, o);
  assert.deepStrictEqual(canStake(p({ debt: 1, chips: 0 }), 0, 'friend'), { k: 'debt' });
  assert.deepStrictEqual(canStake(p({ debt: 1, chips: 0 }), 5000, 'cup'), { k: 'debt' });
  assert.deepStrictEqual(canStake(p({ chips: 900 }), 100, 'pub'), { k: 'poor' });
  assert.strictEqual(canStake(p({ chips: 1000, fresh: 9000, fresh_until: future }), 100, 'pub'), null);
  assert.strictEqual(canStake(p({ chips: 1000, fresh: 9000, fresh_until: future }), 1000, 'cup'), null);
  assert.strictEqual(canStake(p({ chips: 1000, fresh: 9000, fresh_until: future }), 0, 'friend'), null);
  assert.strictEqual(canStake(p({ chips: 1000, fresh: 9000, fresh_until: Date.now() - 1 }), 100, 'friend'), null);
  assert.deepStrictEqual(canStake(p({ chips: 1000, fresh: 1, fresh_until: future }), 100, 'friend'), { k: 'fresh', until: future });
  console.log('stakes: create, join, invite, quick, opening, the deal and a rematch all refuse a debt and, at friend tables, bought chips');
}

async function chipsSec(rc) {
  const reason = async (acc, c) => (await checkOf(acc, CHIP(8000), c)).body;
  // the check, for each reason it can close on
  assert.strictEqual((await call('POST', '/api/shop/check', null, { product: CHIP(8000) })).status, 401);
  assert.strictEqual((await checkOf(await buyer(), CHIP(81))).status, 400);
  assert.deepStrictEqual(await reason(await guest()), { ok: false, reason: 'guest' });
  const kid = await buyer();
  sql("UPDATE players SET born = '" + bornAge(15) + "' WHERE id = " + who(kid));
  assert.deepStrictEqual(await reason(kid), { ok: false, reason: 'minor' });
  assert.deepStrictEqual(await reason(await buyer('US', 'WA'), where('US', 'WA')), { ok: false, reason: 'closed' });
  assert.deepStrictEqual(await reason(await buyer('US', 'KY'), where('US', 'KY')), { ok: false, reason: 'closed' });
  assert.deepStrictEqual(await reason(await buyer('US'), where('US')), { ok: false, reason: 'closed' }, 'a US address with no state');
  assert.deepStrictEqual(await reason(await member(), {}), { ok: false, reason: 'closed' }, 'no place yet');
  const tx = await buyer('US', 'TX');
  assert.deepStrictEqual(await reason(tx), { ok: true });
  assert.deepStrictEqual(await reason(tx, where('US', 'WA')), { ok: false, reason: 'closed' }, 'the place of this very call counts');
  assert.deepStrictEqual(await reason(tx, where('US', 'TX')), { ok: true });
  const ok = await buyer();
  const stamps = () => sql('SELECT count(*) AS n FROM shop_ok WHERE player = ' + who(ok))[0].n;
  await reason(ok);
  await checkOf(ok, PACK(500));
  assert.strictEqual(stamps(), 2, 'a confirmation is written for each check that passes');
  assert.strictEqual(sql('SELECT count(*) AS n FROM shop_ok WHERE player = ' + who(kid))[0].n, 0, 'and none for one that fails');
  assert.strictEqual((await checkOf(await guest(), PACK(500))).body.reason, 'guest', 'a guest signs in before buying anything');
  console.log('chips: the check answers each reason');

  // a pack credits once, whether the webhook or the sync brings it
  const b = await buyer();
  await checkOf(b, CHIP(50000));
  assert.strictEqual((await buy(b, 50000, 'ch-1')).status, 200);
  const near = (v, ms) => assert(Math.abs(v - (Date.now() + ms)) < 120000, 'time ' + v);
  let r = row(b);
  assert.deepStrictEqual([r.chips, r.debt, r.fresh], [55000, 0, 50000]);
  near(r.fresh_until, 72 * 3600000);
  assert.strictEqual((await shopOf(b)).tokens, 0, 'no tokens come with chips');
  assert.deepStrictEqual(sql('SELECT delta, reason, ref, env FROM chip_log WHERE player = ' + who(b) + " AND reason = 'purchase'"), [{ delta: 50000, reason: 'purchase', ref: 'buy:ch-1', env: 'PRODUCTION' }]);
  const pr = sql("SELECT kind, chips, store, orig, tokens, agreed, refunded, product FROM purchases WHERE tx = 'ch-1'")[0];
  assert.deepStrictEqual([pr.kind, pr.chips, pr.store, pr.orig, pr.tokens, pr.refunded, pr.product], ['chips', 50000, 'APP_STORE', 'o-ch-1', 0, 0, CHIP(50000)]);
  near(pr.agreed, 0);
  await buy(b, 50000, 'ch-1');
  assert.strictEqual(row(b).chips, 55000, 'the same transaction is credited once');
  rc.subs[b.id] = { [CHIP(50000)]: [{ id: 'x', store_transaction_id: 'ch-1', is_sandbox: false }, { id: 'y', store_transaction_id: 'ch-2', is_sandbox: false }] };
  assert.strictEqual((await call('POST', '/api/shop/sync', b)).status, 200);
  assert.deepStrictEqual([row(b).chips, row(b).fresh], [105000, 100000], 'the sync adds the one the webhook never delivered, and not the one it did');
  assert.strictEqual(sql("SELECT agreed FROM purchases WHERE tx = 'ch-2'")[0].agreed > 0, true);
  await buy(b, 50000, 'ch-2');
  assert.strictEqual(row(b).chips, 105000, 'and the webhook after it adds nothing');
  const seen = (await call('GET', '/api/purchases', b)).body.purchases;
  assert.deepStrictEqual(seen.map(x => x.product).sort(), [CHIP(50000), CHIP(50000)], 'the parent view lists the chip rows');
  accounted(b);
  const bare = await buyer();
  await buy(bare, 8000, 'ch-3');
  assert.strictEqual(sql("SELECT agreed FROM purchases WHERE tx = 'ch-3'")[0].agreed, null, 'no check before it, no confirmation');
  console.log('chips: a pack credits once by webhook, sync or both, with no tokens, and the check time is kept');

  // a pack for someone who may not have one: nothing, a flag, and Google's is refunded
  const closed = [['minor', kid], ['closed', await buyer('US', 'WA')], ['closed', await member()], ['guest', await guest()]];
  for (const [why, acc] of closed) {
    const t = 'no-' + why + '-' + acc.id.slice(0, 6);
    const before = row(acc).chips;
    assert.strictEqual((await buy(acc, 8000, t)).status, 200);
    await buy(acc, 8000, t);
    assert.strictEqual(row(acc).chips, before, why + ': nothing is credited');
    assert.deepStrictEqual(sql("SELECT refused FROM purchases WHERE tx = '" + t + "'"), [{ refused: 1 }], 'a row marks it refused, so a sync never credits it');
    assert.deepStrictEqual(flagsOf(t).map(x => [x.kind, x.a, x.x, x.note]), [['chipbuy', acc.id, 8000, why]], 'one flag, however often it arrives');
  }
  const ptx = 'no-play-1';
  assert.strictEqual((await buy(kid, 8000, ptx, { store: 'PLAY_STORE' })).status, 200);
  await buy(kid, 8000, ptx, { store: 'PLAY_STORE' });
  const asked = rc.seen.filter(x => x.url.includes(ptx));
  assert.deepStrictEqual(asked.map(x => [x.method, x.url]), [['POST', '/v1/subscribers/' + kid.id + '/transactions/' + ptx + '/refund']], 'a Google purchase is refunded once');
  assert(!rc.seen.some(x => x.url.includes('no-minor-')), 'an Apple one is left to the buyer');

  // two refunds: later packs still credit, flagged
  const two = await buyer();
  for (const t of ['rr-1', 'rr-2']) {
    await buy(two, 8000, t);
    await refundOf(two, 8000, t);
  }
  assert.deepStrictEqual([row(two).refunds, row(two).chips, row(two).debt], [2, 5000, 0]);
  assert.deepStrictEqual(await reason(two), { ok: false, reason: 'refunds' });
  assert.deepStrictEqual((await checkOf(two, PACK(500))).body, { ok: true }, 'tokens stay open');
  assert.deepStrictEqual((await checkOf(two, VIP)).body, { ok: true }, 'and VIP');
  await buy(two, 8000, 'rr-3');
  assert.strictEqual(row(two).chips, 13000, 'the money is taken, so the chips are credited');
  assert.deepStrictEqual(flagsOf('rr-3').map(x => [x.kind, x.note]), [['chipbuy', 'refunds']]);
  console.log('chips: a pack for a minor, a closed place or a guest gives nothing and is flagged, one after two refunds is credited and flagged');

  // a refund before its purchase
  const early = await buyer();
  assert.strictEqual((await refundOf(early, 8000, 'er-1')).status, 200);
  await buy(early, 8000, 'er-1');
  assert.deepStrictEqual([row(early).chips, row(early).refunds], [5000, 0]);

  // sandbox: credited and marked, off the friend tables until wiped, and what is wiped is not refunded again
  const sb = await buyer();
  await buy(sb, 8000, 'sb-1', { environment: 'SANDBOX' });
  r = row(sb);
  assert.deepStrictEqual([r.chips, r.fresh, r.fresh_until > Date.now() + 3650 * DAY], [13000, 8000, true], 'a sandbox pack has no end to its 72 hours');
  assert.strictEqual(sql("SELECT env FROM chip_log WHERE ref = 'buy:sb-1'")[0].env, 'SANDBOX');
  assert.strictEqual((await adm('POST', 'wipe', ADMIN, { id: sb.id, confirm: true }, addr())).body.chips, 8000);
  r = row(sb);
  assert.deepStrictEqual([r.chips, r.debt, r.fresh, r.fresh_until, r.refunds], [5000, 0, 0, null, 0]);
  assert.strictEqual((await adm('POST', 'wipe', ADMIN, { id: sb.id, confirm: true }, addr())).body.chips, 0, 'a second wipe finds nothing');
  await refundOf(sb, 8000, 'sb-1');
  assert.deepStrictEqual([row(sb).chips, row(sb).refunds], [5000, 0], 'a refund after the wipe takes nothing more');
  accounted(sb);
  console.log('chips: a sandbox pack is marked, held off friend tables and wiped through the refund path');

  // a refund of a VIP month takes the daily chips it paid back, and counts
  const v = await buyer();
  const until = Date.now() + 30 * DAY;
  await hook(event('INITIAL_PURCHASE', v, VIP, 'vb-1', { expiration_at_ms: until, environment: 'PRODUCTION', original_transaction_id: 'orig-vb' }));
  const day = Math.floor(Date.now() / DAY);
  for (const d of [day, day + 1]) {
    sql("INSERT INTO vip_drops (day, sub, player) VALUES (" + d + ", 'orig-vb', " + who(v) + ')');
    sql('UPDATE players SET chips = chips + 1300 WHERE id = ' + who(v));
    sql('INSERT INTO chip_log (player, delta, reason, at, ref) VALUES (' + who(v) + ", 1300, 'vip', " + Date.now() + ", 'vip:" + d + "')");
  }
  await hook(event('CANCELLATION', v, VIP, 'vb-1', { cancel_reason: 'CUSTOMER_SUPPORT', expiration_at_ms: Date.now(), environment: 'PRODUCTION' }));
  r = row(v);
  assert.deepStrictEqual([r.chips, r.refunds], [5000, 1], 'the drops are taken back and it counts as a refund');
  assert.deepStrictEqual(flagsOf('vb-1:vip').map(x => [x.kind, x.x]), [['refund', 2600]]);
  const plain = await buyer();
  await hook(event('INITIAL_PURCHASE', plain, VIP, 'vb-2', { expiration_at_ms: until, environment: 'PRODUCTION' }));
  await hook(event('CANCELLATION', plain, VIP, 'vb-2', { cancel_reason: 'CUSTOMER_SUPPORT', expiration_at_ms: Date.now(), environment: 'PRODUCTION' }));
  assert.deepStrictEqual([row(plain).refunds, row(plain).chips], [0, 5000], 'a refund with no drops collected does not count');
  accounted(v);

  // Play sends a subscription as <product>:<base plan>
  const pl = await buyer();
  const t0 = Date.now();
  assert.strictEqual((await hook(event('INITIAL_PURCHASE', pl, VIP + ':monthly', 'pl-1', { expiration_at_ms: t0 + 30 * DAY, environment: 'PRODUCTION', store: 'PLAY_STORE', new_product_id: VIP + ':monthly' }))).status, 200);
  const sh = await shopOf(pl);
  assert.deepStrictEqual([sh.vipUntil, sh.tokens, sql("SELECT store FROM purchases WHERE tx = 'pl-1'")[0].store], [t0 + 30 * DAY, 500, 'PLAY_STORE']);
  const pl2 = await buyer();
  rc.vip[pl2.id] = { expires_date: new Date(t0 + 30 * DAY).toISOString(), store_transaction_id: 'pl-2', is_sandbox: false };
  rc.keys[pl2.id] = VIP + ':monthly';
  assert.strictEqual((await call('POST', '/api/shop/sync', pl2)).status, 200);
  assert.deepStrictEqual([(await shopOf(pl2)).vipUntil > t0 + 29 * DAY, (await shopOf(pl2)).tokens], [true, 500], 'the sync finds it under its base plan too');
  console.log('chips: a VIP refund takes its drops back, a Play subscription id with a base plan counts as VIP');
}

async function freshSec() {
  const make = async (acc, stake) => {
    const c = client('/ws/new');
    await c.ready;
    const r = c.next(m => m.t === 'joined' || m.t === 'error');
    c.send({ t: 'create', auth: acc.auth, players: 3, games: 3, stake: stake });
    const x = await r;
    c.ws.close();
    return x;
  };
  const a = link(await buyer());
  await buy(a, 8000, 'fr-1');
  let r = row(a);
  assert.deepStrictEqual([r.fresh, r.fresh_until > Date.now() + 71 * 3600000, r.fresh_until < Date.now() + 73 * 3600000], [8000, true, true]);
  await buy(a, 50000, 'fr-2');
  r = row(a);
  assert.deepStrictEqual([r.fresh, r.chips], [58000, 63000], 'several packs release together');
  lose(a, 62000);
  assert.strictEqual((await make(a, 100)).k, 'fresh', 'a pack blocks a friend table that only the pack would cover');
  assert.strictEqual((await make(a, 0)).t, 'joined');
  // free chips still seat
  const b = link(await buyer());
  await buy(b, 8000, 'fr-3');
  assert.strictEqual((await make(b, 100)).t, 'joined', 'chips that were not bought stay free: 5000 of 13000');
  // a refund releases what it took, and a reversal puts it back
  const c = link(await buyer());
  await buy(c, 8000, 'fr-4');
  await buy(c, 50000, 'fr-5');
  await refundOf(c, 50000, 'fr-5');
  assert.strictEqual(row(c).fresh, 8000, 'a refunded pack is no longer held');
  await hook(event('REFUND_REVERSED', c, CHIP(50000), 'fr-5', { environment: 'PRODUCTION' }));
  assert.strictEqual(row(c).fresh, 58000);
  // 72 hours later
  sql('UPDATE players SET fresh_until = ' + (Date.now() - 1) + ' WHERE id = ' + who(a));
  assert.strictEqual((await make(a, 100)).t, 'joined', 'after 72 hours it seats');
  console.log('fresh: bought chips stay off friend tables for 72 hours, free chips and stake 0 do not, a refund releases its pack');
}

async function goneSec() {
  const jwk = Object.assign(signer('google').key.publicKey.export({ format: 'jwk' }), { kid: signer('google').kid, alg: 'RS256', use: 'sig' });
  const stub = fake('google', port('GOOGLE', 8795), (q, r) => r.end(JSON.stringify({ keys: q.url === '/oauth2/v3/certs' ? [jwk] : [] })));
  await stub.listening$;
  const sha = raw => crypto.createHash('sha256').update(raw).digest('hex');
  const signIn = async sub => {
    const n = (await call('POST', '/api/google/nonce')).body.nonce;
    const o = { iss: 'https://accounts.google.com', aud: 'web.apps.googleusercontent.com', exp: Math.floor(Date.now() / 1000) + 600, sub: sub, nonce: sha(n) };
    const head = b64u(JSON.stringify({ alg: 'RS256', kid: signer('google').kid })) + '.' + b64u(JSON.stringify(o));
    const token = head + '.' + crypto.sign('RSA-SHA256', Buffer.from(head), signer('google').key.privateKey).toString('base64url');
    const r = await call('POST', '/api/google', null, { token: token, nonce: n, born: BORN }, undefined, where('CA'));
    assert.strictEqual(r.status, 200, 'sign-in ' + r.status);
    return r.body;
  };
  const sub = () => 'gone' + crypto.randomBytes(6).toString('hex');
  const kept = s => sql("SELECT refunds, debt, until FROM money_ids WHERE hash = '" + sha('google:' + s) + "'")[0];

  // a refunded account that deletes itself and comes back has its count and debt again
  const s1 = sub();
  let acc = await signIn(s1);
  await call('GET', '/api/me', acc, undefined, undefined, where('CA'));
  await buy(acc, 8000, 'g-1');
  lose(acc, 15000);
  await refundOf(acc, 8000, 'g-1');
  assert.deepStrictEqual([row(acc).chips, row(acc).debt, row(acc).refunds], [0, 7500, 1]);
  assert.strictEqual((await call('DELETE', '/api/me', acc)).status, 200);
  const k = kept(s1);
  assert.deepStrictEqual([k.refunds, k.debt], [1, 7500]);
  assert(k.until > Date.now() + 360 * DAY && k.until < Date.now() + 366 * DAY, 'kept for a year');
  const back = await signIn(s1);
  const r1 = row(back);
  assert.deepStrictEqual([r1.chips, r1.debt, r1.refunds], [0, 2500, 1], 'the count and the debt come back, out of the chips of the new account');
  assert.deepStrictEqual([kept(s1).refunds, kept(s1).debt], [0, 0], 'and are not put back twice');
  console.log('gone: a refunded account deleted and made again with the same identity has its count and debt back');

  // an account with nothing to hold against it leaves nothing
  const s0 = sub();
  const clean = await signIn(s0);
  await call('DELETE', '/api/me', clean);
  assert.strictEqual(kept(s0), undefined);

  // a refund after deletion: the debt waits under the identity, the people it played with are flagged
  const s2 = sub();
  const ex = await signIn(s2);
  await call('GET', '/api/me', ex, undefined, undefined, where('CA'));
  const mate = await member();
  await buy(ex, 8000, 'g-2');
  sql("INSERT INTO match_seat (match, code, kind, stake, player, fake, seat, at) VALUES ('gm1', 'AAAA', 'friend', 100, " + who(ex) + ", 0, 0, " + Date.now() + "), ('gm1', 'AAAA', 'friend', 100, " + who(mate) + ", 0, 1, " + Date.now() + ")");
  await call('DELETE', '/api/me', ex);
  assert.strictEqual(sql("SELECT chips FROM gone_tx WHERE tx = 'g-2'")[0].chips, 8000, 'the purchase of the last 90 days is kept');
  assert.deepStrictEqual(kept(s2) && [kept(s2).refunds, kept(s2).debt], [0, 0], 'with nothing owed yet, only the place to find the account again');
  assert.strictEqual((await refundOf({ id: ex.id }, 8000, 'g-2')).status, 200);
  assert.deepStrictEqual(kept(s2) && [kept(s2).refunds, kept(s2).debt], [1, 8000]);
  const late = flagsOf('g-2');
  assert.deepStrictEqual([late[0].kind, late[0].a, late[0].x, JSON.parse(late[0].note)], ['latechip', sha('google:' + s2), 8000, [mate.id]], 'the flag names the friend-table partners');
  await refundOf({ id: ex.id }, 8000, 'g-2');
  assert.strictEqual(flagsOf('g-2').length, 1, 'once');
  const again = await signIn(s2);
  assert.deepStrictEqual([row(again).refunds, row(again).debt], [1, 3000]);

  // a ban keeps its own record, and lifting it leaves the money one
  const s3 = sub();
  const bad = await signIn(s3);
  await call('GET', '/api/me', bad, undefined, undefined, where('CA'));
  await buy(bad, 8000, 'g-3');
  lose(bad, 15000);
  await refundOf(bad, 8000, 'g-3');
  sql('UPDATE players SET banned = 1 WHERE id = ' + who(bad));
  assert.strictEqual((await adm('POST', 'delete', ADMIN, { id: bad.id, confirm: true }, addr())).status, 200);
  assert.deepStrictEqual(kept(s3) && [kept(s3).refunds, kept(s3).debt], [1, 7500]);
  assert.strictEqual(sql("SELECT count(*) AS n FROM banned_ids WHERE hash = '" + sha('google:' + s3) + "'")[0].n, 1);
  assert.strictEqual((await adm('POST', 'unban', ADMIN, { id: bad.id }, addr())).status, 200);
  assert.strictEqual(sql("SELECT count(*) AS n FROM banned_ids WHERE hash = '" + sha('google:' + s3) + "'")[0].n, 0, 'the ban is lifted');
  assert.deepStrictEqual(kept(s3) && [kept(s3).refunds, kept(s3).debt], [1, 7500], 'the refund record stays');

  // the identity is back before the refund: the live account pays at once, and once
  const s4 = sub();
  const old = await signIn(s4);
  await call('GET', '/api/me', old, undefined, undefined, where('CA'));
  await buy(old, 8000, 'g-4');
  await call('DELETE', '/api/me', old);
  const live = await signIn(s4);
  assert.strictEqual(row(live).chips, 5000);
  assert.strictEqual((await refundOf({ id: old.id }, 8000, 'g-4')).status, 200);
  assert.deepStrictEqual([row(live).chips, row(live).debt, row(live).refunds], [0, 3000, 1], 'the refund reaches the account that has the identity now');
  accounted(live);
  await refundOf({ id: old.id }, 8000, 'g-4');
  assert.deepStrictEqual([row(live).debt, row(live).refunds], [3000, 1], 'once');
  await call('DELETE', '/api/me', live);
  const third = await signIn(s4);
  assert.deepStrictEqual([row(third).chips, row(third).debt, row(third).refunds], [2000, 0, 1], 'a second deletion carries the debt on and a second sign-in restores it');

  // two identities on one deleted account: the debt comes back once, whichever signs in first
  const s5 = sub();
  const duo = await signIn(s5);
  await call('GET', '/api/me', duo, undefined, undefined, where('CA'));
  sql("UPDATE players SET apple = 'duo-" + s5 + "', apple_refresh = 'rf', apple_client = 'cl', chips = 0, debt = 4000, refunds = 1 WHERE id = " + who(duo));
  await call('DELETE', '/api/me', duo);
  const rows = sql("SELECT hash, refunds, debt FROM money_ids WHERE hash IN ('" + sha('google:' + s5) + "', '" + sha('apple:duo-' + s5) + "')");
  assert.deepStrictEqual(rows.map(x => [x.refunds, x.debt]), [[1, 4000], [1, 4000]], 'a row for each identity');
  const duo2 = await signIn(s5);
  assert.deepStrictEqual([row(duo2).chips, row(duo2).debt, row(duo2).refunds], [1000, 0, 1], 'restored once');
  assert.deepStrictEqual(sql("SELECT refunds, debt FROM money_ids WHERE hash = '" + sha('apple:duo-' + s5) + "'")[0], { refunds: 0, debt: 0 }, 'the other identity has nothing left to restore');
  assert.strictEqual(sql("SELECT count(*) AS n FROM chip_log WHERE player = " + who(duo2) + " AND ref LIKE 'restore:%'")[0].n, 1);

  // a pack that was refused never credited anything, so deleting the account leaves nothing for a late refund to take
  const s6 = sub();
  const wa = await signIn(s6);
  await call('GET', '/api/me', wa, undefined, undefined, where('US', 'WA'));
  await buy(wa, 8000, 'g-6');
  assert.deepStrictEqual(sql("SELECT refused FROM purchases WHERE tx = 'g-6'"), [{ refused: 1 }]);
  await call('DELETE', '/api/me', wa);
  assert.deepStrictEqual([sql("SELECT count(*) AS n FROM gone_tx WHERE tx = 'g-6'")[0].n, kept(s6)], [0, undefined], 'a refused pack is not kept');
  const wa2 = await signIn(s6);
  await refundOf({ id: wa.id }, 8000, 'g-6');
  assert.deepStrictEqual([row(wa2).chips, row(wa2).debt, row(wa2).refunds], [5000, 0, 0], 'and its refund costs the new account nothing');

  // the account that last held the group is gone, but another one holds an identity of it: the refund reaches that one
  const s7 = sub();
  const s8 = sub();
  const dual = await signIn(s7);
  await call('GET', '/api/me', dual, undefined, undefined, where('CA'));
  sql("UPDATE players SET apple = 'two-" + s7 + "', apple_refresh = 'rf', apple_client = 'cl' WHERE id = " + who(dual));
  await buy(dual, 8000, 'g-7');
  assert.strictEqual((await call('DELETE', '/api/me', dual)).status, 200);
  // the apple identity is stood in for by a second Google subject, which signs in on its own account
  sql("UPDATE money_ids SET hash = '" + sha('google:' + s8) + "' WHERE hash = '" + sha('apple:two-' + s7) + "'");
  sql("UPDATE gone_tx SET hash = '" + sha('google:' + s8) + "' WHERE tx = 'g-7'");
  const holder = await signIn(s7);
  const other = await signIn(s8);
  await call('DELETE', '/api/me', other);
  await refundOf({ id: dual.id }, 8000, 'g-7');
  assert.deepStrictEqual([row(holder).chips, row(holder).debt, row(holder).refunds], [0, 3000, 1], 'the refund reaches the account that still holds an identity');

  // a debt added after a restore is restored too
  const s9 = sub();
  const c9 = await signIn(s9);
  await call('GET', '/api/me', c9, undefined, undefined, where('CA'));
  await buy(c9, 8000, 'g-9a');
  await buy(c9, 8000, 'g-9b');
  lose(c9, 23500);
  await refundOf(c9, 8000, 'g-9a');
  await call('DELETE', '/api/me', c9);
  const x9 = await signIn(s9);
  assert.deepStrictEqual([row(x9).chips, row(x9).debt, row(x9).refunds], [0, 3000, 1]);
  sql("UPDATE money_ids SET owner = 'dead' WHERE hash = '" + sha('google:' + s9) + "'");
  await refundOf({ id: c9.id }, 8000, 'g-9b');
  assert.deepStrictEqual(kept(s9) && [kept(s9).refunds, kept(s9).debt], [1, 8000], 'with nobody to pay it, the debt waits');
  await signIn(s9);
  assert.deepStrictEqual([row(x9).chips, row(x9).debt, row(x9).refunds], [0, 11000, 2], 'and the next sign-in restores it, though a restore ran before');

  // a refund of an old purchase settles in the identity's newest group, and does not move its row back
  const s10 = sub();
  const a10 = await signIn(s10);
  await call('GET', '/api/me', a10, undefined, undefined, where('CA'));
  await buy(a10, 8000, 'g-10');
  await call('DELETE', '/api/me', a10);
  const x10 = await signIn(s10);
  sql("UPDATE players SET apple = 'xa-" + s10 + "', apple_refresh = 'rf', apple_client = 'cl', debt = 1000 WHERE id = " + who(x10));
  assert.strictEqual((await call('DELETE', '/api/me', x10)).status, 200);
  const pair = () => sql("SELECT hash, grp, refunds, debt FROM money_ids WHERE hash IN ('" + sha('google:' + s10) + "', '" + sha('apple:xa-' + s10) + "') ORDER BY hash");
  assert.strictEqual(new Set(pair().map(x => x.grp)).size, 1, 'both identities are in the newer group');
  await refundOf({ id: a10.id }, 8000, 'g-10');
  assert.strictEqual(new Set(pair().map(x => x.grp)).size, 1, 'the refund does not pull one back to the old group');
  assert.deepStrictEqual(pair().map(x => [x.refunds, x.debt]), [[1, 9000], [1, 9000]], 'each row carries the group debt once');
  // an identity that moved to a newer group does not hide the live account that holds another identity of the purchase's group
  const akey = signer('apple');
  const ajwk = Object.assign(akey.key.publicKey.export({ format: 'jwk' }), { kid: akey.kid, alg: 'RS256', use: 'sig' });
  const astub = fake('apple', port('APPLE', 8791), (q, r) => r.end(q.url === '/auth/keys' ? JSON.stringify({ keys: [ajwk] }) : q.url === '/auth/token' ? JSON.stringify({ refresh_token: 'rt.gone' }) : '{}'));
  await astub.listening$;
  const appleIn = async (path, acc, sub) => {
    const n = (await call('POST', '/api/apple/nonce')).body.nonce;
    const o = { iss: 'https://appleid.apple.com', aud: 'com.aytutuna.amerikano', exp: Math.floor(Date.now() / 1000) + 600, sub: sub, nonce: sha(n) };
    const head = b64u(JSON.stringify({ alg: 'RS256', kid: akey.kid })) + '.' + b64u(JSON.stringify(o));
    const token = head + '.' + crypto.sign('RSA-SHA256', Buffer.from(head), akey.key.privateKey).toString('base64url');
    const r = await call('POST', path, acc, { token: token, nonce: n, code: 'code-' + sub, born: BORN }, undefined, where('CA'));
    assert.strictEqual(r.status, 200, path + ' ' + r.status);
    return r.body;
  };
  const s11 = sub();
  const ap11 = 'h1-' + s11;
  const a11 = await signIn(s11);
  await call('GET', '/api/me', a11, undefined, undefined, where('CA'));
  await appleIn('/api/apple/link', a11, ap11);
  await buy(a11, 8000, 'g-11');
  lose(a11, 12000);
  assert.strictEqual((await call('DELETE', '/api/me', a11)).status, 200);
  const y11 = await signIn(s11);
  const x11 = await appleIn('/api/apple', null, ap11);
  await call('GET', '/api/me', x11, undefined, undefined, where('CA'));
  await buy(x11, 8000, 'g-11x');
  assert.strictEqual((await call('DELETE', '/api/me', x11)).status, 200);
  assert.strictEqual(sql("SELECT count(DISTINCT grp) AS n FROM money_ids WHERE hash IN ('" + sha('google:' + s11) + "', '" + sha('apple:' + ap11) + "')")[0].n, 2, 'the Apple identity moved to a group of its own');
  const before11 = row(y11).refunds;
  await refundOf({ id: a11.id }, 8000, 'g-11');
  assert.strictEqual(row(y11).refunds, before11 + 1, 'the account that holds the Google identity pays');
  assert.strictEqual(flagsOf('g-11').length, 1);
  // deleting an account clears the identities it held in the kept money rows
  const s12 = sub();
  const a12 = await signIn(s12);
  await call('GET', '/api/me', a12, undefined, undefined, where('CA'));
  await buy(a12, 8000, 'g-12');
  await call('DELETE', '/api/me', a12);
  const b12 = await signIn(s12);
  const owner12 = () => sql("SELECT owner FROM money_ids WHERE hash = '" + sha('google:' + s12) + "'")[0].owner;
  assert.strictEqual(owner12(), b12.id, 'the account that signed in holds the identity');
  await call('DELETE', '/api/me', b12);
  assert.strictEqual(owner12(), null, 'and lets go of it when it is deleted');

  // a refund for a deleted account that left nothing behind writes no purchase row for the id that is gone
  const s13 = sub();
  const a13 = await signIn(s13);
  await call('DELETE', '/api/me', a13);
  assert.strictEqual((await refundOf({ id: a13.id }, 8000, 'g-13')).status, 200);
  assert.strictEqual(sql("SELECT count(*) AS n FROM purchases WHERE tx = 'g-13'")[0].n, 0, 'no row for a player that is gone');
  astub.close();
  stub.close();
  console.log('gone: a refund after deletion adds to the debt kept for the identity and flags the partners, a ban lift leaves it alone');
}

// ---- VIP's daily chips and the season pass product ----

const PASS = 'com.aytutuna.amerikano.pass';
const drop = () => {
  const d = new Date();
  return Math.ceil(40000 / new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate());
};
const month = () => {
  const d = new Date();
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
};
// a paid VIP month that ends in ten days, as a store sends it; more goes into the event
const vipMonth = (acc, tx, more) => hook(event('INITIAL_PURCHASE', acc, VIP, tx, Object.assign({ expiration_at_ms: Date.now() + 10 * DAY, environment: 'PRODUCTION', store: 'APP_STORE', original_transaction_id: 'o-' + tx }, more)));
const claimVip = (acc, c) => call('POST', '/api/shop/vipchips', acc, {}, undefined, c || where('CA'));

async function vipchipsSec() {
  const day = Math.floor(Date.now() / DAY);
  assert([1291, 1334, 1380, 1429].includes(drop()), 'a month of 31, 30, 29 or 28 days gives 1,291, 1,334, 1,380 or 1,429 chips: ' + drop());

  // one a day, and the log says so
  const a = await buyer();
  assert.deepStrictEqual((await call('GET', '/api/shop', a, undefined, undefined, where('CA'))).body.vipChips, { open: true, ready: false, amount: drop() }, 'nothing to collect without VIP');
  assert.strictEqual((await claimVip(a)).body.error, 'vip', 'and nothing to collect');
  await vipMonth(a, 'vc-a');
  assert.deepStrictEqual((await call('GET', '/api/shop', a, undefined, undefined, where('CA'))).body.vipChips, { open: true, ready: true, amount: drop() });
  const before = row(a).chips;
  assert.strictEqual((await claimVip(a)).status, 200);
  assert.strictEqual(row(a).chips, before + drop());
  assert.deepStrictEqual(sql("SELECT delta, reason, ref FROM chip_log WHERE player = " + who(a) + " AND reason = 'vip'"), [{ delta: drop(), reason: 'vip', ref: 'vip:' + day }]);
  assert.deepStrictEqual(sql('SELECT day, sub FROM vip_drops WHERE player = ' + who(a)), [{ day: day, sub: 'o-vc-a' }], 'the drop is written under the subscription');
  const again = await claimVip(a);
  assert.deepStrictEqual([again.status, again.body.error], [409, 'claimed'], 'a second claim the same day');
  assert.strictEqual((await shopOf(a)).vipChips.ready, false);
  const race = await Promise.all(Array.from({ length: 4 }, () => claimVip(a)));
  assert(race.every(x => x.status === 409), 'and a burst');
  assert.strictEqual(row(a).chips, before + drop());
  // yesterday's drop is no bar to today's
  sql('UPDATE vip_drops SET day = day - 1 WHERE player = ' + who(a));
  sql("UPDATE chip_log SET ref = 'vip:" + (day - 1) + "' WHERE player = " + who(a) + " AND reason = 'vip'");
  assert.strictEqual((await claimVip(a)).status, 200);
  assert.strictEqual(row(a).chips, before + 2 * drop(), 'a new day pays again');
  accounted(a);

  // a subscription restored onto a second account the same day pays nothing there
  const b = await buyer();
  await vipMonth(b, 'vc-a');
  assert.strictEqual(sql("SELECT player FROM purchases WHERE tx = 'vc-a'")[0].player, b.id, 'the month moved');
  const bb = row(b).chips;
  assert.strictEqual((await claimVip(b)).body.error, 'claimed', 'the subscription already paid today');
  assert.strictEqual(row(b).chips, bb);

  // a grace period and a trial pay nothing
  const c = await buyer();
  await vipMonth(c, 'vc-c');
  sql("UPDATE purchases SET until = " + (Date.now() - 1000) + " WHERE tx = 'vc-c'");
  sql('UPDATE players SET vip_until = ' + (Date.now() + DAY) + ' WHERE id = ' + who(c));
  assert.strictEqual((await claimVip(c)).body.error, 'vip', 'grace pays no chips');
  assert.strictEqual((await shopOf(c)).vipChips.ready, false);
  const t = await buyer();
  await vipMonth(t, 'vc-t', { period_type: 'TRIAL', price: 0 });
  assert.strictEqual((await claimVip(t)).body.error, 'vip', 'a trial pays none');

  // a minor and a closed place see no button and get no chips
  const kid = await buyer();
  await vipMonth(kid, 'vc-k');
  sql("UPDATE players SET born = '" + bornAge(15) + "' WHERE id = " + who(kid));
  assert.deepStrictEqual([(await claimVip(kid)).status, (await claimVip(kid)).body.error], [403, 'minor']);
  assert.strictEqual((await shopOf(kid)).vipChips.open, false);
  const wa = await buyer('US', 'WA');
  await vipMonth(wa, 'vc-w');
  assert.deepStrictEqual([(await claimVip(wa, where('US', 'WA'))).status, (await claimVip(wa, where('US', 'WA'))).body.error], [403, 'closed']);
  assert.strictEqual((await call('GET', '/api/shop', wa, undefined, undefined, where('US', 'WA'))).body.vipChips.open, false);
  const nowhere = await member();
  await vipMonth(nowhere, 'vc-n');
  assert.strictEqual((await claimVip(nowhere, {})).body.error, 'closed', 'an unknown place is closed too');
  assert.strictEqual(sql("SELECT count(*) AS n FROM chip_log WHERE reason = 'vip' AND player IN (" + [kid, wa, nowhere].map(who).join(',') + ')')[0].n, 0);
  // two refunds do not close them
  const r2 = await buyer();
  await vipMonth(r2, 'vc-r');
  sql('UPDATE players SET refunds = 3 WHERE id = ' + who(r2));
  assert.strictEqual((await claimVip(r2)).status, 200, 'refunds keep the drops');

  // a debt is repaid first
  const d = await buyer();
  await vipMonth(d, 'vc-d');
  sql('UPDATE players SET chips = 0, debt = 5000 WHERE id = ' + who(d));
  sql('DELETE FROM chip_log WHERE player = ' + who(d));
  sql('INSERT INTO chip_log (player, delta, reason, at, ref) VALUES (' + who(d) + ", -5000, 'refund', " + Date.now() + ", 'seed:vc-d')");
  assert.strictEqual((await claimVip(d)).status, 200);
  assert.deepStrictEqual([row(d).chips, row(d).debt], [0, 5000 - drop()], 'the drop pays the debt before the balance');
  accounted(d);

  // a refunded month takes its drops back, and counts as a refund
  const e = await buyer();
  await vipMonth(e, 'vc-e');
  const e0 = row(e).chips;
  await claimVip(e);
  assert.strictEqual((await hook(event('CANCELLATION', e, VIP, 'vc-e', { cancel_reason: 'CUSTOMER_SUPPORT', environment: 'PRODUCTION', expiration_at_ms: Date.now() + 10 * DAY }))).status, 200);
  assert.deepStrictEqual([row(e).chips, row(e).refunds], [e0, 1], 'the drops are taken back');
  assert.deepStrictEqual(flagsOf('vc-e:vip').map(x => [x.kind, x.x]), [['refund', drop()]]);
  accounted(e);

  // a sandbox drop is marked and a wipe takes it
  const s = await buyer();
  await vipMonth(s, 'vc-s', { environment: 'SANDBOX' });
  const s0 = row(s).chips;
  await claimVip(s);
  assert.strictEqual(sql("SELECT env FROM chip_log WHERE player = " + who(s) + " AND reason = 'vip'")[0].env, 'SANDBOX');
  assert.strictEqual((await adm('POST', 'wipe', ADMIN, { id: s.id, confirm: true }, addr())).status, 200);
  assert.strictEqual(row(s).chips, s0, 'the wipe takes the sandbox drop back');
  accounted(s);
  console.log('vipchips: one drop a day, the month sized to its days, debt repaid first, none in grace or a trial, for a minor or a closed place; refunds and wipes take them back');
}

async function passSec(rc) {
  const set = value => adm('POST', 'settings', ADMIN, { key: 'pass', value: value });
  const passBuy = (acc, tx, more) => hook(event('NON_RENEWING_PURCHASE', acc, PASS, tx, Object.assign({ environment: 'PRODUCTION', store: 'APP_STORE', original_transaction_id: 'o-' + tx }, more)));
  const a = await buyer();
  assert.deepStrictEqual((await shopOf(a)).pass, { offer: false, until: 0, held: false }, 'not offered while the setting is 0');
  assert.strictEqual((await checkOf(a, PASS)).body.ok, true, 'a check passes for the pass');
  const start = row(a).chips;
  assert.strictEqual((await passBuy(a, 'ps-1')).status, 200);
  const pr = sql("SELECT kind, tokens, until, product FROM purchases WHERE tx = 'ps-1'")[0];
  assert.deepStrictEqual(pr, { kind: 'pass', tokens: 0, until: month(), product: PASS });
  assert.strictEqual(row(a).pass_until, month(), 'the pass runs to the end of the month');
  assert.deepStrictEqual([(await shopOf(a)).tokens, row(a).chips], [0, start], 'no tokens or chips come with it');
  await passBuy(a, 'ps-1');
  assert.deepStrictEqual([row(a).pass_until, sql("SELECT count(*) AS n FROM purchases WHERE tx = 'ps-1'")[0].n], [month(), 1], 'the same purchase counts once');
  assert.deepStrictEqual((await shopOf(a)).pass, { offer: false, until: month(), held: true });

  // a refund ends it, a reversal gives it back, and it does not count as a chip refund
  assert.strictEqual((await hook(event('CANCELLATION', a, PASS, 'ps-1', { cancel_reason: 'CUSTOMER_SUPPORT', environment: 'PRODUCTION' }))).status, 200);
  assert.deepStrictEqual([row(a).pass_until, row(a).refunds, sql("SELECT refunded FROM purchases WHERE tx = 'ps-1'")[0].refunded], [null, 0, 1]);
  await hook(event('REFUND_REVERSED', a, PASS, 'ps-1', { environment: 'PRODUCTION' }));
  assert.deepStrictEqual([row(a).pass_until, sql("SELECT refunded FROM purchases WHERE tx = 'ps-1'")[0].refunded], [month(), 0]);

  // two in a month: a refund of one leaves the other standing
  await passBuy(a, 'ps-2');
  await hook(event('CANCELLATION', a, PASS, 'ps-2', { cancel_reason: 'CUSTOMER_SUPPORT', environment: 'PRODUCTION' }));
  assert.strictEqual(row(a).pass_until, month(), 'the first purchase still holds the month');

  // a refund that comes before its purchase blocks it
  const b = await buyer();
  await hook(event('CANCELLATION', b, PASS, 'ps-3', { cancel_reason: 'CUSTOMER_SUPPORT', environment: 'PRODUCTION' }));
  await passBuy(b, 'ps-3');
  assert.strictEqual(row(b).pass_until, null);

  // the sync brings one the webhook never delivered
  const c = await buyer();
  rc.subs[c.id] = { [PASS]: [{ id: 'z', store_transaction_id: 'ps-4', is_sandbox: false }] };
  assert.strictEqual((await call('POST', '/api/shop/sync', c)).status, 200);
  assert.strictEqual(row(c).pass_until, month());

  // VIP holds the pass through its paid months
  const v = await buyer();
  assert.strictEqual((await shopOf(v)).pass.held, false);
  await vipMonth(v, 'ps-v');
  assert.deepStrictEqual((await shopOf(v)).pass, { offer: false, until: 0, held: true });

  // the setting turns the offer on
  assert.strictEqual((await set('1')).status, 200);
  assert.strictEqual((await shopOf(b)).pass.offer, true);
  assert.strictEqual((await set('0')).status, 200);
  assert.strictEqual((await shopOf(b)).pass.offer, false);
  console.log('pass: a purchase sets the end of the month once, a refund clears it, VIP holds it, the shop offers it only when the setting is on');
}

// the season pass: tiers, claims, the premium right, refunds and the days a month's rewards stay open
async function pass4Sec() {
  personaPool();
  const stamp = t => { const d = new Date(t); return d.getUTCFullYear() * 100 + d.getUTCMonth() + 1; };
  const season = () => stamp(Date.now());
  const xpTo = (acc, xp, s) => sql('INSERT INTO pass_xp (player, season, xp) VALUES (' + who(acc) + ', ' + (s || season()) + ', ' + xp + ') ON CONFLICT (player, season) DO UPDATE SET xp = ' + xp);
  const claim = (acc, track, tier, more) => call('POST', '/api/pass/claim', acc, Object.assign({ track: track, tier: tier }, more));
  const all = (acc, more) => call('POST', '/api/pass/claim', acc, Object.assign({ all: 1 }, more));
  const view = (acc, s) => call('GET', '/api/pass' + (s ? '?season=' + s : ''), acc);
  const claimed = (acc, s) => sql('SELECT track, tier FROM pass_claim WHERE player = ' + who(acc) + ' AND season = ' + (s || season()) + ' ORDER BY track, tier').map(r => r.track + r.tier);
  const owned = acc => sql('SELECT item FROM owned WHERE player = ' + who(acc) + ' ORDER BY item').map(r => r.item);
  const seats = acc => sql('SELECT season, src FROM pass_seat WHERE player = ' + who(acc));
  const passBuy = (acc, tx) => hook(event('NON_RENEWING_PURCHASE', acc, PASS, tx, { environment: 'PRODUCTION', store: 'APP_STORE', original_transaction_id: 'o-' + tx }));
  const passBack = (acc, tx) => hook(event('CANCELLATION', acc, PASS, tx, { cancel_reason: 'CUSTOMER_SUPPORT', environment: 'PRODUCTION' }));
  const vipBack = (acc, tx) => hook(event('CANCELLATION', acc, VIP, tx, { cancel_reason: 'CUSTOMER_SUPPORT', expiration_at_ms: Date.now() + 10 * DAY, environment: 'PRODUCTION' }));
  const chipsPaid = acc => sql("SELECT coalesce(sum(delta), 0) AS n FROM chip_log WHERE reason = 'pass' AND player = " + who(acc))[0].n;
  const tokensPaid = acc => sql("SELECT coalesce(sum(delta), 0) AS n FROM token_log WHERE reason = 'pass' AND player = " + who(acc))[0].n;
  const FREE_CELLS = Object.keys(Catalog.PASS_TIERS.free).length;
  const PREM_CELLS = Object.keys(Catalog.PASS_TIERS.prem).length;
  const sum = (track, key) => Object.values(Catalog.PASS_TIERS[track]).reduce((n, r) => n + (r[key] || 0), 0);
  const mine = [];
  const made = async () => { const a = await member(); mine.push(a); return a; };

  // the tracks as the catalog writes them
  assert.deepStrictEqual([FREE_CELLS, sum('free', 'chips'), sum('free', 'tokens'), sum('prem', 'chips'), sum('prem', 'tokens'), PREM_CELLS], [15, 8000, 30, 0, 100, 17]);
  assert.strictEqual(Object.values(Catalog.PASS_TIERS.free).filter(r => r.chips).length, 12);
  assert.strictEqual(Object.values(Catalog.PASS_TIERS.prem).filter(r => r.item && !/^stk/.test(r.item)).length, 6);
  console.log('pass4: 12 chip tiers adding up to 8,000, 30 free tokens, 100 premium tokens, six season items, no premium chips');

  // tiers come from the xp, and only reached ones claim
  const a = await made();
  const v = (await view(a)).body;
  assert.deepStrictEqual([v.signed, v.season, v.xp, v.tier, v.premium, v.waiting], [true, season(), 0, 0, false, 0]);
  xpTo(a, 549);
  assert.strictEqual((await view(a)).body.tier, 0);
  xpTo(a, 550);
  assert.strictEqual((await view(a)).body.tier, 1);
  const early = await claim(a, 'free', 3);
  assert.deepStrictEqual([early.status, early.body.error], [403, 'tier']);
  xpTo(a, 1650);
  assert.strictEqual((await view(a)).body.waiting, 1);
  const chips0 = row(a).chips;
  assert.strictEqual((await claim(a, 'free', 1)).body.error, 'tier', 'a tier with no reward is not a cell');
  assert.strictEqual((await claim(a, 'free', 31)).body.error, 'tier');
  assert.strictEqual((await claim(a, 'side', 3)).body.error, 'tier');
  const c3 = await claim(a, 'free', 3);
  assert.deepStrictEqual([c3.status, c3.body.chips, c3.body.claimed.free, c3.body.waiting], [200, chips0 + 300, [3], 0]);
  assert.deepStrictEqual(sql("SELECT ref, delta FROM chip_log WHERE reason = 'pass' AND player = " + who(a)), [{ ref: 'pass:' + season() + ':free:3', delta: 300 }]);
  const again = await claim(a, 'free', 3);
  assert.deepStrictEqual([again.status, again.body.error, row(a).chips], [409, 'claimed', chips0 + 300]);
  const noseat = await claim(a, 'prem', 3);
  assert.deepStrictEqual([noseat.status, noseat.body.error], [403, 'premium']);
  assert.strictEqual((await call('POST', '/api/pass/claim', null, { all: 1 })).status, 401);
  const g = await guest();
  assert.deepStrictEqual([(await claim(g, 'free', 3)).status, (await all(g)).body.error, (await view(g)).body.signed, (await view(g)).body.waiting], [403, 'guest', false, 0]);
  console.log('pass4: the tier comes from the xp, a claim pays once, premium and guests are refused');

  // a second tap and a second device at the same moment pay once
  xpTo(a, 16500);
  const race = await Promise.all([claim(a, 'free', 5), claim(a, 'free', 5), claim(a, 'free', 5)]);
  assert(race.every(r => r.status === 200 || r.status === 409), 'statuses ' + race.map(r => r.status));
  assert.deepStrictEqual([claimed(a), chipsPaid(a)], [['free3', 'free5'], 700]);
  console.log('pass4: parallel claims of one tier pay once');

  // Claim all after a partial claim pays only what is missing, and the answer comes from the claim rows
  const before = row(a).chips;
  const ca = await all(a);
  assert.strictEqual(ca.status, 200);
  assert.strictEqual(claimed(a).length, FREE_CELLS);
  assert.deepStrictEqual([ca.body.claimed.free.length, ca.body.claimed.prem, ca.body.waiting, chipsPaid(a), tokensPaid(a), row(a).chips - before, ca.body.chips], [FREE_CELLS, [], 0, 8000, 30, 8000 - 700, row(a).chips]);
  assert.deepStrictEqual(owned(a), ['stk-1']);
  assert.strictEqual(row(a).tokens, 30);
  assert.strictEqual((await all(a)).status, 200);
  assert.strictEqual(chipsPaid(a), 8000, 'a second Claim all pays nothing');
  accounted(a);
  console.log('pass4: Claim all pays the missing tiers of the free track: 8,000 chips, 30 tokens and a sticker');

  // two players claiming the same token tier at the same moment are both credited
  const b1 = await made();
  const b2 = await made();
  xpTo(b1, 16500);
  xpTo(b2, 16500);
  await Promise.all([claim(b1, 'free', 10), claim(b2, 'free', 10)]);
  assert.deepStrictEqual([row(b1).tokens, row(b2).tokens], [10, 10]);
  assert.deepStrictEqual(sql("SELECT ref FROM token_log WHERE reason = 'pass' AND player = " + who(b1)).map(r => r.ref), ['pass:' + b1.id + ':' + season() + ':free:10']);
  console.log('pass4: token refs carry the player, so the same tier pays everyone');

  // VIP holds the premium right: every cell, no chips, the items and the first title
  const vip = await made();
  await vipMonth(vip, 'p4-vip');
  const tok0 = row(vip).tokens;
  xpTo(vip, 16500);
  assert.deepStrictEqual([(await view(vip)).body.premium, seats(vip)], [true, []]);
  const cv = await all(vip);
  assert.deepStrictEqual([claimed(vip).length, chipsPaid(vip), tokensPaid(vip), row(vip).tokens - tok0, row(vip).title], [FREE_CELLS + PREM_CELLS, 8000, 130, 130, 'title-1']);
  assert.deepStrictEqual(owned(vip), ['back-s1', 'emo-s1', 'felt-s1', 'frame-s1', 'gift-s1', 'plate-s1', 'stk-1', 'stk-2', 'stk-3', 'stk-4', 'stk-5', 'stk-6', 'title-1', 'title-2', 'title-3']);
  assert.deepStrictEqual(seats(vip), [{ season: season(), src: 'vip' }]);
  assert.strictEqual(cv.body.waiting, 0);
  accounted(vip);
  console.log('pass4: VIP gives the premium track: 100 tokens, six season items, stickers and titles, written as a vip seat');

  // the items are only claimed
  const shopper = await made();
  sql('UPDATE players SET tokens = 5000 WHERE id = ' + who(shopper));
  for (const item of ['back-s1', 'gift-s1', 'stk-1', 'emo-s1']) assert.deepStrictEqual([(await call('POST', '/api/shop/buy', shopper, { item: item })).status, row(shopper).tokens], [403, 5000]);
  assert.strictEqual((await call('POST', '/api/shop/buy', shopper, { item: 'back-s1' })).body.error, 'pass');
  assert.strictEqual((await call('POST', '/api/shop/buy', shopper, { item: 'frame-brass' })).status, 200);
  const { look } = await import('../src/persona.js');
  assert.deepStrictEqual(look({ wear: JSON.stringify({ back: 'back-s1', frame: 'frame-s1', plate: 'plate-s1', felt: 'frame-brass' }) }).wear, { felt: 'frame-brass' }, 'a season item in a persona row is left off the seat');
  console.log('pass4: a pass item cannot be bought');

  // a refund of the pass: the seat goes, the unclaimed premium closes, the premium tokens still held come back and the items stay
  const p = await made();
  assert.strictEqual((await passBuy(p, 'p4-p1')).status, 200);
  assert.deepStrictEqual(seats(p), [{ season: season(), src: 'buy' }]);
  xpTo(p, 16500);
  for (const t of [4, 6, 8, 12]) assert.strictEqual((await claim(p, 'prem', t)).status, 200);
  assert.deepStrictEqual([row(p).tokens, owned(p)], [40, ['back-s1', 'frame-s1']]);
  sql('UPDATE players SET tokens = 25 WHERE id = ' + who(p));
  assert.strictEqual((await passBack(p, 'p4-p1')).status, 200);
  assert.deepStrictEqual([row(p).tokens, seats(p), owned(p), row(p).pass_until], [0, [], ['back-s1', 'frame-s1'], null], 'what is still held goes, the items stay');
  const closed = await claim(p, 'prem', 13);
  assert.deepStrictEqual([closed.status, closed.body.error], [403, 'premium']);
  assert.strictEqual((await view(p)).body.premium, false);
  assert.deepStrictEqual(sql("SELECT x FROM flags WHERE kind = 'refund' AND b = 'p4-p1:pass:" + season() + "'").map(f => f.x), [25]);
  assert.strictEqual((await all(p)).status, 200);
  assert.strictEqual(claimed(p).filter(x => x.startsWith('prem')).length, 4, 'Claim all leaves the premium cells closed');
  // a reversal gives the seat and the tokens back
  await hook(event('REFUND_REVERSED', p, PASS, 'p4-p1', { environment: 'PRODUCTION' }));
  assert.deepStrictEqual([seats(p), row(p).tokens], [[{ season: season(), src: 'buy' }], 25 + sum('free', 'tokens')]);
  assert.strictEqual((await claim(p, 'prem', 13)).status, 200);
  console.log('pass4: a pass refund closes the premium tiers and takes the tokens still held, a reversal opens them again');

  // a refund of VIP: one match played, refunded the same day
  const w = await made();
  await vipMonth(w, 'p4-w');
  await pubMatch(w);
  assert.deepStrictEqual(seats(w), [{ season: season(), src: 'vip' }], 'a counted match writes the seat');
  const xw = sql('SELECT xp FROM pass_xp WHERE player = ' + who(w) + ' AND season = ' + season())[0].xp;
  xpTo(w, Math.max(xw, 16500));
  assert.strictEqual((await claim(w, 'prem', 6)).status, 200);
  assert.strictEqual((await claim(w, 'prem', 4)).status, 200);
  // the month's 500 and the two tokens the match earned, with the premium 20
  const held = row(w).tokens;
  assert.strictEqual(held, 522);
  assert.strictEqual((await vipBack(w, 'p4-w')).status, 200);
  assert.deepStrictEqual([row(w).tokens, seats(w), owned(w)], [2, [], ['back-s1']], 'the month and the premium tokens go, what the match earned stays');
  const shut = await claim(w, 'prem', 12);
  assert.deepStrictEqual([shut.status, shut.body.error], [403, 'premium']);
  assert.strictEqual(sql("SELECT count(*) AS n FROM flags WHERE kind = 'refund' AND b = 'p4-w:pass:" + season() + "'")[0].n, 1);
  console.log('pass4: a VIP refund deletes the vip seat, closes the premium tiers and takes the tokens back');

  // a pass and VIP together: refunding the VIP month keeps the pass's seat
  const both = await made();
  await passBuy(both, 'p4-b1');
  await vipMonth(both, 'p4-b2');
  xpTo(both, 16500);
  await claim(both, 'prem', 6);
  assert.deepStrictEqual(seats(both), [{ season: season(), src: 'buy' }]);
  await vipBack(both, 'p4-b2');
  assert.deepStrictEqual([seats(both), (await claim(both, 'prem', 12)).status], [[{ season: season(), src: 'buy' }], 200]);
  console.log('pass4: a season another purchase holds keeps its seat');

  // a refunded VIP month that is reversed gives back the seats and premium tokens it took, and a second refund takes them again
  const rv = await made();
  await vipMonth(rv, 'p4-rv');
  sql("UPDATE purchases SET at = " + (Date.now() - 40 * DAY) + " WHERE tx = 'p4-rv'");
  const old40 = stamp(Date.now() - 40 * DAY);
  xpTo(rv, 16500);
  assert.strictEqual((await claim(rv, 'prem', 6)).status, 200);
  sql('INSERT INTO pass_seat (player, season, src) VALUES (' + who(rv) + ', ' + old40 + ", 'vip')");
  const heldRv = row(rv).tokens;
  const premTok = sql("SELECT coalesce(sum(delta), 0) AS n FROM token_log WHERE reason = 'pass' AND ref LIKE 'pass:%:prem:%' AND player = " + who(rv))[0].n;
  assert(premTok > 0);
  const seatsRv = () => seats(rv).map(s => s.season).sort();
  const wasRv = seatsRv();
  assert(wasRv.includes(season()) && wasRv.includes(old40));
  await vipBack(rv, 'p4-rv');
  assert.deepStrictEqual([seatsRv(), row(rv).tokens < heldRv - premTok + 1], [[], true], 'the refund takes every seat and the premium tokens');
  await hook(event('REFUND_REVERSED', rv, VIP, 'p4-rv', { environment: 'PRODUCTION' }));
  assert.deepStrictEqual([seatsRv(), row(rv).tokens], [wasRv, heldRv], 'the reversal gives the seats and the premium tokens back');
  const second = await claim(rv, 'prem', 12);
  assert.strictEqual(second.status, 200, 'the premium tiers are open again');
  await vipBack(rv, 'p4-rv');
  assert.deepStrictEqual(seatsRv(), [], 'a second refund takes the seats again');
  assert.strictEqual(sql("SELECT count(*) AS n FROM token_log WHERE ref LIKE 'pass-refund:%:p4-rv%' AND player = " + who(rv))[0].n, 2, 'with a ref of its own');
  assert(row(rv).tokens <= heldRv - premTok, 'and takes the premium tokens again');
  const shutRv = await claim(rv, 'prem', 18);
  assert.deepStrictEqual([shutRv.status, shutRv.body.error], [403, 'premium']);
  console.log('pass4: a reversed VIP refund gives back the seats and the premium tokens, and a second refund takes them again');

  // the same for the pass: refund, reversal, refund again
  const pr = await made();
  await passBuy(pr, 'p4-pr');
  xpTo(pr, 16500);
  for (const t of [4, 6, 8, 12]) await claim(pr, 'prem', t);
  assert.strictEqual(row(pr).tokens, 40);
  await passBack(pr, 'p4-pr');
  assert.deepStrictEqual([row(pr).tokens, seats(pr)], [0, []]);
  await hook(event('REFUND_REVERSED', pr, PASS, 'p4-pr', { environment: 'PRODUCTION' }));
  assert.deepStrictEqual([row(pr).tokens, seats(pr)], [40, [{ season: season(), src: 'buy' }]]);
  await passBack(pr, 'p4-pr');
  assert.deepStrictEqual([row(pr).tokens, seats(pr)], [0, []], 'a second refund takes the tokens again');
  await hook(event('REFUND_REVERSED', pr, PASS, 'p4-pr', { environment: 'PRODUCTION' }));
  assert.deepStrictEqual([row(pr).tokens, seats(pr)], [40, [{ season: season(), src: 'buy' }]], 'and a second reversal gives them back');
  console.log('pass4: a pass refunded, reversed and refunded again takes and returns the premium tokens each time');

  // a pass refunded after the VIP month that covered the same season has lapsed keeps the right
  const pv = await made();
  await passBuy(pv, 'p4-pv1');
  await vipMonth(pv, 'p4-pv2');
  xpTo(pv, 16500);
  assert.strictEqual((await claim(pv, 'prem', 6)).status, 200);
  assert.deepStrictEqual(seats(pv), [{ season: season(), src: 'buy' }]);
  sql('UPDATE players SET vip_until = 0 WHERE id = ' + who(pv));
  const heldPv = row(pv).tokens;
  await passBack(pv, 'p4-pv1');
  assert.deepStrictEqual([seats(pv), row(pv).tokens], [[{ season: season(), src: 'vip' }], heldPv], 'the paid VIP month holds the season, so the tokens stay');
  assert.strictEqual((await claim(pv, 'prem', 12)).status, 200);
  console.log('pass4: a pass refund leaves the season to a VIP month that was paid for it');

  // a restored VIP month: the refund reaches the account that lost it too
  const ra = await made();
  const rb = await made();
  await vipMonth(ra, 'p4-ra', { original_transaction_id: 'o-p4-ra' });
  xpTo(ra, 16500);
  assert.strictEqual((await claim(ra, 'prem', 6)).status, 200);
  await vipMonth(rb, 'p4-ra', { original_transaction_id: 'o-p4-ra' });
  xpTo(rb, 16500);
  assert.strictEqual((await claim(rb, 'prem', 6)).status, 200);
  assert.deepStrictEqual([seats(ra).length, seats(rb).length], [1, 1]);
  await vipBack(rb, 'p4-ra');
  assert.deepStrictEqual([seats(ra), seats(rb)], [[], []], 'both accounts lose the seat');
  assert.strictEqual(sql("SELECT count(*) AS n FROM token_log WHERE ref LIKE 'pass-refund:%' AND player IN (" + who(ra) + ', ' + who(rb) + ')')[0].n, 2);
  const lost = await claim(ra, 'prem', 12);
  assert.deepStrictEqual([lost.status, lost.body.error], [403, 'premium']);
  console.log('pass4: a refunded VIP month takes the premium right from the account a restore moved it away from');

  // a refund that meets claims in flight leaves no seat and no premium tokens behind
  for (let i = 0; i < 3; i++) {
    const rc = await made();
    await passBuy(rc, 'p4-rc' + i);
    xpTo(rc, 16500);
    await Promise.all([passBack(rc, 'p4-rc' + i), claim(rc, 'prem', 6), claim(rc, 'prem', 12), claim(rc, 'prem', 18), all(rc)]);
    assert.deepStrictEqual([seats(rc), row(rc).pass_until], [[], null], 'round ' + i + ': no seat');
    const premium = sql("SELECT coalesce(sum(delta), 0) AS n FROM token_log WHERE player = " + who(rc) + " AND (ref LIKE 'pass:%:prem:%' OR ref LIKE 'pass-refund:%')")[0].n;
    assert.strictEqual(premium, 0, 'round ' + i + ': the premium tokens are all taken back');
  }
  console.log('pass4: a refund that meets claims in flight leaves no seat and no premium tokens');

  // the days a month's rewards stay open, with the test account's clock on the 3rd, 7th and 8th of next month
  sql("UPDATE settings SET value = '1' WHERE key = 'rewardtest'");
  const now = new Date();
  const onDay = (months, day) => Math.round((Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + months, day, 12) - Date.now()) / DAY);
  const cur = season();
  const next = stamp(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 15));
  const t = await made();
  await vipMonth(t, 'p4-t');
  sql('UPDATE players SET dshift = ' + onDay(1, 3) + ' WHERE id = ' + who(t));
  xpTo(t, 16500, -cur);
  xpTo(t, 16500, -next);
  const vt = (await view(t)).body;
  assert.deepStrictEqual([vt.season, vt.cur, vt.premium, vt.prev && vt.prev.season, vt.waiting], [next, true, true, cur, FREE_CELLS + PREM_CELLS]);
  const w0 = row(t).chips;
  // last month's free tiers can still be claimed, its premium ones cannot: VIP holds only the month it is in
  assert.deepStrictEqual([(await claim(t, 'free', 3, { season: cur })).status, row(t).chips - w0], [200, 300]);
  const old = await claim(t, 'prem', 6, { season: cur });
  assert.deepStrictEqual([old.status, old.body.error], [403, 'premium']);
  assert.deepStrictEqual(claimed(t, -cur), ['free3']);
  assert.strictEqual((await claim(t, 'prem', 6)).status, 200);
  assert.strictEqual((await claim(t, 'free', 3, { season: 202501 })).body.error, 'season');
  // the 7th is the last day, the 8th is too late
  sql('UPDATE players SET dshift = ' + onDay(1, 7) + ' WHERE id = ' + who(t));
  assert.strictEqual((await claim(t, 'free', 5, { season: cur })).status, 200);
  sql('UPDATE players SET dshift = ' + onDay(1, 8) + ' WHERE id = ' + who(t));
  const late = await claim(t, 'free', 7, { season: cur });
  assert.deepStrictEqual([late.status, late.body.error], [403, 'closed']);
  assert.strictEqual((await view(t)).body.prev, null);
  // the month after: the same tiers pay again, with the same items
  sql('UPDATE players SET dshift = ' + onDay(2, 3) + ' WHERE id = ' + who(t));
  const later = stamp(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 2, 15));
  xpTo(t, 16500, -later);
  const w1 = row(t).chips;
  assert.strictEqual((await all(t)).status, 200);
  assert.deepStrictEqual([row(t).chips - w1, claimed(t, -later).length], [8000, FREE_CELLS + PREM_CELLS], 'VIP holds the new month, so both tracks');
  assert(sql("SELECT count(*) AS n FROM chip_log WHERE reason = 'pass' AND ref LIKE 'pass:-%' AND player = " + who(t))[0].n >= 13, 'refs of a test account are negative');
  // a pass bought on the 3rd of the new month gives that month's seat, not last month's; a seat for last month opens its premium tiers
  const nb = await made();
  sql('UPDATE players SET dshift = ' + onDay(1, 3) + ' WHERE id = ' + who(nb));
  xpTo(nb, 16500, -cur);
  xpTo(nb, 16500, -next);
  sql('INSERT INTO pass_seat (player, season, src) VALUES (' + who(nb) + ', ' + -next + ", 'buy')");
  const lastMonth = await claim(nb, 'prem', 6, { season: cur });
  assert.deepStrictEqual([lastMonth.status, lastMonth.body.error], [403, 'premium'], 'a seat for the new month does not open last month');
  assert.strictEqual((await claim(nb, 'prem', 6)).status, 200);
  sql('INSERT INTO pass_seat (player, season, src) VALUES (' + who(nb) + ', ' + -cur + ", 'buy')");
  assert.strictEqual((await claim(nb, 'prem', 6, { season: cur })).status, 200, 'a seat for last month opens it inside the window');
  sql("UPDATE settings SET value = '0' WHERE key = 'rewardtest'");
  // without the setting the shift does nothing
  assert.strictEqual((await view(t)).body.season, season());
  console.log('pass4: last month stays open to the 7th, premium only where there is a seat, and the next month repeats the tiers');

  // the lobby's dot and the Today sheet carry the count
  const d = await made();
  xpTo(d, 1650);
  assert.deepStrictEqual([(await call('GET', '/api/me', d)).body.today.pass, (await call('GET', '/api/today', d)).body.pass.waiting], [1, 1]);
  assert.strictEqual((await call('GET', '/api/me', g)).body.today.pass, 0);
  for (const x of mine) accounted(x);
  console.log('pass4: the waiting count reaches the lobby and the Today sheet');
}

// the review of the chip money: refunds that cross accounts and months, refused packs, repeated refunds, sandbox drops
async function reviewSec(rc) {
  const dropRow = (acc, day, sub, amount = 1300) => {
    sql("INSERT INTO vip_drops (day, sub, player) VALUES (" + day + ", '" + sub + "', " + who(acc) + ')');
    sql('UPDATE players SET chips = chips + ' + amount + ' WHERE id = ' + who(acc));
    sql('INSERT INTO chip_log (player, delta, reason, at, ref) VALUES (' + who(acc) + ', ' + amount + ", 'vip', " + Date.now() + ", 'vip:" + day + "')");
  };
  const today = Math.floor(Date.now() / DAY);
  const cancel = (acc, tx, until) => hook(event('CANCELLATION', acc, VIP, tx, { cancel_reason: 'CUSTOMER_SUPPORT', expiration_at_ms: until || Date.now(), environment: 'PRODUCTION' }));

  // a refund after a restore takes the drops from the account that collected them, not only the holder
  const a = await buyer();
  const b = await buyer();
  await vipMonth(a, 'rv-1');
  dropRow(a, today - 2, 'o-rv-1');
  dropRow(a, today - 1, 'o-rv-1');
  await vipMonth(b, 'rv-1');
  assert.strictEqual(sql("SELECT player FROM purchases WHERE tx = 'rv-1'")[0].player, b.id, 'the month moved to the second account');
  const bBefore = row(b).chips;
  await cancel(b, 'rv-1');
  assert.deepStrictEqual([row(a).chips, row(a).refunds], [5000 + 2600 - 2600, 1], 'the drops come back from the account that collected them');
  assert.strictEqual(row(b).chips, bBefore, 'and nothing from the one that holds the month');
  accounted(a);

  // two months refunded one after the other: the second takes only its own drops
  const c = await buyer();
  const u1 = Date.now() + 5 * DAY;
  const u2 = u1 + 30 * DAY;
  await vipMonth(c, 'rm-1', { expiration_at_ms: u1, original_transaction_id: 'o-rm' });
  await vipMonth(c, 'rm-2', { expiration_at_ms: u2, original_transaction_id: 'o-rm' });
  dropRow(c, today, 'o-rm');
  dropRow(c, Math.floor(u1 / DAY) + 1, 'o-rm', 1000);
  await cancel(c, 'rm-1', u1);
  assert.deepStrictEqual([row(c).chips, row(c).refunds], [5000 + 2300 - 1300, 1], 'the first month takes its drop');
  await cancel(c, 'rm-2', u2);
  assert.deepStrictEqual([row(c).chips, row(c).refunds], [5000, 2], 'the second takes only its own, the first one stays taken once');
  accounted(c);
  // and a reversal gives the drops back and lowers the count
  await hook(event('REFUND_REVERSED', c, VIP, 'rm-2', { environment: 'PRODUCTION' }));
  assert.deepStrictEqual([row(c).chips, row(c).refunds], [6000, 1], 'a reversed VIP refund returns the drops and the count');
  await cancel(c, 'rm-2', u2);
  assert.deepStrictEqual([row(c).chips, row(c).refunds], [5000, 2], 'and it can be refunded again');
  accounted(c);

  // VIP that ended on the account stops the drops even with a stored month
  const e = await buyer();
  await vipMonth(e, 'dv-1');
  sql('UPDATE players SET vip_until = 0 WHERE id = ' + who(e));
  const gone = await claimVip(e);
  assert.deepStrictEqual([gone.status, gone.body.error, row(e).chips], [403, 'vip', 5000], 'a month row alone pays nothing once VIP has ended');

  // sandbox drops stay off friend tables until wiped
  const sb = await buyer();
  await vipMonth(sb, 'sd-1', { environment: 'SANDBOX' });
  assert.strictEqual((await claimVip(sb)).status, 200);
  let r = row(sb);
  assert.deepStrictEqual([r.fresh, r.fresh_until > Date.now() + 3650 * DAY], [drop(), true], 'a sandbox drop is held like a sandbox pack');
  await adm('POST', 'wipe', ADMIN, { id: sb.id, confirm: true }, addr());
  r = row(sb);
  assert.deepStrictEqual([r.fresh, r.fresh_until], [0, null], 'and the wipe releases it');
  console.log('review: VIP refunds reach every collector and each month once, a reversal returns the drops, sandbox drops are held, no drop without VIP');

  // a sandbox month that is refunded releases its drops, and a later wipe does not take them a second time
  const sr = await buyer();
  await vipMonth(sr, 'sr-vip', { environment: 'SANDBOX' });
  assert.strictEqual((await claimVip(sr)).status, 200);
  assert.strictEqual(row(sr).fresh, drop());
  await cancel(sr, 'sr-vip', Date.now());
  assert.deepStrictEqual([row(sr).chips, row(sr).fresh, row(sr).fresh_until], [5000, 0, null], 'the refunded drops are not held any more');
  assert.strictEqual((await adm('POST', 'wipe', ADMIN, { id: sr.id, confirm: true }, addr())).body.chips, 0, 'and the wipe finds nothing to take');
  assert.deepStrictEqual([row(sr).chips, row(sr).debt], [5000, 0]);
  accounted(sr);

  // a refund and its reversal before a sandbox purchase credit it as sandbox, held without an end
  const se = await buyer();
  await hook(event('CANCELLATION', se, CHIP(8000), 'se-1', { cancel_reason: 'CUSTOMER_SUPPORT', environment: 'SANDBOX' }));
  await buy(se, 8000, 'se-1', { environment: 'SANDBOX' });
  await hook(event('REFUND_REVERSED', se, CHIP(8000), 'se-1', { environment: 'SANDBOX' }));
  assert.strictEqual(sql("SELECT env FROM chip_log WHERE ref = 'buy:se-1'")[0].env, 'SANDBOX', 'the credit is marked sandbox');
  assert.deepStrictEqual([row(se).chips, row(se).fresh, row(se).fresh_until > Date.now() + 3650 * DAY], [13000, 8000, true], 'and held off friend tables');

  // a sandbox pack refunded and then reversed is still wiped once, and the hold lifts with it
  const sv = await buyer();
  await buy(sv, 8000, 'sv-1', { environment: 'SANDBOX' });
  await hook(event('CANCELLATION', sv, CHIP(8000), 'sv-1', { cancel_reason: 'CUSTOMER_SUPPORT', environment: 'SANDBOX' }));
  await hook(event('REFUND_REVERSED', sv, CHIP(8000), 'sv-1', { environment: 'SANDBOX' }));
  assert.strictEqual(sql("SELECT env FROM chip_log WHERE ref = 'reversed:sv-1'")[0].env, 'SANDBOX', 'the chips given back are marked sandbox');
  assert.strictEqual(row(sv).chips, 13000);
  assert.strictEqual((await adm('POST', 'wipe', ADMIN, { id: sv.id, confirm: true }, addr())).body.chips, 8000, 'the wipe takes the pack back');
  assert.strictEqual((await adm('POST', 'wipe', ADMIN, { id: sv.id, confirm: true }, addr())).body.chips, 0, 'once');
  assert.deepStrictEqual([row(sv).chips, row(sv).debt, row(sv).fresh, row(sv).fresh_until], [5000, 0, 0, null], 'and the friend tables take its chips again');
  accounted(sv);

  // a refused pack is written down and never credited later, even from a place that is open
  const wa = await buyer('US', 'WA');
  await buy(wa, 8000, 'rf-1');
  assert.deepStrictEqual(sql("SELECT refused, refunded FROM purchases WHERE tx = 'rf-1'"), [{ refused: 1, refunded: 0 }]);
  await call('GET', '/api/me', wa, undefined, undefined, where('US', 'TX'));
  rc.subs[wa.id] = { [CHIP(8000)]: [{ id: 'x', store_transaction_id: 'rf-1', is_sandbox: false }] };
  assert.strictEqual((await call('POST', '/api/shop/sync', wa, undefined, undefined, where('US', 'TX'))).status, 200);
  assert.strictEqual(row(wa).chips, 5000, 'the sync from an open place credits nothing');
  assert.deepStrictEqual((await call('GET', '/api/purchases', wa)).body.purchases.map(x => [x.refused, x.refunded]), [[true, false]], 'the parent view says refused');
  await refundOf(wa, 8000, 'rf-1');
  assert.deepStrictEqual([row(wa).chips, row(wa).refunds, row(wa).debt], [5000, 0, 0], 'a refund of a refused pack takes nothing');
  accounted(wa);

  // a refusal that lands between the purchase row and its credit leaves the pack uncredited
  const rc2 = await buyer();
  sql("CREATE TRIGGER race_refuse AFTER INSERT ON purchases WHEN NEW.tx = 'race-1' BEGIN UPDATE purchases SET refused = 1 WHERE tx = NEW.tx; END");
  await buy(rc2, 8000, 'race-1');
  sql('DROP TRIGGER race_refuse');
  assert.deepStrictEqual([row(rc2).chips, sql("SELECT refused FROM purchases WHERE tx = 'race-1'")[0].refused], [5000, 1], 'a pack refused in the same batch is not credited');
  await refundOf(rc2, 8000, 'race-1');
  assert.deepStrictEqual([row(rc2).chips, row(rc2).debt], [5000, 0]);
  accounted(rc2);

  // refund, reversal, refund again
  const d = await buyer();
  await buy(d, 8000, 'cy-1');
  await refundOf(d, 8000, 'cy-1');
  assert.deepStrictEqual([row(d).chips, row(d).refunds], [5000, 1]);
  await hook(event('REFUND_REVERSED', d, CHIP(8000), 'cy-1', { environment: 'PRODUCTION' }));
  assert.deepStrictEqual([row(d).chips, row(d).refunds], [13000, 0]);
  await refundOf(d, 8000, 'cy-1');
  assert.deepStrictEqual([row(d).chips, row(d).refunds], [5000, 1], 'a second refund takes the pack again');
  await hook(event('REFUND_REVERSED', d, CHIP(8000), 'cy-1', { environment: 'PRODUCTION' }));
  await hook(event('REFUND_REVERSED', d, CHIP(8000), 'cy-1', { environment: 'PRODUCTION' }));
  assert.deepStrictEqual([row(d).chips, row(d).refunds], [13000, 0], 'a repeated reversal changes nothing');
  accounted(d);

  // a refund and its reversal that come before the purchase: the reversal credits the pack
  const f = await buyer();
  await refundOf(f, 8000, 'cy-2');
  await buy(f, 8000, 'cy-2');
  assert.strictEqual(row(f).chips, 5000, 'refunded first, so never credited');
  await hook(event('REFUND_REVERSED', f, CHIP(8000), 'cy-2', { environment: 'PRODUCTION' }));
  assert.deepStrictEqual([row(f).chips, row(f).refunds], [13000, 0], 'the reversal credits it');
  accounted(f);

  // a reversal whose credit fails stays open, so the store's retry pays it
  const rt = await buyer();
  await buy(rt, 8000, 'rt-1');
  await refundOf(rt, 8000, 'rt-1');
  sql("CREATE TRIGGER fail_back BEFORE INSERT ON chip_log WHEN NEW.ref LIKE 'reversed:%' BEGIN SELECT RAISE(ABORT, 'no'); END");
  await hook(event('REFUND_REVERSED', rt, CHIP(8000), 'rt-1', { environment: 'PRODUCTION' }));
  sql('DROP TRIGGER fail_back');
  assert.deepStrictEqual([row(rt).chips, row(rt).refunds], [5000, 1], 'nothing was paid while the credit failed');
  await hook(event('REFUND_REVERSED', rt, CHIP(8000), 'rt-1', { environment: 'PRODUCTION' }));
  assert.deepStrictEqual([row(rt).chips, row(rt).refunds], [13000, 0], 'the retry pays it');
  accounted(rt);
  const rk = await buyer();
  await hook(event('NON_RENEWING_PURCHASE', rk, PACK(80), 'rt-2', { environment: 'PRODUCTION' }));
  await hook(event('CANCELLATION', rk, PACK(80), 'rt-2', { cancel_reason: 'CUSTOMER_SUPPORT', environment: 'PRODUCTION' }));
  assert.strictEqual((await shopOf(rk)).tokens, 0);
  sql("CREATE TRIGGER fail_tok BEFORE INSERT ON token_log WHEN NEW.ref LIKE 'reversed:%' BEGIN SELECT RAISE(ABORT, 'no'); END");
  await hook(event('REFUND_REVERSED', rk, PACK(80), 'rt-2', { environment: 'PRODUCTION' }));
  sql('DROP TRIGGER fail_tok');
  await hook(event('REFUND_REVERSED', rk, PACK(80), 'rt-2', { environment: 'PRODUCTION' }));
  assert.strictEqual((await shopOf(rk)).tokens, 80, 'tokens come back on the retry too');
  console.log('review: a refused pack never credits later, refund and reversal cycles repeat, a reversal before the purchase credits the pack');

  // no usable place reads as unknown, and the packs close
  const pl = await buyer('CA');
  assert.deepStrictEqual((await checkOf(pl, CHIP(8000))).body, { ok: true });
  assert.deepStrictEqual((await checkOf(pl, CHIP(8000), {})).body, { ok: false, reason: 'closed' }, 'a call with no country closes it');
  assert.strictEqual(row(pl).country, null);
  await call('GET', '/api/me', pl, undefined, undefined, where('US', 'TX'));
  assert.deepStrictEqual((await checkOf(pl, CHIP(8000), where('US'))).body, { ok: false, reason: 'closed' }, 'a US call with no state closes it');
  assert.strictEqual(row(pl).state, null, 'and the old state is not kept');
  assert.deepStrictEqual((await checkOf(pl, CHIP(8000), where('US', 'TX'))).body, { ok: true });

  // a debt takes the bailout away on the profile as well as in the call
  const dbt = await buyer();
  sql('UPDATE players SET chips = 0, debt = 500 WHERE id = ' + who(dbt));
  assert.strictEqual((await call('GET', '/api/me', dbt, undefined, undefined, where('CA'))).body.bailout, false);
  sql('UPDATE players SET debt = 0 WHERE id = ' + who(dbt));
  assert.strictEqual((await call('GET', '/api/me', dbt, undefined, undefined, where('CA'))).body.bailout, true);

  // Apple: once per refused purchase the app is told how to ask for the money back; Google's was refunded for the buyer
  const kid = await buyer();
  sql("UPDATE players SET born = '" + bornAge(15) + "' WHERE id = " + who(kid));
  const ask = async () => (await call('GET', '/api/me', kid, undefined, undefined, where('CA'))).body.refundAsk;
  assert.strictEqual(await ask(), 0);
  await buy(kid, 8000, 'ap-1');
  await buy(kid, 8000, 'ap-g', { store: 'PLAY_STORE' });
  assert.strictEqual(await ask(), 1, 'the Apple purchase only');
  assert.strictEqual((await call('POST', '/api/shop/told', kid)).status, 200);
  assert.strictEqual(await ask(), 0, 'told once');
  await buy(kid, 8000, 'ap-2');
  assert.strictEqual(await ask(), 1, 'a second refused purchase asks again');
  await refundOf(kid, 8000, 'ap-2');
  assert.strictEqual(await ask(), 0, 'once Apple has refunded it nothing is left to ask');

  // the shop rows go with the account, and the old ones go at night
  const gx = await buyer();
  sql("INSERT INTO shop_ok (player, product, at) VALUES (" + who(gx) + ", '" + CHIP(8000) + "', " + (Date.now() - 2 * DAY) + ')');
  sql("INSERT INTO gone_tx (tx, hash, chips, until, grp) VALUES ('old-gone', 'h', 1, " + (Date.now() - 1000) + ", 'gg')");
  sql("INSERT INTO money_ids (hash, refunds, debt, until, grp) VALUES ('old-money', 0, 0, " + (Date.now() - 1000) + ", 'gg')");
  const t3 = new Date();
  await tick(Date.UTC(t3.getUTCFullYear(), t3.getUTCMonth(), t3.getUTCDate() + 1, 3, 5));
  assert.deepStrictEqual([sql("SELECT count(*) AS n FROM shop_ok WHERE player = " + who(gx))[0].n, sql("SELECT count(*) AS n FROM gone_tx WHERE tx = 'old-gone'")[0].n, sql("SELECT count(*) AS n FROM money_ids WHERE hash = 'old-money'")[0].n], [0, 0, 0], 'the night job clears them');
  await checkOf(gx, CHIP(8000));
  await vipMonth(gx, 'er-1');
  dropRow(gx, today, 'o-er-1');
  assert.deepStrictEqual([sql('SELECT count(*) AS n FROM shop_ok WHERE player = ' + who(gx))[0].n, sql('SELECT count(*) AS n FROM vip_drops WHERE player = ' + who(gx))[0].n], [1, 1]);
  assert.strictEqual((await call('DELETE', '/api/me', gx)).status, 200);
  assert.deepStrictEqual([sql('SELECT count(*) AS n FROM shop_ok WHERE player = ' + who(gx))[0].n, sql('SELECT count(*) AS n FROM vip_drops WHERE player = ' + who(gx))[0].n], [0, 0], 'deleting the account deletes both');
  console.log('review: no place reads as unknown, a debt hides the bailout, Apple is told once, shop rows are deleted');

  // a pass seen late runs to the end of the month it was bought in, by the sync or the webhook
  const monthOf = at => Date.UTC(new Date(at).getUTCFullYear(), new Date(at).getUTCMonth() + 1, 1);
  const ps = await buyer();
  const bought = Date.now() - 40 * DAY;
  rc.subs[ps.id] = { [PASS]: [{ id: 'x', store_transaction_id: 'ps-late', purchase_date: new Date(bought).toISOString(), is_sandbox: false }] };
  assert.strictEqual((await call('POST', '/api/shop/sync', ps)).status, 200);
  assert.strictEqual(sql("SELECT until FROM purchases WHERE tx = 'ps-late'")[0].until, monthOf(bought));
  const pw = await buyer();
  await hook(event('NON_RENEWING_PURCHASE', pw, PASS, 'ps-late2', { environment: 'PRODUCTION', store: 'APP_STORE', purchased_at_ms: bought }));
  assert.strictEqual(sql("SELECT until FROM purchases WHERE tx = 'ps-late2'")[0].until, monthOf(bought));
  console.log('review: a late pass gets the end of its own month');
}

// a pool of computer players with chips of their own, so a public table fills at once
function personaPool() {
  const stamp = Date.now();
  sql('DELETE FROM personas WHERE created = 1');
  sql('UPDATE personas SET chips = 100, topup = ' + stamp + ', busy = NULL');
  sql('WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 29) INSERT INTO personas (id, name_seed, avatar, level, xp, games, wins, chips, topup, busy, busy_at, created) ' +
    "SELECT lower(hex(randomblob(16))), i, '1,1,1,0', 1, 0, 0, 0, 10000000, " + stamp + ', NULL, 0, 1 FROM n');
}

// sits at a public table and plays the match to its end; the id of the match
async function pubMatch(acc, stake = 100) {
  const h = await hub(acc);
  const sat = h.next(m => m.t === 'seated' || m.t === 'error');
  h.send({ t: 'quick', stake: stake });
  const s = await sat;
  assert.strictEqual(s.t, 'seated', 'quick: ' + s.k);
  const r = seated(s);
  await within(played(r), 120000, 'match end');
  await sleep(800);
  r.ws.close();
  h.ws.close();
  return sql('SELECT match FROM match_seat WHERE player = ' + who(acc) + " AND code = '" + s.code + "'")[0].match;
}

// what counts toward missions, achievements, the pass and the league: public tables and tournaments, once per settled seat
async function missionsSec() {
  personaPool();
  const season = () => { const d = new Date(); return d.getUTCFullYear() * 100 + d.getUTCMonth() + 1; };
  const missions = acc => sql('SELECT day, slot, key, need, have, paid FROM mission WHERE player = ' + who(acc) + ' ORDER BY day, slot');
  const evs = acc => sql("SELECT ref FROM ev_done WHERE ref LIKE '%:" + acc.id + "' ORDER BY ref").map(r => r.ref);
  const passXp = acc => sql('SELECT season, xp FROM pass_xp WHERE player = ' + who(acc));
  // a mission that the match finished is paid at once and adds its 100
  const paidXp = acc => 100 * sql('SELECT count(*) AS n FROM mission WHERE paid = 1 AND player = ' + who(acc))[0].n;
  const pub = pubMatch;
  const mine = [];

  // a signed-in player: one match counts once everywhere
  const a = await member();
  mine.push(a);
  const m1 = await pub(a);
  let row = sql('SELECT pub_matches, cups, pub_wins, hands, win_run, play_days, play_day, xp FROM players WHERE id = ' + who(a))[0];
  assert.deepStrictEqual([row.pub_matches, row.cups], [1, 0]);
  assert.strictEqual(row.pub_wins, row.win_run, 'a win starts a run, a loss clears it');
  assert.strictEqual(row.play_days, 1);
  assert.strictEqual(row.play_day, Math.floor(Date.now() / DAY));
  assert.strictEqual(row.xp, 40 + 30 * row.pub_wins + 5 * row.hands, 'the counters follow what the match paid');
  assert.deepStrictEqual(evs(a), ['m:' + m1 + ':' + a.id]);
  assert.deepStrictEqual(passXp(a), [{ season: season(), xp: row.xp + paidXp(a) }], 'pass xp is the match xp and the missions paid');
  let ms = missions(a);
  assert.deepStrictEqual(ms.map(x => x.slot), ['easy', 'hard', 'medium']);
  assert.deepStrictEqual(ms.map(x => x.day), [row.play_day, row.play_day, row.play_day]);
  assert.deepStrictEqual([ms[0].key, ms[0].need, ms[0].have], ['match', 2, 1]);
  assert(['win', 'hand', 'final'].includes(ms[1].key));
  assert(['match', 'pick'].includes(ms[2].key));
  const hard = ms[1];
  assert.strictEqual(ms[2].have, ms[2].key === 'match' ? 1 : ms[2].have);
  assert.strictEqual(hard.have, hard.key === 'win' ? row.pub_wins : hard.key === 'hand' ? Math.min(row.hands, 2) : 0);
  // the spec's route names answer from the rewards part, the others fall through to the account routes
  assert.strictEqual((await call('POST', '/api/league/join', a)).body.error, 'none');
  assert.strictEqual((await call('POST', '/api/season', a)).body.error, 'nope');
  assert.strictEqual(sql('SELECT count(*) AS n FROM league_member WHERE who = ' + who(a))[0].n, 0, 'nobody joins a league here');
  console.log('missions: a public match counts once toward the counters, the missions and pass xp');

  // the next match adds; the day's variants stay as they were made
  const before = ms.map(x => [x.slot, x.key, x.need]);
  const m2 = await pub(a);
  ms = missions(a);
  assert.deepStrictEqual(ms.map(x => [x.slot, x.key, x.need]), before, 'variants are stable');
  assert.deepStrictEqual([ms[0].have, ms[0].paid], [2, 1], 'the easy mission is full and paid');
  row = sql('SELECT pub_matches, play_days, xp FROM players WHERE id = ' + who(a))[0];
  assert.deepStrictEqual([row.pub_matches, row.play_days], [2, 1], 'a second match on the same day is not a second day');
  assert.deepStrictEqual(evs(a), ['m:' + m1 + ':' + a.id, 'm:' + m2 + ':' + a.id].sort());
  assert.strictEqual(passXp(a)[0].xp, row.xp + paidXp(a));
  console.log('missions: variants are stable and a second match adds');

  // a guest counts for missions and the counters, not for the pass or a league
  const g = await guest();
  mine.push(g);
  await pub(g);
  assert.strictEqual(sql('SELECT pub_matches FROM players WHERE id = ' + who(g))[0].pub_matches, 1);
  ms = missions(g);
  assert.strictEqual(ms.length, 3);
  assert.deepStrictEqual([ms[0].key, ms[0].have], ['match', 1]);
  assert(ms.every(x => x.key !== 'final'), 'a guest is never asked to reach a final');
  assert.deepStrictEqual(passXp(g), [], 'a guest has no pass xp');
  console.log('missions: a guest counts, without pass xp');

  // the discard variant counts the pick-ups: today's rows are laid down first, so the pick variant is the one that runs
  const today = Math.floor(Date.now() / DAY);
  const seed = acc => sql("INSERT INTO mission (player, day, slot, key, need) VALUES (" + who(acc) + ', ' + today + ", 'easy', 'match', 2), (" + who(acc) + ', ' + today + ", 'medium', 'pick', 3), (" + who(acc) + ', ' + today + ", 'hard', 'hand', 2)");
  const pk = await member();
  mine.push(pk);
  seed(pk);
  const hp = await hub(pk);
  const sp = hp.next(m => m.t === 'seated');
  hp.send({ t: 'quick', stake: 100 });
  const rp = seated(await sp);
  await within(played(rp, { pick: true }), 120000, 'match end');
  await sleep(800);
  const took = rp.log.filter(e => (e.k === 'take' || e.k === 'claim') && e.p === 0).length;
  assert(took >= 3, 'the player took ' + took + ' discards');
  ms = missions(pk);
  assert.deepStrictEqual(ms.map(x => [x.key, x.need]), [['match', 2], ['hand', 2], ['pick', 3]], 'the seeded variants were kept');
  assert.strictEqual(ms[2].have, Math.min(3, took), 'every pick-up counted, up to the need');
  rp.ws.close();
  hp.ws.close();
  console.log('missions: the discard variant counts pick-ups');

  // a pay() that fails right after the count and runs again counts once, even when the count itself is run past its early check
  const rr = await member();
  mine.push(rr);
  seed(rr);
  sql("INSERT OR REPLACE INTO settings (key, value) VALUES ('failpay', '1')");
  const mr = await pub(rr);
  assert.strictEqual(sql("SELECT value FROM settings WHERE key = 'failpay'")[0].value, '0', 'the hook fired');
  sql("DELETE FROM settings WHERE key = 'failpay'");
  const rrow = sql('SELECT pub_matches, hands, xp FROM players WHERE id = ' + who(rr))[0];
  assert.strictEqual(rrow.pub_matches, 1, 'the match counted once');
  assert.deepStrictEqual(evs(rr), ['m:' + mr + ':' + rr.id]);
  assert.deepStrictEqual(passXp(rr), [{ season: season(), xp: rrow.xp + paidXp(rr) }], 'pass xp moved once');
  const mrr = missions(rr);
  assert.deepStrictEqual([mrr[0].have, mrr[1].have], [1, Math.min(rrow.hands, 2)], 'the missions moved once');
  accounted(rr);
  console.log('missions: a rerun of pay() counts once');

  // a payout that failed after the count is made up by the rerun, which finds the count done
  const np = await member();
  mine.push(np);
  sql('INSERT INTO mission (player, day, slot, key, need) VALUES (' + who(np) + ', ' + today + ", 'easy', 'match', 1), (" + who(np) + ', ' + today + ", 'medium', 'pick', 99), (" + who(np) + ', ' + today + ", 'hard', 'hand', 99)");
  sql("INSERT OR REPLACE INTO settings (key, value) VALUES ('failpay', '1'), ('failpay_nopay', '1')");
  const mn = await pub(np);
  sql("DELETE FROM settings WHERE key IN ('failpay', 'failpay_nopay')");
  assert.deepStrictEqual(evs(np), ['m:' + mn + ':' + np.id]);
  assert.strictEqual(missions(np)[0].paid, 1, 'the finished mission was paid by the rerun');
  assert.strictEqual(sql("SELECT count(*) AS n FROM chip_log WHERE reason = 'mission' AND player = " + who(np))[0].n, 1);
  accounted(np);
  console.log('missions: a payout lost after the count is paid on the rerun');

  // friend tables count nothing, with a stake or free, achievements on
  const achWas = sql("SELECT value FROM settings WHERE key = 'ach'").map(r => r.value)[0];
  sql("INSERT OR REPLACE INTO settings (key, value) VALUES ('ach', '1')");
  for (const stake of [100, 0]) {
    const [f1, f2, f3] = [await member(), await member(), await member()];
    mine.push(f1, f2, f3);
    link(f1, f2, f3);
    const x1 = client('/ws/new');
    await x1.ready;
    x1.send({ t: 'create', auth: f1.auth, players: 3, games: 3, stake: stake });
    const jf = await x1.next(m => m.t === 'joined');
    const others = [];
    for (const acc of [f2, f3]) {
      const c = client('/ws/' + jf.code);
      await c.ready;
      c.send({ t: 'join', auth: acc.auth });
      await c.next(m => m.t === 'joined');
      others.push(c);
    }
    const fin = [x1, ...others].map(c => played(c));
    x1.send({ t: 'start' });
    await within(Promise.all(fin), 120000, 'match end');
    await sleep(800);
    for (const acc of [f1, f2, f3]) {
      assert.deepStrictEqual([sql('SELECT pub_matches, pub_wins, win_run, hands, play_day FROM players WHERE id = ' + who(acc))[0], missions(acc), evs(acc), passXp(acc)], [{ pub_matches: 0, pub_wins: 0, win_run: 0, hands: 0, play_day: 0 }, [], [], []]);
      assert.deepStrictEqual([achKeys(acc), sql("SELECT ref FROM chip_log WHERE reason = 'achievement' AND player = " + who(acc))], [[], []], 'a friend table earns no achievement');
    }
    for (const c of [x1, ...others]) c.ws.close();
    console.log('missions: a friend table counts nothing with a stake of ' + stake);
  }
  sql(achWas === undefined ? "DELETE FROM settings WHERE key = 'ach'" : "UPDATE settings SET value = '" + achWas + "' WHERE key = 'ach'");

  // a seat that left the match counts nothing, and no rows are made for it, once the match has settled; a seat that stayed does count
  let l, stay, ws;
  for (let i = 0; ; i++) {
    [l, stay] = [await member(), await member()];
    mine.push(l, stay);
    const [hl, hs] = [await hub(l), await hub(stay)];
    const sl = hl.next(m => m.t === 'seated');
    hl.send({ t: 'quick', stake: 100 });
    const L = await sl;
    const ss = hs.next(m => m.t === 'seated');
    hs.send({ t: 'quick', stake: 100 });
    const S = await ss;
    // the table fills with computer players after a moment, so the second player can land at another one
    if (S.code === L.code) {
      ws = [hl, hs, seated(L), seated(S)];
      break;
    }
    assert(i < 4, 'two players share a table');
    hl.ws.close();
    hs.ws.close();
  }
  const [rl, rs] = ws.slice(2);
  const stayed = played(rs);
  await rl.next(m => m.t === 'state');
  rl.send({ t: 'leave' });
  await within(stayed, 120000, 'match end');
  const code = sql('SELECT code FROM match_seat WHERE player = ' + who(l))[0].code;
  for (let i = 0; i < 100 && sql("SELECT count(*) AS n FROM match_seat WHERE code = '" + code + "' AND net IS NULL AND fake = 0")[0].n; i++) await sleep(200);
  assert.strictEqual(sql("SELECT count(*) AS n FROM match_seat WHERE code = '" + code + "' AND net IS NULL AND fake = 0")[0].n, 0, 'the match settled');
  assert.strictEqual(evs(stay).length, 1, 'the seat that stayed counted');
  assert.deepStrictEqual([sql('SELECT pub_matches FROM players WHERE id = ' + who(l))[0].pub_matches, evs(l), passXp(l), missions(l)], [0, [], [], []]);
  ws.forEach(c => c.ws.close());
  console.log('missions: a leaver counts nothing');

  // the missions switch stops the missions and nothing else
  sql("UPDATE settings SET value = '0' WHERE key = 'missions'");
  const q = await member();
  mine.push(q);
  await pub(q);
  sql("UPDATE settings SET value = '1' WHERE key = 'missions'");
  assert.deepStrictEqual([sql('SELECT pub_matches FROM players WHERE id = ' + who(q))[0].pub_matches, missions(q), passXp(q).length], [1, [], 1]);
  console.log('missions: with the switch off no rows are made and the rest still counts');

  // a shifted test account lands in negated keys, and only while rewardtest is on
  const t = await member();
  mine.push(t);
  sql('UPDATE players SET dshift = 3 WHERE id = ' + who(t));
  await pub(t);
  assert.strictEqual(sql('SELECT play_day FROM players WHERE id = ' + who(t))[0].play_day, Math.floor(Date.now() / DAY), 'the shift is ignored with the switch off');
  sql("UPDATE settings SET value = '1' WHERE key = 'rewardtest'");
  await pub(t);
  sql("UPDATE settings SET value = '0' WHERE key = 'rewardtest'");
  const day = -(Math.floor(Date.now() / DAY) + 3);
  assert.deepStrictEqual(missions(t).map(x => x.day).filter(d => d < 0), [day, day, day]);
  assert.strictEqual(sql('SELECT play_day FROM players WHERE id = ' + who(t))[0].play_day, day);
  assert(passXp(t).some(x => x.season < 0), 'the pass season is negated too');
  console.log('missions: a shifted account lands in negated keys');

  // deleting the account takes its rows; this runs before the cleanup below, which would empty them anyway
  assert(missions(a).length && passXp(a).length && evs(a).length, 'the account has rows to delete');
  assert.strictEqual((await call('DELETE', '/api/me', a)).status, 200);
  assert.deepStrictEqual([missions(a), passXp(a), evs(a)], [[], [], []]);
  mine.splice(mine.indexOf(a), 1);
  console.log('missions: deleting the account takes its rows');

  // the night's cleanup keeps the rows of the last 35 days, shifted or not; a negated key is compared by its size
  const T = Date.UTC(2031, 5, 20, 3, 5);
  const d0 = Math.floor(T / DAY);
  const w0 = Math.floor((T - 4 * DAY) / (7 * DAY));
  const mday = d => "('old', " + d + ", 'easy', 'match', 2)";
  sql('INSERT INTO mission (player, day, slot, key, need) VALUES ' + [d0 - 36, d0 - 34, -(d0 - 36), -(d0 - 34)].map(mday).join(', '));
  sql("INSERT INTO ev_done (ref, at) VALUES ('old1', " + (T - 36 * DAY) + "), ('old2', " + (T - 34 * DAY) + ')');
  sql('INSERT INTO wheel (player, day, src, slot, kind, prize, at) VALUES ' + [d0 - 36, d0 - 34, -(d0 - 36), -(d0 - 34)].map(d => "('old', " + d + ", 'free', 0, 'chips', 150, 0)").join(', '));
  sql('INSERT INTO wheel_ad (player, day, at) VALUES ' + [d0 - 36, d0 - 34, -(d0 - 36), -(d0 - 34)].map(d => "('old', " + d + ', 0)').join(', '));
  sql('INSERT INTO league_member (group_id, week, who) VALUES ' + [w0 - 11, w0 - 9, -(w0 - 11), -(w0 - 9)].map((w, i) => '(0, ' + w + ", 'old" + i + "')").join(', '));
  sql('INSERT INTO pass_xp (player, season, xp) VALUES ' + [203004, 203005, -203004, -203005].map(x => "('old', " + x + ', 1)').join(', '));
  await tick(T);
  const kept = [-(d0 - 34), d0 - 34];
  assert.deepStrictEqual(sql("SELECT day FROM mission WHERE player = 'old' ORDER BY day").map(x => x.day), kept);
  assert.deepStrictEqual(sql("SELECT day FROM wheel WHERE player = 'old' ORDER BY day").map(x => x.day), kept);
  assert.deepStrictEqual(sql("SELECT day FROM wheel_ad WHERE player = 'old' ORDER BY day").map(x => x.day), kept);
  assert.deepStrictEqual(sql("SELECT week FROM league_member WHERE who LIKE 'old%' ORDER BY week").map(x => x.week), [-(w0 - 9), w0 - 9]);
  assert.deepStrictEqual(sql("SELECT season FROM pass_xp WHERE player = 'old' ORDER BY season").map(x => x.season), [-203005, 203005]);
  assert.deepStrictEqual(sql("SELECT ref FROM ev_done WHERE ref LIKE 'old%'").map(x => x.ref), ['old2']);
  for (const t of ['mission', 'wheel', 'wheel_ad', 'pass_xp']) sql('DELETE FROM ' + t + " WHERE player = 'old'");
  sql("DELETE FROM league_member WHERE who LIKE 'old%'");
  sql("DELETE FROM ev_done WHERE ref LIKE 'old%'");
  console.log('missions: the cleanup keeps 35 days');

  // the money from all of it, the shifted account included, is still in the ledger
  for (const acc of mine) accounted(acc);
  console.log('sum: the chip log adds up to every balance and debt used here');
}

async function wheelSec() {
  const setting = (k, v) => sql("UPDATE settings SET value = '" + v + "' WHERE key = '" + k + "'");
  const spin = (acc, src) => call('POST', '/api/wheel/spin', acc, { src: src || 'free' });
  const today = Math.floor(Date.now() / DAY);
  const mine = [];

  const odds = (await call('GET', '/api/wheel', await member())).body.odds;
  assert.strictEqual(odds.reduce((n, s) => n + s.parts, 0), 1000, 'the odds are 1,000 parts');
  assert.deepStrictEqual(odds.map(s => s.parts / 10), [31.4, 25.5, 17.6, 11.8, 7.8, 2.9, 1, 2], 'the shown percentages');
  assert.deepStrictEqual(odds.map(s => s.kind + s.prize), ['chips150', 'chips250', 'chips350', 'chips500', 'chips800', 'chips2000', 'chips5000', 'tokens5']);
  console.log('wheel: the odds are 1,000 parts and read as shown');

  // one free spin a day; the second is refused and the first result stays
  const a = await member();
  mine.push(a);
  setting('wheelpick', 1);
  const before = row(a).chips;
  const r = await spin(a);
  assert.deepStrictEqual([r.status, r.body.slot, r.body.kind, r.body.prize, r.body.chips], [200, 1, 'chips', 250, before + 250]);
  assert.strictEqual(sql("SELECT value FROM settings WHERE key = 'wheelpick'")[0].value, '', 'the pick is used once');
  assert.deepStrictEqual(sql('SELECT delta, reason, ref FROM chip_log WHERE player = ' + who(a) + " AND reason = 'wheel'"), [{ delta: 250, reason: 'wheel', ref: 'wheel:' + today + ':free' }]);
  const again = await spin(a);
  assert.deepStrictEqual([again.status, again.body.error], [409, 'used']);
  assert.strictEqual(row(a).chips, before + 250);
  const v = (await call('GET', '/api/wheel', a)).body;
  assert.deepStrictEqual([v.free, v.last.slot], [false, 1]);
  assert.strictEqual((await call('GET', '/api/me', a)).body.today.spin, false);
  accounted(a);
  console.log('wheel: one free spin a day');

  // two taps at once draw once and pay once
  const b = await member();
  mine.push(b);
  const both = await Promise.all([spin(b), spin(b), spin(b)]);
  assert(both.every(x => x.status === 200 || x.body.error === 'used'));
  const won = both.filter(x => x.status === 200);
  assert(won.length >= 1 && won.every(x => x.body.slot === won[0].body.slot), 'the same slice for every tap that was answered');
  assert.strictEqual(sql('SELECT count(*) AS n FROM wheel WHERE player = ' + who(b))[0].n, 1);
  const paid = sql("SELECT count(*) AS n FROM chip_log WHERE reason = 'wheel' AND player = " + who(b))[0].n + sql("SELECT count(*) AS n FROM token_log WHERE reason = 'wheel' AND player = " + who(b))[0].n;
  assert.strictEqual(paid, 1, 'paid once');
  // the race itself: a spin that gets past the early check meets the row and the guard in its batch, and pays nothing
  const before2 = row(b).chips + row(b).tokens;
  sql("INSERT OR REPLACE INTO settings (key, value) VALUES ('wheelrace', '1')");
  const late = await spin(b);
  sql("DELETE FROM settings WHERE key = 'wheelrace'");
  assert.deepStrictEqual([late.status, late.body.slot], [200, won[0].body.slot], 'the loser is answered with the winning draw');
  assert.strictEqual(row(b).chips + row(b).tokens, before2, 'and pays nothing');
  assert.strictEqual(sql('SELECT count(*) AS n FROM wheel WHERE player = ' + who(b))[0].n, 1);
  accounted(b);
  console.log('wheel: parallel spins pay once');

  // the token slice sits outside the daily earn cap, and two players landing it on one day are both paid
  const t1 = await member();
  const t2 = await member();
  mine.push(t1, t2);
  // t1 has already earned the day's 20 tokens, so a prize counted toward the cap would be refused
  sql('UPDATE players SET earn_day = ' + today + ', earned = 20 WHERE id = ' + who(t1));
  for (const t of [t1, t2]) {
    setting('wheelpick', 7);
    const x = await spin(t);
    assert.deepStrictEqual([x.status, x.body.kind, x.body.prize, x.body.tokens], [200, 'tokens', 5, 5]);
    assert.deepStrictEqual([row(t).tokens, row(t).earned], [5, t === t1 ? 20 : 0], 'the cap does not count it and does not stop it');
    assert.deepStrictEqual(sql('SELECT delta, ref FROM token_log WHERE player = ' + who(t)), [{ delta: 5, ref: 'wheel:' + t.id + ':' + today + ':free' }]);
  }
  console.log('wheel: the token slice is paid to every player, outside the cap');

  // a chip slice repays a debt first
  const d = await member();
  sql('UPDATE players SET chips = 0, debt = 100 WHERE id = ' + who(d));
  setting('wheelpick', 2);
  assert.strictEqual((await spin(d)).status, 200);
  assert.deepStrictEqual([row(d).chips, row(d).debt], [250, 0]);
  console.log('wheel: a prize repays a debt first');

  // a shifted account gets a second day, in negated keys
  setting('rewardtest', 1);
  sql('UPDATE players SET dshift = 1 WHERE id = ' + who(a));
  setting('wheelpick', 0);
  const s = await spin(a);
  setting('rewardtest', 0);
  assert.strictEqual(s.status, 200);
  assert.deepStrictEqual(sql('SELECT day FROM wheel WHERE player = ' + who(a) + ' ORDER BY day').map(x => x.day), [-(today + 1), today]);
  assert.strictEqual(sql('SELECT ref FROM chip_log WHERE player = ' + who(a) + " AND ref LIKE 'wheel:-%'").length, 1);
  assert.strictEqual((await spin(a)).body.error, 'used', 'with the switch off the shift is ignored');
  accounted(a);
  console.log('wheel: a shifted account spins on its own day');

  // the ad spin: no slot, no spin; with a slot one spin, once
  const g = await guest();
  mine.push(g);
  assert.deepStrictEqual([(await spin(g, 'ad')).status, (await spin(g, 'ad')).body.error], [409, 'noad']);
  sql('INSERT INTO wheel_ad (player, day, at) VALUES (' + who(g) + ', ' + today + ', ' + Date.now() + ')');
  assert.strictEqual((await call('GET', '/api/today', g)).body.wheel.ad, true, 'the day lists the waiting ad spin');
  assert.strictEqual((await spin(g, 'ad')).status, 200, 'a guest spins too');
  assert.strictEqual((await call('GET', '/api/today', g)).body.wheel.ad, false, 'and not once it is taken');
  assert.strictEqual((await spin(g, 'ad')).body.error, 'used');
  assert.strictEqual(sql('SELECT used FROM wheel_ad WHERE player = ' + who(g))[0].used, 1);
  assert.strictEqual((await spin(g)).status, 200, 'the free spin is its own');
  assert.strictEqual((await spin(g, 'other')).status, 400);
  accounted(g);
  console.log('wheel: the ad spin needs its slot');

  // the switch
  setting('wheel', 0);
  const c = await member();
  mine.push(c);
  assert.deepStrictEqual([(await spin(c)).body.error, (await call('GET', '/api/wheel', c)).body.on, (await call('GET', '/api/me', c)).body.today.spin], ['off', false, false]);
  setting('wheel', 1);
  assert.strictEqual((await spin(c)).status, 200);
  assert.strictEqual((await call('GET', '/api/wheel')).status, 401);
  console.log('wheel: the switch');
  for (const x of mine) if (!raw.has(x.id)) accounted(x);
}

// the twenty achievements: what each pays, when it is checked and who is paid
async function achSec() {
  const AMOUNTS = { first_match: 500, first_win: 1000, first_hand: 500, matches_10: 1000, matches_100: 5000, matches_1000: 20000, run_3: 2000, run_5: 5000, hands_100: 5000, first_cup: 1000,
    cup_final: 2500, cup_win: 5000, streak_7: 2000, days_30: 5000, level_10: 2000, level_25: 5000, level_50: 15000, first_friend: 500, friends_10: 2000, first_gift: 500 };
  const lines = [['first_match', 'pub_matches', 1], ['first_win', 'pub_wins', 1], ['first_hand', 'hands', 1], ['matches_10', 'pub_matches', 10], ['matches_100', 'pub_matches', 100],
    ['matches_1000', 'pub_matches', 1000], ['run_3', 'win_run', 3], ['run_5', 'win_run', 5], ['hands_100', 'hands', 100], ['first_cup', 'cups', 1], ['streak_7', 'streak', 7],
    ['days_30', 'play_days', 30], ['level_10', 'level', 10], ['level_25', 'level', 25], ['level_50', 'level', 50]];
  const setting = (k, v) => sql("UPDATE settings SET value = '" + v + "' WHERE key = '" + k + "'");
  const sha = x => crypto.createHash('sha256').update(x).digest('hex');
  const set = (acc, cols) => sql('UPDATE players SET ' + Object.entries(cols).map(([k, v]) => k + ' = ' + v).join(', ') + ' WHERE id = ' + who(acc));
  const total = keys => keys.reduce((n, k) => n + AMOUNTS[k], 0);
  // the chips the log says the achievements paid, with their refs
  const paid = acc => sql("SELECT ref, delta FROM chip_log WHERE reason = 'achievement' AND player = " + who(acc) + ' ORDER BY ref');
  const owed = r => lines.filter(l => r[l[1]] >= l[2]).map(l => l[0]);
  const get = acc => call('GET', '/api/achievements', acc);
  const today = Math.floor(Date.now() / DAY);
  setting('ach', 1);
  personaPool();
  const mine = [];
  const made = async make => { const a = await make(); mine.push(a); return a; };

  const akey = signer('apple');
  const ajwk = Object.assign(akey.key.publicKey.export({ format: 'jwk' }), { kid: akey.kid, alg: 'RS256', use: 'sig' });
  const stub = fake('apple', port('APPLE', 8791), (q, r) => r.end(q.url === '/auth/keys' ? JSON.stringify({ keys: [ajwk] }) : q.url === '/auth/token' ? JSON.stringify({ refresh_token: 'rt.ach' }) : '{}'));
  await stub.listening$;
  const linkApple = async acc => {
    const sub = 'ach.' + crypto.randomBytes(6).toString('hex');
    const n = (await call('POST', '/api/apple/nonce')).body.nonce;
    const o = { iss: 'https://appleid.apple.com', aud: 'com.aytutuna.amerikano', exp: Math.floor(Date.now() / 1000) + 600, sub: sub, nonce: sha(n) };
    const head = b64u(JSON.stringify({ alg: 'RS256', kid: akey.kid })) + '.' + b64u(JSON.stringify(o));
    const token = head + '.' + crypto.sign('RSA-SHA256', Buffer.from(head), akey.key.privateKey).toString('base64url');
    const r = await call('POST', '/api/apple/link', acc, { token: token, nonce: n, code: 'code-' + sub, born: BORN });
    assert.strictEqual(r.status, 200, 'link ' + r.status);
  };

  // twenty keys and 80,500 chips, as the route lists them
  const a = await made(member);
  const v = (await get(a)).body;
  assert.deepStrictEqual(v.list.map(x => [x.key, x.chips]), Object.entries(AMOUNTS));
  assert.deepStrictEqual([v.on, v.signed, v.done, v.total, v.list.reduce((n, x) => n + x.chips, 0)], [true, true, 0, 20, 80500]);
  assert.strictEqual(Object.values(AMOUNTS).reduce((n, x) => n + x, 0), 80500);
  assert.strictEqual((await call('GET', '/api/achievements')).status, 401);
  console.log('ach: twenty keys that sum to 80,500');

  // counters start at 0 whatever the old table counts say, so a guest with a long history is paid nothing on linking
  const old = await made(guest);
  set(old, { pub_games: 40, games: 50, wins: 10 });
  const chips0 = row(old).chips;
  await linkApple(old);
  assert.deepStrictEqual([achKeys(old), paid(old), row(old).chips], [[], [], chips0 + 2500]);
  console.log('ach: old pub_games and wins count for nothing');

  // a guest's counts run and are paid when Apple is linked: what is below the lines pays nothing, what is at them pays
  const low = await made(guest);
  set(low, { pub_matches: 9, pub_wins: 0, hands: 99, win_run: 4, cups: 0, play_days: 29, level: 24, streak: 6 });
  const lv = (await get(low)).body;
  assert.deepStrictEqual([lv.signed, lv.done, lv.list.find(x => x.key === 'matches_10').have, lv.list.find(x => x.key === 'hands_100').have, lv.list.find(x => x.key === 'level_25').have], [false, 0, 9, 99, 24]);
  assert.deepStrictEqual(achKeys(low), [], 'nothing is paid to a guest');
  await linkApple(low);
  assert.deepStrictEqual(achKeys(low), ['first_hand', 'first_match', 'level_10', 'run_3']);
  assert.strictEqual(paid(low).reduce((n, x) => n + x.delta, 0), total(achKeys(low)));
  const top = await made(guest);
  set(top, { pub_matches: 1000, pub_wins: 1, hands: 100, win_run: 5, cups: 1, play_days: 30, level: 50, streak: 7 });
  const topChips = row(top).chips;
  await linkApple(top);
  const all = Object.keys(AMOUNTS).filter(k => !['cup_final', 'cup_win', 'first_friend', 'friends_10', 'first_gift'].includes(k)).sort();
  assert.deepStrictEqual(achKeys(top), all);
  assert.deepStrictEqual(paid(top).map(x => [x.ref, x.delta]), all.map(k => ['ach:' + k, AMOUNTS[k]]));
  assert.strictEqual(row(top).chips, topChips + 2500 + total(all));
  // nothing pays twice: a later read and a daily claim change nothing
  await get(top);
  await call('POST', '/api/daily', top);
  assert.deepStrictEqual([achKeys(top), paid(top).length], [all, all.length]);
  console.log("ach: a guest's counts pay once on linking, each key at its own line");

  // the daily streak reaches day 7
  const s7 = await made(member);
  set(s7, { streak: 6, daily_at: (today - 1) * DAY + 1 });
  assert.strictEqual((await call('POST', '/api/daily', s7)).status, 200);
  assert.deepStrictEqual(paid(s7), [{ ref: 'ach:streak_7', delta: 2000 }]);
  assert.strictEqual((await call('POST', '/api/daily', s7)).status, 409);
  assert.strictEqual(paid(s7).length, 1);
  const s6 = await made(member);
  set(s6, { streak: 5, daily_at: (today - 1) * DAY + 1 });
  assert.strictEqual((await call('POST', '/api/daily', s6)).status, 200);
  assert.deepStrictEqual(achKeys(s6), []);
  console.log('ach: streak_7 pays on the claim that makes day 7');

  // a friend counts once they have 10 matches
  const fa = await made(member);
  const fb = await made(member);
  set(fa, { pub_matches: 10 });
  set(fb, { pub_matches: 9, hands: 99, win_run: 2, play_days: 29, play_day: today - 1, xp: 4490, level: 9 });
  await befriend(fa, fb);
  assert.deepStrictEqual([achKeys(fa), achKeys(fb)], [[], ['first_friend']], 'the accepting side has a friend with 10 matches, the other side does not yet');
  const helpers = [];
  for (let i = 0; i < 11; i++) helpers.push(await made(guest));
  const ids = helpers.map(h => "'" + h.id + "'");
  sql('UPDATE players SET pub_matches = 10 WHERE id IN (' + ids.slice(0, 10).join(', ') + ')');
  sql('UPDATE players SET pub_matches = 9 WHERE id = ' + ids[10]);
  const f10 = await made(member);
  const f9 = await made(member);
  sql('INSERT INTO friends (a, b, state) VALUES ' + helpers.slice(0, 10).map(h => "('" + f10.id + "', '" + h.id + "', 'friend')").concat(helpers.slice(1).map(h => "('" + f9.id + "', '" + h.id + "', 'friend')")).join(', '));
  // nobody has checked these friendships: the player's own read is the safety net
  assert.deepStrictEqual([achKeys(f10), achKeys(f9)], [[], []]);
  await get(f10);
  await get(f9);
  assert.deepStrictEqual([achKeys(f10), achKeys(f9)], [['first_friend', 'friends_10'], ['first_friend']], 'ten friends with 10 matches, and nine with 10 and one with 9');
  assert.deepStrictEqual(paid(f10).map(x => x.delta), [500, 2000]);
  const fv = (await get(f9)).body.list.find(x => x.key === 'friends_10');
  assert.deepStrictEqual([fv.have, fv.need, fv.done], [9, 10, false]);
  console.log('ach: a friend counts from 10 matches');

  // the switch stops the check and the payout; the read goes on
  const sw = await made(member);
  sql('INSERT INTO friends (a, b, state) VALUES ' + helpers.slice(0, 10).map(h => "('" + sw.id + "', '" + h.id + "', 'friend')").join(', '));
  setting('ach', 0);
  const off = (await get(sw)).body;
  assert.deepStrictEqual([off.on, off.done, achKeys(sw)], [false, 0, []]);
  setting('ach', 1);
  await get(sw);
  assert.deepStrictEqual(achKeys(sw), ['first_friend', 'friends_10']);
  console.log('ach: the switch');

  // keys on the account's state that were already past the line are paid by the first read
  const st = await made(member);
  set(st, { level: 12, streak: 8 });
  assert.deepStrictEqual(achKeys(st), []);
  const sv = (await get(st)).body.list;
  assert.deepStrictEqual(achKeys(st), ['level_10', 'streak_7']);
  assert(sv.find(x => x.key === 'level_10').done && sv.find(x => x.key === 'streak_7').done, 'the grid shows them earned');
  console.log('ach: state keys already past the line pay at the first read');

  // six matches at once, each seeded to cross a line: the keys paid are exactly the ones the counters reach
  const m100 = await made(member);
  const m1000 = await made(member);
  const days = await made(member);
  const l25 = await made(member);
  const l50 = await made(member);
  set(m100, { pub_matches: 99 });
  set(m1000, { pub_matches: 999 });
  set(days, { play_days: 29, play_day: today - 1, level: 9, xp: 4490 });
  set(l25, { level: 24, xp: 29990 });
  set(l50, { level: 49, xp: 122490 });
  const group = [fb, m100, m1000, days, l25, l50];
  await Promise.all(group.map(x => pubMatch(x)));
  const list = group.map(x => "'" + x.id + "'").join(', ');
  const rows = sql('SELECT * FROM players WHERE id IN (' + list + ')');
  const earned = sql('SELECT player, key FROM ach WHERE player IN (' + list + ') ORDER BY key');
  const logged = sql("SELECT player, ref, delta FROM chip_log WHERE reason = 'achievement' AND player IN (" + list + ') ORDER BY ref');
  const keys = {};
  for (const x of group) {
    const r = rows.find(y => y.id === x.id);
    keys[x.id] = earned.filter(e => e.player === x.id).map(e => e.key);
    const extra = x === fb ? ['first_friend'] : [];
    assert.deepStrictEqual(keys[x.id], owed(r).concat(extra).sort(), 'keys for ' + JSON.stringify({ m: r.pub_matches, w: r.win_run, h: r.hands, l: r.level, d: r.play_days }));
    const pays = logged.filter(e => e.player === x.id);
    assert.deepStrictEqual(pays.map(p => p.ref), keys[x.id].map(k => 'ach:' + k), 'one payout for each');
    assert.strictEqual(pays.reduce((n, p) => n + p.delta, 0), total(keys[x.id]));
  }
  assert(keys[fb.id].includes('matches_10') && keys[fb.id].includes('level_10'), 'the match crossed 10 and the level');
  assert(keys[m100.id].includes('matches_100') && keys[m1000.id].includes('matches_1000'));
  assert(keys[days.id].includes('days_30') && keys[l25.id].includes('level_25') && keys[l50.id].includes('level_50'));
  // the friend's match took it over 10, so the partner was checked then
  assert.deepStrictEqual(paid(fa).map(x => x.ref), ['ach:first_friend']);
  console.log('ach: matches, hands, runs, days and levels pay at their lines, and a friend crossing pays the partner');

  // a gift sent at a table
  const gf = await made(member);
  const q = await quickAt(gf, 100);
  await q.first;
  const seen = q.r.next(m => m.t === 'gifted');
  q.r.send({ t: 'gift', to: 1, k: 'tea' });
  await seen;
  assert.deepStrictEqual(paid(gf), [{ ref: 'ach:first_gift', delta: 500 }]);
  q.r.ws.close();
  q.h.ws.close();
  console.log('ach: the first gift pays');

  // every balance matches its log, in one read
  const bad = sql('SELECT id FROM players WHERE id IN (' + mine.map(x => "'" + x.id + "'").join(', ') + ') AND chips - debt <> (SELECT coalesce(sum(delta), 0) FROM chip_log WHERE player = players.id)');
  assert.deepStrictEqual(bad, [], 'the log adds up to every balance');
  setting('ach', 0);
  stub.close();
}

async function missionPaySec() {
  const today = Math.floor(Date.now() / DAY);
  const d = new Date();
  const season = d.getUTCFullYear() * 100 + d.getUTCMonth() + 1;
  const setting = (k, v) => sql("UPDATE settings SET value = '" + v + "' WHERE key = '" + k + "'");
  const seed = (acc, have) => sql('INSERT INTO mission (player, day, slot, key, need, have) VALUES ' + [['easy', 'match', 2], ['medium', 'match', 4], ['hard', 'win', 1]].map((m, i) => '(' + who(acc) + ', ' + today + ", '" + m[0] + "', '" + m[1] + "', " + m[2] + ', ' + (have[i] ? m[2] : 0) + ')').join(', '));
  const view = acc => call('GET', '/api/today', acc);
  const xp = acc => sql('SELECT xp FROM pass_xp WHERE player = ' + who(acc) + ' AND season = ' + season).map(x => x.xp);

  // the first read makes the three rows; they stay as they were made
  const a = await member();
  const first = (await view(a)).body;
  assert.deepStrictEqual(first.missions.rows.map(x => [x.slot, x.chips, x.xp, x.paid]), [['easy', 150, 100, 0], ['medium', 250, 100, 0], ['hard', 400, 100, 0]]);
  assert.deepStrictEqual((await view(a)).body.missions.rows.map(x => x.key), first.missions.rows.map(x => x.key));
  assert.strictEqual((await call('GET', '/api/me', a)).body.today.done, 0);
  sql('DELETE FROM mission WHERE player = ' + who(a));
  console.log('missions: today lists the three with their rewards');

  // finished missions pay when they are read, with 100 pass xp each for an account; a second device and a second read add nothing
  seed(a, [1, 1, 1]);
  const chips = row(a).chips;
  const reads = await Promise.all([view(a), view(a), view(a)]);
  assert(reads.every(x => x.status === 200));
  assert.strictEqual(row(a).chips, chips + 800);
  assert.deepStrictEqual(xp(a), [300]);
  assert.deepStrictEqual(sql('SELECT paid FROM mission WHERE player = ' + who(a)).map(x => x.paid), [1, 1, 1]);
  assert.deepStrictEqual(sql("SELECT ref FROM chip_log WHERE reason = 'mission' AND player = " + who(a) + ' ORDER BY ref').map(x => x.ref), ['mis:' + today + ':easy', 'mis:' + today + ':hard', 'mis:' + today + ':medium']);
  const last = (await view(a)).body;
  assert.deepStrictEqual([row(a).chips, xp(a), last.chips, last.pass.xp, last.missions.rows.map(x => x.paid)], [chips + 800, [300], chips + 800, 300, [1, 1, 1]]);
  assert.strictEqual((await call('GET', '/api/me', a)).body.today.done, 3);
  accounted(a);
  console.log('missions: payout once, with the pass xp, from any number of reads');

  // a guest is paid the chips and has no pass xp
  const g = await guest();
  seed(g, [1, 0, 0]);
  await view(g);
  assert.deepStrictEqual([row(g).chips, sql('SELECT count(*) AS n FROM pass_xp WHERE player = ' + who(g))[0].n], [5150, 0]);
  console.log('missions: a guest gets the chips and no pass xp');

  // a mission finished later is paid then, and a prize repays a debt first
  const p = await member();
  seed(p, [1, 0, 0]);
  sql('UPDATE players SET chips = 0, debt = 100 WHERE id = ' + who(p));
  await view(p);
  assert.deepStrictEqual([row(p).chips, row(p).debt], [50, 0]);
  sql("UPDATE mission SET have = need WHERE slot = 'medium' AND player = " + who(p));
  await view(p);
  assert.deepStrictEqual([row(p).chips, xp(p)], [300, [200]]);
  console.log('missions: a later finish pays later');

  // a mission finished yesterday and not paid, as after a crash across midnight, is paid once, under yesterday's day and season
  const y = await member();
  sql('INSERT INTO mission (player, day, slot, key, need, have) VALUES (' + who(y) + ', ' + (today - 1) + ", 'easy', 'match', 2, 2)");
  const yd = new Date((today - 1) * DAY);
  const yseason = yd.getUTCFullYear() * 100 + yd.getUTCMonth() + 1;
  await Promise.all([view(y), view(y)]);
  await view(y);
  assert.strictEqual(row(y).chips, 5150);
  assert.deepStrictEqual(sql("SELECT ref FROM chip_log WHERE reason = 'mission' AND player = " + who(y)).map(x => x.ref), ['mis:' + (today - 1) + ':easy']);
  assert.deepStrictEqual(sql('SELECT season, xp FROM pass_xp WHERE player = ' + who(y)), [{ season: yseason, xp: 100 }]);
  assert.strictEqual(sql('SELECT paid FROM mission WHERE player = ' + who(y) + ' AND day = ' + (today - 1))[0].paid, 1);
  accounted(y);
  console.log('missions: an earlier day that finished unpaid is paid once');

  // the missions switch: nothing is made and nothing is paid
  const s = await member();
  seed(s, [1, 1, 1]);
  setting('missions', 0);
  const off = (await view(s)).body;
  setting('missions', 1);
  assert.deepStrictEqual([off.missions.on, off.missions.rows.length, row(s).chips, xp(s)], [false, 0, 5000, []]);
  await view(s);
  assert.strictEqual(row(s).chips, 5800);
  assert.strictEqual((await call('GET', '/api/today')).status, 401);
  console.log('missions: the switch');
  for (const x of [a, g, p, s, y]) if (!raw.has(x.id)) accounted(x);
}

// ---- weekly leagues: groups, computer rows, joins, the weekly close and the push text ----

// the 24 computer players a group can take, all of them able to sit at a table and none other in use
function leaguePool() {
  personaPool();
  const stamp = Date.now() - 3600000;
  sql('UPDATE personas SET busy_at = 0 WHERE created <> 1');
  sql('UPDATE personas SET busy_at = ' + stamp + ' WHERE created = 1');
  sql('UPDATE personas SET chips = 0, busy_at = 0 WHERE id IN (SELECT id FROM personas WHERE created = 1 ORDER BY id LIMIT 6)');
}

async function leagueSec() {
  const { standings, PRIZE, isoWeek, makeGroup, enter } = await import('../src/league.js');
  const { personaWeek } = await import('../src/social.js');
  const setting = (k, v) => sql("UPDATE settings SET value = '" + v + "' WHERE key = '" + k + "'");
  const w = WEEK();
  // the 03:00 UTC run also spends on the account cleanup, which would leave the budget test one short, so that hour is skipped
  const hour = () => {
    const h = Math.floor(Date.now() / 3600000) * 3600000 + 60000;
    return new Date(h).getUTCHours() === 3 ? h + 3600000 : h;
  };
  const R = (id, xp, matches, fake, at) => ({ who: id, xp: xp, matches: matches === undefined ? 6 : matches, fake: fake ? 1 : 0, last_at: at || 0 });
  const ids = (set, rows) => rows.filter(r => set.has(r.who)).map(r => r.rank).sort((a, b) => a - b);
  const field = n => Array.from({ length: n }, (_, i) => R('h' + (i + 1), (n - i) * 100));

  // who moves: 6 each way from 12 ranked, half of them below that
  for (const [n, k] of [[30, 6], [27, 6], [12, 6], [11, 5], [2, 1], [1, 0]]) {
    const s = standings(field(n), 1);
    assert.strictEqual(s.k, k, n + ' ranked');
    assert.deepStrictEqual(ids(s.up, s.ranked), Array.from({ length: k }, (_, i) => i + 1), n + ' up');
    assert.deepStrictEqual(ids(s.down, s.ranked), Array.from({ length: k }, (_, i) => n - k + i + 1), n + ' down');
  }
  assert.strictEqual(standings(field(30), 0).down.size, 0, 'Bronze has no relegation');
  assert.strictEqual(standings(field(30), 3).up.size, 0, 'Diamond has no promotion');
  const few = field(10).concat([R('x1', 9999, 4), R('x2', 9998, 0)]);
  const fs = standings(few, 1);
  assert.deepStrictEqual([fs.ranked.length, fs.up.has('x1'), fs.down.has('x2'), fs.up.size, fs.down.size], [10, false, false, 5, 5], 'with fewer than 5 matches a member is not ranked and does not move');
  assert.deepStrictEqual(standings([R('b', 500, 6, 0, 20), R('c', 500, 6, 0, 10), R('a', 500, 6, 0, 10)], 1).ranked.map(r => r.who), ['a', 'c', 'b'], 'ties go to whoever reached it first, then to the id');
  // computer rows in the top and bottom six pass their places on to the next humans
  const mixed = Array.from({ length: 16 }, (_, i) => R('h' + (i + 1), (16 - i) * 100, 6, [1, 4, 14].includes(i + 1)));
  const ms = standings(mixed, 1);
  assert.deepStrictEqual([...ms.up].sort(), ['h2', 'h3', 'h5', 'h6', 'h7', 'h8'], 'a computer row in the top six hands its place down');
  assert.deepStrictEqual([...ms.down].sort(), ['h10', 'h11', 'h12', 'h13', 'h15', 'h16'], 'and one in the bottom six hands its place up');
  assert([...ms.up].every(x => !ms.down.has(x)), 'nobody moves both ways');
  // a passed place stops at the middle of the list: six computer rows on top cannot promote the humans at the bottom
  const tight = Array.from({ length: 12 }, (_, i) => R('t' + (i + 1), (12 - i) * 100, 6, i < 6));
  const ts = standings(tight, 1);
  assert.deepStrictEqual([ts.up.size, ts.down.size], [0, 6], 'six computer rows on top: the humans below are not promoted, the last six go down');
  // six people among 24 computer rows in a group of 30
  const sixAt = (first, tierOf) => standings(Array.from({ length: 30 }, (_, i) => R('p' + (i + 1), (30 - i) * 100, 6, i < first || i >= first + 6)), tierOf);
  const lastSix = sixAt(24, 2);
  assert.deepStrictEqual([lastSix.up.size, lastSix.down.size, [...lastSix.down].every(x => lastSix.ranked.find(r => r.who === x).rank > 24)], [0, 6, true], 'Gold, people in the last six places: nobody moves up and they all go down');
  const firstSix = sixAt(0, 3);
  assert.deepStrictEqual([firstSix.up.size, firstSix.down.size], [0, 0], 'Diamond, people in the first six places: nobody is relegated');
  const gold = sixAt(0, 2);
  assert.deepStrictEqual([gold.up.size, gold.down.size], [6, 0], 'Gold, people in the first six places: they go up and none goes down');
  const bronze = sixAt(24, 0);
  assert.deepStrictEqual([bronze.up.size, bronze.down.size], [0, 0], 'Bronze, people in the last six places: not promoted');
  assert.deepStrictEqual(PRIZE, [[2000, 1500, 1000], [4000, 3000, 2000], [8000, 6000, 4000], [15000, 10000, 7500]]);
  console.log('league: places move 6 each way from 12 ranked, computer rows pass theirs on, ties and unranked members are settled');

  leaguePool();
  setting('leagues', 1);
  setting('leaguefake', 24);
  const inGroup = acc => sql('SELECT m.group_id AS id, m.week, m.xp, m.matches, g.tier, g.test, g.cap, g.humans FROM league_member m JOIN league_group g ON g.id = m.group_id WHERE m.who = ' + who(acc));
  const rowsOf = id => sql('SELECT who, fake, xp, matches FROM league_member WHERE group_id = ' + id);
  const personaRows = () => sql('SELECT m.who, m.xp, m.matches, p.week_xp FROM league_member m JOIN personas p ON p.id = m.who WHERE m.week = ' + w + ' AND p.week = ' + w);
  const same = why => personaRows().forEach(r => assert.deepStrictEqual([r.xp, r.matches], [r.week_xp, Math.floor(r.week_xp / Catalog.matchXp())], why + ' ' + r.who));

  // the first counted match joins a group of this week; the computer rows are there from the start and match their profile cards
  const a = await member();
  assert.strictEqual((await call('GET', '/api/league', a)).body.rows, undefined, 'before any match there is no group');
  await pubMatch(a);
  let m = inGroup(a);
  assert.strictEqual(m.length, 1);
  const A = m[0].id;
  assert.deepStrictEqual([m[0].week, m[0].tier, m[0].test, m[0].cap, m[0].humans, m[0].matches], [w, 0, 0, 6, 1, 1], 'joined this week at Bronze with room for 6 people');
  assert.strictEqual(m[0].xp, sql('SELECT xp FROM players WHERE id = ' + who(a))[0].xp, 'the league xp is the match xp');
  let rows = rowsOf(A);
  assert.deepStrictEqual([rows.length, rows.filter(r => r.fake).length], [25, 24], 'a person joins a group of 24 computer rows and takes a place');
  same('a computer row shows what its card shows');
  const before = Object.fromEntries(sql('SELECT id, week_xp FROM personas').map(r => [r.id, r.week_xp]));
  await pubMatch(a);
  m = inGroup(a);
  assert.deepStrictEqual([m[0].matches, rowsOf(A).length], [2, 25], 'a second match adds to the same row and nobody leaves');
  const moved = sql('SELECT id, week_xp FROM personas').filter(r => r.week_xp !== before[r.id]);
  assert(moved.length >= 3, 'the persona seats of the match moved: ' + moved.length);
  same('a real table result moves the card and the row together');
  // the hourly run moves them together too
  sql("INSERT OR REPLACE INTO settings (key, value) VALUES ('simrate', '{\"won\":60,\"xp\":300}')");
  const hr = hour();
  const pre = Object.fromEntries(personaRows().map(r => [r.who, r.week_xp]));
  await tick(hr);
  sql("DELETE FROM settings WHERE key = 'simrate'");
  assert(personaRows().filter(r => r.week_xp !== pre[r.who]).length > 5, 'the simulated hour moved the computer rows');
  same('the simulated hour moves the card and the row together');
  console.log('league: the first match joins, computer rows never leave and equal their cards after tables and the hourly run');

  // the view
  const v = (await call('GET', '/api/league', a)).body;
  assert.deepStrictEqual([v.signed, v.on, v.week, v.tier, v.rows.length, v.matches, v.rank, v.min], [true, true, isoWeek(w), 0, 25, 2, null, 5]);
  const wkOf = (y, mo, d) => isoWeek(Math.floor((Date.UTC(y, mo, d) - 4 * DAY) / (7 * DAY)));
  assert.deepStrictEqual([wkOf(2026, 11, 7), wkOf(2026, 11, 28), wkOf(2027, 0, 4), wkOf(2027, 0, 25)], [50, 53, 1, 4], 'the week of the year, not the weeks since 1970');
  assert(v.week >= 1 && v.week <= 53, 'week ' + v.week);
  assert.deepStrictEqual([v.rows.filter(r => r.you).length, v.cuts.down, v.prizes], [1, 0, [2000, 1500, 1000]]);
  assert.deepStrictEqual(Object.keys(v.rows.find(r => r.you)).sort(), Object.keys(v.rows.find(r => !r.you)).sort(), 'a computer row is built like a person row');
  assert(v.left > 0 && v.left <= 7 * DAY, 'time left ' + v.left);
  assert.deepStrictEqual((await call('GET', '/api/league', await guest())).body, { signed: false, on: true });
  setting('leagues', 0);
  assert.strictEqual((await call('GET', '/api/league', a)).body.on, false);
  setting('leagues', 1);
  assert.strictEqual((await call('GET', '/api/league')).status, 401);
  console.log('league: the view lists the group, a guest sees the sign-in line');

  // a group fills to exactly 30 rows; two joins for the last place leave one in and one in a new group
  const fillers = [1, 2, 3, 4].map(i => "(" + A + ', ' + w + ", 'fill-" + i + "', 0, 50, 6, 1)");
  sql('INSERT INTO league_member (group_id, week, who, fake, xp, matches, last_at) VALUES ' + fillers.join(', '));
  sql('UPDATE league_group SET humans = 5 WHERE id = ' + A);
  sql('UPDATE league_group SET cap = humans WHERE id <> ' + A);
  const [b, c] = [await member(), await member()];
  await Promise.all([pubMatch(b), pubMatch(c)]);
  const mb = inGroup(b)[0];
  const mc = inGroup(c)[0];
  assert.deepStrictEqual([mb.id === A, mc.id === A].sort(), [false, true], 'one took the last place, the other went elsewhere');
  const full = sql('SELECT id, cap, humans, (SELECT count(*) FROM league_member WHERE group_id = league_group.id) AS n, (SELECT sum(fake) FROM league_member WHERE group_id = league_group.id) AS f FROM league_group WHERE id = ' + A)[0];
  assert.deepStrictEqual([full.humans, full.n, full.f], [6, 30, 24], 'exactly 30 rows, 24 of them computers');
  assert(sql('SELECT humans, cap, (SELECT count(*) FROM league_member WHERE group_id = league_group.id) AS n FROM league_group').every(g => g.humans <= g.cap && g.n <= 30), 'no group over its cap or 30 rows');
  console.log('league: a full group is exactly 30 rows and a race for the last place never overfills it');

  // a failed join leaves the counts alone
  const d = await member();
  sql("CREATE TRIGGER nojoin BEFORE INSERT ON league_member WHEN new.who = '" + d.id + "' BEGIN SELECT RAISE(ABORT, 'down'); END");
  const md = await pubMatch(d);
  sql('DROP TRIGGER nojoin');
  assert.deepStrictEqual([inGroup(d).length, sql('SELECT pub_matches FROM players WHERE id = ' + who(d))[0].pub_matches, sql("SELECT count(*) AS n FROM ev_done WHERE ref = 'm:" + md + ':' + d.id + "'")[0].n], [0, 1, 1], 'counted, marked done, no group');
  console.log('league: a join that fails does not roll back the counts');

  // the switch: no joins while it is off, the counts keep running
  setting('leagues', 0);
  const e = await member();
  await pubMatch(e);
  setting('leagues', 1);
  assert.deepStrictEqual([inGroup(e).length, sql('SELECT pub_matches FROM players WHERE id = ' + who(e))[0].pub_matches], [0, 1]);
  console.log('league: switched off, nobody joins and the counts run');

  // a test account lands in a test group with fixed computer xp; a real player never lands in a test or closed group
  setting('rewardtest', 1);
  const s = await member();
  sql('UPDATE players SET dshift = 3 WHERE id = ' + who(s));
  await pubMatch(s);
  const ts1 = inGroup(s)[0];
  assert.deepStrictEqual([ts1.test, ts1.week < 0], [1, true], 'a shifted account is in a test group of a negative week');
  const trows = rowsOf(ts1.id).filter(r => r.fake);
  assert(trows.length > 0 && trows.every(r => r.xp >= 300 && r.xp <= 1700 && r.matches >= 5), 'computer rows of a test group have fixed believable xp');
  setting('rewardtest', 0);
  sql('UPDATE league_group SET cap = humans WHERE test = 0');
  sql('INSERT INTO league_group (week, tier, cap, humans, closed, test) VALUES (' + w + ', 0, 6, 0, 0, 1), (' + w + ', 0, 6, 0, 1, 0)');
  const lowest = sql('SELECT min(id) AS id FROM league_group WHERE week = ' + w + ' AND test = 1')[0].id;
  const f = await member();
  await pubMatch(f);
  const mf = inGroup(f)[0];
  assert.deepStrictEqual([mf.test, mf.id > lowest + 1, mf.week], [0, true, w], 'a real player is not put in a test group or a closed one');
  sql('INSERT INTO league_group (week, tier, cap, humans, closed, test) VALUES (' + (w - 8) + ', 0, 6, 0, 0, 1)');
  const oldTest = sql('SELECT max(id) AS id FROM league_group')[0].id;
  console.log('league: test groups are kept apart');

  // closing: 21 empty groups of an old week, 20 at a time
  const many = 'WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 20) INSERT INTO league_group (week, tier, cap, humans, closed, test) SELECT ' + (w - 6) + ', 0, 30, 0, 0, 0 FROM n';
  sql(many);
  const closedOf = wk => sql('SELECT count(*) AS n FROM league_group WHERE test = 0 AND week = ' + wk + ' AND closed = 1')[0].n;
  setting('leagues', 0);
  await tick(hr);
  assert.strictEqual(closedOf(w - 6), 0, 'nothing closes while the switch is off');
  setting('leagues', 1);
  await tick(hr);
  assert.strictEqual(closedOf(w - 6), 20, 'at most 20 groups in a run');
  await tick(hr);
  assert.strictEqual(closedOf(w - 6), 21, 'the rest the next run');
  assert.strictEqual(sql('SELECT closed FROM league_group WHERE id = ' + oldTest)[0].closed, 0, 'a test group is never closed by the cron');
  assert.strictEqual(sql('SELECT closed FROM league_group WHERE id = ' + ts1.id)[0].closed, 0);
  console.log('league: the close takes 20 groups a run, waits while the switch is off, leaves test groups alone');

  // a group of last week with every case: prizes by place for computers and people, held, banned and unranked members, moves and tiers
  const gw = w - 1;
  const people = [];
  for (let i = 0; i < 16; i++) people.push(await member());
  const [pa, pb, pc] = sql('SELECT id FROM personas WHERE created = 1 ORDER BY id LIMIT 3').map(r => r.id);
  const bankOf = id => sql("SELECT chips FROM personas WHERE id = '" + id + "'")[0].chips;
  const banks = [pa, pb, pc].map(bankOf);
  const spots = { 1: pa, 4: pb, 14: pc };
  const hum = {};
  let next = 0;
  const members = [];
  for (let rank = 1; rank <= 16; rank++) {
    const id = spots[rank] || (hum[rank] = people[next++]).id;
    members.push("(@, " + gw + ", '" + id + "', " + (spots[rank] ? 1 : 0) + ', ' + (17 - rank) * 100 + ', 6, ' + (1000 + rank) + ')');
  }
  const [unranked, held, banned] = people.slice(next, next + 3);
  members.push("(@, " + gw + ", '" + unranked.id + "', 0, 5000, 4, 1)", "(@, " + gw + ", '" + held.id + "', 0, 2000, 9, 1)", "(@, " + gw + ", '" + banned.id + "', 0, 1900, 9, 1)");
  sql('INSERT INTO league_group (week, tier, cap, humans, closed, test) VALUES (' + gw + ', 1, 30, 16, 0, 0)');
  const G = sql('SELECT max(id) AS id FROM league_group')[0].id;
  sql('INSERT INTO league_member (group_id, week, who, fake, xp, matches, last_at) VALUES ' + members.join(', ').replace(/@/g, G));
  sql("INSERT INTO flags (kind, a, b, x, y, at) VALUES ('pair', " + who(held) + ", '" + 'e'.repeat(32) + "', 0, 0, " + Date.now() + ')');
  sql('UPDATE players SET banned = 1 WHERE id = ' + who(banned));
  // other weeks first: oldest first and within the run's budget
  sql('INSERT INTO league_group (week, tier, cap, humans, closed, test) VALUES (' + (w - 4) + ', 0, 30, 0, 0, 0), (' + (w - 3) + ', 0, 30, 0, 0, 0), (' + (w - 2) + ', 0, 30, 0, 0, 0)');
  sql("INSERT OR REPLACE INTO settings (key, value) VALUES ('pushbudget', '7')");
  await tick(hr);
  assert.deepStrictEqual([closedOf(w - 4), closedOf(w - 3), closedOf(w - 2), closedOf(gw)], [1, 1, 0, 0], 'a small budget closes the oldest two and stops');
  sql("DELETE FROM settings WHERE key = 'pushbudget'");
  const chips0 = Object.fromEntries(people.map(x => [x.id, row(x).chips]));
  await tick(hr);
  assert.deepStrictEqual([closedOf(w - 2), closedOf(gw)], [1, 1], 'the next run finishes the rest');
  const paid = acc => sql("SELECT ref, delta FROM chip_log WHERE reason = 'league' AND player = " + who(acc));
  assert.deepStrictEqual(paid(hum[2]), [{ ref: 'lg:' + gw + ':' + hum[2].id, delta: 3000 }], 'second place at Silver');
  assert.deepStrictEqual(paid(hum[3]), [{ ref: 'lg:' + gw + ':' + hum[3].id, delta: 2000 }], 'third place at Silver');
  assert.deepStrictEqual([row(hum[2]).chips - chips0[hum[2].id], row(hum[3]).chips - chips0[hum[3].id]], [3000, 2000]);
  assert.deepStrictEqual([pa, pb, pc].map(bankOf).map((x, i) => x - banks[i]), [4000, 0, 0], 'the computer row in first place is paid into its own bank');
  for (const x of [hum[5], unranked, held, banned]) assert.deepStrictEqual(paid(x), [], 'no prize outside the first three, for the unranked, the held or the banned');
  assert.deepStrictEqual(sql('SELECT who, tier, place FROM league_badge WHERE week = ' + gw + ' ORDER BY place').map(r => [r.who, r.tier, r.place]), [[pa, 1, 1], [hum[2].id, 1, 2], [hum[3].id, 1, 3]], 'the badge goes to the top three, computer rows included');
  const tier = acc => (sql('SELECT tier FROM league_player WHERE player = ' + who(acc))[0] || {}).tier;
  const up = [2, 3, 5, 6, 7, 8].map(r => tier(hum[r]));
  const down = [10, 11, 12, 13, 15, 16].map(r => tier(hum[r]));
  assert.deepStrictEqual([up, down, tier(hum[9])], [[2, 2, 2, 2, 2, 2], [0, 0, 0, 0, 0, 0], 1], 'promoted, relegated and kept');
  assert.deepStrictEqual([unranked, held, banned].map(tier), [undefined, undefined, undefined], 'unranked keeps the tier it had, held and banned are left out');
  assert.strictEqual(sql('SELECT closed FROM league_group WHERE id = ' + G)[0].closed, 1);
  const log = sql("SELECT count(*) AS n FROM chip_log WHERE reason = 'league'")[0].n;
  await tick(hr);
  assert.deepStrictEqual([sql("SELECT count(*) AS n FROM chip_log WHERE reason = 'league'")[0].n, [pa, pb, pc].map(bankOf).map((x, i) => x - banks[i])], [log, [4000, 0, 0]], 'closing again changes nothing');
  console.log('league: places 1 to 3 are paid, badges and tiers set, held, banned and unranked members left out, a repeat does nothing');

  // last week as the view tells it
  const last = async acc => (await call('GET', '/api/league', acc)).body;
  let lv = await last(hum[2]);
  assert.deepStrictEqual([lv.last.tier, lv.last.rank, lv.last.size, lv.last.prize, lv.last.move, lv.tier, lv.rows], [1, 2, 17, 3000, 'up', 2, undefined]);
  assert.deepStrictEqual([(await last(hum[16])).last.move, (await last(hum[9])).last.move, (await last(unranked)).last], ['down', 'stay', { week: isoWeek(gw), tier: 1, rank: null }]);
  assert.strictEqual((await last(await member())).last, null);
  // a flag raised on the second place after the close does not move anyone's recorded result
  sql("INSERT INTO flags (kind, a, b, x, y, at) VALUES ('pair', " + who(hum[2]) + ", '" + 'e'.repeat(32) + "', 0, 0, " + Date.now() + ')');
  lv = (await last(hum[3])).last;
  sql('DELETE FROM flags WHERE a = ' + who(hum[2]));
  assert.deepStrictEqual([lv.rank, lv.size, lv.prize, lv.move], [3, 17, 2000, 'up'], 'what the close recorded, not the standings of today');
  console.log('league: last week reads what the close recorded');

  // the source functions run against the same database, each statement written out with its values
  const lit = v => (typeof v === 'number' ? String(v) : v === null || v === undefined ? 'NULL' : "'" + String(v).replace(/'/g, "''") + "'");
  const inline = st => { let i = 0; return st.q.replace(/\?(\d*)/g, (m, n) => lit(st.a[n ? n - 1 : i++])); };
  const d1 = {
    before: null,
    prepare: q => ({ bind: (...a) => { const st = { q: q, a: a, run: async () => ({ results: sql(inline(st)) }), first: async () => sql(inline(st))[0] || null, all: async () => ({ results: sql(inline(st)) }) }; return st; } }),
    batch: async sts => { if (d1.before) d1.before(); return sql(sts.map(inline).join(';\n')); }
  };

  // a cup prize that carries a computer player into a new week starts its xp from nothing
  const [stale] = sql('SELECT who AS id FROM league_member WHERE fake = 1 AND week = ' + w + ' ORDER BY who DESC LIMIT 1');
  sql("UPDATE personas SET week = " + (w - 1) + ", week_xp = 1400, week_won = 900 WHERE id = '" + stale.id + "'");
  sql("UPDATE league_member SET xp = 0, matches = 0 WHERE who = '" + stale.id + "' AND week = " + w);
  await personaWeek(d1, stale.id, 500, 0);
  const sp = sql("SELECT week, week_xp, week_won, prev_won FROM personas WHERE id = '" + stale.id + "'")[0];
  assert.deepStrictEqual([sp.week, sp.week_xp, sp.week_won, sp.prev_won], [w, 0, 500, 900], 'the new week starts at zero xp');
  assert.deepStrictEqual(sql("SELECT xp FROM league_member WHERE who = '" + stale.id + "' AND week = " + w).map(r => r.xp), [0], 'and the league row says the same');
  console.log('league: a prize carrying a computer player into a new week resets its xp');

  // a person whose last week's group is still open joins this week at the tier that group gives
  const q = await member();
  const oldW = w - 7;
  sql('INSERT INTO league_group (week, tier, cap, humans, closed, test) VALUES (' + oldW + ', 0, 30, 1, 0, 0)');
  const OG = sql('SELECT max(id) AS id FROM league_group')[0].id;
  sql('INSERT INTO league_member (group_id, week, who, fake, xp, matches, last_at) VALUES (' + OG + ', ' + oldW + ', ' + who(q) + ", 0, 900, 6, 1), (" + OG + ', ' + oldW + ", 'oldfake1', 1, 300, 6, 1), (" + OG + ', ' + oldW + ", 'oldfake2', 1, 200, 6, 1), (" + OG + ', ' + oldW + ", 'oldfake3', 1, 100, 6, 1)");
  sql("INSERT INTO personas (id, name_seed, avatar, level, xp, games, wins, chips, topup, busy, busy_at, created) VALUES ('oldfake1', 1, '1,1,1,0', 1, 0, 0, 0, 0, 0, NULL, 0, 0), ('oldfake2', 2, '1,1,1,0', 1, 0, 0, 0, 0, 0, NULL, 0, 0), ('oldfake3', 3, '1,1,1,0', 1, 0, 0, 0, 0, 0, NULL, 0, 0)");
  await pubMatch(q);
  const mq = inGroup(q).find(x => x.week === w);
  assert.deepStrictEqual([mq.week, mq.tier, sql('SELECT closed FROM league_group WHERE id = ' + OG)[0].closed], [w, 1, 1], 'closed first, so this week starts at Silver');
  assert.strictEqual(sql('SELECT tier FROM league_player WHERE player = ' + who(q))[0].tier, 1);
  assert.deepStrictEqual(sql('SELECT rank, size, move FROM league_member WHERE who = ' + who(q) + ' AND week = ' + oldW)[0], { rank: 1, size: 4, move: 1 });
  sql("DELETE FROM personas WHERE id LIKE 'oldfake%'");
  accounted(q);
  console.log('league: a join before the earlier week closed lands in the new tier');

  // a computer player's xp is read in the batch that writes its row, so a gain in between is not lost
  const keep = sql('SELECT id, week, week_xp FROM personas WHERE created = 1');
  const W3 = w + 51;
  sql('UPDATE personas SET week = ' + W3 + ', week_xp = 100 WHERE created = 1');
  d1.before = () => sql('UPDATE personas SET week_xp = 160 WHERE created = 1');
  const mg = await makeGroup(d1, W3, 0, 0, Date.now());
  d1.before = null;
  const mgRows = sql('SELECT m.xp, m.matches, p.week_xp FROM league_member m JOIN personas p ON p.id = m.who WHERE m.group_id = ' + mg);
  assert(mgRows.length > 10 && mgRows.every(r => r.xp === 160 && r.week_xp === 160 && r.matches === Math.floor(160 / Catalog.matchXp())), 'every row has the persona\'s xp as it was written');
  sql('DELETE FROM league_member WHERE week = ' + W3);
  sql('DELETE FROM league_group WHERE week = ' + W3);
  keep.forEach(r => sql("UPDATE personas SET week = " + r.week + ', week_xp = ' + r.week_xp + " WHERE id = '" + r.id + "'"));
  console.log('league: a group made while a computer player gains xp still matches its card');

  // the last place: the insert and the count both hold when two joins have read the group as open
  const W4 = w + 52;
  sql('INSERT INTO league_group (week, tier, cap, humans, closed, test) VALUES (' + W4 + ', 0, 6, 5, 0, 0)');
  const RG = sql('SELECT max(id) AS id FROM league_group')[0].id;
  sql('INSERT INTO league_member (group_id, week, who, fake, xp, matches, last_at) VALUES ' + [1, 2, 3, 4, 5].map(i => '(' + RG + ', ' + W4 + ", 'rh" + i + "', 0, 0, 0, 0)").join(', ') + ', ' + Array.from({ length: 24 }, (_, i) => '(' + RG + ', ' + W4 + ", 'rf" + i + "', 1, 0, 0, 0)").join(', '));
  await d1.batch(enter(d1, RG, W4, 'late1'));
  await d1.batch(enter(d1, RG, W4, 'late2'));
  const rg = sql('SELECT humans, cap, (SELECT count(*) FROM league_member WHERE group_id = ' + RG + ') AS n FROM league_group WHERE id = ' + RG)[0];
  assert.deepStrictEqual([rg.humans, rg.n], [6, 30], 'the second join for the last place changes nothing');
  sql('DELETE FROM league_member WHERE week = ' + W4);
  sql('DELETE FROM league_group WHERE week = ' + W4);
  console.log('league: two joins that both saw the last place never overfill the group');

  // how many computer rows a new group takes: their share of the counted seats of the last 7 days, 20 with no data
  sql('ALTER TABLE match_seat RENAME TO match_seat_keep');
  sql('CREATE TABLE match_seat (match TEXT NOT NULL, code TEXT NOT NULL, kind TEXT NOT NULL, stake INTEGER NOT NULL, player TEXT NOT NULL, fake INTEGER NOT NULL DEFAULT 0, seat INTEGER NOT NULL, at INTEGER NOT NULL, net INTEGER, gone INTEGER NOT NULL DEFAULT 0, gone_at INTEGER, PRIMARY KEY (match, player))');
  try {
    setting('leaguefake', '');
    const seats = (m, kind, fakes, at) => [0, 1, 2, 3].map(i => '(' + lit(m) + ", 'c', " + lit(kind) + ', 100, ' + lit(m + i) + ', ' + (i < fakes ? 1 : 0) + ', ' + i + ', ' + at + ')').join(', ');
    const when = Date.now() - 1000;
    // a table with two computers, an all-human table, a cup with two, a friend table of computers and a table from last month
    sql('INSERT INTO match_seat (match, code, kind, stake, player, fake, seat, at) VALUES ' + [seats('s1', 'public', 2, when), seats('s2', 'public', 0, when), seats('s3', 'cup', 2, when), seats('s4', 'friend', 4, when), seats('s5', 'public', 4, when - 8 * DAY)].join(', '));
    const W5 = w + 53;
    const g1 = await makeGroup(d1, W5, 0, 0, Date.now());
    assert.deepStrictEqual(sql('SELECT cap, (SELECT count(*) FROM league_member WHERE group_id = ' + g1 + ' AND fake = 1) AS f FROM league_group WHERE id = ' + g1)[0], { cap: 20, f: 10 }, '4 of 12 counted seats, a third of 30');
    sql('DELETE FROM match_seat');
    const W6 = w + 54;
    const g2 = await makeGroup(d1, W6, 0, 0, Date.now());
    assert.deepStrictEqual(sql('SELECT cap, (SELECT count(*) FROM league_member WHERE group_id = ' + g2 + ' AND fake = 1) AS f FROM league_group WHERE id = ' + g2)[0], { cap: 10, f: 20 }, 'no data: 20 computer rows');
    sql('DELETE FROM league_member WHERE week >= ' + W5);
    sql('DELETE FROM league_group WHERE week >= ' + W5);
  } finally {
    sql('DROP TABLE match_seat');
    sql('ALTER TABLE match_seat_keep RENAME TO match_seat');
    setting('leaguefake', 24);
  }
  console.log('league: the number of computer rows comes from the share of seats');

  // the pass keeps its own rows
  for (const x of [a, b, c, d, e, s, f, unranked, held, banned, ...people]) if (!raw.has(x.id)) accounted(x);
  sql('DELETE FROM league_member WHERE week < 0');
  sql('DELETE FROM league_group WHERE test = 1');
  sql('DELETE FROM mission WHERE day < 0');
  sql('DELETE FROM pass_xp WHERE season < 0');
  sql('DELETE FROM pass_seat WHERE season < 0');
  sql('UPDATE players SET dshift = 0');
  setting('leagues', 0);
  setting('leaguefake', '');
}

// the weekly push: the league text for a player with a closed result, the chips text for one without
async function pushTextSec() {
  const f = fakePush();
  await f.ready;
  sql('DELETE FROM devices');
  sql("UPDATE settings SET value = '1' WHERE key = 'leagues'");
  let T = Date.UTC(2032, 0, 5);
  while (new Date(T).getUTCDay() !== 1) T += DAY;
  const lw = Math.floor((T - 4 * DAY) / (7 * DAY)) - 1;
  sql('UPDATE players SET week = 0, week_won = 0, prev_week = 0, prev_won = 0 WHERE week >= ' + (lw - 1) + ' OR prev_week >= ' + (lw - 1));
  const mk = async (acc, kind, lang) => {
    const t = kind === 'apns' ? hexTok() : fcmTok();
    await reg(acc, kind, t, lang, 0);
    acc.tokens = [t];
  };
  const [x1, x2, x3, x4, x5, x6] = [await member(), await member(), await member(), await member(), await member(), await member()];
  await mk(x1, 'apns', 'en');
  await mk(x2, 'fcm', 'tr');
  await mk(x3, 'apns', 'en');
  await mk(x4, 'apns', 'en');
  await mk(x5, 'apns', 'en');
  await mk(x6, 'apns', 'en');
  sql('INSERT INTO league_group (week, tier, cap, humans, closed, test) VALUES (' + lw + ', 1, 30, 6, 1, 0)');
  const G = sql('SELECT max(id) AS id FROM league_group')[0].id;
  // x1 third with a prize, x2 second with a prize (Turkish), x3 fifth, x4 ranked sixth with chips won too, x5 only 4 matches, x6 chips won and no league
  const mem = [[x1, 700, 6, 3], [x2, 800, 6, 2], [x3, 500, 6, 4], [x4, 400, 6, 5], [x5, 9000, 4, null]].map(([acc, xp, n, rank], i) => '(' + G + ', ' + lw + ', ' + who(acc) + ', 0, ' + xp + ', ' + n + ', ' + i + ', ' + rank + ', ' + (rank ? 7 : 'NULL') + ')');
  // x7 was left out of the ranking when the group closed (held then, free now): counting again would push everyone down a place
  const x7 = await member();
  mem.push('(' + G + ', ' + lw + ', ' + who(x7) + ', 0, 1000, 6, 9, NULL, NULL)');
  mem.push('(' + G + ', ' + lw + ", '" + 'd'.repeat(32) + "', 1, 900, 6, 0, NULL, NULL)", '(' + G + ', ' + lw + ", '" + 'c'.repeat(32) + "', 1, 100, 6, 0, NULL, NULL)");
  sql('INSERT INTO league_member (group_id, week, who, fake, xp, matches, last_at, rank, size) VALUES ' + mem.join(', '));
  sql('UPDATE players SET week = ' + lw + ', week_won = 600 WHERE id = ' + who(x4));
  sql('UPDATE players SET week = ' + lw + ', week_won = 500 WHERE id = ' + who(x6));
  f.clear();
  await tick(T + 10 * 3600000 + 5 * 60000);
  const got = acc => [...f.apns, ...f.fcm].filter(m => acc.tokens.includes(m.token));
  const body = m => m.body ? m.body.aps.alert : m.message.notification;
  // 7 rows in the group, ranked 900 (computer), 800, 700, 500, 400 and 100
  assert.deepStrictEqual(body(got(x1)[0]), { title: 'Weekly league', body: 'You finished #3 of 7 in Silver league and won 2,000 chips.' });
  assert.deepStrictEqual(body(got(x2)[0]), { title: 'Haftalık lig', body: 'Gümüş ligde 7 oyuncu arasında 2. oldun ve 3.000 çip kazandın.' });
  assert.strictEqual(body(got(x3)[0]).body, 'You finished #4 of 7 in Silver league.', 'a place without a prize');
  assert.strictEqual(body(got(x4)[0]).body, 'You finished #5 of 7 in Silver league.', 'the league text wins over the chips text');
  assert.deepStrictEqual([got(x5).length, got(x6).length], [0, 1], 'unranked, no chips: nothing; chips only: the chips text');
  assert(/^You won 500 chips last week and finished #\d+\.$/.test(body(got(x6)[0]).body));
  assert.strictEqual(got(x1)[0].body.t, 'week');
  const n = f.apns.length + f.fcm.length;
  await tick(T + 10 * 3600000 + 5 * 60000);
  assert.strictEqual(f.apns.length + f.fcm.length, n, 'sent once');
  // a held pair gets no push
  sql('UPDATE players SET week_sent = 0 WHERE id = ' + who(x3));
  sql("INSERT INTO flags (kind, a, b, x, y, at) VALUES ('pair', " + who(x3) + ", '" + 'e'.repeat(32) + "', 0, 0, " + Date.now() + ')');
  await tick(T + 11 * 3600000 + 5 * 60000);
  assert.strictEqual(got(x3).length, 1, 'a held account is not pushed');
  sql("DELETE FROM flags WHERE a = " + who(x3));
  // no text of any kind, in any language, names the shop, the pass, an offer or a price
  const { TEXT } = await import('../src/push.js');
  const shop = /shop|store|pack|offer|price|vip|buy|purchase|premium|pass\b|mağaza|paket|teklif|fiyat|satın|boutique|tienda|loja|negozio|winkel|sklep|магазин|متجر|दुकान|toko|ショップ|상점|商店/i;
  for (const [lang, t] of Object.entries(TEXT)) {
    for (const k of ['league', 'leaguePrize']) {
      assert(t[k], lang + ' has ' + k);
      const text = t[k]({ tier: 2, size: 30, rank: 2, prize: 6000 }).join(' ');
      assert(!shop.test(text), lang + ' ' + k + ' names the shop: ' + text);
    }
  }
  sql("UPDATE settings SET value = '0' WHERE key = 'leagues'");
  sql('DELETE FROM devices');
  f.close();
  console.log('pushtext: league text with and without a prize, the chips text kept, once, none for a held account');
}

// the month's limited items: sold for tokens in their own month, never outside it, and worn by computer players only from then on
async function monthlySec() {
  const { outfit, look } = await import('../src/persona.js');
  const set = v => sql("UPDATE settings SET value = '" + v + "' WHERE key = 'monthly'");
  // the dev server takes the shop's month from this setting, so the sale and the refusals outside it run in any real month
  const at = t => sql("INSERT OR REPLACE INTO settings (key, value) VALUES ('monthnow', '" + t + "')");
  const tokens = async n => { const a = await member(); sql('UPDATE players SET tokens = ' + n + ' WHERE id = ' + who(a)); return a; };
  const owned = acc => sql('SELECT item FROM owned WHERE player = ' + who(acc) + ' ORDER BY item').map(r => r.item);
  const buy = (acc, item) => call('POST', '/api/shop/buy', acc, { item: item });
  const MONTHLY = Object.entries(Catalog.MONTHLY).flatMap(([m, ids]) => ids.map(id => [m, id]));
  const dec = Date.UTC(2026, 11, 15);
  const view = t => ({ items: Catalog.monthly(t), until: Catalog.monthly(t).length ? Catalog.monthEnd(t) : 0 });

  // the catalog: two items a month, 500 and 750 tokens, and only the listed month
  assert.deepStrictEqual(Catalog.MONTHLY['2026-12'], ['frame-m1', 'back-m1']);
  assert.deepStrictEqual(['frame-m1', 'back-m1'].map(id => Catalog.item(id).price), [500, 750]);
  assert.deepStrictEqual([Catalog.onSale('frame-m1', dec), Catalog.onSale('frame-m1', Date.UTC(2026, 10, 30, 23, 59)), Catalog.onSale('frame-m1', Date.UTC(2027, 0, 1)), Catalog.onSale('back-m1', Date.UTC(2026, 11, 1))], [true, false, false, true]);
  assert.strictEqual(Catalog.monthEnd(dec), Date.UTC(2027, 0, 1));
  assert.deepStrictEqual(Catalog.MONTHLY['2027-01'], ['frame-m2', 'back-m2']);
  assert.deepStrictEqual(['frame-m2', 'back-m2'].map(id => Catalog.item(id).price), [500, 750]);
  // each season has its own six items, and a month without a set yet repeats the last one
  const kit = season => ['back', 'frame', 'felt', 'pack', 'plate', 'gift'].map(k => Catalog.passItem(season, k));
  assert.deepStrictEqual(kit(202612), ['back-s1', 'frame-s1', 'felt-s1', 'emo-s1', 'plate-s1', 'gift-s1']);
  assert.deepStrictEqual(kit(202701), ['back-s2', 'frame-s2', 'felt-s2', 'emo-s2', 'plate-s2', 'gift-s2']);
  assert.deepStrictEqual(kit(202702), kit(202701));
  assert(kit(202701).every(id => Catalog.item(id) && Catalog.item(id).pass === 202701));
  console.log('monthly: two items a month, 500 and 750 tokens, on sale only in their own UTC month');

  try {
    // each item is bought in its month, and refused the moment before it and the moment it ends, with the tokens kept
    for (const [m, id] of MONTHLY) {
      const [y, mo] = m.split('-').map(Number);
      const start = Date.UTC(y, mo - 1, 1);
      const end = Catalog.monthEnd(start);
      const price = Catalog.item(id).price;
      const a = await tokens(5000);
      const chips = row(a).chips;
      for (const t of [start - 1, end]) {
        at(t);
        const r = await buy(a, id);
        assert.deepStrictEqual([r.status, r.body.error, owned(a).includes(id), row(a).tokens], [403, 'month', false, 5000], id + ' refused at ' + t);
        assert.deepStrictEqual((await shopOf(a)).monthly, view(t), 'the shop view outside the month');
      }
      at(start);
      const r = await buy(a, id);
      assert.deepStrictEqual([r.status, row(a).tokens, owned(a).includes(id)], [200, 5000 - price, true], id + ' bought');
      assert.strictEqual((await buy(a, id)).status, 409, 'owned twice');
      assert.deepStrictEqual((await shopOf(a)).monthly, view(start), 'the shop view in the month');
      // owned and worn after the month is over
      at(end + 1000);
      assert.strictEqual((await call('POST', '/api/shop/wear', a, { slot: Catalog.item(id).slot, item: id })).status, 200, 'worn after its month');
      assert.strictEqual(row(a).chips, chips, 'chips are not touched');
    }
    console.log('monthly: bought with tokens in the month, refused before and after it, worn afterwards, chips untouched');

    // the switch shuts the sale and the section
    at(dec);
    set(0);
    const b = await tokens(5000);
    for (const [, id] of MONTHLY) assert.deepStrictEqual([(await buy(b, id)).body.error, row(b).tokens], ['month', 5000]);
    assert.deepStrictEqual((await shopOf(b)).monthly, { items: [], until: 0 });
    // a price already taken is not lost to the month ending or the switch: the retry only adds the item
    const lost = await tokens(4500);
    sql('INSERT INTO token_log (player, delta, reason, ref, at) VALUES (' + who(lost) + ", -500, 'buy', 'buy:" + lost.id + ":frame-m1', 1)");
    assert.deepStrictEqual([(await buy(lost, 'frame-m1')).status, owned(lost), row(lost).tokens], [200, ['frame-m1'], 4500], 'a retry with the switch off');
    set(1);
    const lost2 = await tokens(4250);
    sql('INSERT INTO token_log (player, delta, reason, ref, at) VALUES (' + who(lost2) + ", -750, 'buy', 'buy:" + lost2.id + ":back-m1', 1)");
    at(Date.UTC(2027, 0, 1, 0, 0, 5));
    assert.deepStrictEqual([(await buy(lost2, 'back-m1')).status, owned(lost2), row(lost2).tokens], [200, ['back-m1'], 4250], 'a retry after the month ended');
    assert.strictEqual((await buy(b, 'nothing-here')).status, 400, 'an unknown item');
    // what is not for sale for tokens stays that way
    assert.deepStrictEqual([(await buy(b, 'back-s1')).body.error, (await buy(b, 'frame-gold')).body.error, (await buy(b, 'stk-1')).body.error, row(b).tokens], ['pass', 'vip', 'pass', 5000]);
    // an item without a price is refused, and every other item that is for sale has one
    for (const i of Catalog.ITEMS.filter(i => !i.vip && !i.pass && !(i.price > 0))) assert.deepStrictEqual([(await buy(b, i.id)).body.error, row(b).tokens], ['item', 5000], i.id + ' has no price');
    console.log('monthly: the switch refuses every sale; a taken price is never lost; pass, VIP, priceless and unknown items are refused');

    // a minor and an account in debt buy a limited item as they buy any other: nothing in the shop looks at either
    at(dec);
    const plain = Catalog.ITEMS.find(i => !i.month && !i.vip && !i.pass && i.price > 0);
    const kid = await tokens(5000);
    sql("UPDATE players SET born = '" + (new Date().getUTCFullYear() - 15) + "-01-01' WHERE id = " + who(kid));
    const owing = await tokens(5000);
    sql('UPDATE players SET debt = 1000 WHERE id = ' + who(owing));
    for (const x of [kid, owing]) {
      const [m, p] = [await buy(x, 'frame-m1'), await buy(x, plain.id)];
      assert.deepStrictEqual([m.status, p.status], [200, 200], 'a limited item is bought as a plain one is');
      assert.deepStrictEqual(owned(x).sort(), ['frame-m1', plain.id].sort());
    }
    console.log('monthly: a minor and an account in debt follow the shop rules');

    // computer players: a limited item only in its own month while it is on sale, and kept by those that wear it
    const ids = Catalog.ITEMS.filter(i => i.month).map(i => i.id);
    const wore = (now, on) => { let n = 0; for (let i = 0; i < 800; i++) n += Object.values(JSON.parse(outfit(now, on).wear)).filter(x => ids.includes(x)).length; return n; };
    assert.strictEqual(wore(Date.UTC(2026, 10, 15), true), 0, 'none before the month');
    assert.strictEqual(wore(Date.UTC(2027, 1, 15), true), 0, 'none made after the month');
    assert.strictEqual(wore(dec, false), 0, 'none while the switch is off');
    assert(wore(dec, true) > 0, 'some in the month');
    const real = Date.now;
    Date.now = () => Date.UTC(2027, 1, 1);
    try {
      assert.deepStrictEqual(look({ wear: JSON.stringify({ frame: 'frame-m1', back: 'back-m1' }) }).wear, { frame: 'frame-m1', back: 'back-m1' }, 'a persona that wears one keeps it after the month');
    } finally { Date.now = real; }
    assert.strictEqual(look({ wear: JSON.stringify({ frame: 'frame-m1' }) }).vip, false);
    console.log('monthly: computer players draw a limited item only in its month while on sale, and keep one they wear');
  } finally {
    sql("DELETE FROM settings WHERE key = 'monthnow'");
    set(1);
  }
}

// the admin page's additions: validated switches, the test clock, closing a future test week, clearing a league place, and what it shows of a player
async function p4adminSec() {
  // the admin routes allow a few calls a minute from one address, so the calls are spread over addresses
  let calls = 0;
  const rated = (method, path, key, body) => adm(method, path, key, body, '10.9.4.' + (1 + Math.floor(calls++ / 12)));
  const set = (key, value) => rated('POST', 'settings', ADMIN, { key: key, value: value });
  const KEYS = ['wheel', 'missions', 'ach', 'leagues', 'monthly', 'leaguefake', 'rewardtest', 'wheelpick'];
  const before = Object.fromEntries(KEYS.map(k => [k, sql("SELECT value FROM settings WHERE key = '" + k + "'")[0].value]));
  const info = acc => rated('GET', 'player?id=' + acc.id, ADMIN);
  const days = (acc, n) => rated('POST', 'dshift', ADMIN, { id: acc.id, days: n });

  // the new switches check their values: 0 or 1, a computer count to 24, a slice number to 7
  for (const [k, v] of [['wheel', '2'], ['missions', ''], ['ach', 'x'], ['leagues', '01'], ['monthly', '2'], ['rewardtest', 'yes'], ['leaguefake', '25'], ['leaguefake', '-1'], ['leaguefake', 'x'], ['wheelpick', '8'], ['wheelpick', '12'], ['wheelpick', 'a']]) {
    assert.strictEqual((await set(k, v)).status, 400, k + ' ' + v);
  }
  for (const [k, v] of [['wheel', '0'], ['missions', '0'], ['ach', '0'], ['leagues', '0'], ['monthly', '0'], ['leaguefake', '24'], ['leaguefake', '0'], ['leaguefake', ''], ['wheelpick', '7'], ['wheelpick', '']]) {
    assert.strictEqual((await set(k, v)).status, 200, k + ' ' + v);
    assert.strictEqual(sql("SELECT value FROM settings WHERE key = '" + k + "'")[0].value, v);
  }
  for (const k of KEYS) sql("UPDATE settings SET value = '" + before[k] + "' WHERE key = '" + k + "'");
  for (const path of ['dshift', 'leagueclose', 'leagueclear']) assert.strictEqual((await rated('POST', path, null, {})).status, 401, path + ' needs the key');
  console.log('p4admin: the new switches take only their own values, and the new actions need the key');

  // the day shift needs the test clock; 0 is always allowed
  const a = await member();
  assert.deepStrictEqual([(await days(a, 5)).status, (await days(a, 5)).body.error, row(a).dshift], [409, 'rewardtest', 0]);
  assert.strictEqual((await days(a, 0)).status, 200);
  sql("UPDATE settings SET value = '1' WHERE key = 'rewardtest'");
  for (const n of [-1, 1.5, 401, '3', null]) assert.strictEqual((await days(a, n)).status, 400, 'days ' + n);
  assert.strictEqual((await rated('POST', 'dshift', ADMIN, { id: 'x'.repeat(32), days: 3 })).status, 404);
  assert.strictEqual((await days(a, 14)).status, 200);
  assert.strictEqual(row(a).dshift, 14);
  assert.deepStrictEqual(sql("SELECT action, target, detail FROM admin_log WHERE action = 'dshift' ORDER BY id DESC LIMIT 1")[0], { action: 'dshift', target: a.id, detail: '{"days":14}' });
  console.log('p4admin: the day shift works only while the test clock is on');

  // the player view reads the rows on the player's own clock
  // the keys are the server's own, read before the rows go in, so a run across midnight, a Monday or a month end does not fail
  const k0 = (await info(a)).body.rewards;
  const [dayK, weekK, seasonK] = [k0.day, k0.week, k0.season];
  assert(Math.abs(dayK + Math.floor((Date.now() + 14 * DAY) / DAY)) <= 1 && Math.abs(weekK + Math.floor((Date.now() + 10 * DAY) / (7 * DAY))) <= 1, 'a shifted account has negative keys on its own clock');
  const P = who(a);
  sql('INSERT INTO mission (player, day, slot, key, need, have, paid) VALUES (' + P + ', ' + dayK + ", 'easy', 'match', 2, 1, 0), (" + P + ', ' + (dayK + 1) + ", 'easy', 'match', 2, 2, 1)");
  sql('INSERT INTO wheel (player, day, src, slot, kind, prize, at) VALUES (' + P + ', ' + dayK + ", 'free', 3, 'chips', 500, 1)");
  sql('INSERT INTO pass_xp (player, season, xp) VALUES (' + P + ', ' + seasonK + ', 1200)');
  sql('INSERT INTO pass_claim (player, season, track, tier, at) VALUES (' + P + ', ' + seasonK + ", 'free', 3, 1)");
  sql('INSERT INTO pass_seat (player, season, src) VALUES (' + P + ', ' + seasonK + ", 'buy')");
  sql('INSERT INTO league_group (week, tier, cap, humans, closed, test) VALUES (' + weekK + ', 2, 30, 1, 0, 1)');
  const G = sql('SELECT max(id) AS id FROM league_group')[0].id;
  sql('INSERT INTO league_member (group_id, week, who, fake, xp, matches, last_at) VALUES (' + G + ', ' + weekK + ', ' + P + ', 0, 340, 6, 5)');
  sql('INSERT INTO league_player (player, tier, last_week) VALUES (' + P + ', 2, 1)');
  sql('INSERT INTO league_badge (who, week, tier, place) VALUES (' + P + ', ' + (weekK + 1) + ', 1, 2)');
  const r = (await info(a)).body.rewards;
  assert.deepStrictEqual([r.day, r.week, r.season, r.dshift], [dayK, weekK, seasonK, 14]);
  assert.deepStrictEqual(r.missions, [{ slot: 'easy', key: 'match', need: 2, have: 1, paid: 0 }], 'only the shifted day');
  assert.deepStrictEqual(r.wheel, [{ src: 'free', slot: 3, kind: 'chips', prize: 500 }]);
  assert.deepStrictEqual([r.passXp, r.claimed, r.seats.length, r.premium], [1200, ['free3'], 1, true], 'a bought seat is the premium right');
  assert.deepStrictEqual([r.group.id, r.group.tier, r.group.test, r.group.xp, r.tier, r.badges], [G, 2, 1, 340, 2, [{ week: weekK + 1, tier: 1, place: 2 }]]);
  assert.strictEqual((await info(a)).body.player.dshift, 14);
  // no seat and no pass is no premium right
  assert.strictEqual((await info(await member())).body.rewards.premium, false);
  console.log('p4admin: the player view shows missions, wheel, pass xp and claims, the premium right, league group and tier, badges and the shift');

  // closing a test week: only a current or future test week, only test groups
  sql("UPDATE settings SET value = '1' WHERE key = 'leagues'");
  const cur = Math.floor((Date.now() - 4 * DAY) / (7 * DAY));
  const close = week => rated('POST', 'leagueclose', ADMIN, { week: week });
  for (const w of [cur, cur + 1, -(cur - 1), -(cur + 0.5), 0, '5', null]) assert.strictEqual((await close(w)).status, 400, 'week ' + w);
  assert.strictEqual((await close(-(cur + 9))).status, 404, 'no group that week');
  const F = -(cur + 3);
  const b = await member();
  sql('INSERT INTO league_group (week, tier, cap, humans, closed, test) VALUES (' + F + ', 0, 30, 2, 0, 1), (' + F + ', 0, 30, 0, 0, 0)');
  const real = sql('SELECT max(id) AS id FROM league_group')[0].id;
  const tg = real - 1;
  const rows = [[a, 900], [b, 700]].map(([x, xp]) => '(' + tg + ', ' + F + ', ' + who(x) + ', 0, ' + xp + ', 6, 1)').join(', ');
  sql('INSERT INTO league_member (group_id, week, who, fake, xp, matches, last_at) VALUES ' + rows);
  const bal = x => row(x).chips;
  const [a0, b0] = [bal(a), bal(b)];
  // the leagues switch stops a close too
  sql("UPDATE settings SET value = '0' WHERE key = 'leagues'");
  assert.deepStrictEqual([(await close(F)).status, (await close(F)).body.error, sql('SELECT closed FROM league_group WHERE id = ' + tg)[0].closed], [409, 'off', 0]);
  sql("UPDATE settings SET value = '1' WHERE key = 'leagues'");
  const done = await close(F);
  assert.deepStrictEqual([done.status, done.body.groups], [200, 1]);
  assert.deepStrictEqual(sql('SELECT closed FROM league_group WHERE id IN (' + tg + ', ' + real + ') ORDER BY id').map(x => x.closed), [1, 0], 'the real group is left alone');
  assert.deepStrictEqual([bal(a) - a0, bal(b) - b0], [2000, 1500], 'Bronze pays 2,000 and 1,500');
  // the move is read from the member row; the account's real league tier is not touched by a test week
  assert.deepStrictEqual(sql('SELECT move FROM league_member WHERE group_id = ' + tg + ' AND who = ' + P)[0], { move: 1 });
  assert.deepStrictEqual(sql('SELECT tier, last_week FROM league_player WHERE player = ' + P), [{ tier: 2, last_week: 1 }], 'a test close leaves the real tier alone');
  assert.strictEqual(sql('SELECT count(*) AS n FROM league_player WHERE player = ' + who(b))[0].n, 0, 'and makes none');
  assert.deepStrictEqual(sql('SELECT who, place FROM league_badge WHERE week = ' + F + ' ORDER BY place').map(x => x.place), [1, 2]);
  assert.strictEqual((await close(F)).status, 404, 'closed once');
  assert.strictEqual(sql("SELECT count(*) AS n FROM admin_log WHERE action = 'leagueclose'")[0].n >= 1, true);
  sql('DELETE FROM league_member WHERE group_id = ' + tg);
  // the current test week closes too; a test group is never a real player's
  sql('INSERT INTO league_group (week, tier, cap, humans, closed, test) VALUES (' + -cur + ', 0, 30, 1, 0, 1)');
  sql('INSERT INTO league_member (group_id, week, who, fake, xp, matches, last_at) VALUES (' + sql('SELECT max(id) AS id FROM league_group')[0].id + ', ' + -cur + ', ' + who(b) + ', 0, 100, 6, 1)');
  assert.deepStrictEqual([(await close(-cur)).status, sql('SELECT count(*) AS n FROM league_player WHERE player = ' + who(b))[0].n], [200, 0]);
  sql('DELETE FROM league_member WHERE week = ' + -cur + ' AND who = ' + who(b));
  console.log('p4admin: a test week closes with prizes and badges and leaves the real tier, a past or real one is refused, the leagues switch stops it');

  // clearing a place gives it back to the group and leaves closed groups alone
  const clear = x => rated('POST', 'leagueclear', ADMIN, { id: x.id });
  assert.strictEqual(sql('SELECT humans FROM league_group WHERE id = ' + G)[0].humans, 1);
  assert.deepStrictEqual([(await clear(a)).status, sql('SELECT humans FROM league_group WHERE id = ' + G)[0].humans, sql('SELECT count(*) AS n FROM league_member WHERE who = ' + P)[0].n], [200, 0, 0]);
  assert.strictEqual((await clear(a)).status, 404, 'nothing left to clear');
  sql('INSERT INTO league_member (group_id, week, who, fake, xp, matches, last_at) VALUES (' + tg + ', ' + F + ', ' + P + ', 0, 5, 6, 1)');
  assert.strictEqual((await clear(a)).status, 404, 'a closed group is not touched');
  assert.strictEqual(sql('SELECT count(*) AS n FROM league_member WHERE who = ' + P)[0].n, 1);
  assert.strictEqual((await rated('POST', 'leagueclear', ADMIN, { id: 'nobody' })).status, 404);
  sql('DELETE FROM league_member WHERE who = ' + P);
  console.log('p4admin: clearing a league place gives it back, and only from an open group');

  // the test clock goes off and the shifts are put back
  sql("UPDATE settings SET value = '0' WHERE key = 'rewardtest'");
  sql('UPDATE players SET dshift = 0 WHERE id = ' + P);
  sql('DELETE FROM league_group WHERE test = 1 OR week < 0');
  for (const t of ['mission', 'wheel', 'pass_xp', 'pass_claim', 'pass_seat']) sql('DELETE FROM ' + t + ' WHERE player = ' + P);
  sql('DELETE FROM league_player WHERE player = ' + P);
  sql('DELETE FROM league_badge WHERE week < 0 OR who = ' + P);
  sql("UPDATE settings SET value = '" + before.leagues + "' WHERE key = 'leagues'");
}

// deleting an account leaves no row of the phase 4 tables with its id, and leaves the group's head count alone
async function p4goneSec() {
  const a = await member();
  const P = who(a);
  const keep = await member();
  sql('INSERT INTO league_group (week, tier, cap, humans, closed, test) VALUES (-9999, 1, 30, 2, 0, 1)');
  const G = sql('SELECT max(id) AS id FROM league_group')[0].id;
  const rows = {
    ev_done: "INSERT INTO ev_done (ref, at) VALUES ('m:abc:" + a.id + "', 1)",
    mission: 'INSERT INTO mission (player, day, slot, key, need) VALUES (' + P + ", 5, 'easy', 'match', 2)",
    wheel: 'INSERT INTO wheel (player, day, src, slot, kind, prize, at) VALUES (' + P + ", 5, 'free', 0, 'chips', 150, 1)",
    wheel_ad: 'INSERT INTO wheel_ad (player, day, at) VALUES (' + P + ', 5, 1)',
    ach: 'INSERT INTO ach (player, key, at) VALUES (' + P + ", 'first_match', 1)",
    pass_xp: 'INSERT INTO pass_xp (player, season, xp) VALUES (' + P + ', 202612, 10)',
    pass_seat: 'INSERT INTO pass_seat (player, season, src) VALUES (' + P + ", 202612, 'buy')",
    pass_claim: 'INSERT INTO pass_claim (player, season, track, tier, at) VALUES (' + P + ", 202612, 'free', 3, 1)",
    league_member: 'INSERT INTO league_member (group_id, week, who, fake, xp, matches, last_at) VALUES (' + G + ', -9999, ' + P + ', 0, 10, 1, 1)',
    league_player: 'INSERT INTO league_player (player, tier, last_week) VALUES (' + P + ', 1, 1)',
    league_badge: 'INSERT INTO league_badge (who, week, tier, place) VALUES (' + P + ', -9999, 1, 1)'
  };
  const left = () => Object.fromEntries(Object.keys(rows).map(t => [t, sql(t === 'ev_done' ? "SELECT count(*) AS n FROM ev_done WHERE ref LIKE '%:" + a.id + "'" : 'SELECT count(*) AS n FROM ' + t + ' WHERE ' + (t === 'league_member' || t === 'league_badge' ? 'who' : 'player') + ' = ' + P)[0].n]));
  for (const q of Object.values(rows)) sql(q);
  sql('INSERT INTO league_member (group_id, week, who, fake, xp, matches, last_at) VALUES (' + G + ', -9999, ' + who(keep) + ', 0, 10, 1, 1)');
  sql('UPDATE players SET title = ' + "'title-1'" + ', banned = 1, google = ' + "'g-p4gone-" + a.id + "'" + ' WHERE id = ' + P);
  assert.deepStrictEqual(Object.values(left()), Object.keys(rows).map(() => 1), 'every table has a row to delete');
  assert.strictEqual((await call('DELETE', '/api/me', a)).status, 200);
  assert.deepStrictEqual(left(), Object.fromEntries(Object.keys(rows).map(t => [t, 0])));
  assert.strictEqual(sql('SELECT count(*) AS n FROM players WHERE id = ' + P)[0].n, 0);
  assert.deepStrictEqual([sql('SELECT humans FROM league_group WHERE id = ' + G)[0].humans, sql('SELECT count(*) AS n FROM league_member WHERE group_id = ' + G)[0].n], [2, 1], 'the group is not refilled and another member stays');
  // a banned account keeps its identity hash; that record holds no phase 4 data
  assert.strictEqual(sql('SELECT count(*) AS n FROM kept_ids WHERE player = ' + P)[0].n, 1, 'the identity is kept');
  assert.deepStrictEqual(sql("SELECT name FROM pragma_table_info('kept_ids') ORDER BY name").map(c => c.name), ['hash', 'player']);
  assert.deepStrictEqual(sql('SELECT count(*) AS n FROM kept WHERE player = ' + P)[0].n, 1);
  assert.deepStrictEqual(sql("SELECT name FROM pragma_table_info('kept') ORDER BY name").map(c => c.name).filter(n => /mission|wheel|pass|league|ach|title/.test(n)), [], 'the kept row has no reward column');
  sql('DELETE FROM league_member WHERE group_id = ' + G);
  sql('DELETE FROM league_group WHERE id = ' + G);
  console.log('p4gone: every phase 4 table is emptied for a deleted account and nothing is kept');
}

// ---- phase 5: rewarded ads ----

// Google's verifier keys as AdMob serves them; each key added gets the next id
function fakeAdmob() {
  const f = { hits: 0, keys: [], next: 3335741209 };
  f.add = () => {
    const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const k = { id: f.next++, key: pair.privateKey, spki: pair.publicKey.export({ type: 'spki', format: 'der' }) };
    f.keys.push(k);
    return k;
  };
  f.server = fake('admob', port('ADMOB', 8799), (q, r) => {
    f.hits++;
    r.writeHead(200, { 'content-type': 'application/json' });
    r.end(JSON.stringify({ keys: f.keys.map(k => ({ keyId: k.id, pem: '', base64: k.spki.toString('base64') })) }));
  });
  return f;
}

// the callback address AdMob calls after a watched ad, signed over everything before &signature=
function adUrl(key, o) {
  return signedAd(key, 'ad_network=5450213213286189855&ad_unit=7&custom_data=' + o.nonce + '&reward_amount=1&reward_item=Chips&timestamp=' + Date.now() + '&transaction_id=' + o.tx + '&user_id=' + o.user);
}

function signedAd(key, q) {
  return '/api/ad/ssv?' + q + '&signature=' + crypto.sign('sha256', Buffer.from(q), key.key).toString('base64url') + '&key_id=' + key.id;
}

async function adsSec(am) {
  const setting = (k, v) => sql("UPDATE settings SET value = '" + v + "' WHERE key = '" + k + "'");
  const ask = (acc, kind) => call('POST', '/api/ad/nonce', acc, { kind: kind || 'chips' });
  const txn = () => 'tx-' + crypto.randomBytes(6).toString('hex');
  // a nonce for the account and what the callback for it carries
  const watch = async (acc, kind) => {
    const r = await ask(acc, kind);
    assert.strictEqual(r.status, 200, 'nonce ' + JSON.stringify(r.body));
    return { nonce: r.body.nonce, user: acc.id, tx: txn() };
  };
  const paid = acc => sql("SELECT delta, ref FROM chip_log WHERE player = " + who(acc) + " AND reason = 'ad'");
  const used = n => sql("SELECT used FROM ad_nonce WHERE nonce = '" + n + "'")[0].used;

  assert.strictEqual(sql("SELECT value FROM settings WHERE key = 'ads'")[0].value, '0', 'the switch is off until the gate');
  const a = await member();
  const off = await ask(a);
  assert.deepStrictEqual([off.status, off.body.error], [503, 'off']);
  assert.strictEqual((await call('GET', '/api/ad', a)).body.on, false);
  console.log('ads: no nonce while the switch is off');

  setting('ads', 1);
  setting('wheel', 1);
  const g = await guest();
  const gr = await ask(g);
  assert.deepStrictEqual([gr.status, gr.body.error], [403, 'guest']);
  const bn = await member();
  sql('UPDATE players SET banned = 1 WHERE id = ' + who(bn));
  const br = await ask(bn);
  assert.deepStrictEqual([br.status, br.body.error], [403, 'banned']);
  assert.strictEqual((await call('POST', '/api/ad/nonce', null, { kind: 'chips' })).status, 401);
  assert.strictEqual((await ask(a, 'gold')).status, 400);
  assert.strictEqual((await call('GET', '/api/ad/nonce', a)).status, 404);
  console.log('ads: a guest, a banned account and a bad kind get no nonce');

  const n0 = (await ask(a)).body;
  assert.deepStrictEqual([n0.npa, n0.left, /^[0-9a-f]{32}$/.test(n0.nonce), n0.exp > Date.now() + 29 * 60000 && n0.exp <= Date.now() + 30 * 60000], [false, 4, true, true]);
  const kid = await member();
  sql("UPDATE players SET born = '2015-06-01' WHERE id = " + who(kid));
  assert.strictEqual((await ask(kid)).body.npa, true, 'a minor by the date of birth');
  const sig = await member();
  sql("UPDATE players SET signal = 'minor' WHERE id = " + who(sig));
  assert.strictEqual((await ask(sig)).body.npa, true, 'a minor by the store answer');
  console.log('ads: the nonce says whether the ad must be non-personalised');

  // a good callback pays 100 once
  const k1 = am.add();
  const c0 = { nonce: n0.nonce, user: a.id, tx: txn() };
  const before = row(a).chips;
  const first = await call('GET', adUrl(k1, c0));
  assert.deepStrictEqual([first.status, first.body.ok], [200, true]);
  assert.strictEqual(row(a).chips, before + 100);
  assert.deepStrictEqual(paid(a), [{ delta: 100, ref: 'ad:' + c0.tx }]);
  assert.strictEqual(used(n0.nonce), 1);
  const replay = await call('GET', adUrl(k1, c0));
  assert.deepStrictEqual([replay.status, row(a).chips, paid(a).length], [200, before + 100, 1], 'a repeat is answered and pays nothing');
  const v = (await call('GET', '/api/ad', a)).body;
  assert.deepStrictEqual([v.on, v.pay, v.chips, v.spin, v.got], [true, 100, { n: 1, cap: 5 }, { n: 0, cap: 1 }, true]);
  accounted(a);
  console.log('ads: a signed callback pays 100 chips once');

  // a key published later is found by one more fetch
  const k2 = am.add();
  const c2 = await watch(a);
  const h0 = am.hits;
  assert.strictEqual((await call('GET', adUrl(k2, c2))).status, 200);
  assert.strictEqual(am.hits, h0 + 1, 'one fetch for the new key id');

  // what is refused: nothing is paid and the nonce stays unused
  const c1 = await watch(a);
  const rogue = { id: k1.id, key: crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey };
  const good = adUrl(k1, c1);
  const refused = [
    ['a changed query', good.replace('reward_amount=1', 'reward_amount=9')],
    ['a signature from another key', adUrl(rogue, c1)],
    ['no signature', good.slice(0, good.indexOf('&signature='))],
    ['a garbage signature', good.replace(/signature=[^&]*/, 'signature=AAAA')],
    ['a key id nobody published', adUrl({ id: 42, key: k1.key }, c1)]
  ];
  for (const [what, u] of refused) assert.strictEqual((await call('GET', u)).status, 403, what);
  // signed by AdMob but not for this nonce's owner, or for no nonce at all (the Verify button): answered so AdMob stops, nothing paid
  const strays = [
    ['a user that is not the nonce owner', adUrl(k1, Object.assign({}, c1, { user: (await member()).id }))],
    ['an unknown nonce', adUrl(k1, Object.assign({}, c1, { nonce: crypto.randomBytes(16).toString('hex') }))],
    // sent encoded, as AdMob would, so the signature still covers it
    ['a nonce that is not a nonce', adUrl(k1, Object.assign({}, c1, { nonce: 'x%27%20OR%201%3D1' }))],
    ['the Verify button, with no user, nonce or transaction', signedAd(k1, 'ad_network=5450213213286189855&ad_unit=1234567890&reward_amount=500&reward_item=chips&timestamp=' + Date.now())],
    ['the real nonce and user with no transaction', signedAd(k1, 'ad_network=5450213213286189855&ad_unit=7&custom_data=' + c1.nonce + '&reward_amount=1&reward_item=Chips&timestamp=' + Date.now() + '&user_id=' + c1.user)]
  ];
  for (const [what, u] of strays) assert.strictEqual((await call('GET', u)).status, 200, what);
  assert.deepStrictEqual([used(c1.nonce), paid(a).length], [0, 2]);
  assert.strictEqual(am.hits, h0 + 1, 'an id nobody published is not fetched for again within the minute');
  const k3 = am.add();
  assert.strictEqual((await call('GET', adUrl(k3, c1))).status, 403, 'nor is a key published a moment later');
  assert.deepStrictEqual([used(c1.nonce), am.hits], [0, h0 + 1]);
  console.log('ads: a bad signature, user, nonce or key id pays nothing, and only a bad signature is refused');

  // a nonce pays for a day after it was made, whatever its own expiry says; later the callback is answered and pays nothing
  sql('UPDATE ad_nonce SET at = ' + (Date.now() - 25 * 3600000) + " WHERE nonce = '" + c1.nonce + "'");
  assert.strictEqual((await call('GET', adUrl(k1, c1))).status, 200);
  assert.deepStrictEqual([used(c1.nonce), paid(a).length], [0, 2], 'after 24 hours');
  sql('UPDATE ad_nonce SET exp = 1, at = ' + (Date.now() - 3 * 3600000) + " WHERE nonce = '" + c1.nonce + "'");
  assert.strictEqual((await call('GET', adUrl(k1, c1))).status, 200);
  assert.deepStrictEqual([used(c1.nonce), paid(a).length], [1, 3], 'after 3 hours');
  const c3 = await watch(a);
  const c4 = await watch(a);
  const dup = await watch(a);
  assert.strictEqual((await call('GET', adUrl(k1, c3))).status, 200);
  assert.strictEqual((await call('GET', adUrl(k2, c4))).status, 200);
  assert.strictEqual(am.hits, h0 + 1, 'known keys are not fetched again');
  assert.strictEqual(paid(a).length, 5);
  console.log('ads: late callbacks and new key ids');

  // the same store transaction on another nonce pays nothing
  const dupTx = Object.assign({}, dup, { tx: c3.tx });
  const chipsNow = row(a).chips;
  assert.strictEqual((await call('GET', adUrl(k1, dupTx))).status, 200);
  assert.deepStrictEqual([row(a).chips, used(dup.nonce)], [chipsNow, 0], 'the transaction id pays once');
  console.log('ads: one transaction id pays once');

  // five a day: nonces asked for before any is used all come, the callbacks past the cap are answered and pay nothing
  const b = await member();
  const many = [];
  for (let i = 0; i < 6; i++) many.push(await watch(b));
  const base = row(b).chips;
  for (const c of many) assert.strictEqual((await call('GET', adUrl(k1, c))).status, 200);
  assert.deepStrictEqual([row(b).chips, paid(b).length], [base + 500, 5], 'the sixth callback pays nothing');
  assert.deepStrictEqual(many.map(c => used(c.nonce)), [1, 1, 1, 1, 1, 0]);
  const capped = await ask(b);
  assert.deepStrictEqual([capped.status, capped.body.error], [409, 'cap']);
  const spun = await ask(b, 'spin');
  assert.strictEqual(spun.status, 200, 'the spin has its own count');
  const vb = (await call('GET', '/api/ad', b)).body;
  assert.deepStrictEqual([vb.chips, vb.spin], [{ n: 5, cap: 5 }, { n: 0, cap: 1 }]);
  accounted(b);
  console.log('ads: five chip ads a day');

  // the callback can come after the app has stopped looking, and after the switch went off
  const l = await member();
  const late = await watch(l);
  assert.strictEqual((await call('GET', '/api/ad?nonce=' + late.nonce, l)).body.got, false);
  setting('ads', 0);
  assert.strictEqual((await ask(l)).status, 503);
  assert.strictEqual((await call('GET', '/api/ad', l)).body.on, false);
  assert.strictEqual((await call('GET', adUrl(k1, late))).status, 200);
  const lv = (await call('GET', '/api/ad?nonce=' + late.nonce, l)).body;
  assert.deepStrictEqual([lv.got, paid(l).length], [true, 1], 'a nonce already given still pays');
  assert.strictEqual((await call('GET', '/api/ad?nonce=' + late.nonce, a)).body.got, false, 'and is only seen by its owner');
  setting('ads', 1);
  console.log('ads: a late callback pays, also with the switch off');

  // the extra wheel spin
  const s = await member();
  const sp = await watch(s, 'spin');
  // asked just before midnight: the reward lands on the day the callback arrives
  sql('UPDATE ad_nonce SET day = day - 1 WHERE nonce = ' + "'" + sp.nonce + "'");
  assert.strictEqual((await call('POST', '/api/wheel/spin', s, { src: 'ad' })).body.error, 'noad');
  assert.strictEqual((await call('GET', adUrl(k1, sp))).status, 200);
  assert.strictEqual((await call('GET', adUrl(k1, Object.assign({}, sp, { tx: txn() })))).status, 200);
  assert.strictEqual(sql("SELECT count(*) AS n FROM ad_nonce WHERE nonce = '" + sp.nonce + "' AND day = " + Math.floor(Date.now() / DAY))[0].n, 1, 'the nonce is booked on the day it paid');
  const day = Math.floor(Date.now() / DAY);
  assert.deepStrictEqual(sql('SELECT day, used FROM wheel_ad WHERE player = ' + who(s)), [{ day: day, used: 0 }]);
  assert.strictEqual(paid(s).length, 0, 'a spin pays no chips');
  const cap2 = await ask(s, 'spin');
  assert.deepStrictEqual([cap2.status, cap2.body.error], [409, 'cap']);
  const turn = await call('POST', '/api/wheel/spin', s, { src: 'ad' });
  assert.deepStrictEqual([turn.status, turn.body.src], [200, 'ad']);
  assert.strictEqual(sql('SELECT used FROM wheel_ad WHERE player = ' + who(s))[0].used, 1);
  accounted(s);
  console.log('ads: the extra spin opens once a day and the wheel takes it');

  // a debt takes the chips first; Washington State is paid as free chips are
  const d = await member();
  sql('UPDATE players SET chips = 0, debt = 250 WHERE id = ' + who(d));
  assert.strictEqual((await call('GET', adUrl(k1, await watch(d)))).status, 200);
  assert.deepStrictEqual([row(d).chips, row(d).debt], [0, 150]);
  const w = await member();
  sql("UPDATE players SET country = 'US', state = 'US-WA' WHERE id = " + who(w));
  const wb = row(w).chips;
  assert.strictEqual((await call('GET', adUrl(k1, await watch(w)))).status, 200);
  assert.strictEqual(row(w).chips, wb + 100);
  accounted(w);
  console.log('ads: a debt is repaid first and Washington State is paid');

  setting('ads', 0);
}

// ---- phase 5: invites ----

async function referralSec() {
  const good = signer('google').key;
  const kid = signer('google').kid;
  const jwk = Object.assign(good.publicKey.export({ format: 'jwk' }), { kid: kid, alg: 'RS256', use: 'sig' });
  const stub = fake('google', port('GOOGLE', 8795), (q, r) => r.end(JSON.stringify({ keys: q.url === '/oauth2/v3/certs' ? [jwk] : [] })));
  await stub.listening$;
  const cred = async s => {
    const sub = s || '1' + crypto.randomBytes(8).toString('hex');
    const n = (await call('POST', '/api/google/nonce')).body.nonce;
    const head = b64u(JSON.stringify({ alg: 'RS256', kid: kid })) + '.' + b64u(JSON.stringify({ iss: 'https://accounts.google.com', aud: 'web.apps.googleusercontent.com', exp: Math.floor(Date.now() / 1000) + 600, sub: sub, nonce: crypto.createHash('sha256').update(n).digest('hex') }));
    return { token: head + '.' + crypto.sign('RSA-SHA256', Buffer.from(head), good.privateKey).toString('base64url'), nonce: n, sub: sub };
  };
  // a new account by Google sign-in; more is the invite code and install id, addr the address the call comes from
  const signup = async (more, addr, c) => {
    c = c || await cred();
    const r = await call('POST', '/api/google', null, Object.assign({ token: c.token, nonce: c.nonce, born: BORN }, more), undefined, addr ? { 'X-Addr': addr } : undefined);
    assert.strictEqual(r.status, 200, 'signup ' + JSON.stringify(r.body));
    return Object.assign(r.body, { auth: r.body.id + '.' + r.body.secret, sub: c.sub });
  };
  // an account that already has an identity and has been seen from this install and address
  const inviter = async (inst, addr) => {
    const r = await call('POST', '/api/guest', null, { born: BORN, inst: inst }, undefined, { 'X-Test-Signed': '1', 'X-Addr': addr });
    assert.strictEqual(r.status, 200);
    return Object.assign(r.body, { auth: r.body.id + '.' + r.body.secret });
  };
  const codeOf = async acc => (await call('GET', '/api/invite', acc)).body.code;
  const inst = () => 'inst-' + crypto.randomBytes(8).toString('hex');
  const refOf = id => sql("SELECT inviter, state, paid_at, out_paid FROM referral WHERE invitee = '" + id + "'");
  const T = Math.floor(Date.now() / 3600000) * 3600000 + 120000;
  const ready = (acc, m, d) => sql('UPDATE players SET pub_matches = ' + (m === undefined ? 10 : m) + ', play_days = ' + (d === undefined ? 3 : d) + ' WHERE id = ' + who(acc));
  const refs = acc => sql("SELECT delta, ref FROM chip_log WHERE player = " + who(acc) + " AND reason = 'referral' ORDER BY ref");

  // the link: signed in adults only, made once, 8 letters and digits without look-alikes
  const g = await guest();
  const gr = await call('GET', '/api/invite', g);
  assert.deepStrictEqual([gr.status, gr.body.error], [403, 'guest']);
  const minor = await member();
  sql("UPDATE players SET born = '2015-06-01' WHERE id = " + who(minor));
  const mr = await call('GET', '/api/invite', minor);
  assert.deepStrictEqual([mr.status, mr.body.error], [403, 'minor']);
  assert.strictEqual((await call('GET', '/api/invite')).status, 401);
  const A = await inviter(inst(), '10.5.1.10');
  const first = (await call('GET', '/api/invite', A)).body;
  assert(/^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{8}$/.test(first.code), first.code);
  assert.deepStrictEqual([first.link, first.paid, first.open, first.cap, first.frame], ['https://amerikano.pages.dev/r/' + first.code, 0, 0, 5, 3]);
  assert.strictEqual(await codeOf(A), first.code, 'the same code every time');
  assert.notStrictEqual(await codeOf(await member()), first.code);
  console.log('invite: the link is made on the first request, for signed-in adults');

  // a new Google identity with the code records the pair, makes the two friends and leaves traces without the address
  const i1 = inst();
  const X = await signup({ ref: first.code, inst: i1 }, '10.6.1.5');
  assert.deepStrictEqual(refOf(X.id), [{ inviter: A.id, state: 'open', paid_at: null, out_paid: 0 }]);
  assert.deepStrictEqual(sql("SELECT state FROM friends WHERE (a = '" + A.id + "' AND b = '" + X.id + "') OR (a = '" + X.id + "' AND b = '" + A.id + "')"), [{ state: 'friend' }]);
  assert.strictEqual((await call('GET', '/api/invite', A)).body.open, 1);
  const traces = sql("SELECT inst, net FROM sign_trace WHERE player = '" + X.id + "'");
  assert.deepStrictEqual([traces.length, traces[0].inst, /^[0-9a-f]{32}$/.test(traces[0].net)], [1, i1, true]);
  assert(!JSON.stringify(sql('SELECT * FROM sign_trace')).includes('10.6.1'), 'no address is stored');
  console.log('invite: a claim records the pair, makes friends and stores no address');

  // codes that cannot count record nothing
  const none = async (more, what) => {
    const x = await signup(more);
    assert.deepStrictEqual(refOf(x.id), [], what);
    return x;
  };
  await none({ ref: 'ZZZZZZZZ' }, 'an unknown code');
  await none({ ref: 'abc' }, 'a code of the wrong shape');
  await none({ ref: 12345678 }, 'a code that is not text');
  const banned = await inviter(inst(), '10.5.2.1');
  const bcode = await codeOf(banned);
  sql('UPDATE players SET banned = 1 WHERE id = ' + who(banned));
  await none({ ref: bcode }, 'a banned inviter');
  const young = await inviter(inst(), '10.5.3.1');
  const ycode = await codeOf(young);
  sql("UPDATE players SET born = '2015-06-01' WHERE id = " + who(young));
  await none({ ref: ycode }, 'a minor inviter');
  // an account that signs in again with a code is not new, and neither is an identity that was used before, even by a deleted account
  const c0 = await cred();
  const early = await signup({}, undefined, c0);
  const c0b = await cred(c0.sub);
  const next = await call('POST', '/api/google', null, { token: c0b.token, nonce: c0b.nonce, born: BORN, ref: first.code });
  assert.deepStrictEqual([next.status, next.body.id, refOf(early.id)], [200, early.id, []]);
  const gone = await signup({});
  assert.strictEqual((await call('DELETE', '/api/me', gone)).status, 200);
  const reborn = await signup({ ref: first.code }, undefined, await cred(gone.sub));
  assert.notStrictEqual(reborn.id, gone.id);
  assert.deepStrictEqual(refOf(reborn.id), [], 'an identity that was linked before');
  console.log('invite: codes that cannot count record nothing');

  // linking an identity to a guest counts, linking a second one to an account that has one does not
  const gu = await guest();
  const lc = await cred();
  const lk = await call('POST', '/api/google/link', gu, { token: lc.token, nonce: lc.nonce, ref: first.code });
  assert.strictEqual(lk.status, 200, JSON.stringify(lk.body));
  assert.deepStrictEqual(refOf(gu.id).map(r => [r.inviter, r.state]), [[A.id, 'open']]);
  const mem = await member();
  const mc = await cred();
  assert.strictEqual((await call('POST', '/api/google/link', mem, { token: mc.token, nonce: mc.nonce, ref: first.code })).status, 200);
  assert.deepStrictEqual(refOf(mem.id), [], 'an account with an identity already');
  console.log('invite: a guest that links an identity claims, an account that has one does not');

  // the same install or the same network as the inviter in the last 30 days is recorded and never paid
  const iA = inst();
  const B = await inviter(iA, '10.7.1.5');
  const bc = await codeOf(B);
  const sameInst = await signup({ ref: bc, inst: iA }, '10.9.9.1');
  const sameNet = await signup({ ref: bc, inst: inst() }, '10.7.1.200');
  const other = await signup({ ref: bc, inst: inst() }, '10.7.2.5');
  assert.deepStrictEqual([sameInst, sameNet, other].map(x => refOf(x.id)[0].state), ['same', 'same', 'open']);
  const V = await inviter(inst(), '2001:db8:aa:1::1');
  const vc = await codeOf(V);
  const v6same = await signup({ ref: vc }, '2001:db8:aa:2::9');
  const v6other = await signup({ ref: vc }, '2001:db8:ab::9');
  assert.deepStrictEqual([v6same, v6other].map(x => refOf(x.id)[0].state), ['same', 'open'], 'the first 48 bits of an IPv6 address');
  assert.strictEqual(sql("SELECT count(*) AS n FROM friends WHERE state = 'friend' AND a = '" + B.id + "' AND b = '" + sameInst.id + "'")[0].n, 1, 'friends all the same');
  assert.strictEqual((await call('GET', '/api/invite', B)).body.open, 1, 'a same-network pair is not counted');
  const W = await inviter(inst(), '10.8.1.1');
  const wc = await codeOf(W);
  sql('UPDATE sign_trace SET at = ' + (Date.now() - 31 * DAY) + " WHERE player = '" + W.id + "'");
  const stale = await signup({ ref: wc }, '10.8.1.9');
  assert.strictEqual(refOf(stale.id)[0].state, 'open', 'a trace older than 30 days does not count');
  console.log('invite: the same install or network is recorded as same');

  // an inviter who stays signed in is traced again from the install id header, once a day
  const iO = inst();
  const O = await inviter(iO, '10.4.1.1');
  const oc = await codeOf(O);
  sql('UPDATE sign_trace SET at = ' + (Date.now() - 40 * DAY) + " WHERE player = '" + O.id + "'");
  const lateSame = await signup({ ref: oc, inst: iO }, '10.4.9.9');
  assert.strictEqual(refOf(lateSame.id)[0].state, 'open', 'an old trace does not count');
  await call('GET', '/api/me', O, undefined, undefined, { 'X-Inst': iO });
  await call('GET', '/api/me', O, undefined, undefined, { 'X-Inst': iO });
  await call('GET', '/api/invite', O, undefined, undefined, { 'X-Inst': iO });
  assert.deepStrictEqual(sql("SELECT inst FROM sign_trace WHERE player = '" + O.id + "' AND at > " + (Date.now() - DAY)), [{ inst: iO }], 'one new trace');
  const nowSame = await signup({ ref: oc, inst: iO }, '10.4.9.8');
  assert.strictEqual(refOf(nowSame.id)[0].state, 'same');
  console.log('invite: a signed-in inviter is traced again once a day');

  // paid by the hourly run once the invitee has 10 matches on 3 days
  await tick(T);
  assert.strictEqual(refOf(X.id)[0].state, 'open');
  ready(X, 9, 5);
  await tick(T);
  ready(X, 10, 2);
  await tick(T);
  assert.deepStrictEqual([refOf(X.id)[0].state, refs(X), refs(A)], ['open', [], []], '9 matches or 2 days is not enough');
  ready(X, 10, 3);
  const xb = row(X).chips;
  const ab = row(A).chips;
  await tick(T);
  assert.deepStrictEqual(refOf(X.id), [{ inviter: A.id, state: 'paid', paid_at: T, out_paid: 1 }]);
  assert.deepStrictEqual([refs(X), refs(A)], [[{ delta: 1000, ref: 'ref:' + X.id + ':in' }], [{ delta: 1000, ref: 'ref:' + X.id + ':out' }]]);
  assert.deepStrictEqual([row(X).chips - xb, row(A).chips - ab], [1000, 1000]);
  await tick(T + 3600000);
  assert.deepStrictEqual([refs(X).length, refs(A).length], [1, 1], 'paid once');
  const inv = (await call('GET', '/api/invite', A)).body;
  assert.deepStrictEqual([inv.paid, inv.open], [1, 1], 'the guest that linked later is still waiting');
  accounted(X);
  accounted(A);
  console.log('invite: 1,000 chips each after 10 matches on 3 days, once');

  // what the account played before the claim does not count
  const pre = await guest();
  sql('UPDATE players SET pub_matches = 12, play_days = 4 WHERE id = ' + who(pre));
  const pc = await cred();
  assert.strictEqual((await call('POST', '/api/google/link', pre, { token: pc.token, nonce: pc.nonce, ref: first.code })).status, 200);
  assert.deepStrictEqual(sql("SELECT base_m, base_d FROM referral WHERE invitee = '" + pre.id + "'"), [{ base_m: 12, base_d: 4 }]);
  for (const [m, d, state] of [[12, 4, 'open'], [21, 7, 'open'], [22, 6, 'open'], [22, 7, 'paid']]) {
    ready(pre, m, d);
    await tick(T);
    assert.strictEqual(refOf(pre.id)[0].state, state, m + ' matches on ' + d + ' days');
  }
  console.log('invite: only matches and days after the claim count');

  // a 'same' pair is never paid; a minor invitee is paid; a banned inviter is not
  ready(sameInst);
  ready(sameNet);
  const mn = await signup({ ref: await codeOf(await inviter(inst(), '10.8.2.1')) });
  sql("UPDATE players SET born = '2015-06-01' WHERE id = " + who(mn));
  ready(mn);
  const bi = await inviter(inst(), '10.8.3.1');
  const bv = await signup({ ref: await codeOf(bi) });
  ready(bv);
  sql('UPDATE players SET banned = 1 WHERE id = ' + who(bi));
  await tick(T);
  assert.deepStrictEqual([refs(sameInst), refs(sameNet), refOf(sameInst.id)[0].state], [[], [], 'same']);
  assert.deepStrictEqual([refs(mn).length, refOf(mn.id)[0].out_paid], [1, 1], 'a minor can be invited');
  assert.deepStrictEqual([refs(bv).length, refOf(bv.id)[0].out_paid, refs(bi)], [1, 0, []], 'the invitee is paid, a banned inviter is not');
  console.log('invite: same is never paid, a minor is paid, a banned inviter is not');

  // a locked account or an inviter who is a minor now is passed over when the time comes
  const pair = async () => {
    const who2 = await inviter(inst(), '10.8.5.' + (++k8));
    const x = await signup({ ref: await codeOf(who2) });
    ready(x);
    return [who2, x];
  };
  let k8 = 0;
  const [l1, l1x] = await pair();
  sql('UPDATE players SET locked = ' + Date.now() + ' WHERE id = ' + who(l1x));
  const [l2, l2x] = await pair();
  sql('UPDATE players SET locked = ' + Date.now() + ' WHERE id = ' + who(l2));
  const [l3, l3x] = await pair();
  sql("UPDATE players SET born = '2015-06-01' WHERE id = " + who(l3));
  await tick(T);
  assert.deepStrictEqual([refs(l1x), refs(l1), refOf(l1x.id)[0].state], [[], [], 'open'], 'a locked invitee');
  assert.deepStrictEqual([refs(l2x).length, refs(l2), refOf(l2x.id)[0].out_paid], [1, [], 0], 'a locked inviter');
  assert.deepStrictEqual([refs(l3x).length, refs(l3), refOf(l3x.id)[0].out_paid], [1, [], 0], 'an inviter who is a minor');
  console.log('invite: a locked account or a minor inviter is passed over at payment');

  // the cap: five paid invites an inviter, the rest of the invitees are still paid
  const invite = async (acc, state, at) => {
    const x = await member();
    sql("INSERT INTO referral (invitee, inviter, at, state) VALUES ('" + x.id + "', '" + acc.id + "', " + (at || Date.now()) + ", '" + (state || 'open') + "')");
    ready(x);
    return x;
  };
  const C = await member();
  const mine = [];
  for (let i = 0; i < 7; i++) mine.push(await invite(C));
  const odd = await invite(C, 'same');
  const D = await member();
  const dx = await invite(D);
  const cb = row(C).chips;
  await tick(T);
  assert.deepStrictEqual(mine.map(x => refOf(x.id)[0].state), Array(7).fill('paid'));
  assert.deepStrictEqual([mine.filter(x => refs(x).length === 1).length, sql("SELECT count(*) AS n FROM chip_log WHERE player = '" + C.id + "' AND reason = 'referral'")[0].n, row(C).chips - cb], [7, 5, 5000]);
  assert.deepStrictEqual([refOf(odd.id)[0].state, refs(odd)], ['same', []]);
  assert.strictEqual(sql("SELECT count(*) AS n FROM referral WHERE inviter = '" + C.id + "' AND out_paid = 1")[0].n, 5);
  assert.deepStrictEqual(sql("SELECT out_paid, count(*) AS n FROM referral WHERE inviter = '" + C.id + "' AND state = 'paid' GROUP BY out_paid ORDER BY out_paid"), [{ out_paid: 1, n: 5 }, { out_paid: 2, n: 2 }], 'the two shares past the cap are closed');
  assert.deepStrictEqual([(await call('GET', '/api/invite', C)).body.open, refOf(dx.id)[0].out_paid], [0, 1], 'they are not open, and another inviter is paid in the same run');
  accounted(C);
  assert.strictEqual(row(C).ref_paid, 5);
  // an invitee that deletes its account does not open a place
  assert.strictEqual((await call('DELETE', '/api/me', mine[0])).status, 200);
  const sixth = await invite(C);
  const cb2 = row(C).chips;
  await tick(T);
  assert.deepStrictEqual([refs(sixth).length, row(C).chips - cb2, row(C).ref_paid], [1, 0, 5], 'the sixth is paid and its inviter is not');
  console.log('invite: at most 5 paid invites an inviter');

  // the frame at 3 paid invites, never sold
  assert.strictEqual(sql("SELECT count(*) AS n FROM owned WHERE player = '" + C.id + "' AND item = 'frame-ref'")[0].n, 1);
  assert.strictEqual(sql("SELECT count(*) AS n FROM owned WHERE player = '" + A.id + "' AND item = 'frame-ref'")[0].n, 0, 'one paid invite is not enough');
  const E = await member();
  await invite(E);
  await invite(E);
  await tick(T);
  assert.strictEqual(sql("SELECT count(*) AS n FROM owned WHERE player = '" + E.id + "' AND item = 'frame-ref'")[0].n, 0, 'two');
  await invite(E);
  await tick(T);
  assert.strictEqual(sql("SELECT count(*) AS n FROM owned WHERE player = '" + E.id + "' AND item = 'frame-ref'")[0].n, 1, 'three');
  assert((await call('GET', '/api/shop', E)).body.owned.includes('frame-ref'));
  const sold = await call('POST', '/api/shop/buy', await member(), { item: 'frame-ref' });
  assert.deepStrictEqual([sold.status, sold.body.error], [403, 'pass']);
  console.log('invite: the frame comes with the third paid invite and is not for sale');

  // an invited account earns from its own invites only 30 days after its own claim
  const F = await member();
  sql("INSERT INTO referral (invitee, inviter, at, state) VALUES ('" + F.id + "', '" + A.id + "', " + Date.now() + ", 'open')");
  const fx = await invite(F);
  const fb = row(F).chips;
  await tick(T);
  assert.deepStrictEqual([refs(fx).length, refs(F), row(F).chips - fb, refOf(fx.id)[0].out_paid], [1, [], 0, 0], 'the invitee is paid, the share waits');
  sql('UPDATE referral SET at = ' + (Date.now() - 31 * DAY) + " WHERE invitee = '" + F.id + "'");
  await tick(T);
  assert.deepStrictEqual([refs(F), refOf(fx.id)[0].out_paid, row(F).chips - fb], [[{ delta: 1000, ref: 'ref:' + fx.id + ':out' }], 1, 1000]);
  accounted(F);
  console.log('invite: an invited account waits 30 days for its own share');

  // old traces go with the 03:00 run
  const old = Date.now() - 31 * DAY;
  sql("INSERT INTO sign_trace (player, inst, net, at) VALUES ('old-p5', 'old-inst-00001', NULL, " + old + "), ('new-p5', 'new-inst-00001', NULL, " + Date.now() + ')');
  await tick(Math.floor(Date.now() / DAY) * DAY + 3 * 3600000 + 5 * 60000);
  assert.deepStrictEqual(sql("SELECT player FROM sign_trace WHERE player IN ('old-p5', 'new-p5')"), [{ player: 'new-p5' }]);
  sql("DELETE FROM sign_trace WHERE player = 'new-p5'");
  console.log('invite: traces are kept 30 days');
  stub.close();
}

// deleting an account takes the rows of ads and invites with it, and a ban keeps only what it kept before
async function p5goneSec() {
  const mk = async ban => {
    const acc = await member();
    const other = await member();
    sql("INSERT INTO ad_nonce (nonce, player, kind, day, exp, used, tx, at) VALUES ('" + crypto.randomBytes(16).toString('hex') + "', '" + acc.id + "', 'chips', 5, 1, 1, 'gone-" + acc.id + "', 1)");
    sql("INSERT INTO sign_trace (player, inst, net, at) VALUES ('" + acc.id + "', 'gone-inst-0001', NULL, 1)");
    sql("INSERT INTO referral (invitee, inviter, at, state) VALUES ('" + acc.id + "', '" + other.id + "', 1, 'open')");
    sql("INSERT INTO referral (invitee, inviter, at, state) VALUES ('" + other.id + "', '" + acc.id + "', 1, 'paid')");
    await call('GET', '/api/invite', acc);
    if (ban) sql("UPDATE players SET banned = 1, google = 'g-p5-" + acc.id + "' WHERE id = " + who(acc));
    return acc;
  };
  const left = acc => ['ad_nonce', 'sign_trace'].map(t => sql('SELECT count(*) AS n FROM ' + t + ' WHERE player = ' + who(acc))[0].n)
    .concat(sql('SELECT count(*) AS n FROM referral WHERE inviter = ' + who(acc) + ' OR invitee = ' + who(acc))[0].n);
  for (const ban of [false, true]) {
    const acc = await mk(ban);
    assert.deepStrictEqual(left(acc), [1, 1, 2]);
    assert.strictEqual((await call('DELETE', '/api/me', acc)).status, 200);
    assert.deepStrictEqual(left(acc), [0, 0, 0], ban ? 'a ban keeps none of it' : 'nothing is left');
    assert.strictEqual(sql('SELECT count(*) AS n FROM players WHERE id = ' + who(acc))[0].n, 0);
    assert.strictEqual(sql('SELECT count(*) AS n FROM chip_log WHERE player = ' + who(acc))[0].n > 0, ban, ban ? 'the chip log stays' : 'the chip log goes');
  }
  console.log('p5gone: ads and invites go with the account, a ban keeps the chip log only');
}

const sec = async (name, fn) => {
  names.add(name);
  if (only.length && !only.includes(name)) return;
  section = name;
  return fn();
};
// one limit for the whole run, so a stuck wait names the section it was in
setTimeout(() => {
  console.error('watchdog: the run is still in "' + section + '" after ' + WATCHDOG / 60000 + ' minutes');
  process.exit(1);
}, WATCHDOG);
process.on('unhandledRejection', e => {
  console.error('in "' + section + '":', e);
  process.exit(1);
});
(async () => {
  ({ payout, gainOf, hold, feeFor, maxLoss, barred, cupBarred, strongFor, canStake } = await import('../src/account.js'));
  // the achievements pay chips at the first match of any signed-in account, which the older sections' balances do not expect; the ach and cupRun sections switch them on
  sql("UPDATE settings SET value = '0' WHERE key = 'ach'");
  // and leagues: a counted public match joins one, which only the league and pushtext sections want
  sql("UPDATE settings SET value = '0' WHERE key = 'leagues'");
  // the same for missions: one is paid after a counted public match, and which one depends on the player and the day; the missions and missionPay sections switch them on
  sql("UPDATE settings SET value = '0' WHERE key = 'missions'");
  await sec('schema', () => schema());
  await sec('math', () => math());
  await sec('accounts', () => accounts());
  await sec('guests', () => guests());
  await sec('age', () => age());
  await sec('born', () => birth());
  await sec('apple', () => apple());
  await sec('google', () => googleSignIn());
  await sec('deletion', () => deletion());
  await sec('races', () => races());
  await sec('solo', () => solo());
  await sec('lobby', () => lobby());
  await sec('friends', () => friends());
  await sec('silent', () => silent());
  await sec('limits', () => limits());
  await sec('nocode', () => nocode());
  await sec('tables', () => tables());
  await sec('busy', () => busy());
  await sec('lone', () => lone());
  await sec('forfeit', () => forfeit());
  await sec('friendRules', () => friendRules());
  await sec('words', () => words());
  await sec('chat', () => chat());
  await sec('talk', () => talk());
  await sec('tongues', () => tongues());
  await sec('gifts', () => gifts());
  await sec('invites', () => invites());
  await sec('push', () => push());
  await sec('dms', () => dms());
  const sfu = fakeSfu();
  await sfu.server.listening$;
  await sec('voice', () => voice(sfu));
  await sec('calls', () => calls(sfu));
  sfu.server.close();
  await sec('purge', () => purge());
  await sec('matchlog', () => matchlog());
  const rs = fakeResend();
  await rs.server.listening$;
  await sec('admin', () => admin());
  await sec('chipfn', () => chipfn());
  await sec('dealfail', () => dealfail());
  await sec('typedOff', () => typedOff());
  await sec('trade', () => trade());
  await sec('reports', () => reports());
  await sec('reviewMail', () => reviewMail());
  await sec('reportMail', () => reportMail(rs));
  await sec('personas', () => personas());
  await sec('pool', () => pool());
  await sec('strong', () => strong());
  await sec('review', () => review());
  await sec('flow', () => flow());
  await sec('slowJoin', () => slowJoin());
  await sec('fee', () => fee());
  await sec('gates', () => gates());
  await sec('leaves', () => leaves());
  await sec('quickCancel', () => quickCancel());
  await sec('lapseRematch', () => lapseRematch());
  await sec('lapseStandIn', () => lapseStandIn());
  await sec('missedClock', () => missedClock());
  await sec('startWindow', () => startWindow());
  await sec('openRoom', () => openRoom());
  await sec('whereabouts', () => whereabouts());
  await sec('boards', () => boards());
  await sec('rematchPersona', () => rematchPersona());
  await sec('computerFriends', () => computerFriends());
  await sec('board', () => board());
  await sec('fixes', () => fixes());
  await sec('held', () => held());
  await sec('pace', () => pace());
  await sec('friendTables', () => friendTables());
  await sec('noRetake', () => noRetake());
  await sec('regions', () => regions());
  await sec('rematchBoth', () => rematchBoth());
  await sec('rematchOne', () => rematchOne());
  await sec('rematchAway', () => rematchAway());
  await sec('rematchNone', () => rematchNone());
  await sec('rematchFriends', () => rematchFriends());
  await sec('cupCancel', () => cupCancel());
  await sec('cupPoor', () => cupPoor());
  await sec('cupGone', () => cupGone());
  await sec('cupHello', () => cupHello());
  await sec('cupRetry', () => cupRetry());
  await sec('cupRun', () => cupRun(2));
  await sec('cupRun', () => cupRun(6));
  await sec('cupRun', () => cupRun(2, 5000));
  await sec('cupAbort', () => cupAbort());
  await sec('leaveKinds', () => leaveKinds());
  await sec('friendLimits', () => friendLimits());
  await sec('heldWins', () => heldWins());
  await sec('pairs', () => pairs());
  await sec('metrics', () => metrics());
  const rc = fakeRc();
  await rc.server.listening$;
  await sec('shop', () => shop(rc));
  await sec('vip', () => vip(rc));
  await sec('sandbox', () => sandbox());
  await sec('country', () => country());
  await sec('ownTable', () => ownTable());
  await sec('minors', () => minors());
  await sec('cap', () => cap());
  await sec('signal', () => signalSec());
  await sec('debt', () => debtSec());
  await sec('stakes', () => stakesSec());
  await sec('chips', () => chipsSec(rc));
  await sec('fresh', () => freshSec());
  await sec('gone', () => goneSec());
  await sec('vipchips', () => vipchipsSec());
  await sec('review', () => reviewSec(rc));
  await sec('pass', () => passSec(rc));
  await sec('pass4', () => pass4Sec());
  sql("UPDATE settings SET value = '1' WHERE key = 'missions'");
  await sec('missions', () => missionsSec());
  sql("UPDATE settings SET value = '0' WHERE key = 'missions'");
  await sec('wheel', () => wheelSec());
  await sec('ach', () => achSec());
  sql("UPDATE settings SET value = '1' WHERE key = 'missions'");
  await sec('missionPay', () => missionPaySec());
  sql("UPDATE settings SET value = '0' WHERE key = 'missions'");
  await sec('league', () => leagueSec());
  await sec('pushtext', () => pushTextSec());
  await sec('monthly', () => monthlySec());
  await sec('p4admin', () => p4adminSec());
  await sec('p4gone', () => p4goneSec());
  const am = fakeAdmob();
  await am.server.listening$;
  await sec('ads', () => adsSec(am));
  am.server.close();
  await sec('referral', () => referralSec());
  await sec('p5gone', () => p5goneSec());
  // every balance the server moved is in the log; only the ones a test wrote by hand are left out
  if (!raw.has('*')) {
    const off = sql('SELECT id, chips - debt AS bal, (SELECT coalesce(sum(delta), 0) FROM chip_log WHERE player = players.id) AS logged FROM players')
      .filter(r => !raw.has(r.id) && r.bal !== r.logged);
    assert.deepStrictEqual(off, [], 'sum: the chip log adds up to chips less debt for every account');
    console.log('sum: every account the tests did not set by hand adds up');
  }
  rc.server.close();
  rs.server.close();
  const bad = only.filter(x => !names.has(x));
  if (bad.length) throw new Error('no such section: ' + bad.join(', ') + ' (have ' + [...names].join(' ') + ')');
  console.log('ok');
  reached = true;
  process.exit(0);
})().catch(e => {
  console.error('in "' + section + '":', e);
  process.exit(1);
});
