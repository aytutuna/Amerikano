const Catalog = require('../../www/js/catalog.js');
const { test, expect, guest, signedIn, fakeStore, confirmSale, sql, place } = require('./fixtures');

const idOf = page => page.evaluate(() => JSON.parse(localStorage.getItem('amerikano.account')).id);

// an adult with an account, in a place where chips are sold
async function adult(page) {
  await guest(page);
  await signedIn(page, 1);
  const id = await idOf(page);
  place(page, 'CA');
  await page.reload();
  await page.waitForSelector('[data-k=quick]');
  return id;
}

const tabs = page => page.locator('.sheet .shop .tab');

test('an adult sees the Chips tab first, with the line, and a pack is bought only after the sheet', async ({ page }) => {
  await fakeStore(page);
  const id = await adult(page);
  await page.click('[data-k=tokens]');
  await expect(tabs(page).first()).toHaveText('Chips');
  await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.sheet .itile')).toHaveCount(7);
  await expect(page.locator('.sheet .shop')).toContainText('For adults. Chips are play money: they cannot be cashed out and nothing here can be won.');
  const first = page.locator('.sheet .itile').first();
  await expect(first).toContainText('8,000 chips');
  await expect(first.locator('.btn.primary')).toBeEnabled();
  await first.locator('.btn.primary').click();
  const sale = page.locator('.sheet:has(.sale)');
  await expect(sale).toBeVisible();
  await expect(sale).toContainText('You are buying 8,000 chips for $0.99');
  await expect(sale).toContainText('Confirming the order obliges you to pay.');
  await expect(sale).toContainText('Once it has arrived, your right to withdraw from the purchase ends.');
  await expect(sale).toContainText('A refund takes the chips back.');
  await expect(sale).toContainText('In Turkey you can also apply to the consumer arbitration committee.');
  await expect(sale).toContainText('Seller: Alazy Inc., 99 Earl St, Kingston, ON K7L 2G8, support@alazy.app');
  await expect(sale.getByRole('link', { name: 'Preliminary information form' })).toHaveAttribute('href', /\/legal\/sales\.html#info$/);
  await expect(sale.getByRole('link', { name: 'Distance sales contract' })).toHaveAttribute('href', /\/legal\/sales\.html#contract$/);
  // Cancel buys nothing
  await sale.locator('.sh-acts .btn.quiet').click();
  await expect(sale).toHaveCount(0);
  expect((await page.evaluate(() => Account.call('GET', '/api/me'))).chips).toBe(5000);
  await first.locator('.btn.primary').click();
  await confirmSale(page);
  await expect.poll(async () => (await page.evaluate(() => Account.call('GET', '/api/me'))).chips, { timeout: 40000 }).toBe(13000);
  expect(id).toBeTruthy();
});

test('the chip balance opens the chip packs where they are sold, and the profile where they are not', async ({ page }) => {
  await fakeStore(page);
  await guest(page);
  await page.click('[data-k=chips]');
  await expect(page.locator('.sheet .prof')).toBeVisible();
  await page.evaluate(() => Sheet.closeAll());
  await signedIn(page, 1);
  place(page, 'CA');
  // the shop's state is held back, as on a slow start: a tap before it arrives waits for it instead of opening the profile
  let release;
  const held = new Promise(r => { release = r; });
  await page.route(/\/api\/shop$/, async route => {
    if (route.request().method() === 'GET') await held;
    await route.fallback();
  });
  await page.reload();
  await page.waitForSelector('[data-k=quick]');
  await page.click('[data-k=chips]');
  await page.waitForTimeout(300);
  await expect(page.locator('.sheet .prof')).toHaveCount(0);
  release();
  await expect(tabs(page).first()).toHaveText('Chips');
  await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true');
});

test('the sheet comes before a token pack and before VIP, and says what a refund does to them', async ({ page }) => {
  await fakeStore(page);
  await adult(page);
  await page.click('[data-k=tokens]');
  await page.click('[data-k=tabtokens]');
  const tile = page.locator('.sheet .itile').nth(1);
  await expect(tile.locator('.btn.primary')).toBeEnabled();
  await tile.locator('.btn.primary').click();
  const sale = page.locator('.sheet:has(.sale)');
  await expect(sale).toContainText('You are buying 500 tokens for $4.99');
  await expect(sale).toContainText('tokens you still hold are removed and VIP ends');
  await expect(sale).not.toContainText('A refund takes the chips back.');
  await expect(sale.getByRole('link', { name: 'Distance sales contract' })).toBeVisible();
  await sale.locator('.sh-acts .btn.quiet').click();
  expect((await page.evaluate(() => Account.call('GET', '/api/shop'))).tokens).toBe(0);
  await page.click('[data-k=tabvip]');
  const sub = page.locator('.sheet .vipr .btn.primary');
  await expect(sub).toBeEnabled();
  await sub.click();
  await expect(sale).toContainText('Amerikano VIP');
  await sale.locator('.sh-acts .btn.quiet').click();
});

test('no Chips tab for a guest, a minor or a Kentucky session', async ({ page }) => {
  await fakeStore(page);
  await guest(page);
  await page.click('[data-k=tokens]');
  await expect(page.locator('.sheet .shop .tab').first()).toHaveText('VIP');
  await expect(tabs(page).filter({ hasText: /^Chips$/ })).toHaveCount(0);
  await page.evaluate(() => Sheet.closeAll());

  await signedIn(page, 1);
  const id = await idOf(page);
  // the admin spec empties the list, so it is put back the way the migration leaves it
  sql("INSERT OR REPLACE INTO settings (key, value) VALUES ('chipsoff', 'US-WA,US-KY')");
  place(page, 'US', 'KY');
  await page.reload();
  await page.waitForSelector('[data-k=quick]');
  await page.click('[data-k=tokens]');
  await expect(page.locator('.sheet .shop .tab').first()).toHaveText('VIP');
  await expect(tabs(page).filter({ hasText: /^Chips$/ })).toHaveCount(0);
  await page.evaluate(() => Sheet.closeAll());

  const born = new Date(Date.now() - 15 * 365.25 * 86400000).toISOString().slice(0, 10);
  place(page, 'CA');
  sql("UPDATE players SET born = '" + born + "' WHERE id = '" + id + "'");
  await page.reload();
  await page.waitForSelector('[data-k=quick]');
  await page.click('[data-k=tokens]');
  await expect(page.locator('.sheet .shop .tab').first()).toHaveText('VIP');
  await expect(tabs(page).filter({ hasText: /^Chips$/ })).toHaveCount(0);
});

test('a debt after a refund shows as a negative balance in the lobby, the profile and the shop', async ({ page }) => {
  await fakeStore(page);
  const id = await adult(page);
  sql("UPDATE players SET chips = 0, debt = 300 WHERE id = '" + id + "'");
  await page.reload();
  await page.waitForSelector('[data-k=quick]');
  await expect(page.locator('[data-k=chips]')).toContainText('-300');
  await page.click('[data-k=tokens]');
  await expect(page.locator('.sheet .shop-top')).toContainText('-300');
  await page.evaluate(() => Sheet.closeAll());
  await page.click('[data-k=me]');
  await expect(page.locator('.sheet dl.stats')).toContainText('-300');
});

// the app's age plugin, as the system answers it
async function ageStore(page, required) {
  await page.addInitScript(r => {
    window.__ages = 0;
    window.Capacitor.isNativePlatform = () => true;
    window.Capacitor.Plugins.Age = { required: async () => ({ required: r }), ask: async () => { window.__ages++; return { range: 'adult', source: 'test' }; } };
  }, required);
}

test('the age question waits for the Chips tab unless the system requires it at the start', async ({ page }) => {
  await fakeStore(page);
  await ageStore(page, false);
  await adult(page);
  await page.evaluate(() => Age.start());
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => localStorage.getItem('amerikano.ageAsked'))).toBeNull();
  await page.click('[data-k=tokens]');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('amerikano.ageAsked'))).not.toBeNull();
});

