var Today = (function () {
  const node = Cards.node;
  const fmt = n => n.toLocaleString(I18n.loc());
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  // the wheel's slices in the order the server draws them, each a quarter-turn eighth from the top
  const TURN = 360 / 8;
  const pct = parts => (parts / 10).toLocaleString(I18n.loc(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + '%';

  const SEEN = 'amerikano.missions';
  const ADS = 'amerikano.adspin';

  // the paid missions this device has told the player about, for today
  function seen(day, slots) {
    try { localStorage.setItem(SEEN, JSON.stringify({ id: Account.id(), day: day, slots: slots })); } catch (e) { /* no storage, no memory of it */ }
  }

  // a mission the server paid since this device last looked: said once, in the live region and as a toast
  function news(me) {
    const d = me.today;
    if (!d || !d.paid) return;
    let old = [];
    try {
      const v = JSON.parse(localStorage.getItem(SEEN));
      if (v && v.id === Account.id() && v.day === d.day) old = v.slots;
    } catch (e) { /* nothing kept */ }
    const fresh = d.paid.filter(x => old.indexOf(x[0]) < 0);
    seen(d.day, d.paid.map(x => x[0]));
    const total = fresh.reduce((n, x) => n + x[1], 0);
    if (!total) return;
    const text = t('pf.got', { n: fmt(total) });
    document.getElementById('live').textContent = text;
    const box = document.getElementById('toast');
    if (box.firstChild) return;
    const el = node('div', 'toast');
    el.setAttribute('role', 'status');
    el.appendChild(node('p', '', text));
    box.appendChild(el);
    setTimeout(() => { if (el.parentNode === box) box.removeChild(el); }, 5000);
  }

  // the Today button of the lobby: a wheel, the word, and dots for what is waiting
  function button(me, fn) {
    news(me);
    const d = me.today || { spin: false, done: 0 };
    const b = node('button', 'btn plain tdb');
    b.type = 'button';
    b.dataset.k = 'today';
    b.appendChild(Cards.icon('i-wheel', 'ic'));
    b.appendChild(node('b', '', t('today.btn')));
    const dots = node('span', 'tdots');
    const say = [t('today.btn')];
    if (d.pass) {
      dots.appendChild(node('i', 'td pass'));
      say.push(t('today.pass'));
    }
    if (d.spin) {
      dots.appendChild(node('i', 'td spin'));
      say.push(t('today.spin'));
    }
    if (d.done) {
      for (let i = 0; i < 3; i++) dots.appendChild(node('i', 'td' + (i < d.done ? ' on' : '')));
      say.push(t('today.done', { n: d.done }));
    }
    b.appendChild(dots);
    b.setAttribute('aria-label', say.join(', '));
    b.addEventListener('click', () => open(fn));
    return b;
  }

  function open(done) {
    const body = node('div', 'tsheet');
    let tab = 'missions';
    let data = null;
    let msg = '';
    let spinning = false;
    let angle = 0;
    let pass = null;
    let price = null;
    const h = Sheet.open({ kind: 'bottom', tall: true, title: t('today.title'), body: body, onClose: done, actions: [{ label: t('close'), kind: 'primary' }] });
    const say = s => { document.getElementById('live').textContent = s; };

    function missions() {
      const box = node('div', 'ms-box');
      if (!data.missions.on) {
        box.appendChild(node('p', 'note', t('mis.off')));
        return box;
      }
      const ul = node('ul', 'ms-list');
      for (const m of data.missions.rows) {
        const li = node('li', 'ms' + (m.paid ? ' paid' : ''));
        li.dataset.k = 'mis-' + m.slot;
        const top = node('div', 'ms-top');
        top.appendChild(node('b', '', t('mis.' + m.key)));
        const rew = node('span', 'ms-rew');
        rew.appendChild(Cards.icon('i-chip', 'chip'));
        rew.appendChild(node('em', '', '+' + fmt(m.chips)));
        top.appendChild(rew);
        li.appendChild(top);
        const row = node('div', 'ms-row');
        const bar = node('div', 'xpbar');
        bar.setAttribute('role', 'progressbar');
        bar.setAttribute('aria-label', t('mis.' + m.key));
        bar.setAttribute('aria-valuemin', 0);
        bar.setAttribute('aria-valuemax', m.need);
        bar.setAttribute('aria-valuenow', m.have);
        const fill = node('i');
        fill.style.width = Math.min(100, m.have / m.need * 100) + '%';
        bar.appendChild(fill);
        row.appendChild(bar);
        row.appendChild(node('span', 'ms-n', fmt(m.have) + ' / ' + fmt(m.need)));
        if (m.xp) row.appendChild(node('span', 'ms-xp', t('mis.xp', { n: m.xp })));
        if (m.paid) {
          const ok = Cards.icon('i-check', 'ic got');
          ok.setAttribute('role', 'img');
          ok.setAttribute('aria-label', t('mis.paid'));
          row.appendChild(ok);
        }
        li.appendChild(row);
        ul.appendChild(li);
      }
      box.appendChild(ul);
      const next = new Date();
      next.setUTCHours(24, 0, 0, 0);
      box.appendChild(node('p', 'note', t('mis.renew', { t: next.toLocaleTimeString(I18n.loc(), { hour: 'numeric', minute: '2-digit' }) })));
      return box;
    }

    function label(s, i) {
      const l = node('span', 'wh-s' + (s.kind === 'tokens' ? ' wh-t' : ''));
      l.style.setProperty('--a', (i * TURN + TURN / 2) + 'deg');
      l.appendChild(Cards.icon(s.kind === 'tokens' ? 'i-token' : 'i-chip', 'chip'));
      l.appendChild(node('b', '', fmt(s.prize)));
      return l;
    }

    function wheel() {
      const box = node('div', 'wh-box');
      if (!data.wheel.on) {
        box.appendChild(node('p', 'note', t('wheel.off')));
        return box;
      }
      const odds = data.wheel.odds;
      const stage = node('div', 'wh-stage');
      const disc = node('div', 'wh-disc');
      disc.setAttribute('role', 'img');
      disc.setAttribute('aria-label', t('wheel.label'));
      disc.style.transform = 'rotate(' + angle + 'deg)';
      odds.forEach((s, i) => disc.appendChild(label(s, i)));
      stage.appendChild(disc);
      stage.appendChild(node('i', 'wh-pin'));
      const left = node('div', 'wh-left');
      left.appendChild(stage);
      const go = node('button', 'btn primary', t('wheel.spin'));
      go.type = 'button';
      go.dataset.k = 'spin';
      go.disabled = spinning || !data.wheel.free;
      go.addEventListener('click', () => spin(disc, 'free'));
      left.appendChild(go);
      if (!data.wheel.free && !spinning) left.appendChild(extra(disc));
      box.appendChild(left);
      const right = node('div', 'wh-right');
      right.appendChild(node('h3', '', t('wheel.odds')));
      const ul = node('ul', 'odds');
      for (const s of odds) {
        const li = node('li');
        const what = node('span', 'od-w');
        what.appendChild(Cards.icon(s.kind === 'tokens' ? 'i-token' : 'i-chip', 'chip'));
        what.appendChild(node('b', '', fmt(s.prize)));
        li.appendChild(what);
        li.appendChild(node('span', 'od-p', pct(s.parts)));
        ul.appendChild(li);
      }
      right.appendChild(ul);
      right.appendChild(node('p', 'note', t('wheel.line')));
      if (!data.wheel.free && !spinning) right.appendChild(node('p', 'note', t('wheel.spun')));
      box.appendChild(right);
      return box;
    }

    // The second spin: watching an ad earns it, and it is kept on this device until it is taken, in case the sheet is closed first.
    function extra(disc) {
      const box = node('div');
      const key = Account.id() + ':' + data.day;
      let waiting = false;
      try { waiting = localStorage.getItem(ADS) === key; } catch (e) { /* no storage, no memory of it */ }
      if (!waiting) {
        box.appendChild(Ads.slot('spin', () => {
          try { localStorage.setItem(ADS, key); } catch (e) { /* the spin still works now */ }
          draw();
        }));
        return box;
      }
      const go = node('button', 'btn primary', t('wheel.spin'));
      go.type = 'button';
      go.dataset.k = 'adspin';
      go.disabled = spinning;
      go.addEventListener('click', () => spin(disc, 'ad'));
      box.appendChild(go);
      return box;
    }

    async function spin(disc, src) {
      if (spinning) return;
      spinning = true;
      msg = '';
      draw();
      let r;
      try {
        r = await Account.call('POST', '/api/wheel/spin', { src: src });
      } catch (e) {
        spinning = false;
        msg = t('wheel.failed');
        if (e.status === 409) await load();
        if (src === 'ad' && e.status === 409) { try { localStorage.removeItem(ADS); } catch (x) { /* nothing kept */ } }
        return draw();
      }
      angle = Math.ceil(angle / 360) * 360 + 5 * 360 - (r.slot * TURN + TURN / 2);
      const d = document.querySelector('.tsheet .wh-disc');
      if (d && !still.matches) {
        d.style.transition = 'transform 3.2s cubic-bezier(.15, .6, .15, 1)';
        d.style.transform = 'rotate(' + angle + 'deg)';
      }
      await new Promise(res => setTimeout(res, d && !still.matches ? 3300 : 0));
      spinning = false;
      data.wheel.free = false;
      if (src === 'ad') { try { localStorage.removeItem(ADS); } catch (x) { /* nothing kept */ } }
      msg = r.kind === 'tokens' ? t('wheel.gotTokens', { n: r.prize }) : t('pf.got', { n: fmt(r.prize) });
      say(msg);
      Account.refresh().then(() => { UI.redraw(); }, () => {});
      draw();
    }


    // what a cell of the season track gives, as icon, amount and a word for the screen reader
    function parts(track, tier, abs) {
      const r = Catalog.PASS_TIERS[track][tier];
      const out = [];
      if (r.chips) out.push({ icon: 'i-chip', n: fmt(r.chips), say: t('pf.got', { n: fmt(r.chips) }) });
      if (r.tokens) out.push({ icon: 'i-token', n: fmt(r.tokens), say: t('shop.count', { n: r.tokens }) });
      if (r.item) {
        const id = Catalog.passItem(abs, r.item);
        const item = Catalog.item(id);
        out.push({ icon: item.emotes ? 'e-' + item.emotes[0] : 'i-tier', say: id.startsWith('stk-') ? t('shop.sticker', { n: id.slice(4) }) : t('shop.item.' + id) });
      }
      if (r.title) out.push({ icon: 'i-badge', say: t('ps.title.' + r.title.slice(6)) });
      return out;
    }

    async function claim(body) {
      try {
        pass = await Account.call('POST', '/api/pass/claim', Object.assign({ season: pass.season }, body));
        msg = t('ps.done');
        say(msg);
      } catch (e) {
        msg = t('ps.failed');
        if (e.status === 409 || e.status === 403) await loadPass(pass.season);
      }
      Account.refresh().then(() => UI.redraw(), () => {});
      draw();
    }

    function cell(track, tier) {
      const have = Catalog.PASS_TIERS[track][tier];
      const reached = tier <= pass.tier;
      const done = pass.claimed[track].includes(tier);
      const shut = track === 'prem' && !pass.premium;
      const ready = !!have && reached && !done && !shut;
      const c = node(ready ? 'button' : 'div', 'ps-c' + (ready ? ' ready' : '') + (done ? ' done' : '') + (shut && have ? ' shut' : '') + (reached ? '' : ' far'));
      if (ready) {
        c.type = 'button';
        c.addEventListener('click', () => claim({ track: track, tier: tier }));
      }
      c.dataset.k = 'ps-' + track + '-' + tier;
      c.appendChild(node('i', 'ps-t', String(tier)));
      const list = have ? parts(track, tier, pass.season) : [];
      const state = done ? t('ps.claimed') : ready ? t('ps.ready') : shut && have ? t('ps.locked') : !reached ? t('ps.ahead') : '';
      c.setAttribute('aria-label', [t('ps.tier', { n: tier })].concat(list.map(x => x.say), state ? [state] : []).join(', '));
      for (const x of list) {
        const g = node('span', 'ps-g');
        g.appendChild(Cards.icon(x.icon, x.n ? 'chip' : 'ps-ic'));
        if (x.n) g.appendChild(node('b', '', x.n));
        c.appendChild(g);
      }
      if (done) c.appendChild(Cards.icon('i-check', 'ic got'));
      else if (shut && have) c.appendChild(Cards.icon('i-lock', 'ic lk'));
      return c;
    }

    function trackRow(k) {
      const row = node('div', 'ps-row');
      row.dataset.track = k;
      for (let n = 1; n <= 30; n++) row.appendChild(cell(k, n));
      return row;
    }

    function offer() {
      const card = node('div', 'ps-card');
      card.appendChild(node('h3', '', t('ps.pass')));
      card.appendChild(node('p', 'note', t('ps.line')));
      if (pass.vip) card.appendChild(node('b', 'ps-on', t('ps.vip')));
      else if (pass.held) card.appendChild(node('b', 'ps-on', t('ps.held')));
      else if (pass.offer && price) {
        if (Shop.passEnds()) card.appendChild(node('p', 'note', t('ps.late', { date: Shop.passEnds() })));
        const b = node('button', 'btn primary', t('ps.buy', { price: price.priceString }));
        b.type = 'button';
        b.dataset.k = 'ps-buy';
        b.addEventListener('click', async () => {
          b.disabled = true;
          const m = await Shop.buyPass(() => {});
          await loadPass(pass.season);
          msg = m || '';
          Account.refresh().then(() => UI.redraw(), () => {});
          draw();
        });
        card.appendChild(b);
      }
      return card;
    }

    function seasonTab() {
      const box = node('div', 'ps-box');
      if (!data.signed) {
        const me = Account.me();
        box.appendChild(node('p', 'note', t('signin.keep', { n: fmt(me.linkBonus || 0) })));
        const b = node('button', 'btn primary', t('signin.keepTitle'));
        b.type = 'button';
        b.dataset.k = 'ps-sign';
        b.addEventListener('click', () => UI.sign('keep', () => { data = null; draw(); first().then(draw); }));
        box.appendChild(b);
        return box;
      }
      if (!pass) {
        box.appendChild(node('p', 'note', t('today.loading')));
        return box;
      }
      const head = node('div', 'ps-head');
      const d = new Date(Date.UTC(Math.floor(pass.season / 100), pass.season % 100 - 1, 1));
      head.appendChild(node('b', '', d.toLocaleDateString(I18n.loc(), { month: 'long', year: 'numeric', timeZone: 'UTC' })));
      const other = pass.cur ? pass.prev : { season: 0 };
      if (other) {
        const sw = node('button', 'btn quiet', pass.cur ? t('ps.prev', { n: other.waiting }) : t('ps.now'));
        sw.type = 'button';
        sw.dataset.k = 'ps-switch';
        sw.addEventListener('click', () => { loadPass(other.season).then(draw); });
        head.appendChild(sw);
      }
      box.appendChild(head);
      const total = Catalog.PASS_XP * 30;
      const bar = node('div', 'xpbar');
      bar.setAttribute('role', 'progressbar');
      bar.setAttribute('aria-label', t('ps.xp'));
      bar.setAttribute('aria-valuemin', 0);
      bar.setAttribute('aria-valuemax', total);
      bar.setAttribute('aria-valuenow', Math.min(pass.xp, total));
      const fill = node('i');
      fill.style.width = Math.min(100, pass.xp / total * 100) + '%';
      bar.appendChild(fill);
      const xp = node('div', 'ps-xp');
      xp.appendChild(bar);
      xp.appendChild(node('span', 'ms-n', fmt(Math.min(pass.xp, total)) + ' / ' + fmt(total)));
      box.appendChild(xp);
      const scroll = node('div', 'ps-scroll');
      for (const k of ['free', 'prem']) {
        scroll.appendChild(node('h4', 'ps-h', t('ps.' + k)));
        scroll.appendChild(trackRow(k));
      }
      box.appendChild(scroll);
      const go = node('button', 'btn primary', t('ps.claimAll'));
      go.type = 'button';
      go.dataset.k = 'ps-all';
      go.disabled = !pass.waiting;
      go.addEventListener('click', () => claim({ all: 1 }));
      box.appendChild(go);
      box.appendChild(node('p', 'note', pass.cur ? t('ps.window') : t('ps.until', { date: new Date(pass.end - 1).toLocaleDateString(I18n.loc(), { dateStyle: 'medium', timeZone: 'UTC' }) })));
      if (pass.cur) box.appendChild(offer());
      return box;
    }

    async function loadPass(abs) {
      try {
        pass = await Account.call('GET', '/api/pass' + (abs ? '?season=' + abs : ''));
        if (pass.offer && pass.signed && !pass.held) price = await Shop.season().catch(() => null);
      } catch (e) {
        msg = t('ps.failed');
      }
    }

    function draw() {
      if (!document.contains(body)) return;
      body.textContent = '';
      const list = node('div', 'tabs sub');
      list.setAttribute('role', 'tablist');
      for (const k of ['missions', 'wheel', 'pass']) {
        const b = node('button', 'tab', t('today.tab.' + k));
        b.type = 'button';
        b.dataset.k = 'today_' + k;
        b.setAttribute('role', 'tab');
        b.setAttribute('aria-selected', tab === k);
        b.addEventListener('click', () => {
          tab = k;
          msg = '';
          draw();
          if (k === 'pass' && !pass && data && data.signed) loadPass().then(draw);
        });
        list.appendChild(b);
      }
      body.appendChild(list);
      if (!data) return body.appendChild(node('p', 'note', msg || t('today.loading')));
      if (msg) {
        const m = node('p', 'note', msg);
        m.setAttribute('role', 'alert');
        m.dataset.k = 'msg';
        body.appendChild(m);
      }
      body.appendChild(tab === 'missions' ? missions() : tab === 'wheel' ? wheel() : seasonTab());
    }

    async function load() {
      try {
        data = await Account.call('GET', '/api/today');
      } catch (e) {
        msg = t('today.failed');
      }
    }

    // the day's data, and the season track too when that tab was opened before the data came
    async function first() {
      await load();
      if (data && tab === 'pass' && data.signed && !pass) await loadPass();
    }

    draw();
    first().then(() => {
      if (data) {
        seen(data.day, data.missions.rows.filter(r => r.paid).map(r => r.slot));
        if (data.chips !== Account.me().chips) Account.refresh().then(() => UI.redraw(), () => {});
      }
      draw();
    });
    return h;
  }

  return { button: button, open: open };
})();
