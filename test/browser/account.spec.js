const { test, expect, guest, pickBorn, signedIn, sql } = require('./fixtures');

// A native shell with Capacitor's Preferences plugin, backed by sessionStorage so it outlives a reload. The mode says how the
// plugin behaves: ok, reject (every call fails) or slow (a read comes back after the splash screen has gone).
async function shell(page, mode) {
  await page.addInitScript(m => {
    if (!sessionStorage.getItem('stub.mode')) sessionStorage.setItem('stub.mode', m);
    const mode = () => sessionStorage.getItem('stub.mode');
    const wait = () => mode() === 'reject' ? Promise.reject(new Error('storage is broken')) : mode() === 'slow' ? new Promise(r => setTimeout(r, 4000)) : Promise.resolve();
    window.Capacitor = {
      getPlatform: () => 'web',
      Plugins: {
        App: { addListener: () => {}, getLaunchUrl: async () => ({}), exitApp: () => {} },
        SplashScreen: { hide: async () => {} },
        Preferences: {
          get: async o => { await wait(); return { value: sessionStorage.getItem('stub:' + o.key) }; },
          set: async o => { if (mode() === 'reject') throw new Error('storage is broken'); sessionStorage.setItem('stub:' + o.key, o.value); },
          remove: async o => { if (mode() === 'reject') throw new Error('storage is broken'); sessionStorage.removeItem('stub:' + o.key); },
        },
      },
    };
  }, mode);
}

const stored = page => page.evaluate(() => sessionStorage.getItem('stub:amerikano.account'));
const kept = page => page.evaluate(() => localStorage.getItem('amerikano.account'));
const mode = (page, m) => page.evaluate(v => sessionStorage.setItem('stub.mode', v), m);

test('a new account is kept in the plugin and not in localStorage', async ({ page }) => {
  await shell(page, 'ok');
  await guest(page);
  expect(JSON.parse(await stored(page)).id).toBeTruthy();
  expect(await kept(page)).toBeNull();
});

test('a key left in localStorage moves into the plugin', async ({ page }) => {
  await shell(page, 'ok');
  await guest(page);
  const key = await stored(page);
  await page.evaluate(k => {
    sessionStorage.removeItem('stub:amerikano.account');
    sessionStorage.removeItem('stub:amerikano.me');
    localStorage.setItem('amerikano.account', k);
  }, key);
  const made = [];
  page.on('request', r => { if (r.url().endsWith('/api/guest')) made.push(r.url()); });
  await page.reload();
  await page.waitForSelector('[data-k=quick]');
  expect(await stored(page)).toBe(key);
  expect(await kept(page)).toBeNull();
  expect(made).toEqual([]);
});

test('signing out and deleting the account clear the plugin and tell the server', async ({ page }) => {
  await shell(page, 'ok');
  await guest(page);
  const key = JSON.parse(await stored(page));
  const seen = [];
  page.on('request', r => { if (/\/api\/(signout|me)$/.test(r.url()) && r.method() !== 'GET') seen.push(r.method() + ' ' + new URL(r.url()).pathname); });
  await page.evaluate(() => Account.forget());
  await expect.poll(() => seen).toContain('POST /api/signout');
  await expect.poll(() => stored(page)).toBeNull();
  // the request is seen when it leaves the page, so the server may not have answered yet
  const status = async () => (await page.request.get(process.env.AMK_API + '/api/me', { headers: { Authorization: 'Bearer ' + key.id + '.' + key.secret } })).status();
  await expect.poll(status).toBe(401);

  await page.reload();
  await pickBorn(page);
  await page.click('[data-k=guest]');
  await page.waitForSelector('[data-k=quick]');
  expect(await stored(page)).not.toBeNull();
  await page.click('[data-k=me]');
  await page.click('.sheet [data-f=delete]');
  await page.click('.sheet [data-f=deleteGo]');
  await expect.poll(() => stored(page)).toBeNull();
  expect(seen).toContain('DELETE /api/me');
});

test('a plugin that fails still reaches the lobby', async ({ page }) => {
  await shell(page, 'reject');
  await guest(page);
  // the key could not be written to the plugin, so it is in localStorage for next time
  expect(JSON.parse(await kept(page)).id).toBeTruthy();
  expect(await stored(page)).toBeNull();
});

