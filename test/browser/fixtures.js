const base = require('@playwright/test');
const path = require('path');
const { execFileSync } = require('child_process');

// Console errors that are known and harmless, matched against the message and the address it came from.
const allowed = [
  // the shop asks the server to sync right after its sheet opened, gets 429 and the app waits out the gap on purpose
  /429.*\/api\/shop\/sync/,
  // a date that is too young locks the account, and the next profile read is refused
  /403.*\/api\/(born|me)$/,
  // a link that finds the identity on another account is answered with a conflict on purpose
  /409.*\/api\/(apple|google)\/link$/,
  // the admin spec tries a wrong key first
  /401.*\/admin\/api\//,
  // a wrong deletion code, an empty order
  /40[03].*\/admin\/api\/(delete|order)$/,
  // the deletion page is told there is no account for a sign-in
  /404.*\/api\/apple$/,
  // the site spec asks for addresses that do not exist
  /404.*\/(no\/such\/page|missing|t\/ABCD)$/,
];

let ips = Math.floor(Math.random() * 15000);

const test = base.test.extend({
  page: async ({ page }, use) => {
    // the test server reads the place of a call from headers, which a browser cannot send; place() sets them on every call of the page
    await page.route('**/api/**', route => {
      const h = Object.assign({}, route.request().headers());
      if (page.place) {
        h['x-country'] = page.place.country;
        if (page.place.state) h['x-region'] = page.place.state;
      }
      return route.fallback({ headers: h });
    });
    // the server lets one address make three guests a minute, so each guest comes from its own address, as in the server suite
    await page.route('**/api/guest', route => route.continue({ headers: Object.assign({}, route.request().headers(), { 'cf-connecting-ip': '10.1.' + Math.floor(++ips / 250) + '.' + (ips % 250) }) }));
    const errors = [];
    // WebKit reports a request that a reload or a closing page cut off as a page error naming access control checks;
    // a real CORS fault fails every request and shows in Chromium's console, which is still checked
    page.on('pageerror', e => { if (!/due to access control checks\.$/.test(e.message)) errors.push('page error: ' + e.message); });
    page.on('console', m => {
      if (m.type() === 'error' && !allowed.some(re => re.test(m.text() + ' ' + m.location().url))) errors.push('console: ' + m.text() + ' ' + JSON.stringify(m.location()));
    });
    await page.addInitScript(() => {
      localStorage.setItem('amerikano.settings', JSON.stringify({ lang: 'en', speed: 'fast' }));
    });
    await use(page);
    base.expect(errors, 'errors in the page').toEqual([]);
  },
});

// where the page's calls come from, as a country and an optional US state code
function place(page, country, state) {
  page.place = { country: country, state: state };
}

// the date of birth the sign-in page asks for: nothing is preset, so each part is picked and the date confirmed
async function pickBorn(page, iso) {
  const [y, m, d] = (iso || '1990-01-15').split('-').map(Number);
  await page.selectOption('[data-k=born-y]', String(y));
  await page.selectOption('[data-k=born-m]', String(m));
  await page.selectOption('[data-k=born-d]', String(d));
  await page.click('[data-k=born-yes]');
}

// the sign-in page, then a guest account, then the lobby with the server connected
async function guest(page, lang) {
  if (lang) await page.addInitScript(l => localStorage.setItem('amerikano.settings', JSON.stringify({ lang: l, speed: 'fast' })), lang);
  await page.goto(process.env.AMK_WEB + '/');
  await pickBorn(page);
  await page.click('[data-k=guest]');
  await page.waitForSelector('[data-k=quick]');
}

// the season key of a day, as the pass keeps it: 202612
const season = (t = Date.now()) => { const d = new Date(t); return d.getUTCFullYear() * 100 + d.getUTCMonth() + 1; };

// a statement straight into the test database
function sql(q) {
  const wrangler = path.join(__dirname, '../../server/node_modules/wrangler/bin/wrangler.js');
  // wrangler now and then dies on a busy machine; a statement that is really wrong fails the same way each time
  for (let i = 0; ; i++) {
    try {
      execFileSync(process.execPath, [wrangler, 'd1', 'execute', 'amerikano', '--local', '--persist-to', process.env.AMK_PERSIST, '--command', q], { cwd: path.join(__dirname, '../../server'), stdio: 'ignore', timeout: 60000 });
      return;
    } catch (e) {
      if (i === 2) throw e;
    }
  }
}

