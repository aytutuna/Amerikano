var Social = (function () {
  const node = Cards.node;
  const FRESH = 20000;
  let book = { friends: [], incoming: [], outgoing: [], blocked: [] };
  let board = null;
  let league = null;
  let mode = 'week';
  let late = null;
  let fade = 0;
  let lines = [];
  let tlog = null;
  let talking = null;
  let unsent = null;
  const asked = new Map();

  const fmt = n => n.toLocaleString(I18n.loc());
  const who = seed => Names.text(seed, I18n.lang());
  const face = p => p.avatar || p.av;
  const rate = p => (p.games ? Math.round(p.wins / p.games * 100) + '%' : '-');

  function button(label, kind, fn) {
    const b = node('button', 'btn ' + kind, label);
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  }

  function chipLine(n) {
    const c = node('span', 'chips');
    c.appendChild(Cards.icon('i-chip', 'chip'));
    c.appendChild(node('b', '', fmt(n)));
    return c;
  }

  // tells the server; the button then says so
  function report(b, o) {
    b.disabled = true;
    Account.call('POST', '/api/report', o).then(() => { b.textContent = t('rep.done'); }, () => { b.disabled = false; });
  }

  const S = {};

  // a guest has no friends to ask for
  S.refresh = () => Account.signed(Account.me()) ? Account.call('GET', '/api/friends').then(d => (book = d)) : Promise.resolve(book);

  // another account is signed in now
  S.reset = () => {
    book = { friends: [], incoming: [], outgoing: [], blocked: [] };
    board = null;
    league = null;
    late = null;
  };

  S.list = () => book.friends;

  S.unread = () => (typing() ? book.friends.reduce((n, f) => n + (f.unread || 0), 0) : 0);

  S.blocked = pid => !!pid && book.blocked.some(x => x.id === pid);

  // a person in a list: picture, name and level, opening the profile card when tapped
  function person(p, extra, again) {
    const li = node('li', 'fr');
    const b = node('button', 'pick');
    b.type = 'button';
    b.appendChild(Avatar.sized(face(p), 40));
    const tx = node('span', 'tx');
    tx.appendChild(node('b', '', who(p.seed)));
    tx.appendChild(node('small', '', t('hall.level', { n: p.level }) + (p.at ? ' · ' + t('fr.at.' + p.at.w) : '')));
    b.appendChild(tx);
    if (p.online !== undefined) {
      const d = node('i', 'dot' + (p.online ? ' on' : ''));
      d.setAttribute('role', 'img');
      d.setAttribute('aria-label', t(p.online ? 'fr.online' : 'fr.offline'));
      b.appendChild(d);
    }
    b.addEventListener('click', () => S.profile(p.id, p, undefined, again));
    li.appendChild(b);
    if (extra) for (const e of extra) li.appendChild(e);
    return li;
  }

  function section(box, title, list, mk) {
    if (!list.length) return;
    box.appendChild(node('h3', '', title));
    const ul = node('ul', 'fl');
    for (const p of list) ul.appendChild(mk(p));
    box.appendChild(ul);
  }

  function inviteBtn(p, have) {
    const b = button(t('fr.invite'), 'plain', () => {
      b.disabled = true;
      asked.set(p.id, 'wait');
      Net.send({ t: 'invite', to: p.id });
    });
    b.dataset.pid = p.id;
    b.disabled = !have;
    const k = asked.get(p.id);
    if (k && k !== 'wait') {
      b.textContent = t(k);
      b.disabled = true;
    } else if (k) b.disabled = true;
    return b;
  }

  // what a friend's whereabouts allow: Join at a public table with room, Playing once it started, nothing at a private one (that is
  // entered by an invitation from its seats), Invite elsewhere
  function reach(p, o) {
    const a = p.at;
    if (!a) return [];
    if (a.w === 'table') {
      if (!a.pub) return [];
      if (a.code === o.code) return [];
      if (a.started || !a.free) {
        const tag = node('span', 'tag', t('fr.playing'));
        tag.dataset.pid = p.id;
        return [tag];
      }
      return [button(t('fr.join'), 'primary', () => o.join(a))];
    }
    return o.invite === undefined ? [] : [inviteBtn(p, o.invite)];
  }

  // the friends list from what was fetched last; o.invite is whether Invite works (a table is open), o.join takes up a table, o.again redraws after a change
  S.friends = (box, o) => {
    const call = (method, path, body) => () => Account.call(method, path, body).then(S.refresh).then(o.again, () => {});
    section(box, t('fr.requests'), book.incoming, p => person(p, [
      button(t('pc.accept'), 'primary', call('POST', '/api/friend', { id: p.id })),
      button(t('pc.decline'), 'plain', call('DELETE', '/api/friend/' + p.id))
    ], o.again));
    if (book.friends.length) section(box, t('fr.tab'), book.friends.slice().sort((x, y) => !!y.at - !!x.at), p => person(p, (typing() ? [mailBtn(p, o.again)] : []).concat(reach(p, o)), o.again));
    else if (!book.incoming.length) box.appendChild(node('p', 'note', t('fr.none')));
    section(box, t('fr.waiting'), book.outgoing, p => person(p, null, o.again));
    section(box, t('fr.blocked'), book.blocked, p => person(p, [button(t('pc.unblock'), 'plain', call('DELETE', '/api/block/' + p.id))], o.again));
  };

  function mailBtn(p, again) {
    const b = button(t('dm.open'), 'plain', () => S.talk(p, again));
    if (p.unread) b.appendChild(node('i', 'unread', String(p.unread)));
    return b;
  }

  // from the room lobby: friends who are online can be asked to this table
  S.invite = () => {
    const body = node('div', 'form frs');
    const here = Net.code();
    asked.clear();
    const draw = () => {
      body.textContent = '';
      body.appendChild(node('p', 'note', t('fr.inviteNote')));
      S.friends(body, { invite: true, code: here, join: a => UI.accept(a), again: draw });
    };
    draw();
    Sheet.open({ kind: 'bottom', tall: true, title: t('fr.inviteFriends'), body: body, actions: [{ label: t('close'), kind: 'primary' }] });
    S.refresh().then(draw, () => {});
  };

  S.sent = m => {
    if (!asked.has(m.to)) return;
    const k = m.ok ? 'fr.invited' : 'fr.away';
    asked.set(m.to, k);
    for (const b of document.querySelectorAll('.frs [data-pid]')) if (b.dataset.pid === m.to) b.textContent = t(k);
  };

  // an invitation shows as a toast on whatever screen is up; during a match it can only be put off
  S.invited = m => {
    const play = App.online();
    if (play) late = { m: m, at: Date.now() };
    const box = document.getElementById('toast');
    S.clear();
    const el = node('div', play ? 'toast live' : 'toast');
    el.setAttribute('role', 'status');
    const pic = Avatar.sized(m.from.av, 36);
    el.appendChild(pic);
    const text = t(m.stake ? 'fr.invText' : 'fr.invFree', { name: who(m.from.seed), n: fmt(m.stake) });
    el.appendChild(node('p', '', text));
    const off = () => { box.textContent = ''; };
    if (!play) {
      const go = button(t('fr.join'), 'primary', () => {
        off();
        if (App.active()) App.leave(false);
        UI.accept(m);
      });
      el.appendChild(go);
    }
    el.appendChild(button(t('fr.later'), 'quiet', off));
    box.appendChild(el);
    Live.say(text);
    fade = setTimeout(off, play ? 6000 : 15000);
  };

  S.clear = () => {
    clearTimeout(fade);
    document.getElementById('toast').textContent = '';
  };

  // an invitation put off during a match is offered again in the lobby
  S.late = () => (late && Date.now() - late.at < 10 * 60000 ? late.m : null);
  S.used = () => { late = null; };

  S.top = () => {
    if (board && Date.now() - board.at < FRESH) return Promise.resolve(board);
    league = null;
    return Account.call('GET', '/api/top').then(d => (board = Object.assign(d, { at: Date.now() })));
  };

  const heard = () => (league ? Promise.resolve(league) : Account.call('GET', '/api/league').then(d => (league = d)));

  // this week's group: the tier, the rows with the first three tinted by their prize, a line above the six that go down and under the six that go up
  function group(box, d) {
    const head = node('div', 'lgh');
    head.appendChild(Cards.icon('i-lg' + d.tier, 'lgi'));
    const tx = node('span', 'tx');
    tx.appendChild(node('b', '', t('lg.title', { tier: t('lg.tier')[d.tier] })));
    const days = Math.floor(d.left / 86400000);
    tx.appendChild(node('small', '', t('lg.week', { n: d.week }) + ' · ' + t('lg.ends', { d: days, h: Math.max(0, Math.floor((d.left - days * 86400000) / 3600000)) })));
    tx.appendChild(node('small', '', d.rank ? t('lg.rank', { n: d.rank }) : t('lg.need', { n: Math.max(0, d.min - d.matches) })));
    head.appendChild(tx);
    box.appendChild(head);
    const ol = node('ol', 'ranks lgl');
    const ranked = d.rows.filter(r => r.rank).length;
    d.rows.forEach(r => {
      const place = r.rank && r.rank <= 3 ? ' p' + r.rank : '';
      const cut = r.rank && d.cuts.up && r.rank === d.cuts.up ? ' cutd' : r.rank && d.cuts.down && r.rank === ranked - d.cuts.down + 1 ? ' cutu' : '';
      const li = node('li', 'lb' + (r.you ? ' you' : '') + place + cut);
      const b = node('button', 'pick');
      b.type = 'button';
      b.appendChild(node('span', 'no', r.rank || '-'));
      b.appendChild(Avatar.sized(face(r), 40));
      const nm = node('span', 'tx');
      const line = node('b', '', r.you ? t('top.you') : who(r.seed));
      if (r.badge) {
        const bd = Cards.icon('i-badge', 'bdg');
        bd.setAttribute('role', 'img');
        bd.setAttribute('aria-label', t('lg.top'));
        line.appendChild(bd);
      }
      nm.appendChild(line);
      nm.appendChild(node('small', '', t('top.level', { n: r.level }) + ' · ' + fmt(r.xp) + ' XP'));
      b.appendChild(nm);
      if (place && d.prizes) b.appendChild(chipLine(d.prizes[r.rank - 1]));
      if (!r.you) b.addEventListener('click', () => S.profile(r.id, { id: r.id, seed: r.seed, avatar: r.avatar, level: r.level }));
      li.appendChild(b);
      ol.appendChild(li);
    });
    box.appendChild(ol);
  }

  // the league view of the leaderboard
  function leagueView(box, again) {
    if (!league) return heard().then(again, () => {});
    const d = league;
    if (!d.signed) return box.appendChild(node('p', 'note', t('lg.guest')));
    if (!d.on) return box.appendChild(node('p', 'note', t('lg.off')));
    if (d.rows) group(box, d);
    else box.appendChild(node('p', 'note', t('lg.none')));
    const f = fmt;
    box.appendChild(node('p', 'note', t('lg.prizes', { a: f(d.prizes[0]), b: f(d.prizes[1]), c: f(d.prizes[2]) })));
    if (d.k && d.tier < 3) box.appendChild(node('p', 'note', t('lg.up', { k: d.k })));
    if (d.k && d.tier > 0) box.appendChild(node('p', 'note', t('lg.down', { k: d.k })));
    box.appendChild(node('p', 'note', t('lg.min', { n: d.min })));
    const l = d.last;
    if (l) {
      const tier = t('lg.tier')[l.tier];
      const say = l.rank ? t('lg.last', { rank: l.rank, size: l.size, tier: tier }) + (l.prize ? ' ' + t('lg.lastPrize', { n: f(l.prize) }) : '') + ' ' + t('lg.moved')[['up', 'down', 'stay'].indexOf(l.move)] : t('lg.lastNone', { tier: tier });
      box.appendChild(node('p', 'note', say));
    }
  }

  // the leaderboard from the last fetch, with a switch between this week and all time
  S.leaders = (box, again) => {
    const modes = node('div', 'tabs sub');
    modes.setAttribute('role', 'tablist');
    for (const k of ['week', 'all', 'league']) {
      const b = node('button', 'tab', t('top.' + k));
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', mode === k);
      b.addEventListener('click', () => { mode = k; again(); });
      modes.appendChild(b);
    }
    box.appendChild(modes);
    if (mode === 'league') return leagueView(box, again);
    box.appendChild(node('p', 'note', t('top.note')));
    if (!board) return;
    const week = mode === 'week';
    const rows = week ? board.week : board.level;
    const mine = week ? board.you.rank : board.up;
    if (!rows.length) return box.appendChild(node('p', 'note', t('top.none')));
    const me = Account.me();
    const ol = node('ol', 'ranks');
    const line = (p, n, you) => {
      const li = node('li', 'lb' + (you ? ' you' : ''));
      const b = node('button', 'pick');
      b.type = 'button';
      b.appendChild(node('span', 'no', n));
      b.appendChild(Avatar.sized(face(p), 40));
      const tx = node('span', 'tx');
      tx.appendChild(node('b', '', you ? t('top.you') : who(p.seed)));
      tx.appendChild(node('small', '', t('top.level', { n: p.level })));
      b.appendChild(tx);
      if (week) b.appendChild(chipLine(p.won));
      else b.appendChild(node('span', 'xp', fmt(p.xp) + ' XP'));
      if (!you) b.addEventListener('click', () => S.profile(p.id, p));
      li.appendChild(b);
      return li;
    };
    rows.forEach((p, i) => ol.appendChild(line(p, i + 1, p.id === Account.id())));
    if (me && mine && mine > rows.length) {
      const own = week ? { won: board.you.won } : { xp: me.xp };
      ol.appendChild(line(Object.assign({ level: me.level, avatar: me.avatar, seed: me.seed }, own), mine, true));
    }
    box.appendChild(ol);
  };

  // the card for one player; at a table the seat adds the gift row
  S.profile = (pid, hint, seat, again) => {
    const body = node('div', 'prof pcard');
    const h = Sheet.open({ kind: 'bottom', tall: true, title: t('pc.title'), body: body, onClose: again, actions: [{ label: t('close'), kind: 'primary' }] });
    let data = null;

    function reload() {
      Account.call('GET', '/api/player/' + pid).then(d => {
        data = d;
        fill();
      }, () => {});
    }

    function post(path, method, fn) {
      return () => Account.call(method, path, fn && fn()).then(S.refresh).then(reload, e => {
        if (e.status === 409) Live.say(t('pc.cap'));
        else if (e.status === 403) Live.say(t('pc.barred'));
      });
    }

    function gifts() {
      const fs = node('fieldset', 'fld');
      fs.appendChild(node('legend', '', t('gift.title')));
      const row = node('div', 'gifts');
      const st = App.state();
      const bank = st && st.players[0].bank;
      for (const g of Chat.GIFTS) {
        const b = node('button', 'gift');
        b.type = 'button';
        b.appendChild(Cards.icon('g-' + g.k, 'gico'));
        b.appendChild(node('b', '', t('gift.' + g.k)));
        b.appendChild(chipLine(g.cost));
        b.disabled = bank !== undefined && bank < g.cost;
        b.addEventListener('click', () => {
          Net.send({ t: 'gift', to: seat, k: g.k });
          h.close();
        });
        row.appendChild(b);
      }
      fs.appendChild(row);
      fs.appendChild(node('p', 'note', t('gift.note')));
      return fs;
    }

    function fill() {
      body.textContent = '';
      const left = node('div', 'pcol');
      body.appendChild(left);
      const top = node('div', 'pf-top');
      top.appendChild(Avatar.sized(face(hint), 100, ((data || hint).wear || {}).frame));
      const tx = node('div', 'tx');
      const nm = node('h3', '', hint.seed === undefined ? hint.name : who(hint.seed));
      if ((data || hint).vip) nm.prepend(node('span', 'vipb', 'VIP'));
      tx.appendChild(nm);
      if (hint.level) tx.appendChild(node('p', '', t('pf.level', { n: hint.level })));
      top.appendChild(tx);
      left.appendChild(top);
      if (data) {
        const stats = node('dl', 'stats');
        for (const [k, v] of [['games', fmt(data.games)], ['rate', rate(data)], ['week', data.rank ? '#' + data.rank : '-']]) {
          const d = node('div');
          d.appendChild(node('dt', '', t(k === 'week' ? 'pc.week' : k === 'rate' ? 'pc.rate' : 'pf.games')));
          d.appendChild(node('dd', '', v));
          stats.appendChild(d);
        }
        left.appendChild(stats);
        const r = data.rel;
        if (r === 'none' && Account.signed(Account.me())) left.appendChild(button(t('pc.add'), 'primary', post('/api/friend', 'POST', () => ({ id: pid }))));
        else if (r === 'got') {
          left.appendChild(button(t('pc.accept'), 'primary', post('/api/friend', 'POST', () => ({ id: pid }))));
          left.appendChild(button(t('pc.decline'), 'plain', post('/api/friend/' + pid, 'DELETE')));
        } else if (r === 'sent') {
          const b = button(t('pc.sent'), 'plain', () => {});
          b.disabled = true;
          left.appendChild(b);
          left.appendChild(button(t('pc.cancel'), 'quiet', post('/api/friend/' + pid, 'DELETE')));
        } else if (r === 'friend') {
          left.appendChild(node('p', 'note', t('pc.friends')));
          left.appendChild(button(t('pc.remove'), 'plain', post('/api/friend/' + pid, 'DELETE')));
        }
      }
      if (seat && (!data || data.rel !== 'you')) body.appendChild(gifts());
      if (data && data.rel !== 'you') {
        const row = node('div', 'pbtns');
        if (data.rel === 'block') row.appendChild(button(t('pc.unblock'), 'plain', post('/api/block/' + pid, 'DELETE')));
        else row.appendChild(button(t('pc.block'), 'quiet', post('/api/block/' + pid, 'POST')));
        if (seat && Voice.on()) {
          const v = button(t(Voice.muted(pid) ? 'voice.unmute' : 'voice.mute'), 'quiet', () => {
            Voice.toggle(pid);
            fill();
          });
          row.appendChild(v);
        }
        const b = button(t('rep.do'), 'quiet', () => report(b, { pid: pid, ctx: 'profile' }));
        row.appendChild(b);
        left.appendChild(row);
      }
    }

    fill();
    if (pid) reload();
    return h;
  };

  // a seat tapped at the table
  S.seat = i => {
    const st = App.state();
    const p = st && st.players[i];
    if (!p) return;
    const hint = { seed: p.seed, name: p.name, av: App.look(p, i), level: p.level, wear: App.wear(p, i), vip: !!p.vip };
    S.profile(p.pid, hint, i || 0);
  };

  // typed chat shows unless the player switched it off
  const typing = () => {
    const me = Account.me();
    return !me || me.typed !== false;
  };

  // the server found contact details in what was sent; it goes out only if the sender agrees
  function warn(send, back) {
    const body = node('div', 'warn');
    body.appendChild(node('p', '', t('warn.text')));
    Sheet.open({ kind: 'center', title: t('warn.title'), body: body, actions: [{ label: t('warn.edit'), kind: 'quiet', fn: back }, { label: t('warn.send'), kind: 'primary', fn: send }] });
  }

  S.confirm = () => {
    const u = unsent;
    if (u) warn(() => Net.send({ t: 'text', x: u.x, ok: true }), u.back);
  };

  function logFill() {
    tlog.textContent = '';
    if (!lines.length) tlog.appendChild(node('p', 'note', t('chat.none')));
    for (const l of lines) {
      const p = node('p', 'ln');
      p.appendChild(node('b', '', l.name));
      p.appendChild(document.createTextNode(' ' + l.x));
      if (l.c) p.appendChild(node('small', 'cw', t('warn.note')));
      if (!l.mine) {
        const b = button(t('rep.do'), 'quiet rep', () => report(b, { pid: l.pid, text: l.x, ctx: Net.code() }));
        p.appendChild(b);
      }
      tlog.appendChild(p);
    }
    tlog.scrollTop = tlog.scrollHeight;
  }

  // a text box with a Send button; go gets what was typed
  function entry(go) {
    const row = node('div', 'typing');
    const box = node('input', 'txt');
    box.type = 'text';
    box.maxLength = 120;
    box.autocomplete = 'off';
    box.enterKeyHint = 'send';
    box.placeholder = t('chat.hint');
    box.setAttribute('aria-label', t('chat.type'));
    const fire = () => {
      const x = box.value.trim();
      if (!x) return;
      box.value = '';
      go(x, () => {
        box.value = x;
        box.focus();
      });
    };
    box.addEventListener('keydown', e => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      fire();
    });
    // the soft keyboard covers the lower part of the sheet
    box.addEventListener('focus', () => setTimeout(() => box.scrollIntoView({ block: 'nearest' }), 300));
    row.appendChild(box);
    row.appendChild(button(t('chat.send'), 'primary', fire));
    return row;
  }

  function typeBox() {
    const fs = node('fieldset', 'fld');
    fs.appendChild(node('legend', '', t('chat.type')));
    fs.appendChild(entry((x, back) => {
      unsent = { x: x, back: back };
      Net.send({ t: 'text', x: x });
    }));
    tlog = node('div', 'tlog');
    tlog.tabIndex = 0;
    tlog.setAttribute('role', 'region');
    tlog.setAttribute('aria-label', t('chat.log'));
    fs.appendChild(tlog);
    logFill();
    return fs;
  }

  // the free emotes are named under chat, the bought ones under the shop
  const emoName = k => (/^st[0-9]+$/.test(k) ? t('shop.sticker', { n: k.slice(2) }) : t((Chat.EMO.includes(k) ? 'chat.emo.' : 'shop.emo.') + k));

  S.chat = () => {
    const body = node('div', 'form tray');
    const h = Sheet.open({ kind: 'bottom', tall: true, title: t('chat.title'), body: body, onClose: () => { tlog = null; }, actions: [{ label: t('close'), kind: 'quiet' }] });
    const send = k => () => {
      Net.send({ t: 'say', k: k });
      h.close();
    };
    const fs = node('fieldset', 'fld');
    fs.appendChild(node('legend', '', t('chat.phrases')));
    const say = node('div', 'says');
    for (const k of Chat.SAY) say.appendChild(button(t('chat.say.' + k), 'plain', send(k)));
    fs.appendChild(say);
    body.appendChild(fs);
    if (typing()) body.appendChild(typeBox());
    const es = node('fieldset', 'fld');
    es.appendChild(node('legend', '', t('chat.emotes')));
    const emo = node('div', 'emos');
    for (const k of Chat.EMO.concat(Shop.emotes())) {
      const b = node('button', 'emo');
      b.type = 'button';
      b.setAttribute('aria-label', emoName(k));
      b.appendChild(Cards.icon('e-' + k, 'em'));
      b.addEventListener('click', send(k));
      emo.appendChild(b);
    }
    es.appendChild(emo);
    body.appendChild(es);
  };

  // a short-lived element on a player's picture
  function pin(i, el, ms) {
    const seat = Table.seat(i);
    const av = seat && seat.querySelector('.av');
    if (!av) return;
    for (const old of av.querySelectorAll('.' + el.classList[0])) old.remove();
    av.appendChild(el);
    setTimeout(() => el.remove(), ms);
  }

  S.said = m => {
    const st = App.state();
    const p = st && st.players[m.p];
    if (!p || S.blocked(p.pid)) return;
    const emo = Chat.EMO.includes(m.k) || !!Catalog.pack(m.k);
    const what = emo ? emoName(m.k) : t('chat.say.' + m.k);
    const b = node('span', 'bub' + (emo ? ' emo' : ''));
    if (emo) b.appendChild(Cards.icon('e-' + m.k, 'em'));
    else b.textContent = what;
    pin(m.p, b, 3000);
    if (m.p) Live.say(t('chat.said', { name: p.name, what: what }));
  };

  // a conversation with one friend, newest message first under the text box so the keyboard does not cover it
  S.talk = (p, again) => {
    const body = node('div', 'dm');
    const note = node('p', 'note');
    const list = node('div', 'tlog dlog');
    let msgs = [];
    let more = false;

    function draw() {
      list.textContent = '';
      if (!msgs.length) list.appendChild(node('p', 'note', t('dm.none')));
      for (const m of msgs) {
        if (m.k) {
          list.appendChild(node('p', 'ln sys', t('voice.line.' + m.k + (m.k === 'missed' && m.mine ? 'Mine' : ''))));
          continue;
        }
        const l = node('p', 'ln' + (m.mine ? ' mine' : ''));
        l.appendChild(node('b', '', m.mine ? t('dm.you') : who(p.seed)));
        l.appendChild(document.createTextNode(' ' + m.text));
        if (m.c) l.appendChild(node('small', 'cw', t('warn.note')));
        if (!m.mine) {
          const b = button(t('rep.do'), 'quiet rep', () => report(b, { pid: p.id, ctx: 'dm', mid: m.id }));
          l.appendChild(b);
        }
        list.appendChild(l);
      }
      if (more) list.appendChild(button(t('dm.older'), 'quiet', () => {
        Account.call('GET', '/api/dm/' + p.id + '?before=' + msgs[msgs.length - 1].id).then(d => {
          msgs = msgs.concat(d.messages);
          more = d.more;
          draw();
        }, () => {});
      }));
    }

    function load() {
      return Account.call('GET', '/api/dm/' + p.id).then(d => {
        msgs = d.messages;
        more = d.more;
        p.unread = 0;
        draw();
      }, () => {});
    }

    if (Voice.on()) {
      const c = button(t('voice.call'), 'plain', () => Voice.dial(p));
      c.disabled = p.online === false;
      body.appendChild(c);
    }
    body.appendChild(entry((x, back) => {
      note.textContent = '';
      const post = ok => Account.call('POST', '/api/dm', { to: p.id, text: x, ok: ok }).then(d => {
        msgs.unshift(d.message);
        draw();
      }, e => {
        if (e.message === 'contact') warn(() => post(true), back);
        else note.textContent = t('dm.' + ({ slow: 'slow', mute: 'mute', typedoff: 'off' }[e.message] || 'no'));
      });
      post(false);
    }));
    body.appendChild(note);
    body.appendChild(list);
    talking = { id: p.id, load: load };
    Sheet.open({ kind: 'bottom', tall: true, title: who(p.seed), body: body, onClose: () => { talking = null; if (again) again(); }, actions: [{ label: t('close'), kind: 'quiet' }] });
    draw();
    load();
  };

  // a message came in through the hub: shown at once when its conversation is open, else counted and announced
  S.message = m => {
    if (!typing()) return;
    if (talking && talking.id === m.from) return talking.load();
    const f = book.friends.find(x => x.id === m.from);
    if (f) {
      f.unread = (f.unread || 0) + 1;
      UI.redraw();
    } else S.refresh().catch(() => {});
    const text = t('dm.new', { name: who(m.seed) });
    Live.say(text);
    const box = document.getElementById('toast');
    if (App.online() || box.firstChild || !f) return;
    const el = node('div', 'toast');
    el.setAttribute('role', 'status');
    el.appendChild(Avatar.sized(face(f), 36));
    el.appendChild(node('p', '', text));
    const off = () => { box.textContent = ''; };
    el.appendChild(button(t('dm.open'), 'primary', () => {
      off();
      S.talk(f);
    }));
    el.appendChild(button(t('fr.later'), 'quiet', off));
    box.appendChild(el);
    fade = setTimeout(off, 8000);
  };

  // a call with this friend ended: a missed one of theirs counts as unread, and an open conversation shows the new line
  S.called = (pid, why, out) => {
    if (talking && talking.id === pid) return talking.load();
    if (out || why !== 'missed' || !typing()) return;
    const f = book.friends.find(x => x.id === pid);
    if (f) {
      f.unread = (f.unread || 0) + 1;
      UI.redraw();
    } else S.refresh().catch(() => {});
  };

  S.fresh = () => { lines = []; };

  S.typed = m => {
    const st = App.state();
    const p = st && st.players[m.p];
    if (!p || !typing() || S.blocked(p.pid)) return;
    lines.push({ name: p.name, pid: p.pid, x: m.x, c: m.c, mine: m.p === 0 });
    if (lines.length > 30) lines.shift();
    if (tlog) logFill();
    if (m.old) return;
    const b = node('span', 'bub tx');
    b.textContent = m.x;
    pin(m.p, b, 5000);
    if (m.p) Live.say(t('chat.said', { name: p.name, what: m.x }));
  };

  S.gifted = m => {
    const st = App.state();
    if (!st || !st.players[m.to] || !st.players[m.from]) return;
    const g = node('span', 'gft');
    if (m.fx) g.dataset.fx = m.fx;
    g.appendChild(Cards.icon('g-' + m.k, 'gico'));
    pin(m.to, g, 3200);
    Sfx.play('place');
    Live.say(t('gift.gifted', { from: st.players[m.from].name, to: st.players[m.to].name, gift: t('gift.' + m.k) }));
  };

  document.getElementById('chat').addEventListener('click', S.chat);

  return S;
})();