test('a slow read brings back the stored account and never makes a guest', async ({ page }) => {
  await shell(page, 'ok');
  await guest(page);
  const key = await stored(page);
  await mode(page, 'slow');
  const made = [];
  page.on('request', r => { if (r.url().endsWith('/api/guest')) made.push(r.url()); });
  await page.reload();
  // the first screen is the sign-in page while the read is out, and the lobby follows by itself
  await page.waitForSelector('[data-k=quick]', { timeout: 20000 });
  expect(made).toEqual([]);
  expect(await stored(page)).toBe(key);
  const me = await page.evaluate(() => Account.id());
  expect(me).toBe(JSON.parse(key).id);
});

test('pressing guest while the read is out signs in as the stored account', async ({ page }) => {
  await shell(page, 'ok');
  await guest(page);
  const key = await stored(page);
  await mode(page, 'slow');
  const made = [];
  page.on('request', r => { if (r.url().endsWith('/api/guest')) made.push(r.url()); });
  await page.reload();
  await pickBorn(page);
  await page.click('[data-k=guest]');
  await page.waitForSelector('[data-k=quick]', { timeout: 20000 });
  expect(made).toEqual([]);
  expect(await stored(page)).toBe(key);
});

test('the google button hands its credential to the server and the account opens', async ({ page }) => {
  // the client ids are placeholders until they are filled in, and Google's script is replaced by one that draws a button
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
  const sent = [];
  await page.route('**/api/google', async route => {
    sent.push(route.request().postDataJSON());
    route.fulfill({ json: await (await page.request.post(process.env.AMK_API + '/api/guest', { data: { born: '1990-01-15' }, headers: { 'cf-connecting-ip': '10.2.0.' + (1 + Math.floor(Math.random() * 250)) } })).json() });
  });
  await page.goto(process.env.AMK_WEB + '/');
  await pickBorn(page);
  await page.click('[data-k=google] [data-g]');
  await page.waitForSelector('[data-k=quick]');
  expect(sent).toHaveLength(1);
  expect(sent[0].token).toBe('tok');
  expect(sent[0].nonce).toMatch(/^n\d+$/);
  expect(sent[0].born).toBe('1990-01-15');
});

test('the sign-in buttons stay off until a date of birth is picked and confirmed', async ({ page }) => {
  await page.goto(process.env.AMK_WEB + '/');
  await expect(page.locator('[data-k=guest]')).toBeDisabled();
  expect(await page.locator('[data-k=born-y]').inputValue()).toBe('');
  // no age or limit is named next to the picker
  expect((await page.locator('.gate p').allInnerTexts()).join(' ')).not.toMatch(/\d/);
  await page.selectOption('[data-k=born-y]', '1990');
  await page.selectOption('[data-k=born-m]', '1');
  await expect(page.locator('[data-k=guest]')).toBeDisabled();
  await page.selectOption('[data-k=born-d]', '15');
  await expect(page.locator('.born-ask')).toContainText('1990');
  await expect(page.locator('[data-k=guest]')).toBeDisabled();
  await page.click('[data-k=born-change]');
  await expect(page.locator('[data-k=born-y]')).toBeVisible();
  await page.selectOption('[data-k=born-d]', '16');
  await page.click('[data-k=born-yes]');
  await expect(page.locator('[data-k=guest]')).toBeEnabled();
  await page.click('[data-k=born-edit]');
  await expect(page.locator('[data-k=born-y]')).toBeVisible();
  await expect(page.locator('[data-k=guest]')).toBeDisabled();
});

