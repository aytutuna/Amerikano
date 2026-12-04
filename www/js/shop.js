var Shop = (function () {
  const node = Cards.node;
  // RevenueCat's public SDK keys; Android has none until its Play app exists
  const KEYS = { ios: 'appl_cEUnkcNStTBVeCTrDPvqTfHWOEs', android: '' };
  const fmt = n => n.toLocaleString(I18n.loc());
  const who = seed => Names.text(seed, I18n.lang());
  const TABS = ['vip', 'tokens', 'frame', 'plate', 'back', 'felt', 'emote'];
  const SELLER = 'Alazy Inc., 99 Earl St, Kingston, ON K7L 2G8, support@alazy.app';
  let state = null;
  let prices = null;
  let vipProduct = null;
  let passProduct = null;
  let rc = Promise.resolve('');
  let tab = '';
  let ask = '';
  let busy = false;
  let msg = '';

  const platform = () => (window.Capacitor && window.Capacitor.getPlatform ? window.Capacitor.getPlatform() : 'web');
  const plug = () => window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Purchases;
  const live = () => !!plug() && !!KEYS[platform()];
  const has = id => !!state && state.owned.includes(id);
  // buying with money needs an account: a guest is asked to sign in first
  const guest = () => !Account.signed(Account.me());
  const cancelled = e => !!e && (e.userCancelled || (e.data && e.data.userCancelled));

  // RevenueCat knows the player by the account id; a new account logs in over the old one
  function link() {
    const id = Account.id();
    if (!live() || !id) return Promise.resolve(false);
    rc = rc.then(async cur => {
      if (cur === id) return cur;
      try {
        if (cur) await plug().logIn({ appUserID: id });
        else await plug().configure({ apiKey: KEYS[platform()], appUserID: id });
        return id;
      } catch (e) {
        return cur;
      }
    });
    return rc.then(cur => cur === id);
  }

  async function load() {
    state = await Account.call('GET', '/api/shop');
    return state;
  }

  // chips are for adults in an open place; the server decides and the shop view says so
  const chipsOn = () => !!state && state.chips === true;
  const tabs = () => (chipsOn() ? ['chips'] : []).concat(TABS);
  const shown = () => (tabs().includes(tab) ? tab : chipsOn() ? 'chips' : 'tokens');

  async function packs() {
    if (prices) return prices;
    if (!await link()) throw new Error('rc');
    const r = await plug().getProducts({ productIdentifiers: Catalog.PACKS.map(Catalog.product).concat(Catalog.CHIPS.map(Catalog.chipProduct)), type: 'NON_SUBSCRIPTION' });
    prices = Object.fromEntries(r.products.map(p => [p.identifier, p]));
    return prices;
  }

  async function subscription() {
    if (vipProduct) return vipProduct;
    if (!await link()) throw new Error('rc');
    const r = await plug().getProducts({ productIdentifiers: [Catalog.VIP], type: 'SUBSCRIPTION' });
    vipProduct = r.products.find(p => p.identifier === Catalog.VIP) || null;
    return vipProduct;
  }

  async function season() {
    if (passProduct) return passProduct;
    if (!live() || !await link()) return null;
    const r = await plug().getProducts({ productIdentifiers: [Catalog.PASS], type: 'NON_SUBSCRIPTION' });
    passProduct = r.products.find(p => p.identifier === Catalog.PASS) || null;
    return passProduct;
  }

  function start() {
    if (!Account.has()) return;
    // whatever the last account had is gone
    state = null;
    ask = '';
    load().then(() => UI.redraw(), () => {});
    link();
    help();
  }

  // A chip pack the store charged for was refused: only the buyer can ask Apple for the money back, so the next app open says how,
  // once for each refused purchase (the server counts them until it is told).
  let helping = false;
  async function help() {
    if (helping) return;
    helping = true;
    try {
      const me = await Account.refresh();
      if (!me || !me.refundAsk) return;
      Sheet.open({ kind: 'center', title: t('shop.title'), body: node('p', '', t('shop.askApple')), actions: [{ label: t('close'), kind: 'primary' }] });
      await Account.call('POST', '/api/shop/told');
    } catch (e) { /* asked again at the next start */ } finally {
      helping = false;
    }
  }

  // the day's VIP chips: the server answers with the shop as it is after
  async function collect() {
    try {
      state = await Account.call('POST', '/api/shop/vipchips');
    } catch (e) {
      await load().catch(() => {});
      throw e;
    }
    await Account.refresh();
  }

  function preview(item, i) {
    const pv = node('span', 'ipv');
    pv.setAttribute('aria-hidden', 'true');
    const me = Account.me();
    if (item === 'pack') {
      const g = node('span', 'pvt');
      for (let k = 0; k < 1 + Math.min(3, Math.floor((i + 1) / 2)); k++) g.appendChild(Cards.icon('i-token', 'tkg'));
      pv.appendChild(g);
    } else if (item.slot === 'frame') pv.appendChild(Avatar.sized(me.avatar, 44, item.id));
    else if (item.slot === 'plate') {
      const p = node('span', 'pvp', who(me.seed));
      p.dataset.plate = item.id;
      pv.appendChild(p);
    } else if (item.slot === 'back') {
      const b = node('span', 'pvb');
      b.dataset.back = item.id;
      b.appendChild(Cards.backEl());
      pv.appendChild(b);
    } else if (item.slot === 'felt') {
      const o = node('span', 'oval');
      o.dataset.felt = item.id;
      pv.appendChild(o);
    } else {
      const row = node('span', 'pve');
      for (const k of item.emotes) row.appendChild(Cards.icon('e-' + k, 'em'));
      pv.appendChild(row);
    }
    return pv;
  }

  function price(n) {
    const p = node('span', 'price');
    p.appendChild(Cards.icon('i-token', 'chip'));
    p.appendChild(node('b', '', fmt(n)));
    return p;
  }

  function button(kind, label, fn) {
    const b = node('button', 'btn ' + kind, label);
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  }

  // every change comes back as the shop as the server has it; the lobby's purse and the table follow
  async function change(path, body) {
    msg = '';
    try {
      state = await Account.call('POST', path, body);
      await Account.refresh();
    } catch (e) {
      // an item that is already owned needs no message, only the state as it is
      msg = e.message === 'owned' ? '' : t(e.message === 'broke' ? 'shop.broke' : 'shop.failed');
      await load().catch(() => {});
    }
  }

  function itemTile(item, draw) {
    const e = node('div', 'itile');
    e.appendChild(preview(item));
    const name = item.id.startsWith('stk-') ? t('shop.sticker', { n: item.id.slice(4) }) : t('shop.item.' + item.id);
    e.appendChild(node('b', 'inm', name));
    const bt = node('div', 'ibt');
    const done = () => { ask = ''; UI.redraw(); draw(); };
    if (item.vip && !has(item.id)) bt.appendChild(node('span', 'tag', t('shop.vip.only')));
    else if (!has(item.id)) {
      const tokens = state.tokens;
      if (ask === item.id) {
        bt.appendChild(node('span', 'ask', t('shop.ask', { n: t('shop.count', { n: item.price }) })));
        bt.appendChild(button('primary', t('shop.yes'), () => change('/api/shop/buy', { item: item.id }).then(() => { if (!msg) Live.say(t('shop.bought', { name: name })); done(); })));
        bt.appendChild(button('quiet', t('shop.no'), done));
      } else {
        const b = button('primary', '', () => { ask = item.id; draw(); });
        b.appendChild(price(item.price));
        b.setAttribute('aria-label', t('shop.buyFor', { name: name, n: t('shop.count', { n: item.price }) }));
        b.disabled = tokens < item.price;
        bt.appendChild(b);
      }
    } else if (item.slot === 'emote') bt.appendChild(node('span', 'tag', t('shop.owned')));
    else if (state.worn[item.slot] === item.id) {
      e.classList.add('worn');
      bt.appendChild(node('span', 'tag', t('shop.worn')));
      bt.appendChild(button('quiet', t('shop.off'), () => change('/api/shop/wear', { slot: item.slot, item: null }).then(done)));
    } else bt.appendChild(button('plain', t('shop.wear'), () => change('/api/shop/wear', { slot: item.slot, item: item.id }).then(done)));
    e.appendChild(bt);
    return e;
  }

  // how many more tokens a unit of money buys than in the smallest pack, from the store's amounts when it gave all of them
  function bonus(n) {
    const store = prices && Catalog.PACKS.every(k => prices[Catalog.product(k)] && prices[Catalog.product(k)].price > 0);
    const cost = k => (store ? prices[Catalog.product(k)].price : Catalog.USD[k]);
    return Math.round(n / cost(n) / (80 / cost(80)) * 100 - 100);
  }

  // the pack that gives the most tokens for the money
  const best = () => Catalog.PACKS.reduce((a, k) => (bonus(k) > bonus(a) ? k : a));

  // the card shows the price the store gives, in the player's own currency
  function packTile(n, i, draw) {
    const e = node('div', 'itile' + (live() ? '' : ' off'));
    e.appendChild(preview('pack', i));
    if (n > Catalog.PACKS[0]) e.appendChild(node('span', 'bon', t('shop.bonus', { n: bonus(n) })));
    const rib = n === 1200 ? 'popular' : n === best() ? 'best' : '';
    if (rib) e.appendChild(node('span', 'rbn', t('shop.' + rib)));
    e.appendChild(node('b', 'inm', t('shop.count', { n: n })));
    const bt = node('div', 'ibt');
    const p = prices && prices[Catalog.product(n)];
    const b = button('primary', p ? p.priceString : '...', () => buyPack(n, draw));
    b.disabled = !live() || !p || busy || guest();
    if (p) b.setAttribute('aria-label', t('shop.buyFor', { name: t('shop.count', { n: n }), n: p.priceString }));
    bt.appendChild(b);
    e.appendChild(bt);
    return e;
  }

  function chipTile(n, i, draw) {
    const e = node('div', 'itile' + (live() ? '' : ' off'));
    const pv = node('span', 'ipv');
    pv.setAttribute('aria-hidden', 'true');
    const g = node('span', 'pvt');
    for (let k = 0; k < 1 + Math.min(3, Math.floor((i + 1) / 2)); k++) g.appendChild(Cards.icon('i-chip', 'tkg'));
    pv.appendChild(g);
    e.appendChild(pv);
    e.appendChild(node('b', 'inm', t('shop.chipCount', { n: n })));
    const bt = node('div', 'ibt');
    const p = prices && prices[Catalog.chipProduct(n)];
    const b = button('primary', p ? p.priceString : '...', () => buy(p, draw, () => t('shop.chipsAdded', { n: n })));
    b.disabled = !live() || !p || busy || guest();
    if (p) b.setAttribute('aria-label', t('shop.buyFor', { name: t('shop.chipCount', { n: n }), n: p.priceString }));
    bt.appendChild(b);
    e.appendChild(bt);
    return e;
  }

  // The server is asked at once so the purchase does not wait for the webhook; if that fails it arrives on its own.
  async function reconcile() {
    try {
      state = await Account.call('POST', '/api/shop/sync');
    } catch (e) {
      // the open sheet may have just asked: one sync at a time, so try again after the gap
      if (e.status !== 429) throw e;
      await new Promise(r => setTimeout(r, 10500));
      state = await Account.call('POST', '/api/shop/sync');
    }
    await Account.refresh();
  }

  // the pass ends with the UTC month: a purchase in its last 7 days says so, with the date
  function passEnds() {
    const n = new Date();
    const last = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + 1, 0));
    return n.getUTCDate() > last.getUTCDate() - 7 ? last.toLocaleDateString(I18n.loc(), { day: 'numeric', month: 'long', timeZone: 'UTC' }) : '';
  }

  // what the buyer is told before any money moves: the price, that confirming pays, immediate delivery, refunds, where to
  // complain and who sells; resolves true only when the buyer confirms
  function confirm(product) {
    const id = product.identifier;
    const chips = Catalog.chipsOf(id);
    const name = chips ? t('shop.chipCount', { n: chips }) : id === Catalog.VIP ? t('shop.vip.name') : id === Catalog.PASS ? t('ps.pass') : t('shop.count', { n: Catalog.amount(id) });
    const body = node('div', 'sale');
    for (const k of ['price', 'pay', 'now', chips ? 'refundChips' : id === Catalog.PASS ? 'refundPass' : 'refund', 'complain']) body.appendChild(node('p', '', t('shop.sheet.' + k, { name: name, price: product.priceString })));
    if (id === Catalog.PASS && passEnds()) body.appendChild(node('p', '', t('ps.late', { date: passEnds() })));
    body.appendChild(node('p', '', t('shop.sheet.seller') + ': ' + SELLER));
    const lk = node('div', 'viplk');
    lk.appendChild(ext(I18n.sales() + '#info', t('shop.sheet.info')));
    lk.appendChild(ext(I18n.sales() + '#contract', t('shop.sheet.contract')));
    body.appendChild(lk);
    return new Promise(resolve => {
      let yes = false;
      Sheet.open({
        kind: 'bottom', tall: true, title: t('shop.sheet.title'), body: body,
        // the action's own function runs after the sheet has closed
        onClose: () => Promise.resolve().then(() => resolve(yes)),
        actions: [{ label: t('shop.sheet.confirm'), kind: 'primary', fn: () => { yes = true; } }, { label: t('shop.no'), kind: 'quiet' }]
      });
    });
  }

  async function buy(product, draw, said) {
    if (guest()) return UI.sign('shop', draw);
    if (!await confirm(product)) return;
    busy = true;
    msg = '';
    draw();
    // the server writes the confirmation down, and says if this account cannot buy it after all
    try {
      const r = await Account.call('POST', '/api/shop/check', { product: product.identifier });
      if (!r.ok) {
        busy = false;
        msg = t(r.reason === 'guest' ? 'shop.guest' : 'shop.deny.' + r.reason);
        await load().catch(() => {});
        UI.redraw();
        return draw();
      }
    } catch (e) {
      busy = false;
      msg = t('shop.failed');
      return draw();
    }
    // never buy under a RevenueCat user that is not this account
    if (!await link()) {
      busy = false;
      msg = t('shop.failed');
      return draw();
    }
    try {
      await plug().purchaseStoreProduct({ product: product });
    } catch (e) {
      busy = false;
      // Ask to Buy: the parent has to approve, and the webhook credits the tokens then
      if (String(e && (e.code || (e.data && e.data.code))) === '20') msg = t(Catalog.chipsOf(product) ? 'shop.pendingChips' : product === Catalog.VIP ? 'shop.pendingVip' : product === Catalog.PASS ? 'shop.pendingPass' : 'shop.pending');
      else if (!cancelled(e)) msg = t('shop.failed');
      return draw();
    }
    try {
      await reconcile();
      Live.say(said());
    } catch (e) {
      msg = t('shop.late');
    }
    busy = false;
    UI.redraw();
    draw();
  }

  // the season pass, bought from the Today sheet through the same sheet and checks; msg is what the shop would show
  async function buyPass(draw) {
    const p = await season();
    if (!p) return '';
    await buy(p, draw, () => t('ps.held'));
    return msg;
  }

  const buyPack = (n, draw) => buy(prices[Catalog.product(n)], draw, () => t('shop.added', { n: n }));

  async function restore(draw) {
    if (guest()) return UI.sign('shop', draw);
    busy = true;
    msg = '';
    draw();
    try {
      if (!await link()) throw new Error('rc');
      await plug().restorePurchases();
      await reconcile();
      msg = t('shop.vip.restored');
    } catch (e) {
      msg = t('shop.failed');
    }
    busy = false;
    UI.redraw();
    draw();
  }

  function ext(href, label, cls) {
    const a = node('a', cls || 'quiet', label);
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener';
    return a;
  }

  // what the subscription is, what it costs and how it ends, as the store's rules for subscriptions ask
  function vipCard(draw) {
    const card = node('div', 'vipc');
    const left = node('div', 'vipl');
    const head = node('h3', '', t('shop.vip.name'));
    head.prepend(node('span', 'vipb', 'VIP'));
    left.appendChild(head);
    const list = node('ul', 'vipp');
    for (const k of ['badge', 'frame', 'items']) list.appendChild(node('li', '', t('shop.vip.' + k)));
    list.appendChild(node('li', '', t('shop.vip.monthly', { n: Catalog.VIP_TOKENS })));
    if (state.vipChips && state.vipChips.open) list.appendChild(node('li', '', t('shop.vip.chips', { n: fmt(40000) })));
    list.appendChild(node('li', '', t('shop.vip.pass')));
    left.appendChild(list);
    card.appendChild(left);

    const right = node('div', 'vipr');
    const active = !!state.vipUntil;
    const p = vipProduct;
    if (active) right.appendChild(node('b', 'vipu', t('shop.vip.until', { date: new Date(state.vipUntil).toLocaleDateString(I18n.loc(), { dateStyle: 'medium' }) })));
    else if (p) {
      right.appendChild(node('b', 'vipu', t('shop.vip.per', { price: p.priceString })));
      right.appendChild(node('span', 'vipn', t('shop.vip.length')));
    }
    const row = node('div', 'ibt');
    if (!live()) right.appendChild(note(t(platform() === 'android' ? 'shop.android' : 'shop.vip.web')));
    else {
      if (!active) {
        const b = button('primary', t('shop.vip.subscribe'), () => buy(p, draw, () => t('shop.vip.on')));
        b.disabled = !p || busy || guest();
        row.appendChild(b);
      } else row.appendChild(ext('https://apps.apple.com/account/subscriptions', t('shop.vip.manage'), 'btn quiet'));
      const r = button('quiet', t('shop.vip.restore'), () => restore(draw));
      r.disabled = busy || guest();
      row.appendChild(r);
    }
    right.appendChild(row);
    if (guest()) right.appendChild(note(t('shop.guest')));
    if (live() && !active) right.appendChild(node('p', 'viplg', t('shop.vip.renew')));
    if (live()) {
      const lk = node('div', 'viplk');
      lk.appendChild(ext('https://www.apple.com/legal/internet-services/itunes/dev/stdeula/', t('shop.vip.terms')));
      lk.appendChild(ext(I18n.legal('terms'), t('set.terms')));
      lk.appendChild(ext(I18n.legal('privacy'), t('set.privacy')));
      right.appendChild(lk);
    }
    card.appendChild(right);
    return card;
  }

  // the month's limited items, with the day the sale ends
  function limited(items, draw) {
    const box = node('div', 'lim');
    box.appendChild(node('h3', '', t('lim.title')));
    const grid = node('div', 'sgrid');
    for (const item of items) grid.appendChild(itemTile(item, draw));
    box.appendChild(grid);
    const end = new Date(state.monthly.until - 1).toLocaleDateString(I18n.loc(), { day: 'numeric', month: 'long', timeZone: 'UTC' });
    box.appendChild(note(t('lim.until', { date: end })));
    return box;
  }

  function note(text) {
    return node('p', 'note', text);
  }

  function open(done) {
    const body = node('div', 'shop');
    ask = '';
    msg = '';
    tab = '';
    const h = Sheet.open({ kind: 'bottom', tall: true, title: t('shop.title'), body: body, onClose: done, actions: [{ label: t('close'), kind: 'primary' }] });
    const me = Account.me();

    function draw() {
      if (!document.contains(body)) return;
      const focus = document.activeElement && body.contains(document.activeElement) ? document.activeElement.dataset.k : null;
      body.textContent = '';
      const top = node('div', 'shop-top');
      const bal = node('span', 'shop-bal');
      bal.appendChild(Cards.icon('i-token', 'chip'));
      bal.appendChild(node('b', '', t('shop.count', { n: state ? state.tokens : me.tokens || 0 })));
      top.appendChild(bal);
      if (chipsOn()) {
        // chips less what is owed after a refund, so a debt shows as a negative balance
        const purse = node('span', 'shop-bal');
        purse.appendChild(Cards.icon('i-chip', 'chip'));
        purse.appendChild(node('b', '', fmt(Account.me().chips - (Account.me().debt || 0))));
        top.appendChild(purse);
      }
      const list = node('div', 'tabs sub');
      list.setAttribute('role', 'tablist');
      for (const k of tabs()) {
        const b = node('button', 'tab', t('shop.tab.' + k));
        b.type = 'button';
        b.dataset.k = 'tab' + k;
        b.setAttribute('role', 'tab');
        b.setAttribute('aria-selected', shown() === k);
        b.addEventListener('click', () => { tab = k; ask = ''; msg = ''; draw(); });
        list.appendChild(b);
      }
      top.appendChild(list);
      body.appendChild(top);
      if (msg) {
        const m = note(msg);
        m.setAttribute('role', 'alert');
        body.appendChild(m);
      }
      if (!state) return body.appendChild(note(t('shop.loading')));
      const grid = node('div', 'sgrid');
      const at = shown();
      if (at === 'chips') {
        Age.chips();
        Catalog.CHIPS.forEach((n, i) => grid.appendChild(chipTile(n, i, draw)));
        body.appendChild(grid);
        body.appendChild(Ads.slot('chips', draw));
        body.appendChild(note(t('shop.chipLine')));
        if (!live()) body.appendChild(note(t(platform() === 'android' ? 'shop.android' : 'shop.chipsWeb')));
      } else if (at === 'vip') {
        body.appendChild(vipCard(draw));
        for (const item of Catalog.ITEMS) if (item.vip) grid.appendChild(itemTile(item, draw));
        body.appendChild(grid);
      } else if (at === 'tokens') {
        Catalog.PACKS.forEach((n, i) => grid.appendChild(packTile(n, i, draw)));
        body.appendChild(grid);
        if (guest()) body.appendChild(note(t('shop.guest')));
        if (!live()) body.appendChild(note(t(platform() === 'android' ? 'shop.android' : 'shop.web')));
        body.appendChild(note(t('shop.earn', { n: Catalog.MATCH, cap: Catalog.DAILY, got: state.earned })));
        body.appendChild(note(t('shop.rule')));
      } else {
        // the pass's items are only claimed, so they show once they are owned; a limited item sits in its own section while it is on sale and
        // among the others once it is owned and the month is over
        const now = Catalog.monthly().filter(id => state.monthly && state.monthly.items.includes(id));
        const lim = Catalog.ITEMS.filter(i => i.slot === at && now.includes(i.id));
        if (lim.length) body.appendChild(limited(lim, draw));
        for (const item of Catalog.ITEMS) if (item.slot === at && (!item.pass || has(item.id)) && (!item.month || (has(item.id) && !now.includes(item.id)))) grid.appendChild(itemTile(item, draw));
        body.appendChild(grid);
        if (at === 'emote') body.appendChild(note(t('shop.emoNote')));
      }
      if (focus) {
        const f = body.querySelector('[data-k="' + focus + '"]');
        if (f) f.focus({ preventScroll: true });
      }
    }

    draw();
    load().then(draw, () => {
      msg = t('shop.failed');
      draw();
    });
    if (live()) {
      packs().then(draw, () => {});
      subscription().then(draw, () => {});
      // purchases made earlier that never reached the server are picked up here
      Account.call('POST', '/api/shop/sync').then(s => {
        if (state && s.tokens === state.tokens && s.vipUntil === state.vipUntil) return;
        state = s;
        Account.refresh().then(() => { UI.redraw(); draw(); }, () => {});
      }, () => {});
    }
    if (guest()) UI.sign('shop', draw);
    return h;
  }

  // the extra emotes the player may use at a table
  const emotes = () => Catalog.ITEMS.filter(i => i.emotes && has(i.id)).flatMap(i => i.emotes);

  return { open: open, start: start, season: season, buyPass: buyPass, passEnds: passEnds, collect: collect, chips: () => (state ? Promise.resolve(chipsOn()) : load().then(chipsOn)), vipChips: () => (state ? state.vipChips : null), emotes: emotes, load: load, owned: () => (state ? state.owned.length : 0) };
})();
