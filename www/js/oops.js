// Loaded first, so an error in any later file is seen. If the first screen cannot be drawn, the splash goes and the player sees
// what failed, with the address to send it to, instead of a splash that never closes.
var Oops = (function () {
  const seen = [];
  let ok = false;
  let shown = false;

  window.addEventListener('error', e => {
    seen.push((e.message || 'error') + (e.filename ? ' ' + e.filename.split('/').pop() + ':' + e.lineno : ''));
  });

  function show(err) {
    // Safari's stack leaves the message out, so it goes first
    if (err) seen.push(String((err && err.message) || err) + (err && err.stack ? ' ' + String(err.stack).split('\n').slice(0, 3).join(' ') : ''));
    if (ok || shown) return;
    shown = true;
    const c = window.Capacitor;
    const sp = c && c.Plugins && c.Plugins.SplashScreen;
    if (sp) Promise.resolve().then(() => sp.hide()).catch(() => {});
    const box = document.createElement('div');
    box.className = 'oops';
    const p = document.createElement('p');
    let text = 'Amerikano could not start. Please send a screenshot of this screen to support@alazy.app.';
    try { if (typeof t === 'function') text = t('start.broken'); } catch (e) {}
    p.textContent = text;
    const pre = document.createElement('pre');
    pre.textContent = seen.join('\n') || 'no error was reported';
    box.appendChild(p);
    box.appendChild(pre);
    document.body.appendChild(box);
  }

  // the start that did not happen at all: a file that failed to load leaves nothing to call show
  window.addEventListener('load', () => setTimeout(() => { if (!ok) show(); }, 8000));

  return { show: show, done: () => { ok = true; } };
})();
