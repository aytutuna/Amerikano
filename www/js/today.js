var Today = (function () {
  const node = Cards.node;
  const fmt = n => n.toLocaleString(I18n.loc());
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  // the wheel's slices in the order the server draws them, each a quarter-turn eighth from the top
  const TURN = 360 / 8;
  const pct = parts => (parts / 10).toLocaleString(I18n.loc(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + '%';

  const SEEN = 'amerikano.missions';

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
          const ok = Cards.icon('i-check', 'ic ok');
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
      go.addEventListener('click', () => spin(disc));
      left.appendChild(go);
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

    async function spin(disc) {
      if (spinning) return;
      spinning = true;
      msg = '';
      draw();
      let r;
      try {
        r = await Account.call('POST', '/api/wheel/spin', { src: 'free' });
      } catch (e) {
        spinning = false;
        msg = t('wheel.failed');
        if (e.status === 409) await load();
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
      msg = r.kind === 'tokens' ? t('wheel.gotTokens', { n: r.prize }) : t('pf.got', { n: fmt(r.prize) });
      say(msg);
      Account.refresh().then(() => { UI.redraw(); }, () => {});
      draw();
    }

    function draw() {
      if (!document.contains(body)) return;
      body.textContent = '';
      const list = node('div', 'tabs sub');
      list.setAttribute('role', 'tablist');
      for (const k of ['missions', 'wheel']) {
        const b = node('button', 'tab', t('today.tab.' + k));
        b.type = 'button';
        b.dataset.k = 'today_' + k;
        b.setAttribute('role', 'tab');
        b.setAttribute('aria-selected', tab === k);
        b.addEventListener('click', () => { tab = k; msg = ''; draw(); });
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
      body.appendChild(tab === 'missions' ? missions() : wheel());
    }

    async function load() {
      try {
        data = await Account.call('GET', '/api/today');
      } catch (e) {
        msg = t('today.failed');
      }
    }

    draw();
    load().then(() => {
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
