var Invite = (function () {
  const node = Cards.node;
  const CODE = /\/r\/([ABCDEFGHJKMNPQRSTUVWXYZ2-9]{8})(?:[/?#]|$)/;
  const plugin = n => window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform() && window.Capacitor.Plugins && window.Capacitor.Plugins[n];

  let kept = null;

  // the profile redraws on every tap, so the answer is kept a little
  function get() {
    if (!kept || kept.id !== Account.id() || Date.now() - kept.at > 30000) kept = { id: Account.id(), at: Date.now(), p: Account.call('GET', '/api/invite') };
    return kept.p;
  }

  // the link of a signed-in adult, otherwise nothing
  function link() {
    const me = Account.me();
    if (!me || !Account.signed(me) || me.minor) return Promise.resolve(null);
    return get().then(d => d.link, () => null);
  }

  function take(url) {
    const m = CODE.exec(url || '');
    if (m) Account.setRef(m[1]);
  }

  // an invite link that opens the app keeps its code until the first sign-in
  function start() {
    const app = plugin('App');
    if (!app) return;
    app.addListener('appUrlOpen', e => take(e.url));
    app.getLaunchUrl().then(r => take(r && r.url), () => {});
  }

  // text and link go to the system's share sheet; a browser without one copies the link
  async function share(text, url) {
    const p = plugin('Share');
    if (p) return p.share({ text: text, url: url, dialogTitle: t('inv.share') });
    if (navigator.share) return navigator.share({ text: text, url: url });
    await navigator.clipboard.writeText(url);
    return 'copied';
  }

  // The profile's invite block: the link with Copy and Share, and how many invites have paid. It stays empty for guests and minors, and when
  // the server will not give a link.
  function section() {
    const box = node('div', 'invite');
    const me = Account.me();
    if (!me || !Account.signed(me) || me.minor) return box;
    get().then(d => {
      box.appendChild(node('h3', '', t('inv.title')));
      box.appendChild(node('p', 'note', t('inv.line')));
      const link = node('p', 'inv-link', d.link);
      link.dataset.k = 'invlink';
      box.appendChild(link);
      const row = node('div', 'inv-row');
      const cp = node('button', 'btn plain', t('inv.copy'));
      cp.type = 'button';
      cp.dataset.k = 'invcopy';
      cp.addEventListener('click', () => {
        if (!navigator.clipboard) return;
        navigator.clipboard.writeText(d.link).then(() => {
          cp.textContent = t('inv.copied');
          setTimeout(() => { cp.textContent = t('inv.copy'); }, 2000);
        }, () => {});
      });
      row.appendChild(cp);
      const sh = node('button', 'btn primary', t('inv.share'));
      sh.type = 'button';
      sh.dataset.k = 'invshare';
      sh.addEventListener('click', () => { share(t('inv.text'), d.link).catch(() => {}); });
      row.appendChild(sh);
      box.appendChild(row);
      box.appendChild(node('p', 'note', t('inv.paid', { n: d.paid, cap: d.cap })));
      box.appendChild(node('p', 'note', t(d.paid >= d.frame ? 'inv.framed' : 'inv.frame', { n: d.frame })));
    }, () => {});
    return box;
  }

  start();
  return { section: section, share: share, link: link };
})();
