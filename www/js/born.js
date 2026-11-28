var Born = (function () {
  const node = Cards.node;
  // the sign-in page turns a date below this away without asking the server; the server has the real, per-country limit
  const MIN = 13;
  const KEY = 'amerikano.young';
  const B = {};

  function ageOn(iso, now) {
    const [y, m, d] = iso.split('-').map(Number);
    return now.getUTCFullYear() - y - ((now.getUTCMonth() + 1) * 100 + now.getUTCDate() < m * 100 + d ? 1 : 0);
  }

  B.under = iso => ageOn(iso, new Date()) < MIN;

  // a refusal is kept on the device so the page does not simply ask again; it stops nothing on another device
  B.refused = () => {
    try { return !!localStorage.getItem(KEY); } catch (e) { return false; }
  };
  B.refuse = () => {
    try { localStorage.setItem(KEY, '1'); } catch (e) { /* the page asks again next time */ }
  };

  B.text = iso => new Intl.DateTimeFormat(I18n.lang(), { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(iso + 'T00:00:00Z'));

  const month = m => new Intl.DateTimeFormat(I18n.lang(), { month: 'long', timeZone: 'UTC' }).format(Date.UTC(2000, m - 1, 1));

  function select(k, label, values) {
    const s = node('select');
    s.dataset.k = k;
    s.setAttribute('aria-label', label);
    s.appendChild(new Option(label, ''));
    for (const [v, text] of values) s.appendChild(new Option(text, v));
    return s;
  }

  const days = (y, m) => new Date(Date.UTC(y || 2000, m || 1, 0)).getUTCDate();

  // Day, month and year with nothing chosen. A full date asks "Is that right?" and done gets the YYYY-MM-DD text only on Yes.
  B.picker = done => {
    const box = node('div', 'born');
    const row = node('div', 'born-row');
    const year = new Date().getUTCFullYear();
    const d = select('born-d', t('born.day'), []);
    const m = select('born-m', t('born.month'), Array.from({ length: 12 }, (x, i) => [i + 1, month(i + 1)]));
    const y = select('born-y', t('born.year'), Array.from({ length: 101 }, (x, i) => [year - i, String(year - i)]));
    const ask = node('div', 'born-ask');
    ask.hidden = true;

    function fill() {
      const had = d.value;
      while (d.options.length > 1) d.remove(1);
      for (let i = 1; i <= days(+y.value, +m.value); i++) d.appendChild(new Option(String(i), i));
      if (had && +had <= d.options.length - 1) d.value = had;
    }

    function check() {
      if (!d.value || !m.value || !y.value) return;
      const iso = y.value + '-' + String(m.value).padStart(2, '0') + '-' + String(d.value).padStart(2, '0');
      row.hidden = true;
      ask.hidden = false;
      ask.textContent = '';
      const p = node('p', 'gate-s', t('born.sure', { date: B.text(iso) }));
      p.setAttribute('role', 'status');
      const yes = node('button', 'btn primary', t('born.yes'));
      yes.type = 'button';
      yes.dataset.k = 'born-yes';
      yes.addEventListener('click', () => done(iso));
      const no = node('button', 'btn quiet', t('born.change'));
      no.type = 'button';
      no.dataset.k = 'born-change';
      no.addEventListener('click', () => {
        ask.hidden = true;
        row.hidden = false;
        d.focus();
      });
      ask.append(p, yes, no);
      yes.focus();
    }

    m.addEventListener('change', () => { fill(); check(); });
    y.addEventListener('change', () => { fill(); check(); });
    d.addEventListener('change', check);
    fill();
    row.append(d, m, y);
    box.append(node('p', 'note', t('born.why')), row, ask);
    return box;
  };

  return B;
})();
