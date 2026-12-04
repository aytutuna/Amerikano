var Account = (function () {
  const KEY = 'amerikano.account';
  const ME = 'amerikano.me';
  const INST = 'amerikano.inst';
  const REF = 'amerikano.ref';
  // The Worker reads the install id from this header on /api/me and /api/invite. Its Access-Control-Allow-Headers does not list X-Inst yet,
  // and a browser or app webview refuses every call that carries a header the server does not allow, so this stays off until it does.
  const SEND_INST = false;
  // the apps keep the key in the system's own store; the web keeps it in localStorage
  const pref = () => window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Preferences;
  let acc = pref() ? null : load(KEY);
  let me = pref() ? null : profile(load(ME));
  let loaded = !pref();
  // the random install id the invite rules count devices by, and the invite code kept until the first sign-in
  let inst = pref() ? null : fresh(load(INST));
  let ref = pref() ? null : load(REF);
  let making = null;

  function load(k) {
    try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; }
  }

  if (!pref()) local(INST, inst);

  // a profile kept from a reply that was cut off is not one, and drawing it would stop the start
  function profile(p) {
    return p && Array.isArray(p.avatar) ? p : null;
  }

  function fresh(v) {
    if (typeof v === 'string' && /^[\w-]{8,64}$/.test(v)) return v;
    return Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
  }

  function local(k, v) {
    try {
      if (v) localStorage.setItem(k, JSON.stringify(v));
      else localStorage.removeItem(k);
    } catch (e) { /* kept for this session only */ }
  }

  // Until the read is in, nothing signs in and nothing is written, so a slow read cannot swap the real account for a new guest.
  // Only a read that fails falls through to the localStorage copy, if there is one, and then to a guest.
  const ready = !pref() ? Promise.resolve() : (async () => {
    const p = pref();
    const got = async k => {
      const r = await p.get({ key: k });
      return r && r.value ? JSON.parse(r.value) : null;
    };
    try {
      const r = await Promise.all([got(KEY), got(ME), got(INST), got(REF)]);
      acc = r[0];
      me = profile(r[1]);
      inst = fresh(r[2]);
      ref = r[3];
      p.set({ key: INST, value: JSON.stringify(inst) }).catch(() => {});
      const old = load(KEY);
      if (!acc && old) {
        const oldMe = profile(load(ME));
        await p.set({ key: KEY, value: JSON.stringify(old) });
        if (oldMe) await p.set({ key: ME, value: JSON.stringify(oldMe) });
        acc = old;
        me = oldMe;
        local(KEY, null);
        local(ME, null);
      }
    } catch (e) {
      acc = acc || load(KEY);
      me = me || profile(load(ME));
      inst = inst || fresh(load(INST));
      ref = ref || load(REF);
    }
    loaded = true;
  })();
  let writes = ready;

  function keep(k, v) {
    const p = pref();
    if (!p) return local(k, v);
    // a write that fails lands in localStorage, and one that works removes the old copy so a sign-out cannot come back
    writes = writes.then(() => (v ? p.set({ key: k, value: JSON.stringify(v) }) : p.remove({ key: k })))
      .then(() => local(k, null), () => local(k, v));
  }

  function base() {
    const l = location;
    const dev = l.protocol === 'http:' && (l.hostname === 'localhost' || l.hostname === '127.0.0.1');
    return dev ? 'http://localhost:8787' : 'https://amerikano.aytu-tuna.workers.dev';
  }

  // as is a key to use instead of the stored one (the deletion page's, which is never kept)
  async function call(method, path, body, as) {
    if (!loaded) await ready;
    const h = {};
    if (body) h['Content-Type'] = 'application/json';
    if (as) h.Authorization = 'Bearer ' + as.id + '.' + as.secret;
    else if (acc && path !== '/api/guest' && path !== '/api/apple' && path !== '/api/google') h.Authorization = 'Bearer ' + acc.id + '.' + acc.secret;
    if (SEND_INST && inst) h['X-Inst'] = inst;
    const sent = as ? null : acc;
    const r = await fetch(base() + path, { method: method, headers: h, body: body && JSON.stringify(body) });
    const d = await r.json().catch(() => null);
    if (r.status === 401 && sent && acc === sent && d && d.error === 'auth') forget(true);
    if (!r.ok) throw Object.assign(new Error((d && (d.error || d.k)) || 'api'), { status: r.status });
    // every answer of the server is JSON, so one that cannot be read was cut off on its way in, like a lost connection
    if (!d) throw new TypeError('cut off');
    return d;
  }

  function forget(dead) {
    // the requests need the login, so they start before the account goes; a dead login has nothing left to end
    if (acc && !dead) {
      if (typeof Push !== 'undefined') Push.leave();
      call('POST', '/api/signout').catch(() => {});
    }
    acc = me = null;
    keep(KEY, null);
    keep(ME, null);
    // the old account's bought back and felt leave the table
    if (typeof Settings !== 'undefined') Settings.apply();
  }

  function set(p) {
    me = p;
    keep(ME, p);
    // a worn back or felt is drawn from the body
    if (typeof Settings !== 'undefined') Settings.apply();
    return p;
  }

  // the code of an invite link, kept until an account signs in with it; the first one is kept
  function setRef(code) {
    ref = code;
    keep(REF, code);
  }

  const A = {};

  A.ready = ready;
  A.loaded = () => loaded;
  A.has = () => !!acc;
  A.auth = () => acc && acc.id + '.' + acc.secret;
  A.me = () => me;
  // an Apple or a Google account is behind the key; anything else is a guest
  A.signed = p => !!(p && (p.apple || p.google));
  A.id = () => acc && acc.id;
  A.call = call;
  A.ref = () => ref;
  A.setRef = code => { if (!ref && code) setRef(code); };

  A.refresh = async () => {
    const a = acc;
    const p = await call('GET', '/api/me');
    if (p.lang !== I18n.lang()) call('POST', '/api/lang', { lang: I18n.lang() }).catch(() => {});
    return acc === a ? set(p) : p;
  };

  // the guest account is made on first use
  A.ensure = async born => {
    await ready;
    if (!acc) {
      making = making || call('POST', '/api/guest', { born: born }).finally(() => { making = null; });
      const g = await making;
      if (!acc) {
        acc = g;
        keep(KEY, acc);
      }
    }
    return me || A.refresh();
  };

  // c is {token, nonce, code} from Apple, or {token, nonce} from Google when via is 'google'; the account linked
  // to that ID replaces the stored one. born is the date of birth, which only a new account uses.
  A.signIn = async (c, via, born) => {
    const g = await call('POST', '/api/' + (via || 'apple'), Object.assign({}, c, { born: born, ref: ref || undefined, inst: inst }));
    setRef(null);
    acc = g;
    me = null;
    keep(KEY, g);
    keep(ME, null);
    return A.refresh();
  };

  A.link = async (c, via) => {
    const p = set(await call('POST', '/api/' + (via || 'apple') + '/link', Object.assign({}, c, { ref: ref || undefined, inst: inst })));
    setRef(null);
    return p;
  };

  // the one-time answer of an account made before the date was asked for
  A.born = async iso => set(await call('POST', '/api/born', { born: iso }));

  A.reroll = async () => set(await call('POST', '/api/name'));
  A.look = async avatar => set(await call('POST', '/api/avatar', { avatar: avatar }));
  A.daily = async () => set(await call('POST', '/api/daily'));
  A.bailout = async () => set(await call('POST', '/api/bailout'));
  A.push = async (k, v) => set(await call('POST', '/api/push', { [k]: v }));
  A.region = async r => set(await call('POST', '/api/region', { region: r }));
  A.typed = async v => set(await call('POST', '/api/typed', { typed: v }));
  A.voice = async v => set(await call('POST', '/api/voice', { voice: v }));

  // an Apple account the server holds no token for has to send a fresh credential
  A.remove = async cred => {
    await call('DELETE', '/api/me', cred);
    forget(true);
  };

  A.forget = forget;
  // the kept profile goes, the account stays; the next refresh brings the server's
  A.drop = () => set(null);

  return A;
})();
