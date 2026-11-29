const { test, expect, sql } = require('./fixtures');

// Apple's script is replaced by one whose dialog answers at once, and the nonce route by a fixed nonce
async function fakeApple(page) {
  await page.route('https://appleid.cdn-apple.com/**', route => route.fulfill({
    contentType: 'text/javascript',
    body: `window.AppleID = { auth: { init() {}, signIn: async () => ({ authorization: { id_token: 'tok', code: 'c1' } }) } };`
  }));
  await page.route('**/api/apple/nonce', route => route.fulfill({ json: { nonce: 'n' + Date.now() } }));
}

async function seeded() {
  const made = await fetch(process.env.AMK_API + '/api/guest', { method: 'POST', headers: { 'cf-connecting-ip': '10.4.' + Math.floor(Math.random() * 250) + '.' + Math.floor(Math.random() * 250) }, body: JSON.stringify({ born: '1990-01-15' }) });
  const acc = await made.json();
  sql("UPDATE players SET apple = 'test-' || id, apple_refresh = 'rt', apple_client = 'com.aytutuna.amerikano.web' WHERE id = '" + acc.id + "'");
  return acc;
}

test('the deletion page reads in English and Turkish and offers Apple in each', async ({ page }) => {
  const r = await page.goto(process.env.AMK_WEB + '/delete.html');
  expect(r.status()).toBe(200);
  await expect(page.locator('#en h1')).toHaveText('Delete your Amerikano account');
  await expect(page.locator('#tr h1')).toHaveText('Amerikano hesabını sil');
  await expect(page.locator('#en .apple')).toBeVisible();
  await expect(page.locator('#tr .apple')).toBeVisible();
  // Google's button waits for the client ids to be filled in
  await expect(page.locator('.google')).toHaveCount(2);
  await expect(page.locator('#en .google')).toBeHidden();
  await expect(page.locator('#en .sure')).toBeHidden();
  expect(await page.locator('h1').first().evaluate(e => getComputedStyle(e).fontFamily)).toContain('Yeseva One');
  expect(await page.locator('#en .apple').evaluate(e => getComputedStyle(e).cursor)).toBe('pointer');
});

test('signing in on the deletion page for an account that exists deletes it after a second question, and keeps nothing', async ({ page }) => {
  const [first, acc] = [await seeded(), await seeded()];
  const keys = [first, acc];
  await fakeApple(page);
  const sent = [];
  await page.route('**/api/apple', async route => {
    sent.push(route.request().postDataJSON());
    route.fulfill({ json: { id: keys[sent.length - 1].id, secret: keys[sent.length - 1].secret } });
  });
  await page.goto(process.env.AMK_WEB + '/delete.html');
  await page.click('#en .apple');
  await expect(page.locator('#en .sure')).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ token: 'tok', code: 'c1', existing: true });
  // asked, not yet deleted
  const status = k => fetch(process.env.AMK_API + '/api/me', { headers: { Authorization: 'Bearer ' + k.id + '.' + k.secret } }).then(r => r.status);
  expect(await status(first)).toBe(200);
  await page.click('#en .stop');
  await expect(page.locator('#en .sure')).toBeHidden();
  await expect.poll(() => status(first)).toBe(401);
  await page.click('#en .apple');
  await expect(page.locator('#en .sure')).toBeVisible();
  await page.click('#en .go');
  await expect(page.locator('#en .status')).toHaveText('The account has been deleted.');
  await expect(page.locator('#en .sure')).toBeHidden();
  expect((await fetch(process.env.AMK_API + '/api/me', { headers: { Authorization: 'Bearer ' + acc.id + '.' + acc.secret } })).status).toBe(401);
  // the page is not a sign-in: nothing was stored
  expect(await page.evaluate(() => [localStorage.getItem('amerikano.account'), localStorage.getItem('amerikano.me'), sessionStorage.length])).toEqual([null, null, 0]);
});

test('an identity with no account is told so, in Turkish too', async ({ page }) => {
  await fakeApple(page);
  await page.route('**/api/apple', route => route.fulfill({ status: 404, json: { error: 'noaccount' } }));
  await page.goto(process.env.AMK_WEB + '/delete.html');
  await page.click('#tr .apple');
  await expect(page.locator('#tr .status')).toHaveText('Bu girişe ait bir hesap yok.');
  await expect(page.locator('#tr .sure')).toBeHidden();
});
