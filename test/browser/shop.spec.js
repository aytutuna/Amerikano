const { test, expect, guest, signedIn, fakeStore, confirmSale, sql } = require('./fixtures');

const idOf = page => page.evaluate(() => JSON.parse(localStorage.getItem('amerikano.account')).id);

// an adult with an account, in a place where chips are sold; a browser has no country in the test server, so it is set by hand
async function adult(page) {
  await guest(page);
  await signedIn(page, 1);
  const id = await idOf(page);
  sql("UPDATE players SET country = 'CA' WHERE id = '" + id + "'");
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
  sql("UPDATE players SET country = 'US', state = 'US-KY' WHERE id = '" + id + "'");
  await page.reload();
  await page.waitForSelector('[data-k=quick]');
  await page.click('[data-k=tokens]');
  await expect(page.locator('.sheet .shop .tab').first()).toHaveText('VIP');
  await expect(tabs(page).filter({ hasText: /^Chips$/ })).toHaveCount(0);
  await page.evaluate(() => Sheet.closeAll());

  const born = new Date(Date.now() - 15 * 365.25 * 86400000).toISOString().slice(0, 10);
  sql("UPDATE players SET country = 'CA', state = NULL, born = '" + born + "' WHERE id = '" + id + "'");
  await page.reload();
  await page.waitForSelector('[data-k=quick]');
  await page.click('[data-k=tokens]');
  await expect(page.locator('.sheet .shop .tab').first()).toHaveText('VIP');
  await expect(tabs(page).filter({ hasText: /^Chips$/ })).toHaveCount(0);
});
