const { test, expect, guest, signedIn, sql, seedLeague } = require('./fixtures');

const idOf = page => page.evaluate(() => JSON.parse(localStorage.getItem('amerikano.account')).id);
const week = () => Math.floor((Date.now() - 4 * 86400000) / (7 * 86400000));

const open = async page => {
  await page.locator('[data-k=tabtop]').click();
  await page.getByRole('tab', { name: 'League' }).click();
};

test('a player with no match this week sees how to join and the prizes', async ({ page }) => {
  await guest(page);
  await signedIn(page, 1);
  await open(page);
  await expect(page.locator('.sbody')).toContainText("Play a match to join this week's league.");
  await expect(page.locator('.sbody')).toContainText('Places 1 to 3 win 2,000, 1,500 and 1,000 chips.');
  await expect(page.locator('.sbody')).toContainText('You need 5 matches in the week to be ranked.');
  await expect(page.locator('.lgl')).toHaveCount(0);
});

test('a guest is asked to sign in', async ({ page }) => {
  await guest(page);
  await open(page);
  await expect(page.locator('.sbody')).toContainText('Sign in to join the weekly league.');
});

test('the group lists its rows with the prizes and the lines between who moves', async ({ page }) => {
  await guest(page);
  await signedIn(page, 1);
  seedLeague(await idOf(page));
  await open(page);
  const rows = page.locator('.lgl li');
  await expect(rows).toHaveCount(15);
  await expect(page.locator('.lgh')).toContainText('Silver league');
  await expect(page.locator('.lgh')).toContainText('Your place: 8');
  const head = await page.locator('.lgh small').first().textContent();
  const number = Number(/Week (\d+) /.exec(head)[1]);
  expect(number).toBeGreaterThanOrEqual(1);
  expect(number).toBeLessThanOrEqual(53);
  await expect(rows.nth(0)).toHaveClass(/p1/);
  await expect(rows.nth(0).locator('.chips')).toHaveText('4,000');
  await expect(rows.nth(1).locator('.chips')).toHaveText('3,000');
  await expect(rows.nth(2).locator('.chips')).toHaveText('2,000');
  await expect(rows.nth(3).locator('.chips')).toHaveCount(0);
  await expect(rows.nth(0).locator('[aria-label="Top three last week"]')).toHaveCount(1);
  await expect(rows.nth(7)).toHaveClass(/you/);
  await expect(rows.nth(7)).toContainText('850 XP');
  // six go up, six go down, counted over the 13 ranked
  await expect(page.locator('.lgl .cutd')).toHaveCount(1);
  await expect(rows.nth(5)).toHaveClass(/cutd/);
  await expect(page.locator('.lgl .cutu')).toHaveCount(1);
  await expect(rows.nth(8)).toHaveClass(/cutu/);
  await expect(rows.nth(14).locator('.no')).toHaveText('-');
  await expect(page.locator('.sbody')).toContainText('The top 6 move up a league.');
  await expect(page.locator('.sbody')).toContainText('The bottom 6 move down a league.');
  await rows.nth(0).locator('.pick').click();
  await expect(page.locator('.pcard')).toBeVisible();
});

test('a player who has not played enough is told how many matches are missing', async ({ page }) => {
  await guest(page);
  await signedIn(page, 1);
  const id = await idOf(page);
  seedLeague(id);
  sql("UPDATE league_member SET matches = 2 WHERE who = '" + id + "'");
  await open(page);
  await expect(page.locator('.lgh')).toContainText('Matches still needed this week to be ranked: 3');
  await expect(page.locator('.lgl li.you .no')).toHaveText('-');
});

test('last week reads from the closed group', async ({ page }) => {
  await guest(page);
  await signedIn(page, 1);
  const id = await idOf(page);
  const tag = Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0');
  const g = 2000000 + Math.floor(Math.random() * 1000000);
  const [a, b] = ['dd' + tag + '0'.repeat(22), 'dd' + tag + '1'.repeat(22)];
  sql('INSERT INTO personas (id, name_seed, avatar, level, xp, games, wins, chips, topup, busy_at, created) VALUES (\'' + a + "', 120, '1,1,1,0', 4, 300, 9, 3, 5000, 0, 1, 5), ('" + b + "', 121, '1,1,1,0', 5, 300, 9, 3, 5000, 0, 1, 5)");
  sql('INSERT INTO league_group (id, week, tier, cap, humans, closed, test) VALUES (' + g + ', ' + (week() - 1) + ', 1, 16, 1, 1, 0)');
  sql('INSERT INTO league_member (group_id, week, who, fake, xp, matches, last_at, rank, size, move) VALUES (' + g + ', ' + (week() - 1) + ", '" + a + "', 1, 900, 6, 1, NULL, NULL, NULL), (" + g + ', ' + (week() - 1) + ", '" + b + "', 1, 800, 6, 1, NULL, NULL, NULL), (" + g + ', ' + (week() - 1) + ", '" + id + "', 0, 500, 6, 1, 3, 3, 1)");
  await open(page);
  await expect(page.locator('.sbody')).toContainText('Last week: #3 of 3 in Silver league. You won 2,000 chips. You moved up a league.');
});

test('the switch hides the group', async ({ page }) => {
  await guest(page);
  await signedIn(page, 1);
  seedLeague(await idOf(page));
  sql("UPDATE settings SET value = '0' WHERE key = 'leagues'");
  await open(page);
  await expect(page.locator('.sbody')).toContainText('Leagues are paused for now.');
  sql("UPDATE settings SET value = '1' WHERE key = 'leagues'");
});
