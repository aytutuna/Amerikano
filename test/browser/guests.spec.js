const { test, expect, guest, signedIn, fakeStore, sql } = require('./fixtures');

// Google's script is replaced by one that draws a button, and the client ids by ones that count as filled in
async function fakeGoogle(page) {
  await page.route('**/js/google.js', async route => {
    const r = await route.fetch();
    await route.fulfill({ response: r, body: (await r.text()).replace('set-the-web-client-id', 'web.apps.googleusercontent.com').replace('set-the-ios-client-id', 'ios.apps.googleusercontent.com') });
  });
  await page.route('https://accounts.google.com/gsi/client', route => route.fulfill({
    contentType: 'text/javascript',
    body: `window.google = { accounts: { id: {
      initialize(o) { this.o = o; },
      renderButton(el) { const b = document.createElement('button'); b.dataset.g = '1'; b.onclick = () => this.o.callback({ credential: 'tok' }); el.appendChild(b); }
    } } };`
  }));
  await page.route('**/api/google/nonce', route => route.fulfill({ json: { nonce: 'n' + Date.now() } }));
}

const id = page => page.evaluate(() => JSON.parse(localStorage.getItem('amerikano.account')).id);
const later = page => page.locator('.sheet .sh-acts .btn.quiet').click();

test('a guest has no friends: the tab, the button and the locked cards all ask to sign in', async ({ page }) => {
  await guest(page);
  await expect(page.locator('.frc')).toHaveCount(0);
  await page.click('[data-k=tabfriends]');
  await expect(page.locator('#home .signask')).toContainText('Friends, messages and friend tables need an account.');
  await expect(page.locator('#home .fl .pick')).toHaveCount(0);
  await page.click('[data-k=tabrooms]');
  await expect(page.locator('[data-k=friends]')).toContainText('Sign in to play here');
  await page.click('[data-k=friends]');
  await expect(page.locator('.sheet [data-f=stake]')).toHaveCount(0);
  await expect(page.locator('.sheet')).toContainText('Keep your progress');
  await expect(page.locator('.sheet')).toContainText('gets 2,500 chips');
  await later(page);
  await expect(page.locator('.sheet')).toHaveCount(0);
  await page.click('[data-k=tabcups]');
  await expect(page.locator('[data-k=cup1000]')).toBeEnabled();
  await page.click('[data-k=cup1000]');
  await expect(page.locator('.sheet')).toContainText('Keep your progress');
  await later(page);
  await signedIn(page);
  await expect(page.locator('.frc')).toHaveCount(1);
  await page.click('[data-k=friends]');
  await expect(page.locator('.sheet [data-f=stake]')).toHaveCount(1);
});

test('linking from the Friends tab opens it, and an identity that has an account says what is left behind', async ({ page }) => {
  await fakeGoogle(page);
  await guest(page);
  await page.click('[data-k=tabfriends]');
  const link = [];
  await page.route('**/api/google/link', async route => {
    link.push(1);
    if (link.length === 1) return route.fulfill({ status: 409, json: { k: 'taken' } });
    // the server is what the app asks next, so the identity goes into the test database as a real link would
    sql("UPDATE players SET google = 'g-' || id WHERE id = '" + await id(page) + "'");
    route.fulfill({ json: await page.evaluate(() => Account.call('GET', '/api/me')) });
  });
  await page.click('#home .signask [data-f=google] [data-g]');
  const ask = page.locator('.sheet').filter({ hasText: 'Switch to that account?' });
  await expect(ask).toContainText('Chips: 5,000. Tokens: 0. Items: 0.');
  await ask.locator('.sh-acts .btn.primary').click();
  await expect(page.locator('#home .signask')).toBeVisible();
  await page.click('#home .signask [data-f=google] [data-g]');
  await expect(page.locator('#home .signask')).toHaveCount(0);
  await expect(page.locator('#home')).toContainText('No friends yet');
  expect(link).toHaveLength(2);
});

test('the Google button in the switch sheet switches even when the lobby under it was drawn again', async ({ page }) => {
  await fakeGoogle(page);
  await guest(page);
  await page.click('[data-k=tabfriends]');
  const asked = [];
  await page.route('**/api/google/link', route => { asked.push('link'); route.fulfill({ status: 409, json: { k: 'taken' } }); });
  // the account the identity belongs to; here it is the same guest, which is all the switch needs to answer
  await page.route('**/api/google', async route => { asked.push('switch'); route.fulfill({ json: await page.evaluate(() => JSON.parse(localStorage.getItem('amerikano.account'))) }); });
  await page.click('#home .signask [data-f=google] [data-g]');
  const ask = page.locator('.sheet').filter({ hasText: 'Switch to that account?' });
  await expect(ask.locator('[data-g]')).toHaveCount(1);
  // a room count or the shop draws the lobby again while the sheet is open, Google button and all
  await page.evaluate(() => UI.redraw());
  await expect(page.locator('#home .signask [data-g]')).toHaveCount(1);
  await ask.locator('[data-g]').click();
  await expect.poll(() => asked).toEqual(['link', 'switch']);
});

test('the sign-in reminder comes once, after the third match, and never to an account with an identity', async ({ page }) => {
  await guest(page);
  const nudge = async () => {
    await page.evaluate(() => UI.nudge());
    await page.waitForTimeout(800);
  };
  sql("UPDATE players SET games = 2 WHERE id = '" + await id(page) + "'");
  await nudge();
  await expect(page.locator('.sheet')).toHaveCount(0);
  sql("UPDATE players SET games = 3 WHERE id = '" + await id(page) + "'");
  await nudge();
  await expect(page.locator('.sheet')).toContainText('Sign in to keep your progress. An Apple or Google account that has not been linked before gets 2,500 chips.');
  await later(page);
  await expect(page.locator('.sheet')).toHaveCount(0);
  await nudge();
  await expect(page.locator('.sheet')).toHaveCount(0);
  await page.evaluate(() => localStorage.removeItem('amerikano.signNudged'));
  await signedIn(page);
  await nudge();
  await expect(page.locator('.sheet')).toHaveCount(0);
});

test('the shop asks a guest to sign in and keeps its Buy buttons off', async ({ page }) => {
  await fakeStore(page);
  await guest(page);
  await page.click('[data-k=tokens]');
  await expect(page.locator('.sheet').filter({ hasText: 'Sign in to buy.' }).first()).toBeVisible();
  await later(page);
  const packs = page.locator('.sheet .itile .btn.primary');
  await expect(page.locator('.sheet .shop')).toContainText('Sign in to buy.');
  await expect(packs.first()).toBeDisabled();
  await page.click('[data-k=tabvip]');
  await expect(page.locator('.sheet .vipr .btn.primary')).toBeDisabled();
  await page.click('[data-k=tabtokens]');
  await signedIn(page);
  await page.click('[data-k=tokens]');
  await expect(page.locator('.sheet').filter({ hasText: 'Sign in to buy.' })).toHaveCount(0);
  await expect(page.locator('.sheet .itile').nth(1).locator('.btn.primary')).toBeEnabled();
});