test('the age question is asked at the first start where the system requires it', async ({ page }) => {
  await fakeStore(page);
  await ageStore(page, true);
  await adult(page);
  await page.evaluate(() => Age.start());
  await expect.poll(() => page.evaluate(() => localStorage.getItem('amerikano.ageAsked'))).not.toBeNull();
});

test('a refused chip pack bought through Apple tells the buyer how to ask for a refund, once', async ({ page }) => {
  await fakeStore(page);
  const id = await adult(page);
  const born = new Date(Date.now() - 15 * 365.25 * 86400000).toISOString().slice(0, 10);
  sql("UPDATE players SET born = '" + born + "' WHERE id = '" + id + "'");
  const r = await fetch(process.env.AMK_API + '/api/rc', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: process.env.AMK_HOOK },
    body: JSON.stringify({ event: { type: 'NON_RENEWING_PURCHASE', app_user_id: id, product_id: 'com.aytutuna.amerikano.chips.8000', transaction_id: 'ask-' + id, environment: 'PRODUCTION', store: 'APP_STORE' } }),
  });
  expect(r.ok).toBeTruthy();
  // a notice whose answer is cut off by the reload comes back on purpose, so the reload waits for it
  const told = page.waitForResponse(res => res.url().endsWith('/api/shop/told'));
  await page.reload();
  await expect(page.locator('.sheet')).toContainText('reportaproblem.apple.com');
  await told;
  await page.reload();
  await page.waitForSelector('[data-k=quick]');
  await page.waitForTimeout(1000);
  await expect(page.locator('.sheet')).toHaveCount(0);
});

