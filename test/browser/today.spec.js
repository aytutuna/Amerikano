const { test, expect, guest, signedIn, sql, place, iphone17, insets, cutLabels } = require('./fixtures');

const idOf = page => page.evaluate(() => JSON.parse(localStorage.getItem('amerikano.account')).id);
const day = () => Math.floor(Date.now() / 86400000);

test('a guest has the Today button with a spin ready, the missions and the wheel', async ({ page }) => {
  await guest(page);
  const button = page.locator('[data-k=today]');
  await expect(button).toContainText('Today');
  await expect(button.locator('.td.spin')).toHaveCount(1);
  await button.click();
  await expect(page.locator('.sheet .tab')).toHaveText(['Missions', 'Wheel']);
  const rows = page.locator('.sheet .ms');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText('Play matches');
  await expect(rows.nth(0)).toContainText('0 / 2');
  await expect(rows.nth(0)).toContainText('+150');
  await expect(rows.nth(1)).toContainText('+250');
  await expect(rows.nth(2)).toContainText('+400');
  await expect(page.locator('.sheet .ms-xp')).toHaveCount(0);
  await expect(page.locator('.sheet')).toContainText('Missions renew at');
});

test('the wheel shows its odds before the spin, spins once and pays', async ({ page }) => {
  await guest(page);
  await signedIn(page, 1);
  const id = await idOf(page);
  sql("UPDATE settings SET value = '1' WHERE key = 'wheelpick'");
  await page.click('[data-k=today]');
  await page.click('[data-k=today_wheel]');
  const odds = page.locator('.sheet .odds li');
  await expect(odds).toHaveCount(8);
  await expect(page.locator('.sheet .odds')).toContainText('31.4%');
  await expect(page.locator('.sheet .odds')).toContainText('2.0%');
  await expect(page.locator('.sheet')).toContainText('A spin is free each day. Spins cannot be bought.');
  const spin = page.locator('[data-k=spin]');
  await expect(spin).toBeEnabled();
  await spin.click();
  await expect(page.locator('.sheet [data-k=msg]')).toContainText('You got 250 chips.');
  await expect(spin).toBeDisabled();
  await expect(page.locator('.sheet')).toContainText('Come back tomorrow for the next free spin.');
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page.locator('[data-k=today] .td.spin')).toHaveCount(0);
  await expect(page.locator('[data-k=chips]')).toContainText('5,250');
  expect(id).toBeTruthy();
});

test('a finished mission is paid when Today opens, with its season xp', async ({ page }) => {
  await guest(page);
  await signedIn(page, 1);
  const id = await idOf(page);
  sql("INSERT INTO mission (player, day, slot, key, need, have) VALUES ('" + id + "', " + day() + ", 'easy', 'match', 2, 2), ('" + id + "', " + day() + ", 'medium', 'match', 4, 1), ('" + id + "', " + day() + ", 'hard', 'win', 1, 0)");
  await page.reload();
  await page.waitForSelector('[data-k=quick]');
  await expect(page.locator('[data-k=today] .td.on')).toHaveCount(1);
  await page.click('[data-k=today]');
  const rows = page.locator('.sheet .ms');
  await expect(rows.nth(0)).toHaveClass(/paid/);
  await expect(rows.nth(0).locator('.ic.ok')).toHaveCount(1);
  await expect(rows.nth(1)).not.toHaveClass(/paid/);
  await expect(rows.nth(1)).toContainText('1 / 4');
  await expect(rows.nth(0)).toContainText('+100 season XP');
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page.locator('[data-k=chips]')).toContainText('5,150');
});

test('a big wheel prize is written with its separator', async ({ page }) => {
  await guest(page);
  sql("UPDATE settings SET value = '6' WHERE key = 'wheelpick'");
  await page.click('[data-k=today]');
  await page.click('[data-k=today_wheel]');
  await page.locator('[data-k=spin]').click();
  await expect(page.locator('.sheet [data-k=msg]')).toContainText('You got 5,000 chips.');
});

test('a mission paid by a match is announced once, when the lobby is next drawn', async ({ page }) => {
  await guest(page);
  await signedIn(page, 1);
  const id = await idOf(page);
  await expect(page.locator('#toast .toast')).toHaveCount(0);
  sql("INSERT INTO mission (player, day, slot, key, need, have, paid) VALUES ('" + id + "', " + day() + ", 'easy', 'match', 2, 2, 1), ('" + id + "', " + day() + ", 'medium', 'match', 4, 1, 0), ('" + id + "', " + day() + ", 'hard', 'win', 1, 0, 0)");
  await page.reload();
  await expect(page.locator('#toast .toast')).toContainText('You got 150 chips.');
  await page.reload();
  await page.waitForSelector('[data-k=quick]');
  await expect(page.locator('#toast .toast')).toHaveCount(0);
});

