var Age = (function () {
  const LAST = 'amerikano.ageAsked';
  const GAP = 30 * 86400000;

  const plug = () => window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform() && window.Capacitor.Plugins.Age;

  const stamp = () => { try { localStorage.setItem(LAST, String(Date.now())); } catch (e) {} };
  const last = () => { try { return Number(localStorage.getItem(LAST) || 0); } catch (e) { return 0; } };

  // only a minor answer goes to the server: it can close chip packs, never open them
  async function ask() {
    const p = plug();
    if (!p || !Account.has()) return;
    stamp();
    try {
      const r = await p.ask();
      if (r && r.range === 'minor') await Account.call('POST', '/api/signal', { range: 'minor', source: r.source });
    } catch (e) {}
  }

  // at start: where the system requires it, and again every 30 days
  async function start() {
    const p = plug();
    if (!p || !Account.has()) return;
    let need = Date.now() - last() > GAP;
    if (!need) {
      try { need = !!(await p.required()).required && !last(); } catch (e) {}
    }
    if (need) ask();
  }

  // the first time the Chips tab is opened
  function chips() {
    if (!last()) ask();
  }

  return { start: start, chips: chips };
})();