test('a date that is too young is turned away on the page, sends nothing and is remembered', async ({ page }) => {
  const sent = [];
  page.on('request', r => { if (/\/api\/(guest|apple|google)$/.test(r.url())) sent.push(r.url()); });
  await page.goto(process.env.AMK_WEB + '/');
  await pickBorn(page, (new Date().getUTCFullYear() - 12) + '-12-31');
  await expect(page.locator('.gate-s')).toContainText('not for you yet');
  await expect(page.locator('[data-k=guest]')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.gate-s')).toContainText('not for you yet');
  await expect(page.locator('[data-k=guest]')).toHaveCount(0);
  expect(sent).toEqual([]);
});

// an account made before the date was asked for
async function undated(page) {
  await guest(page);
  const id = await page.evaluate(() => JSON.parse(localStorage.getItem('amerikano.account')).id);
  sql("UPDATE players SET born = NULL WHERE id = '" + id + "'");
  await page.reload();
  await expect(page.locator('.sheet [data-k=born-y]')).toBeVisible();
}

test('an account without a date is asked once before the lobby opens', async ({ page }) => {
  await undated(page);
  await page.keyboard.press('Escape');
  await expect(page.locator('.sheet [data-k=born-y]')).toBeVisible();
  await pickBorn(page);
  await expect(page.locator('[data-k=quick]')).toBeEnabled();
  expect(await page.evaluate(() => Account.me().born)).toBe(true);
  await page.reload();
  await expect(page.locator('[data-k=quick]')).toBeEnabled();
  await expect(page.locator('.sheet')).toHaveCount(0);
});

test('an invitation does not close the question about the date of birth', async ({ page }) => {
  await undated(page);
  await page.evaluate(() => UI.invited('ABCD'));
  await expect(page.locator('.sheet [data-k=born-y]')).toBeVisible();
  await expect(page.locator('.sheet', { hasText: 'Join this table?' })).toHaveCount(0);
});

test('an account whose owner gives a date that is too young is locked', async ({ page }) => {
  await undated(page);
  await pickBorn(page, (new Date().getUTCFullYear() - 12) + '-12-31');
  await expect(page.locator('.gate-s').first()).toContainText('deleted after 30 days');
  const id = await page.evaluate(() => Account.id());
  await expect(page.locator('.gate-s').nth(1)).toContainText(id);
  await expect(page.locator('[data-k=quick]')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.gate-s').first()).toContainText('deleted after 30 days');
  await page.click('[data-k=out]');
  await expect(page.locator('.gate-s').first()).toContainText('not for you yet');
});

for (const [lang, start, terms, privacy] of [['en', 'By continuing you accept the Terms of Use. The Privacy Policy explains what the game keeps.', 'terms.html', 'privacy.html'], ['tr', "Devam ederek Kullanım Koşulları'nı kabul etmiş olursun.", 'terms.html#tr', 'privacy.html#tr'], ['ar', 'بمتابعتك فإنك توافق على شروط الاستخدام.', 'legal/terms-ar.html', 'legal/privacy-ar.html']]) {
  test('the sign-in page names the terms and the privacy policy in ' + lang, async ({ page }) => {
    await page.addInitScript(l => localStorage.setItem('amerikano.settings', JSON.stringify({ lang: l, speed: 'fast' })), lang);
    await page.goto(process.env.AMK_WEB + '/');
    const line = page.locator('.gate p.note', { has: page.locator('a.lnk') });
    await expect(line).toContainText(start);
    await expect(line.locator('a.lnk')).toHaveCount(2);
    await expect(line.locator('a.lnk').nth(0)).toHaveAttribute('href', 'https://amerikano.pages.dev/' + terms);
    await expect(line.locator('a.lnk').nth(1)).toHaveAttribute('href', 'https://amerikano.pages.dev/' + privacy);
    await expect(line.locator('a.lnk').nth(0)).toHaveAttribute('target', '_blank');
    // a notice, not a box to tick: the buttons wait only for the date of birth
    await expect(page.locator('.gate input[type=checkbox]')).toHaveCount(0);
    await expect(page.locator('.gate a.btn')).toHaveCount(0);
    if (lang === 'ar') expect(await line.evaluate(e => getComputedStyle(e).direction)).toBe('rtl');
  });
}

test('settings link to the terms next to the privacy policy', async ({ page }) => {
  await guest(page);
  await page.evaluate(() => UI.settings());
  const hrefs = await page.locator('.sheet a.btn').evaluateAll(a => a.map(e => e.href));
  expect(hrefs).toContain('https://amerikano.pages.dev/terms.html');
  expect(hrefs).toContain('https://amerikano.pages.dev/privacy.html');
});

test('the support address is in settings on the sign-in page, with a copy button', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-write']).catch(() => {});
  await page.goto(process.env.AMK_WEB + '/');
  await page.click('[data-k=set]');
  const help = page.locator('.sheet .help');
  await expect(help.locator('a[href="mailto:support@alazy.app"]')).toHaveText('Contact support');
  await expect(help).toContainText('You can write in English or Turkish.');
  await expect(help).toContainText('subject "Removal request"');
  // no account yet, so nothing to delete and no code
  await expect(help.locator('[data-f=code]')).toHaveCount(0);
  await help.locator('[data-f=copy]').click();
  await expect(help.locator('[data-f=copy]')).toHaveText('Copied');
  await expect(help.locator('[data-f=copy]')).toHaveText('Copy address');
});

test('a guest can read the code support asks for before deleting the account', async ({ page }) => {
  await guest(page);
  await page.evaluate(() => UI.settings());
  await expect(page.locator('.sheet .help [data-f=code]')).toHaveText('Show deletion code');
  await page.click('.sheet .help [data-f=code]');
  await expect(page.locator('.sheet .help [role=status]')).toContainText('To have this guest account deleted');
  const text = await page.locator('.sheet .help [role=status]').textContent();
  const shown = /^([0-9a-f]{5})-([0-9a-f]{5})\. To have this guest account deleted/.exec(text);
  expect(shown, text).toBeTruthy();
  const mine = await page.evaluate(() => JSON.parse(localStorage.getItem('amerikano.account')));
  const r = await (await fetch(process.env.AMK_API + '/api/me/code', { headers: { Authorization: 'Bearer ' + mine.id + '.' + mine.secret } })).json();
  expect(shown[1] + shown[2]).toBe(r.code);
});

test('an account with an identity has the address but no code', async ({ page }) => {
  await guest(page);
  await signedIn(page);
  await page.evaluate(() => UI.settings());
  await expect(page.locator('.sheet .help a[href="mailto:support@alazy.app"]')).toBeVisible();
  await expect(page.locator('.sheet .help [data-f=code]')).toHaveCount(0);
});

test('the support text reads in Turkish', async ({ page }) => {
  await guest(page, 'tr');
  await page.evaluate(() => UI.settings());
  await expect(page.locator('.sheet .help a[href="mailto:support@alazy.app"]')).toHaveText('Destekle iletişime geç');
  await expect(page.locator('.sheet .help')).toContainText('Türkçe veya İngilizce yazabilirsin.');
});

// the page throws on purpose here, so this one runs outside the fixture that fails a test on any page error
require('@playwright/test').test('a first screen that cannot be drawn closes the splash and says what failed', async ({ page }) => {
  await shell(page, 'ok');
  await page.addInitScript(() => { window.Capacitor.Plugins.SplashScreen.hide = async () => { window.hidden = true; }; });
  await page.route('**/js/home.js', route => route.fulfill({ contentType: 'application/javascript', body: 'throw new Error("home broke")' }));
  await page.goto(process.env.AMK_WEB + '/');
  const box = page.locator('.oops');
  await expect(box).toBeVisible({ timeout: 15000 });
  await expect(box).toContainText('support@alazy.app');
  await expect(box.locator('pre')).toContainText('home broke');
  expect(await page.evaluate(() => window.hidden)).toBe(true);
});

test('a start that works shows no failure screen', async ({ page }) => {
  await shell(page, 'ok');
  await guest(page);
  await page.waitForTimeout(9000);
  await expect(page.locator('.oops')).toHaveCount(0);
});

test('a profile reply cut off on its way in is not kept, and a broken stored profile does not stop the start', async ({ page }) => {
  await guest(page);
  await page.route('**/api/me', route => route.fulfill({ status: 200, contentType: 'application/json', body: '' }));
  expect(await page.evaluate(() => Account.refresh().then(() => 'kept', () => 'refused'))).toBe('refused');
  expect(await page.evaluate(() => Array.isArray(JSON.parse(localStorage.getItem('amerikano.me')).avatar))).toBe(true);
  await page.unroute('**/api/me');
  // what an older build kept from such a reply, put in before any script of the page can write a good one
  await page.addInitScript(() => { if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); localStorage.setItem('amerikano.me', '{}'); } });
  await page.reload();
  await page.waitForSelector('[data-k=quick]');
  await expect(page.locator('.oops')).toHaveCount(0);
});