test("this month's limited items sit at the top of the frame and card back tabs and are bought with tokens", async ({ page }) => {
  test.skip(!Catalog.monthly().length, 'nothing is limited this month');
  await fakeStore(page);
  const id = await adult(page);
  sql("UPDATE players SET tokens = 2000 WHERE id = '" + id + "'");
  await page.click('[data-k=tokens]');
  await page.click('[data-k=tabframe]');
  const lim = page.locator('.sheet .lim');
  await expect(lim.locator('h3')).toHaveText('This month');
  await expect(lim.locator('.itile')).toHaveCount(1);
  const end = await page.evaluate(() => new Date(Catalog.monthEnd(Date.now()) - 1).toLocaleDateString(I18n.loc(), { day: 'numeric', month: 'long', timeZone: 'UTC' }));
  await expect(lim).toContainText('Until ' + end);
  await expect(lim).not.toContainText(/last chance|left/i);
  await expect(page.locator('.sheet .sgrid .itile', { hasText: 'Plum frame' })).toHaveCount(1);
  await lim.locator('.btn.primary').click();
  await lim.locator('.ibt .btn.primary').click();
  await expect(lim.locator('.itile .btn.plain')).toHaveText('Wear');
  expect((await page.evaluate(() => Account.call('GET', '/api/shop'))).tokens).toBe(1500);
  await page.click('[data-k=tabback]');
  await expect(lim.locator('.itile')).toHaveCount(1);
  await expect(lim.locator('.itile')).toContainText('Plum card back');
  await expect(lim.locator('.itile .price')).toHaveText('750');
  // the switch takes the section and the sale away
  sql("UPDATE settings SET value = '0' WHERE key = 'monthly'");
  try {
    await page.evaluate(() => Sheet.closeAll());
    await page.click('[data-k=tokens]');
    await page.click('[data-k=tabback]');
    await expect(page.locator('.sheet .shop .sgrid').first()).toBeVisible();
    await expect(page.locator('.sheet .lim')).toHaveCount(0);
  } finally {
    sql("UPDATE settings SET value = '1' WHERE key = 'monthly'");
  }
});
