const { test, expect, guest, signedIn, sql } = require('./fixtures');

const idOf = page => page.evaluate(() => JSON.parse(localStorage.getItem('amerikano.account')).id);

test('quick play suggests the highest table the player holds 30 stakes for', async ({ page }) => {
  await guest(page);
  await signedIn(page, 10, ', chips = 80000');
  await expect(page.locator('[data-k=quick]')).toContainText('2,500');
  const id = await idOf(page);
  sql("UPDATE players SET level = 20, chips = 20000 WHERE id = '" + id + "'");
  await page.reload();
  await expect(page.locator('[data-k=quick]')).toContainText('500 table');
  await expect(page.locator('[data-k=quick]')).not.toContainText('2,500');
});

test('the daily card shows seven days with what each pays', async ({ page }) => {
  await guest(page);
  const days = page.locator('.daily .days li');
  await expect(days).toHaveCount(7);
  await expect(days.first().locator('small')).toHaveText('500');
  await expect(days.last().locator('small')).toHaveText('1,700');
  await expect(page.locator('.daily')).toContainText('goes back two days');
});

test('the tournament screen shows 90 percent of the buy-ins and that places 5 to 8 win nothing', async ({ page }) => {
  await guest(page);
  await signedIn(page, 1);
  await page.getByRole('tab', { name: 'Tournaments' }).click();
  await expect(page.locator('[data-k=cup1000]')).toContainText('3,600');
  await page.click('[data-k=cup1000]');
  const prizes = page.locator('.pz li b');
  await expect(prizes).toHaveText(['3,600', '1,800', '1,080', '720']);
  await expect(page.locator('.wt-side')).toContainText('Places 5 to 8 win nothing.');
});

test('a VIP subscriber collects the day\'s chips beside the daily bonus', async ({ page }) => {
  await guest(page);
  await signedIn(page, 1);
  const id = await idOf(page);
  const r = await fetch(process.env.AMK_API + '/api/rc', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: process.env.AMK_HOOK },
    body: JSON.stringify({ event: { type: 'INITIAL_PURCHASE', app_user_id: id, product_id: 'com.aytutuna.amerikano.vip.monthly', transaction_id: 'vip-' + id, original_transaction_id: 'o-vip-' + id, environment: 'SANDBOX', expiration_at_ms: Date.now() + 10 * 86400000 } }),
  });
  expect(r.ok).toBeTruthy();
  // a browser has no country in the test server, so the place is set by hand
  sql("UPDATE players SET country = 'CA' WHERE id = '" + id + "'");
  await page.reload();
  const b = page.locator('[data-k=vipchips]');
  await expect(b).toContainText('VIP chips +');
  await b.click();
  await expect(page.locator('.vipdrop')).toContainText('VIP chips collected today.');
  await expect(b).toHaveCount(0);
});