// Gives the page's account an Apple identity and a level straight in the test database; the cups and the larger tables are not for guests.
async function signedIn(page, level, more) {
  const id = await page.evaluate(() => JSON.parse(localStorage.getItem('amerikano.account')).id);
  sql("UPDATE players SET apple = 'test-' || id, level = " + (level || 1) + (more || '') + " WHERE id = '" + id + "'");
  await page.reload();
  await page.waitForSelector('[data-k=quick]');
}

// A store that answers like RevenueCat on an iPhone. A purchase is credited the way RevenueCat's webhook would.
async function fakeStore(page) {
  await page.exposeFunction('amkBuy', async product => {
    const id = await page.evaluate(() => JSON.parse(localStorage.getItem('amerikano.account')).id);
    const r = await fetch(process.env.AMK_API + '/api/rc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: process.env.AMK_HOOK },
      body: JSON.stringify({ event: { type: 'NON_RENEWING_PURCHASE', app_user_id: id, product_id: product, transaction_id: 'tx-' + id + '-' + Date.now(), environment: 'SANDBOX' } }),
    });
    if (!r.ok) throw new Error('webhook ' + r.status);
  });
  await page.addInitScript(() => {
    const usd = { 80: '0.99', 500: '4.99', 1200: '9.99', 2500: '19.99', 6500: '49.99', 14000: '99.99', 30000: '199.99', 8000: '0.99', 50000: '4.99', 120000: '9.99', 250000: '19.99', 650000: '49.99', 1400000: '99.99', 3000000: '199.99' };
    const price = i => usd[i.split('.').pop()] || '4.99';
    window.Capacitor = { getPlatform: () => 'ios', Plugins: { Purchases: {
      configure: async () => ({}), logIn: async () => ({}), restorePurchases: async () => ({}),
      purchaseStoreProduct: async o => { await window.amkBuy(o.product.identifier); return {}; },
      getProducts: async o => ({ products: o.productIdentifiers.map(i => ({ identifier: i, price: Number(price(i)), priceString: '$' + price(i) })) }),
    } } };
  });
}

// the sheet shown before every purchase: read, then confirmed
async function confirmSale(page) {
  const sale = page.locator('.sheet:has(.sale)');
  await base.expect(sale).toBeVisible();
  await sale.locator('.sh-acts .btn.primary').click();
}

