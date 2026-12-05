const fs = require('fs');
const path = require('path');
const { test, expect, guest, signedIn, fakeStore, sql, place, cutOff, cutLabels } = require('./fixtures');

const idOf = page => page.evaluate(() => JSON.parse(localStorage.getItem('amerikano.account')).id);

// the app's shell for the ad code: an iPhone with a plugin that has nothing to show
async function native(page) {
  await page.addInitScript(() => {
    window.Capacitor.isNativePlatform = () => true;
    window.Capacitor.Plugins.AdMob = {};
  });
}

test('the web has no ad buttons', async ({ page }) => {
  await fakeStore(page);
  await guest(page);
  await signedIn(page, 1);
  place(page, 'CA');
  await page.reload();
  await page.waitForSelector('[data-k=quick]');
  await expect(page.locator('[data-k^=ad-]')).toHaveCount(0);
  await page.click('[data-k=tokens]');
  await expect(page.locator('.sheet .itile').first()).toBeVisible();
  await expect(page.locator('[data-k^=ad-]')).toHaveCount(0);
  await page.evaluate(() => Sheet.closeAll());
  await page.click('[data-k=today]');
  await expect(page.locator('.sheet .ms-box')).toBeVisible();
  await page.click('[data-k=today_wheel]');
  await expect(page.locator('.sheet [data-k=spin]')).toBeVisible();
  await expect(page.locator('[data-k^=ad-]')).toHaveCount(0);
});

test('the profile of a signed-in adult has the invite link, a guest and a minor have none', async ({ page }) => {
  await guest(page);
  await page.click('[data-k=me]');
  await expect(page.locator('.sheet .prof')).toBeVisible();
  await expect(page.locator('.invite')).toBeEmpty();
  await page.evaluate(() => Sheet.closeAll());
  await signedIn(page, 1);
  await page.click('[data-k=me]');
  const link = page.locator('.sheet [data-k=invlink]');
  await expect(link).toHaveText(/^https:\/\/amerikano\.pages\.dev\/r\/[A-HJKM-NP-Z2-9]{8}$/);
  await expect(page.locator('.sheet .invite')).toContainText('0 of 5 invites completed.');
  await expect(page.locator('.sheet [data-k=invshare]')).toBeVisible();
  const id = await idOf(page);
  const born = new Date(Date.now() - 15 * 365.25 * 86400000).toISOString().slice(0, 10);
  sql("UPDATE players SET born = '" + born + "' WHERE id = '" + id + "'");
  await page.reload();
  await page.waitForSelector('[data-k=quick]');
  await page.click('[data-k=me]');
  await expect(page.locator('.sheet .prof')).toBeVisible();
  await expect(page.locator('.invite')).toBeEmpty();
});