// the side column of the lobby ends inside the body, whatever the text size
function sideEnds() {
  const side = document.querySelector('.hl-side');
  const body = document.querySelector('.hl-body');
  const last = side.lastElementChild.getBoundingClientRect();
  return { bottom: Math.round(last.bottom * 10) / 10, limit: Math.round(body.getBoundingClientRect().bottom * 10) / 10, last: side.lastElementChild.className };
}

async function rescale(page, k) {
  await page.evaluate(s => document.documentElement.style.setProperty('font-size', 17 * s + 'px', 'important'), k);
  await expect(async () => {
    await page.evaluate(() => window.dispatchEvent(new Event('resize')));
    expect(await page.evaluate(() => Math.round(parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--tz')) * 100))).toBe(Math.round(k * 100));
  }).toPass();
  await page.waitForTimeout(300);
}

async function withFriends(page, n) {
  const id = await idOf(page);
  const rows = [];
  for (let i = 0; i < n; i++) {
    const r = await fetch(process.env.AMK_API + '/api/guest', { method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '10.8.' + Math.floor(Math.random() * 250) + '.' + (1 + i) }, body: JSON.stringify({ born: '1990-01-01' }) });
    const fid = (await r.json()).id;
    // a friend list keeps only accounts that are signed in
    sql("UPDATE players SET apple = 'test-' || id WHERE id = '" + fid + "'");
    rows.push("('" + id + "', '" + fid + "', 'friend')");
  }
  sql('INSERT INTO friends (a, b, state) VALUES ' + rows.join(', '));
}

async function vip(page) {
  const id = await idOf(page);
  const r = await fetch(process.env.AMK_API + '/api/rc', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: process.env.AMK_HOOK },
    body: JSON.stringify({ event: { type: 'INITIAL_PURCHASE', app_user_id: id, product_id: 'com.aytutuna.amerikano.vip.monthly', transaction_id: 'vip-' + id, original_transaction_id: 'o-vip-' + id, environment: 'SANDBOX', expiration_at_ms: Date.now() + 10 * 86400000 } }),
  });
  expect(r.ok).toBeTruthy();
}

const cases = {
  'a guest': async () => {},
  'a signed-in player with friends': async (page, short) => {
    await signedIn(page, 1);
    await withFriends(page, 6);
    await page.reload();
    await page.waitForSelector('[data-k=quick]');
    await insets(page, short);
  },
  'a VIP adult with the drop ready': async (page, short) => {
    await signedIn(page, 1);
    await vip(page);
    place(page, 'CA');
    await page.reload();
    await insets(page, short);
    await expect(page.locator('[data-k=vipchips]')).toBeVisible();
  },
};

for (const short of [true, false]) {
  for (const [name, setup] of Object.entries(cases)) {
    test('the lobby column fits for ' + name + ' on ' + (short ? '844 x 390' : 'an iPhone 17') + ' at every text size', async ({ page }) => {
      await iphone17(page, 1, 'en', short);
      await setup(page, short);
      for (const k of [1, 1.2, 1.3]) {
        await rescale(page, k);
        const e = await page.evaluate(sideEnds);
        expect(e.bottom, 'text ' + k + ', last child ' + e.last).toBeLessThanOrEqual(e.limit);
        // the friends and Today stay on screen at normal text
        if (name.includes('friends') && k === 1) {
          await expect(page.locator('.hl-side .frc')).toBeVisible();
          expect(await page.locator('.hl-side .frc .frw').count()).toBeGreaterThan(0);
          await expect(page.locator('.hl-side [data-k=today]')).toBeVisible();
          expect(await page.evaluate(() => [...document.querySelectorAll('.hl-side .frc .frw')].filter(r => r.getBoundingClientRect().bottom <= document.querySelector('.frc').getBoundingClientRect().bottom + .5).length)).toBeGreaterThan(0);
        }
      }
    });
  }
}

// the lobby with the Today button, and the sheet's two tabs, in every language: no label that is cut off
for (const lang of ['en', 'tr', 'ar', 'de', 'es', 'fr', 'hi', 'id', 'it', 'ja', 'ko', 'nl', 'pl', 'pt', 'ru', 'uk', 'zh-Hans', 'zh-Hant']) {
  test('Today has no cut label in ' + lang, async ({ page }) => {
    await iphone17(page, 1, lang);
    await expect(page.locator('[data-k=today]')).toBeVisible();
    expect(await page.evaluate(cutLabels), 'lobby').toEqual([]);
    await page.locator('[data-k=today]').dispatchEvent('click');
    await expect(page.locator('.sheet .ms')).toHaveCount(3);
    expect(await page.evaluate(cutLabels), 'missions').toEqual([]);
    await page.locator('[data-k=today_wheel]').click();
    await expect(page.locator('.sheet .odds li')).toHaveCount(8);
    expect(await page.evaluate(cutLabels), 'wheel').toEqual([]);
  });
}