// what the specs read off the screen, and the iPhone 17 landscape stage
// visible elements that hold text of their own and have more content than room, and boxes whose text reaches past their edge
function cutOff() {
  const found = [];
  const name = e => e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/\s+/).join('.') : '');
  for (const e of document.querySelectorAll('body *')) {
    const r = e.getBoundingClientRect();
    if (r.width < 3 || r.height < 3 || getComputedStyle(e).visibility === 'hidden') continue;
    if (![...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
    if (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1) {
      found.push({ el: name(e), in: e.closest('.ach') ? 'ach' : '', text: e.textContent.trim().slice(0, 60), scroll: e.scrollWidth + 'x' + e.scrollHeight, box: e.clientWidth + 'x' + e.clientHeight });
    }
  }
  // a card or button whose wording runs out of it
  for (const b of document.querySelectorAll('.room, .btn, .tab, .pill, .me, .tk, .itile')) {
    const r = b.getBoundingClientRect();
    if (r.width < 3 || getComputedStyle(b).visibility === 'hidden' || b.closest('[hidden]')) continue;
    for (const c of b.querySelectorAll('b, i, span, p')) {
      if (c.classList.contains('lock') || ![...c.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
      const q = c.getBoundingClientRect();
      if (q.width < 3 || getComputedStyle(c).display === 'none') continue;
      if (q.top < r.top - 1 || q.bottom > r.bottom + 1 || q.left < r.left - 1 || q.right > r.right + 1) {
        found.push({ el: name(b) + ' > ' + name(c), text: c.textContent.trim().slice(0, 60), scroll: Math.round(q.width) + 'x' + Math.round(q.height), box: Math.round(r.width) + 'x' + Math.round(r.height) });
      }
    }
  }
  return found;
}

// the home bar and the camera housing; a reload drops them, so a test that reloads sets them again
async function insets(page, short) {
  if (short) return;
  await page.evaluate(() => {
    const s = document.documentElement.style;
    s.setProperty('--safe-area-inset-left', '62px');
    s.setProperty('--safe-area-inset-right', '62px');
    s.setProperty('--safe-area-inset-bottom', '21px');
  });
  await base.expect(async () => {
    base.expect(await page.evaluate(() => Math.round(Stage.u * 100))).toBe(89);
  }).toPass();
}

// an iPhone 17 in landscape: 874 x 402 with the home bar and the camera housing taken off the stage
async function iphone17(page, scale, lang, short) {
  await page.setViewportSize(short ? { width: 844, height: 390 } : { width: 874, height: 402 });
  await fakeStore(page);
  await guest(page, lang || 'en');
  await insets(page, short);
  if (scale !== 1) {
    await page.evaluate(k => document.documentElement.style.setProperty('font-size', 17 * k + 'px', 'important'), scale);
    await base.expect(async () => {
      await page.evaluate(() => window.dispatchEvent(new Event('resize')));
      base.expect(await page.evaluate(() => Math.round(parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--tz')) * 100))).toBe(Math.round(scale * 100));
    }).toPass();
  }
  await base.expect(async () => {
    base.expect(await page.evaluate(() => Math.round(Stage.u * 100))).toBe(short ? 100 : 89);
  }).toPass();
}

// elements that hold text of their own, form controls and the text drawn by ::before and ::after, under 12px
function small() {
  const found = [];
  const note = (e, px, what) => found.push(e.tagName.toLowerCase() + '.' + e.className + ' ' + px.toFixed(1) + 'px ' + JSON.stringify(what.trim().slice(0, 40)));
  for (const e of document.querySelectorAll('body *')) {
    const r = e.getBoundingClientRect();
    if (r.width < 3 || r.height < 3 || getComputedStyle(e).visibility === 'hidden') continue;
    if ([...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) {
      const px = parseFloat(getComputedStyle(e).fontSize);
      if (px < 12) note(e, px, e.textContent);
    }
    if (/^(input|select|textarea)$/i.test(e.tagName) && e.type !== 'checkbox' && e.type !== 'radio') {
      const px = parseFloat(getComputedStyle(e).fontSize);
      if (px < 12) note(e, px, e.tagName);
    }
    for (const p of ['::before', '::after']) {
      const c = getComputedStyle(e, p);
      const text = c.content.replace(/^"|"$/g, '');
      if (c.content === 'none' || c.content === 'normal' || !text) continue;
      const px = parseFloat(c.fontSize);
      if (px < 12) note(e, px, p + ' ' + text);
    }
  }
  return found;
}

function cutLabels() {
  const out = [];
  for (const e of document.querySelectorAll('button, .btn, .tab, .opt .face, .pill')) {
    const r = e.getBoundingClientRect();
    if (r.width < 3 || getComputedStyle(e).visibility === 'hidden') continue;
    for (const c of [e, ...e.querySelectorAll('span:not(.sr), b, i')]) {
      const s = getComputedStyle(c);
      if (c.scrollWidth > c.clientWidth + 1 && (s.overflow !== 'visible' || s.textOverflow === 'ellipsis') && c.clientWidth) out.push(c.tagName.toLowerCase() + '.' + c.className + ' ' + JSON.stringify(c.textContent.trim().slice(0, 30)));
    }
  }
  return out;
}

// A group of this week with the account in it and 14 computer players around it, one unranked: Silver, 15 ranked, so the cut lines show.
// The account is third from the middle, a computer player holds last week's badge, and every row is a player the server knows.
function seedLeague(id) {
  const week = Math.floor((Date.now() - 4 * 86400000) / (7 * 86400000));
  const g = 1000000 + Math.floor(Math.random() * 1000000);
  const tag = Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0');
  const ids = Array.from({ length: 14 }, (_, i) => 'cc' + tag + String(i).padStart(22, '0'));
  sql('INSERT INTO personas (id, name_seed, avatar, level, xp, games, wins, chips, topup, busy_at, created) VALUES ' + ids.map((p, i) => "('" + p + "', " + (100 + i) + ", '1,1,1,0', " + (3 + i) + ', 300, 9, 3, 5000, 0, ' + Date.now() + ', 5)').join(', '));
  sql('INSERT INTO league_group (id, week, tier, cap, humans, closed, test) VALUES (' + g + ', ' + week + ', 1, 16, 1, 0, 0)');
  sql('INSERT INTO league_member (group_id, week, who, fake, xp, matches, last_at) VALUES (' + g + ', ' + week + ", '" + id + "', 0, 850, 6, 1), " + ids.map((p, i) => '(' + g + ', ' + week + ", '" + p + "', 1, " + (i === 13 ? 90 : 1500 - i * 100) + ', ' + (i === 13 ? 3 : 6) + ', 2)').join(', '));
  sql("INSERT OR IGNORE INTO league_badge (who, week, tier, place) VALUES ('" + ids[0] + "', " + (week - 1) + ', 1, 1)');
}

module.exports = { test, expect: base.expect, seedLeague, season, guest, pickBorn, signedIn, fakeStore, confirmSale, sql, place, iphone17, insets, small, cutLabels, cutOff };
