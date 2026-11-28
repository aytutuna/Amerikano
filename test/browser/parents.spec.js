const { test, expect, guest } = require('./fixtures');

// a purchase credited the way RevenueCat's webhook would
async function bought(page, product) {
  const id = await page.evaluate(() => JSON.parse(localStorage.getItem('amerikano.account')).id);
  const r = await fetch(process.env.AMK_API + '/api/rc', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: process.env.AMK_HOOK },
    body: JSON.stringify({ event: { type: 'NON_RENEWING_PURCHASE', app_user_id: id, product_id: product, transaction_id: 'par-' + id, environment: 'SANDBOX' } }),
  });
  expect(r.ok).toBe(true);
}

async function open(page) {
  await page.evaluate(() => UI.settings());
  await page.click('.sheet [data-k=parents]');
}

test('the For parents sheet lists this account\'s purchases', async ({ page }) => {
  await guest(page);
  await open(page);
  await expect(page.locator('.sheet .parents li')).toHaveText(['No purchases yet.']);
  await expect(page.locator('.sheet .parents')).toContainText('13 and over');
  await expect(page.locator('.sheet .parents a[href="mailto:support@alazy.app"]')).toBeVisible();
  await bought(page, 'com.aytutuna.amerikano.tokens.500');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.locator('.sheet')).toHaveCount(0);
  await open(page);
  await expect(page.locator('.sheet .parents li')).toHaveCount(1);
  await expect(page.locator('.sheet .parents li')).toContainText('500 tokens');
});

test('the For parents sheet reads in Turkish', async ({ page }) => {
  await guest(page, 'tr');
  await open(page);
  await expect(page.locator('.sheet .parents h3')).toHaveText('Bu hesaptaki satın alımlar');
  await expect(page.locator('.sheet .parents li')).toHaveText(['Henüz satın alım yok.']);
});
