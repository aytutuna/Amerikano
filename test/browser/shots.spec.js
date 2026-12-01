const fs = require('fs');
const path = require('path');
const { test, expect, guest, fakeStore, sql, place } = require('./fixtures');

const out = path.join(__dirname, 'out');

// WebKit's screenshots add an inline stylesheet, which the page's policy refuses; the other specs run under the policy
test.use({ bypassCSP: true });
const variants = [
  { name: 'phone', w: 844, h: 390 },
  { name: 'large-text', w: 844, h: 390, scale: 1.3 },
  { name: 'ipad-mini', w: 1133, h: 744 },
  { name: 'ipad-air', w: 1180, h: 820 },
  { name: 'ipad-pro-13', w: 1376, h: 1032 },
];

// visible elements that hold text of their own and have more content than room, and boxes whose text reaches past their edge
function cutOff() {
  const found = [];
  const name = e => e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/\s+/).join('.') : '');
  for (const e of document.querySelectorAll('body *')) {
    const r = e.getBoundingClientRect();
    if (r.width < 3 || r.height < 3 || getComputedStyle(e).visibility === 'hidden') continue;
    if (![...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
    if (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1) {
      found.push({ el: name(e), text: e.textContent.trim().slice(0, 60), scroll: e.scrollWidth + 'x' + e.scrollHeight, box: e.clientWidth + 'x' + e.clientHeight });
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

// rows that are known and explained; each line is "project | variant | screen | element | text"
const baseline = (() => {
  try { return fs.readFileSync(path.join(__dirname, 'cutoff-baseline.txt'), 'utf8').split(/\r?\n/).filter(l => l && !l.startsWith('#')); } catch (e) { return []; }
})();

for (const v of variants) {
  test('Arabic screens, ' + v.name, async ({ page }, info) => {
    await page.setViewportSize({ width: v.w, height: v.h });
    await fakeStore(page);
    await guest(page, 'ar');
    if (v.scale) {
      await page.evaluate(s => document.documentElement.style.setProperty('font-size', 17 * s + 'px', 'important'), v.scale);
      // the stage reads the new size on a resize and then marks the root zoomed
      await expect(async () => {
        await page.evaluate(() => window.dispatchEvent(new Event('resize')));
        expect(await page.locator('html').getAttribute('class')).toContain('zoomed');
      }).toPass();
    }
    const dir = path.join(out, 'shots');
    fs.mkdirSync(dir, { recursive: true });
    const lines = [];
    async function shot(screen) {
      await page.waitForTimeout(600);
      await page.screenshot({ path: path.join(dir, info.project.name + '-' + v.name + '-' + screen + '.png') });
      for (const c of await page.evaluate(cutOff)) lines.push([info.project.name, v.name, screen, c.el, JSON.stringify(c.text), 'content ' + c.scroll, 'box ' + c.box].join(' | '));
    }
    const sheet = async (k, ready) => {
      // in Arabic the top bar runs off the screen, so these buttons cannot be reached by a real click (reported in the cut-off list)
      await page.locator(`[data-k=${k}]`).dispatchEvent('click');
      await expect(page.locator(ready)).toBeVisible();
      await shot(k);
      await page.evaluate(() => Sheet.closeAll());
      await expect(page.locator('.sw')).toHaveCount(0);
    };

    await shot('lobby');
    await sheet('me', '.sw');
    await sheet('set', '.sw');
    await sheet('tokens', '.sw .shop-top');
    // an adult with an account in a place where chips are sold: the Chips tab, and the sheet before a purchase
    const id = await page.evaluate(() => JSON.parse(localStorage.getItem('amerikano.account')).id);
    sql("UPDATE players SET apple = 'test-' || id WHERE id = '" + id + "'");
    place(page, 'CA');
    await page.evaluate(() => Account.refresh());
    await page.locator('[data-k=tokens]').dispatchEvent('click');
    const first = page.locator('.sheet .itile').first();
    await expect(first.locator('.btn.primary')).toBeEnabled();
    await expect(page.locator('.sheet .shop .tab').first()).toHaveAttribute('aria-selected', 'true');
    await shot('chips');
    await first.locator('.btn.primary').dispatchEvent('click');
    await expect(page.locator('.sheet:has(.sale)')).toBeVisible();
    await shot('sale');
    await page.evaluate(() => Sheet.closeAll());
    await expect(page.locator('.sw')).toHaveCount(0);
    await page.click('[data-k=go]');
    await page.click('.sheet .btn.primary');
    await expect(page.locator('#hand .rc').first()).toBeVisible();
    // the first game opens with the task to pick
    await page.locator('.sheet .tk').first().click();
    await expect(page.locator('.sw')).toHaveCount(0);
    await shot('table');
    // an online table the player does not touch: the banner that says the seat is being played for them
    await page.evaluate(() => App.leave(false));
    // a quick play can be refused for a moment while the lobby loads, so the click is tried again until the table shows
    await expect(async () => {
      if (!await page.locator('#game').isVisible()) await page.click('[data-k=quick]');
      await expect(page.locator('#game')).toBeVisible({ timeout: 15000 });
    }).toPass({ timeout: 60000 });
    await expect(page.locator('#idle')).toBeVisible({ timeout: 90000 });
    await shot('away');

    fs.appendFileSync(path.join(out, 'cutoff.txt'), lines.map(l => l + '\n').join(''));
    expect(await page.locator('html').getAttribute('class')).toContain('rtl');
    const key = l => l.split(' | ').slice(0, 4).join(' | ');
    expect(lines.filter(l => !baseline.some(b => key(b) === key(l))), 'text that does not fit').toEqual([]);
  });
}

// an iPhone 17 in landscape: 874 x 402 with the home bar and the camera housing taken off the stage
async function iphone17(page, scale) {
  await page.setViewportSize({ width: 874, height: 402 });
  await fakeStore(page);
  await guest(page, 'en');
  await page.evaluate(() => {
    const s = document.documentElement.style;
    s.setProperty('--safe-area-inset-left', '62px');
    s.setProperty('--safe-area-inset-right', '62px');
    s.setProperty('--safe-area-inset-bottom', '21px');
  });
  if (scale !== 1) {
    await page.evaluate(k => document.documentElement.style.setProperty('font-size', 17 * k + 'px', 'important'), scale);
    await expect(async () => {
      await page.evaluate(() => window.dispatchEvent(new Event('resize')));
      expect(await page.evaluate(() => Math.round(parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--tz')) * 100))).toBe(Math.round(scale * 100));
    }).toPass();
  }
  await expect(async () => {
    expect(await page.evaluate(() => Math.round(Stage.u * 100))).toBeLessThan(90);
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

for (const scale of [1, 1.2, 1.3]) {
  test('nothing a player reads is under 12px on an iPhone 17, text at ' + scale, async ({ page }) => {
    await iphone17(page, scale);
    const seen = {};
    const check = async screen => { await page.waitForTimeout(400); seen[screen] = await page.evaluate(small); };
    const sheet = async (k, ready, screen) => {
      await page.locator(`[data-k=${k}]`).dispatchEvent('click');
      await expect(page.locator(ready)).toBeVisible();
      await check(screen || k);
      await page.evaluate(() => Sheet.closeAll());
      await expect(page.locator('.sw')).toHaveCount(0);
    };
    await check('lobby');
    await sheet('me', '.sw', 'profile');
    await sheet('set', '.sw', 'settings');
    const id = await page.evaluate(() => JSON.parse(localStorage.getItem('amerikano.account')).id);
    sql("UPDATE players SET apple = 'test-' || id WHERE id = '" + id + "'");
    place(page, 'CA');
    await page.evaluate(() => Account.refresh().then(() => UI.redraw()));
    await check('lobby, signed in');
    await page.locator('[data-k=tokens]').dispatchEvent('click');
    // the Chips tab with every pack drawn and buyable, not the Tokens tab or a half-drawn shop
    await expect(page.locator('.sheet .shop .tab').first()).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.sheet .itile')).toHaveCount(7);
    await expect(page.locator('.sheet .itile').first().locator('.btn.primary')).toBeEnabled();
    if (scale === 1) {
      // the adults line under the packs is the last thing in the sheet and shows without scrolling
      expect(await page.evaluate(() => { const b = document.querySelector('.sheet .sh-body'); return b.scrollHeight - b.clientHeight; }), 'the Chips tab scrolls').toBeLessThanOrEqual(1);
    }
    await check('shop chips');
    await page.evaluate(() => Sheet.closeAll());
    await expect(page.locator('.sw')).toHaveCount(0);
    await page.click('[data-k=go]');
    await page.click('.sheet .btn.primary');
    await expect(page.locator('#hand .rc').first()).toBeVisible();
    await check('task picker');
    await page.locator('.sheet .tk').first().click();
    await expect(page.locator('.sw')).toHaveCount(0);
    await check('table');
    expect(seen, 'text under 12px').toEqual({ lobby: [], profile: [], settings: [], 'lobby, signed in': [], 'shop chips': [], 'task picker': [], table: [] });
  });
}

for (const scale of [1, 1.2, 1.3]) test('the iPhone 17 lobby and table keep their parts apart, text at ' + scale, async ({ page }) => {
  await iphone17(page, scale);
  // the top bar ends inside the stage
  const edge = await page.evaluate(() => document.querySelector('[data-k=set]').getBoundingClientRect().right - document.getElementById('stage').getBoundingClientRect().right);
  expect(edge, 'the top bar runs past the stage').toBeLessThanOrEqual(0);
  await page.click('[data-k=go]');
  await page.click('.sheet .btn.primary');
  await expect(page.locator('#hand .rc').first()).toBeVisible();
  // the task picker leaves the top bar and its buttons uncovered
  const bar = await page.evaluate(() => {
    const sheet = document.querySelector('.sw.tasks .sheet').getBoundingClientRect();
    return ['#menu', '#hudr'].map(q => document.querySelector(q).getBoundingClientRect().bottom <= sheet.top + 1);
  });
  expect(bar, 'the task picker covers the top bar').toEqual([true, true]);
  await page.locator('.sheet .tk').first().click();
  await expect(page.locator('.sw')).toHaveCount(0);
  await expect(page.locator('#status')).not.toBeEmpty();
  const hit = await page.evaluate(() => {
    const box = q => { const e = document.querySelector(q); const r = e && e.getBoundingClientRect(); return r && r.width ? r : null; };
    const meet = (a, b) => a && b && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    const stage = box('#stage');
    const out = [];
    const status = box('#status');
    for (const q of ['#piles', '.lip']) if (meet(status, box(q))) out.push('status over ' + q);
    // the kilim stripe along the foot of the felt
    const kil = box('.kil');
    if (status && kil && status.bottom > kil.top) out.push('status on the stripe');
    for (const e of document.querySelectorAll('.seat .si')) {
      const r = e.getBoundingClientRect();
      if (r.left < stage.left - 0.5 || r.right > stage.right + 0.5) out.push('plate outside the stage ' + e.textContent.slice(0, 20));
    }
    return out;
  });
  expect(hit).toEqual([]);
});

test('melds of two opened players keep full size on an iPhone 17 and fit at 844 x 390', async ({ page }) => {
  await iphone17(page, 1);
  await page.click('[data-k=go]');
  await page.click('.sheet .btn.primary');
  await expect(page.locator('#hand .rc').first()).toBeVisible();
  await page.locator('.sheet .tk').first().click();
  await expect(page.locator('.sw')).toHaveCount(0);
  // a meld of four cards for each of two players, laid straight into the game
  await page.evaluate(() => {
    const st = App.state();
    let n = 0;
    for (const owner of [1, 2]) {
      for (let k = 0; k < 1; k++) {
        const cards = [];
        for (let i = 0; i < 4; i++) cards.push(Game.CARDS[n++]);
        st.melds.push({ id: st.mid++, t: 'set', cards: cards, owner: owner });
      }
    }
    const id = st.players[0].hand[0].id;
    App.tapCard(id);
    App.tapCard(id);
  });
  const sizes = () => page.evaluate(() => {
    const box = document.getElementById('melds');
    return { card: Math.round(document.querySelector('.meld .mc').getBoundingClientRect().width), u: Stage.u, fits: box.scrollHeight <= box.clientHeight + 1 };
  });
  let m = await sizes();
  expect(m.fits, 'melds scroll on an iPhone 17').toBe(true);
  expect(m.card, 'meld card width on an iPhone 17').toBeGreaterThanOrEqual(Math.round(38 * m.u) - 1);
  await page.setViewportSize({ width: 844, height: 390 });
  await page.evaluate(() => {
    for (const k of ['left', 'right', 'bottom']) document.documentElement.style.removeProperty('--safe-area-inset-' + k);
    window.dispatchEvent(new Event('resize'));
  });
  await page.evaluate(() => { const id = App.state().players[0].hand[0].id; App.tapCard(id); App.tapCard(id); });
  m = await sizes();
  expect(m.fits, 'melds scroll at 844 x 390').toBe(true);
});
