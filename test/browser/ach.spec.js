const { test, expect, guest, signedIn, sql, iphone17, insets, cutOff } = require('./fixtures');

const idOf = page => page.evaluate(() => JSON.parse(localStorage.getItem('amerikano.account')).id);
const profile = async page => {
  await page.locator('[data-k=me]').dispatchEvent('click');
  await expect(page.locator('.sheet .ach-c')).toHaveCount(20);
};

test('the profile lists twenty achievements, the earned ones in colour', async ({ page }) => {
  await guest(page);
  await signedIn(page, 1);
  const id = await idOf(page);
  sql("INSERT INTO ach (player, key, at) VALUES ('" + id + "', 'first_match', 1), ('" + id + "', 'first_win', 1), ('" + id + "', 'first_hand', 1)");
  sql("UPDATE players SET pub_matches = 4, level = 7 WHERE id = '" + id + "'");
  await page.reload();
  await page.waitForSelector('[data-k=quick]');
  await profile(page);
  await expect(page.locator('.sheet .ach-c.on')).toHaveCount(3);
  await expect(page.locator('.sheet .ach-n')).toHaveText('3 of 20 earned');
  await expect(page.locator('.sheet [data-k=ach-first_match]')).toHaveAttribute('aria-label', 'Finish your first match, Earned');
  await expect(page.locator('.sheet [data-k=ach-matches_10]')).toHaveAttribute('aria-label', 'Finish 10 matches, Not earned yet');
  await expect(page.locator('.sheet .ach-d')).toHaveCount(0);
  // a tap names the condition and how far along it is, and a second tap puts it away
  await page.locator('.sheet [data-k=ach-matches_10]').click();
  await expect(page.locator('.sheet [data-k=ach-detail]')).toContainText('Finish 10 matches');
  await expect(page.locator('.sheet [data-k=ach-detail]')).toContainText('4 / 10');
  await expect(page.locator('.sheet [data-k=ach-detail]')).toContainText('+1,000');
  await page.locator('.sheet [data-k=ach-level_10]').click();
  await expect(page.locator('.sheet [data-k=ach-detail]')).toContainText('7 / 10');
  await page.locator('.sheet [data-k=ach-first_win]').click();
  await expect(page.locator('.sheet [data-k=ach-detail]')).toContainText('Earned');
  await page.locator('.sheet [data-k=ach-first_win]').click();
  await expect(page.locator('.sheet .ach-d')).toHaveCount(0);
  // the cells are the same size and in five columns
  const boxes = await page.locator('.sheet .ach-c').evaluateAll(l => l.map(e => { const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.left)]; }));
  expect(new Set(boxes.map(b => b[0])).size).toBe(1);
  expect(new Set(boxes.map(b => b[1])).size).toBe(5);
});

test('a guest sees the grid and a line to sign in', async ({ page }) => {
  await guest(page);
  await profile(page);
  await expect(page.locator('.sheet .ach-c.on')).toHaveCount(0);
  await expect(page.locator('.sheet .ach-n')).toHaveText('0 of 20 earned');
  await expect(page.locator('.sheet')).toContainText('Sign in to collect them.');
});

// the number of the week in the year, as the league writes it
const isoWeek = w => {
  const thu = new Date((w * 7 + 7) * 86400000);
  return Math.floor((thu.getTime() - Date.UTC(thu.getUTCFullYear(), 0, 1)) / 86400000 / 7) + 1;
};
const honours = id => {
  sql("UPDATE players SET title = 'title-2' WHERE id = '" + id + "'");
  sql("INSERT OR IGNORE INTO league_badge (who, week, tier, place) VALUES ('" + id + "', 2900, 1, 2), ('" + id + "', 2901, 2, 3)");
};

test('the profile shows the title and the latest league badge with a count under the name', async ({ page }) => {
  await guest(page);
  await signedIn(page, 1);
  const id = await idOf(page);
  await page.reload();
  await page.waitForSelector('[data-k=quick]');
  await profile(page);
  await expect(page.locator('.sheet .pf-hon')).toBeHidden();
  await page.evaluate(() => Sheet.closeAll());
  honours(id);
  await profile(page);
  const hon = page.locator('.sheet .pf-hon');
  await expect(hon.locator('.pf-ttl')).toHaveText('Veteran');
  await expect(hon.locator('.pf-bdg')).toHaveText('Top three, Gold, week ' + isoWeek(2901) + ' · Badges: 2');
  await expect(hon.locator('.pf-bdg .bdg')).toBeVisible();
});

for (const scale of [1, 1.2, 1.3]) {
  test('the grid fits the profile sheet on an iPhone 17, text at ' + scale, async ({ page }) => {
    await iphone17(page, 1);
    // the reload drops the insets and the text size, so they are set again
    await signedIn(page, 1);
    await insets(page);
    await page.evaluate(k => document.documentElement.style.setProperty('font-size', 17 * k + 'px', 'important'), scale);
    await expect(async () => {
      await page.evaluate(() => window.dispatchEvent(new Event('resize')));
      expect(await page.evaluate(() => Math.round(parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--tz')) * 100))).toBe(Math.round(scale * 100));
    }).toPass();
    await profile(page);
    await page.locator('.sheet [data-k=ach-first_friend]').click();
    await expect(page.locator('.sheet [data-k=ach-detail]')).toBeVisible();
    const fit = await page.evaluate(() => {
      const body = document.querySelector('.sheet .sh-body').getBoundingClientRect();
      return [...document.querySelectorAll('.sheet .ach-c, .sheet .ach-d')].filter(e => {
        const r = e.getBoundingClientRect();
        return r.left < body.left - 1 || r.right > body.right + 1;
      }).length;
    });
    expect(fit, 'cells or text outside the sheet').toBe(0);
    expect((await page.evaluate(cutOff)).filter(c => c.in || /ach/.test(c.el)), 'cut text').toEqual([]);
  });
}

// the longest line, in every language, stays inside its box
for (const lang of ['en', 'tr', 'ar', 'de', 'es', 'fr', 'hi', 'id', 'it', 'ja', 'ko', 'nl', 'pl', 'pt', 'ru', 'uk', 'zh-Hans', 'zh-Hant']) {
  test('the achievement text is not cut off in ' + lang, async ({ page }) => {
    await iphone17(page, 1, lang);
    honours(await idOf(page));
    await profile(page);
    await expect(page.locator('.sheet .pf-bdg')).toBeVisible();
    expect((await page.evaluate(cutOff)).filter(c => /pf-/.test(c.el)), 'honours row').toEqual([]);
    const keys = await page.locator('.sheet .ach-c').evaluateAll(l => l.map(e => e.dataset.k));
    for (const k of keys) {
      await page.locator('.sheet [data-k=' + k + ']').click();
      await expect(page.locator('.sheet [data-k=ach-detail]')).toBeVisible();
      expect((await page.evaluate(cutOff)).filter(c => c.in || /ach|pf-/.test(c.el)), k).toEqual([]);
    }
  });
}

// last, since it flips a setting every test shares
test('with the switch off the profile says so', async ({ page }) => {
  await guest(page);
  await signedIn(page, 1);
  sql("UPDATE settings SET value = '0' WHERE key = 'ach'");
  try {
    await page.locator('[data-k=me]').dispatchEvent('click');
    await expect(page.locator('.sheet .ach')).toContainText('Achievements are not available right now.');
    await expect(page.locator('.sheet .ach-c')).toHaveCount(0);
  } finally {
    sql("UPDATE settings SET value = '1' WHERE key = 'ach'");
  }
});
