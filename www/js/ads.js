var Ads = (function () {
  const node = Cards.node;
  const UNITS = { ios: 'ca-app-pub-8985801196261971/5219284961', android: 'ca-app-pub-8985801196261971/4177666035' };
  const platform = () => (window.Capacitor && window.Capacitor.getPlatform ? window.Capacitor.getPlatform() : 'web');
  const plug = () => window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform() && window.Capacitor.Plugins && window.Capacitor.Plugins.AdMob;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  let seen = null;
  let started = null;
  let busy = false;
  let options = null;

  // the day's counts; kept for a few seconds so a lobby that redraws does not ask each time
  function state(fresh) {
    if (!fresh && seen && Date.now() - seen.at < 8000) return seen.p;
    const p = Account.call('GET', '/api/ad');
    seen = { at: Date.now(), p: p };
    p.catch(() => { if (seen && seen.p === p) seen = null; });
    return p;
  }

  // the SDK starts with the first tap, tagged for minors, so nothing about ads happens at launch
  function init(minor) {
    started = started && started.minor === minor ? started : { minor: minor, p: plug().initialize({ tagForUnderAgeOfConsent: minor, maxAdContentRating: minor ? 'General' : 'ParentalGuidance' }) };
    return started.p;
  }

  // Google's consent form where it is required, then the tracking prompt on iOS for adults only; a no to either still gets ads, not personalised
  async function consent(minor) {
    const p = plug();
    let npa = minor;
    const info = await p.requestConsentInfo({ tagForUnderAgeOfConsent: minor });
    if (!minor && info.status === 'REQUIRED' && info.isConsentFormAvailable) await p.showConsentForm();
    if (!minor && platform() === 'ios') {
      let s = (await p.trackingAuthorizationStatus()).status;
      if (s === 'notDetermined') {
        await p.requestTrackingAuthorization();
        s = (await p.trackingAuthorizationStatus()).status;
      }
      if (s !== 'authorized') npa = true;
    }
    return npa;
  }

  function prepare(opts) {
    const p = plug();
    return new Promise((ok, no) => {
      const hs = [];
      const off = () => hs.forEach(h => h.then(x => x.remove()));
      hs.push(p.addListener('onRewardedVideoAdLoaded', () => { off(); ok(); }));
      hs.push(p.addListener('onRewardedVideoAdFailedToLoad', () => { off(); no(new Error('none')); }));
      p.prepareRewardVideoAd(opts).catch(e => { off(); no(e); });
    });
  }

  function show() {
    const p = plug();
    return new Promise(res => {
      let got = false;
      const hs = [];
      const off = () => hs.forEach(h => h.then(x => x.remove()));
      hs.push(p.addListener('onRewardedVideoAdReward', () => { got = true; }));
      hs.push(p.addListener('onRewardedVideoAdDismissed', () => { off(); res(got); }));
      hs.push(p.addListener('onRewardedVideoAdFailedToShow', () => { off(); res(false); }));
      p.showRewardVideoAd().catch(() => { off(); res(false); });
    });
  }

  // Watches one ad for kind ('chips' or 'spin'). Resolves 'paid', 'late' (the reward is still on its way), 'none' (no ad to show),
  // 'cap' (nothing left today) or 'closed' (watched not to the end).
  async function watch(kind) {
    if (busy || !plug()) return 'none';
    busy = true;
    try {
      let n;
      try {
        n = await Account.call('POST', '/api/ad/nonce', { kind: kind });
      } catch (e) {
        return e.status === 409 ? 'cap' : 'none';
      }
      await init(n.npa);
      const npa = await consent(n.npa);
      try {
        await prepare({ adId: UNITS[platform()], npa: npa, ssv: { userId: Account.id(), customData: n.nonce } });
      } catch (e) {
        return 'none';
      }
      if (!await show()) return 'closed';
      for (let i = 0; i < 14; i++) {
        await sleep(1500);
        const r = await Account.call('GET', '/api/ad?nonce=' + n.nonce).catch(() => null);
        if (r && r.got) return 'paid';
      }
      return 'late';
    } finally {
      busy = false;
      seen = null;
    }
  }

  // A button to watch an ad for kind, or an empty box where the web has no ads, the switch is off or today's ads are used up.
  // Guests see the button, and a tap asks them to sign in. done runs after an ad has paid.
  function slot(kind, done) {
    const box = node('div', 'adslot');
    if (!plug()) return box;
    state().then(s => {
      if (!s.on || s[kind].n >= s[kind].cap) return;
      const b = node('button', 'btn plain', t(kind === 'spin' ? 'ad.spin' : 'ad.watch', { n: s.pay }));
      b.type = 'button';
      b.dataset.k = 'ad-' + kind;
      const say = node('p', 'note');
      say.setAttribute('role', 'status');
      b.addEventListener('click', async () => {
        if (!Account.signed(Account.me())) return UI.sign('keep');
        b.disabled = true;
        say.textContent = t('ad.loading');
        const r = await watch(kind);
        b.disabled = false;
        say.textContent = r === 'none' ? t('ad.none') : r === 'late' ? t('ad.late') : '';
        if (r === 'paid') {
          box.textContent = '';
          Account.refresh().then(() => { if (done) done(); }, () => {});
        }
      });
      box.appendChild(b);
      box.appendChild(say);
    }, () => {});
    return box;
  }

  // The Privacy options button, only where Google says people must be able to change their choice again.
  function privacy() {
    if (!plug() || !Account.me()) return Promise.resolve(null);
    const minor = !!Account.me().minor;
    options = options || plug().requestConsentInfo({ tagForUnderAgeOfConsent: minor }).then(i => i.privacyOptionsRequirementStatus === 'REQUIRED', () => false);
    return options.then(on => {
      if (!on) return null;
      const b = node('button', 'btn plain', t('ad.options'));
      b.type = 'button';
      b.dataset.k = 'adoptions';
      b.addEventListener('click', () => plug().showPrivacyOptionsForm().catch(() => {}));
      return b;
    });
  }

  return { slot: slot, privacy: privacy, watch: watch, can: () => !!plug() };
})();