test('an invite page keeps the code, and the next sign-in sends it with the install id', async ({ page }) => {
  const html = fs.readFileSync(path.join(__dirname, '../../www/r.html'));
  await page.route('**/r/ABCDEFGH', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto(process.env.AMK_WEB + '/r/ABCDEFGH');
  await expect(page.locator('h1').first()).toHaveText('You are invited to Amerikano');
  expect(await page.evaluate(() => localStorage.getItem('amerikano.ref'))).toBe('"ABCDEFGH"');
  await page.goto(process.env.AMK_WEB + '/');
  await page.waitForSelector('[data-k=guest]');
  const sent = await page.evaluate(() => ({ ref: Account.ref(), inst: localStorage.getItem('amerikano.inst') }));
  expect(sent.ref).toBe('ABCDEFGH');
  expect(JSON.parse(sent.inst)).toMatch(/^[0-9a-f]{24}$/);
});

test('a launch link that arrives during the slow stored read still keeps its code', async ({ page }) => {
  await page.addInitScript(() => {
    window.Capacitor = { getPlatform: () => 'ios', isNativePlatform: () => true, Plugins: {
      App: { addListener: () => {}, getLaunchUrl: async () => ({ url: 'https://amerikano.pages.dev/r/ABCDEFGH' }), exitApp: () => {} },
      SplashScreen: { hide: async () => {} },
      Preferences: { get: async () => { await new Promise(r => setTimeout(r, 600)); return { value: null }; }, set: async () => {}, remove: async () => {} },
    } };
  });
  await page.goto(process.env.AMK_WEB + '/');
  await page.waitForFunction(() => Account.loaded());
  await expect.poll(() => page.evaluate(() => Account.ref())).toBe('ABCDEFGH');
});

test('the sign-in sends the invite code and install id, and the code is cleared once it worked', async ({ page }) => {
  await guest(page);
  const acct = await page.evaluate(() => JSON.parse(localStorage.getItem('amerikano.account')));
  let body = null;
  await page.route('**/api/apple', route => {
    body = route.request().postDataJSON();
    return route.fulfill({ json: acct, headers: { 'Access-Control-Allow-Origin': '*' } });
  });
  await page.evaluate(() => Account.setRef('ABCDEFGH'));
  await page.evaluate(() => Account.signIn({ token: 't', nonce: 'n', code: 'c' }, 'apple', '1990-01-15'));
  expect(body.ref).toBe('ABCDEFGH');
  expect(body.inst).toMatch(/^[0-9a-f]{24}$/);
  expect(await page.evaluate(() => [Account.ref(), localStorage.getItem('amerikano.ref')])).toEqual([null, null]);
});

const seats = [{ name: 'Ayla', score: 41 }, { name: 'Bora', score: 87 }, { name: 'Cem', score: 90 }, { name: 'Deniz', score: 144 }];

const link = 'https://amerikano.pages.dev/r/ABCDEFGH';
const draw = (page, s) => page.evaluate(async seats => {
  const d = await Card.draw({ name: 'Ayla', avatar: [1, 1, 1, 0], seats: seats, link: 'https://amerikano.pages.dev/r/ABCDEFGH' });
  return { w: d.canvas.width, h: d.canvas.height, texts: d.texts, filled: d.canvas.getContext('2d').getImageData(540, 700, 1, 1).data[3] };
}, s);
const isolated = n => '\u2066' + n + '\u2069';
const scored = [{ name: 'Ayla', score: -50 }, ...seats.slice(1)];

test('the share card is drawn without chips, stakes or amounts', async ({ page }) => {
  await guest(page);
  const r = await draw(page, scored);
  expect(r.w).toBe(1080);
  expect(r.h).toBe(1350);
  expect(r.filled).toBe(255);
  expect(r.texts).toEqual(['Amerikano', 'Won a match', 'Ayla', 'Ayla', isolated(-50), 'Bora', isolated(87), 'Cem', isolated(90), 'Deniz', isolated(144), link]);
  expect(r.texts.join(' ')).not.toMatch(/chip|stake|pot/i);
});

test('the Turkish card has no digits except the scores and the link', async ({ page }) => {
  await guest(page, 'tr');
  const r = await draw(page, seats);
  const scores = seats.map(s => isolated(s.score));
  expect(r.texts.slice(0, 2)).toEqual(['Amerikano', 'Bir maç kazandı']);
  expect(r.texts.filter(x => /\d/.test(x) && x !== link && !scores.includes(x))).toEqual([]);
  expect(r.texts.join(' ')).not.toMatch(/çip|chip|bahis|kumar/i);
});

test('a won match offers the card, which is saved when the browser cannot share it', async ({ page }) => {
  await page.addInitScript(() => { navigator.canShare = undefined; navigator.share = undefined; });
  await guest(page);
  await page.evaluate(() => {
    const p = (name, score, bot) => ({ name: name, score: score, bot: bot, chips: 0, hand: [], seed: 1 });
    UI.matchEnd({ n: 4, games: 9, stake: 0, cup: null, res: null, players: [p('', 30, false), p('Bora', 87, true), p('Cem', 90, true), p('Deniz', 144, true)], final: { order: [0, 1, 2, 3], low: 0, finisher: 0, pay: [10, 0, 0, 0], pot: 10 } });
  });
  const down = page.waitForEvent('download');
  await page.click('[data-k=sharecard]');
  expect((await down).suggestedFilename()).toBe('amerikano-win.png');
});

for (const lang of ['tr', 'ar']) {
  test('the ad button, the invite block and the card button fit in ' + lang, async ({ page }) => {
    await fakeStore(page);
    await native(page);
    sql("INSERT OR REPLACE INTO settings (key, value) VALUES ('ads', '1')");
    await guest(page, lang);
    await signedIn(page, 1);
    place(page, 'CA');
    await page.reload();
    await page.waitForSelector('[data-k=quick]');
    await expect(page.locator('#home [data-k=ad-chips]')).toBeVisible();
    expect(await page.evaluate(cutOff), 'lobby').toEqual([]);
    await page.click('[data-k=me]');
    await expect(page.locator('.sheet [data-k=invlink]')).toBeVisible();
    await expect(page.locator('.sheet [data-k=invshare]')).toBeVisible();
    expect(await page.evaluate(cutOff), 'profile').toEqual([]);
    expect(await page.evaluate(cutLabels), 'profile labels').toEqual([]);
    await page.evaluate(() => Sheet.closeAll());
    await page.click('[data-k=tokens]');
    await expect(page.locator('.sheet [data-k=ad-chips]')).toBeVisible();
    expect(await page.evaluate(cutOff), 'shop').toEqual([]);
    await page.evaluate(() => Sheet.closeAll());
    await page.evaluate(() => {
      const p = (name, score, bot) => ({ name: name, score: score, bot: bot, chips: 0, hand: [], seed: 1 });
      UI.matchEnd({ n: 4, games: 9, stake: 0, cup: null, res: null, players: [p('', 30, false), p('Bora', 87, true), p('Cem', 90, true), p('Deniz', 144, true)], final: { order: [0, 1, 2, 3], low: 0, finisher: 0, pay: [10, 0, 0, 0], pot: 10 } });
    });
    await expect(page.locator('.sheet [data-k=sharecard]')).toBeVisible();
    expect(await page.evaluate(cutOff), 'end').toEqual([]);
  });
}
