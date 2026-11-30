const { test, expect, guest, signedIn, fakeStore, sql, place } = require('./fixtures');

const line = 'Chips are play money: they cannot be cashed out and nothing here can be won.';

// a player under 18 with an account, in a place where chips are sold to adults
async function minor(page) {
  await guest(page);
  await signedIn(page, 1);
  const id = await page.evaluate(() => JSON.parse(localStorage.getItem('amerikano.account')).id);
  const born = new Date(Date.now() - 15 * 365.25 * 86400000).toISOString().slice(0, 10);
  place(page, 'CA');
  sql("UPDATE players SET born = '" + born + "' WHERE id = '" + id + "'");
  await page.reload();
  await page.waitForSelector('[data-k=quick]');
}

test('a minor is offered no chips to buy, and every stake screen carries the no-cash-out line', async ({ page }) => {
  await fakeStore(page);
  await minor(page);
  // the shop has no Chips tab and no word about buying chips
  await page.click('[data-k=tokens]');
  await expect(page.locator('.sheet .shop .tab').filter({ hasText: /^Chips$/ })).toHaveCount(0);
  await expect(page.locator('.sheet .shop')).not.toContainText('8,000 chips');
  await expect(page.locator('.sheet .shop')).not.toContainText('For adults');
  await page.evaluate(() => Sheet.closeAll());
  // the lobby's table cards
  await expect(page.locator('#home .nocash')).toContainText(line);
  await expect(page.locator('#home')).not.toContainText(/buy chips|get chips/i);
  await page.locator('#home .nocash .btn').click();
  await expect(page.locator('.sheet .moves')).toContainText('Chips cannot be traded or sold between players.');
  await expect(page.locator('.sheet .moves')).toContainText('A gift costs chips and nobody receives them.');
  await expect(page.locator('.sheet .moves')).toContainText('At a friend table, chips move between the players seated at that table.');
  await expect(page.locator('.sheet .moves')).toContainText('Tokens never become chips.');
  await page.getByRole('button', { name: 'Close' }).click();
  // the tournaments tab
  await page.click('[data-k=tabcups]');
  await expect(page.locator('#home .nocash')).toContainText(line);
  // the friend table's stake picker
  await page.click('[data-k=tabrooms]');
  await page.click('[data-k=friends]');
  await expect(page.locator('.sheet [data-f=stake]')).toBeVisible();
  await expect(page.locator('.sheet .nocash')).toContainText(line);
  await page.evaluate(() => Sheet.closeAll());
  // the cup screen
  await page.click('[data-k=tabcups]');
  await page.click('[data-k=cup1000]');
  await expect(page.locator('.sheet .cupf .nocash')).toContainText(line);
});

test('the same line is on the stake screens of an adult', async ({ page }) => {
  await fakeStore(page);
  await guest(page);
  await signedIn(page, 1);
  await expect(page.locator('#home .nocash')).toContainText(line);
  await page.click('[data-k=friends]');
  await expect(page.locator('.sheet .nocash')).toContainText(line);
});