test('a profile kept by an older version of the app, without a field the lobby draws, is replaced by the one from the server', async ({ page }) => {
  await guest(page);
  await page.addInitScript(() => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    const me = JSON.parse(localStorage.getItem('amerikano.me'));
    delete me.tokens;
    localStorage.setItem('amerikano.me', JSON.stringify(me));
  });
  await page.reload();
  await page.waitForSelector('[data-k=quick]');
  await expect(page.locator('[data-k=tokens] b')).toHaveText('0');
  await expect(page.locator('.oops')).toHaveCount(0);
  expect(await page.evaluate(() => typeof JSON.parse(localStorage.getItem('amerikano.me')).tokens)).toBe('number');
});

// the phone keeps the profile in the plugin, and its read can come after the splash
for (const m of ['ok', 'slow']) {
  test('in the app, a kept profile without a field the lobby draws is replaced by the one from the server (' + m + ' read)', async ({ page }) => {
    await shell(page, 'ok');
    await guest(page);
    await page.evaluate(() => {
      const me = JSON.parse(sessionStorage.getItem('stub:amerikano.me'));
      delete me.tokens;
      sessionStorage.setItem('stub:amerikano.me', JSON.stringify(me));
    });
    await mode(page, m);
    await page.reload();
    await page.waitForSelector('[data-k=quick]');
    await expect(page.locator('[data-k=tokens] b')).toHaveText('0');
    await expect(page.locator('.oops')).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => typeof JSON.parse(sessionStorage.getItem('stub:amerikano.me')).tokens)).toBe('number');
  });
}
