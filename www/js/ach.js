var Ach = (function () {
  const node = Cards.node;
  const fmt = n => n.toLocaleString(I18n.loc());

  // The profile's grid of achievements: one cell for each, earned in colour and the rest grey. A tap on a cell names what it asks and how far the player is.
  function make() {
    const box = node('fieldset', 'fld ach');
    // the title and the league badge row, which the profile puts under the name
    const honours = node('div', 'pf-hon');
    box.honours = honours;
    let data = null;
    let failed = false;
    let sel = null;

    function detail(a) {
      const p = node('p', 'note ach-d');
      p.dataset.k = 'ach-detail';
      p.setAttribute('role', 'status');
      p.appendChild(node('b', '', t('ach.k.' + a.key)));
      const state = node('span', '', a.done ? t('ach.earned') : a.need ? fmt(a.have) + ' / ' + fmt(a.need) : t('ach.todo'));
      p.appendChild(state);
      const rew = node('span', 'ms-rew');
      rew.appendChild(Cards.icon('i-chip', 'chip'));
      rew.appendChild(node('em', '', '+' + fmt(a.chips)));
      p.appendChild(rew);
      return p;
    }

    function honour() {
      honours.textContent = '';
      if (!data) return;
      if (data.title) honours.appendChild(node('b', 'pf-ttl', t('ps.title.' + data.title.slice(6))));
      if (data.badges && data.badges.n) {
        const b = data.badges.last;
        const line = node('p', 'note pf-bdg');
        line.appendChild(Cards.icon('i-badge', 'bdg'));
        line.appendChild(document.createTextNode(t('lg.badge', { tier: t('lg.tier')[b.tier], n: b.week }) + ' · ' + t('lg.badges', { n: fmt(data.badges.n) })));
        honours.appendChild(line);
      }
    }

    function draw() {
      honour();
      const was = document.activeElement && box.contains(document.activeElement) ? document.activeElement.dataset.k : null;
      box.textContent = '';
      box.appendChild(node('legend', '', t('ach.title')));
      if (!data) {
        box.appendChild(node('p', 'note', failed ? t('ach.failed') : t('today.loading')));
        return;
      }
      if (!data.on) {
        box.appendChild(node('p', 'note', t('ach.off')));
        return;
      }
      box.appendChild(node('p', 'note ach-n', t('ach.count', { a: data.done, n: data.total })));
      const grid = node('div', 'ach-grid');
      for (const a of data.list) {
        const b = node('button', 'ach-c' + (a.done ? ' on' : ''));
        b.type = 'button';
        b.dataset.k = 'ach-' + a.key;
        b.setAttribute('aria-pressed', sel === a.key);
        b.setAttribute('aria-label', t('ach.k.' + a.key) + ', ' + (a.done ? t('ach.earned') : t('ach.todo')));
        b.appendChild(Cards.icon('i-ach', 'ic'));
        b.addEventListener('click', () => { sel = sel === a.key ? null : a.key; draw(); });
        grid.appendChild(b);
      }
      box.appendChild(grid);
      const one = data.list.find(a => a.key === sel);
      if (one) box.appendChild(detail(one));
      if (!data.signed) box.appendChild(node('p', 'note', t('ach.guest')));
      if (was) {
        const e = box.querySelector('[data-k="' + was + '"]');
        if (e) e.focus({ preventScroll: true });
      }
    }

    draw();
    Account.call('GET', '/api/achievements').then(d => { data = d; draw(); }, () => { failed = true; draw(); });
    return box;
  }

  return { make: make };
})();
