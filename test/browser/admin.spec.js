const { test, expect, sql } = require('./fixtures');

test('the admin page asks for the key and saves a setting', async ({ page }) => {
  await page.goto(process.env.AMK_API + '/admin');
  await page.fill('#key', 'not the key');
  await page.click('#go');
  await expect(page.locator('#msg')).toHaveText('auth');
  await expect(page.locator('#main')).toBeHidden();
  await page.fill('#key', process.env.AMK_ADMIN);
  await page.click('#go');
  await expect(page.locator('#main')).toBeVisible();
  await page.fill('textarea[data-k=chipsoff]', 'TR');
  // the page refreshes after the save; a reload while that request is in flight is an error in WebKit
  const refreshed = page.waitForResponse(r => r.url().endsWith('/admin/api/overview'));
  await page.click('button[data-save=chipsoff]');
  await refreshed;
  await expect(page.locator('#log tr', { hasText: 'chipsoff' }).first()).toBeVisible();
  await page.reload();
  await expect(page.locator('textarea[data-k=chipsoff]')).toHaveValue('TR');
  // the log of an earlier run in the same server may already hold rows
  await expect(page.locator('#log tr', { hasText: 'chipsoff' }).first()).toBeVisible();
  const rows = await page.locator('#log tr', { hasText: 'chipsoff' }).count();
  await page.fill('textarea[data-k=chipsoff]', '');
  await page.click('button[data-save=chipsoff]');
  await expect(page.locator('#log tr', { hasText: 'chipsoff' })).toHaveCount(rows + 1);
});

test('the admin page mutes a player from the report list', async ({ page }) => {
  const api = process.env.AMK_API;
  // the server lets one address make three guests a minute
  const made = await fetch(api + '/api/guest', { method: 'POST', headers: { 'cf-connecting-ip': '10.7.' + Math.floor(Math.random() * 250) + '.' + Math.floor(Math.random() * 250) }, body: JSON.stringify({ born: '1990-01-15' }) });
  const target = await made.json();
  const sender = await (await fetch(api + '/api/guest', { method: 'POST', headers: { 'cf-connecting-ip': '10.8.' + Math.floor(Math.random() * 250) + '.' + Math.floor(Math.random() * 250) }, body: JSON.stringify({ born: '1990-01-15' }) })).json();
  // a profile report, so there is a row to pick the player from
  const aged = await (await fetch(api + '/api/guest', { method: 'POST', headers: { 'cf-connecting-ip': '10.6.' + Math.floor(Math.random() * 250) + '.' + Math.floor(Math.random() * 250) }, body: JSON.stringify({ born: '1990-01-15' }) })).json();
  const rep = await fetch(api + '/api/report', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + aged.id + '.' + aged.secret }, body: JSON.stringify({ pid: target.id, ctx: 'profile', text: 'rude ' + target.id.slice(0, 8) }) });
  expect(rep.status).toBe(200);
  // only an account with an identity can write to anyone
  sql("UPDATE players SET apple = 'test-' || id WHERE id = '" + target.id + "'");
  const dm = () => fetch(api + '/api/dm', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + target.id + '.' + target.secret }, body: JSON.stringify({ to: sender.id, text: 'hi' }) }).then(r => r.json());
  expect((await dm()).error).toBe('nodm');

  await page.goto(api + '/admin');
  await page.fill('#key', process.env.AMK_ADMIN);
  await page.click('#go');
  const row = page.locator('#reports tr', { hasText: 'rude ' + target.id.slice(0, 8) });
  await expect(row).toBeVisible();
  await row.locator('td[data-id="' + target.id + '"]').click();
  await expect(page.locator('#pid')).toHaveValue(target.id);
  await page.click('button[data-do=mute]');
  await expect(page.locator('#log tr', { hasText: 'mute' }).filter({ hasText: target.id }).first()).toBeVisible();
  await expect(row.locator('td[data-id="' + target.id + '"]')).toContainText('muted');
  expect((await dm()).error).toBe('mute');
  await page.click('button[data-do=unmute]');
  await expect(row.locator('td[data-id="' + target.id + '"]')).not.toContainText('muted');
  expect((await dm()).error).toBe('nodm');
});

test('the admin page deletes a guest against its code and logs an order', async ({ page }) => {
  const api = process.env.AMK_API;
  const ip = () => '10.5.' + Math.floor(Math.random() * 250) + '.' + Math.floor(Math.random() * 250);
  const g = await (await fetch(api + '/api/guest', { method: 'POST', headers: { 'cf-connecting-ip': ip() }, body: JSON.stringify({ born: '1990-01-15' }) })).json();
  const mine = { Authorization: 'Bearer ' + g.id + '.' + g.secret };
  const { code } = await (await fetch(api + '/api/me/code', { headers: mine })).json();
  expect(code).toMatch(/^[0-9a-f]{10}$/);

  await page.goto(api + '/admin');
  await page.fill('#key', process.env.AMK_ADMIN);
  await page.click('#go');
  await page.fill('#pid', g.id);
  const answers = ['0000000000', code];
  page.on('dialog', d => d.accept(answers.shift()));
  await page.click('button[data-do=delete]');
  await expect(page.locator('#msg')).toHaveText('delete: code');
  expect((await fetch(api + '/api/me', { headers: mine })).status).toBe(200);
  await page.click('button[data-do=delete]');
  await expect(page.locator('#log tr', { hasText: 'delete' }).filter({ hasText: g.id }).first()).toBeVisible();
  expect((await fetch(api + '/api/me', { headers: mine })).status).toBe(401);

  await page.fill('#pid', '');
  await page.click('#order');
  await expect(page.locator('#msg')).toHaveText('order: order');
  await page.fill('#oauth', 'Istanbul court');
  await page.fill('#oasked', 'remove a name');
  await page.fill('#odone', 'name changed');
  await page.click('#order');
  await expect(page.locator('#log tr', { hasText: 'order' }).filter({ hasText: 'Istanbul court' }).first()).toBeVisible();
  await expect(page.locator('#oauth')).toHaveValue('');
});

test('the admin page warns while the test clock is on and sets a day shift', async ({ page }) => {
  const api = process.env.AMK_API;
  const ip = () => '10.4.' + Math.floor(Math.random() * 250) + '.' + Math.floor(Math.random() * 250);
  const g = await (await fetch(api + '/api/guest', { method: 'POST', headers: { 'cf-connecting-ip': ip() }, body: JSON.stringify({ born: '1990-01-15' }) })).json();
  await page.goto(api + '/admin');
  await page.fill('#key', process.env.AMK_ADMIN);
  await page.click('#go');
  await expect(page.locator('#main')).toBeVisible();
  await expect(page.locator('#rtwarn')).toBeHidden();
  const save = async (k, v) => {
    await page.fill('textarea[data-k=' + k + ']', v);
    const refreshed = page.waitForResponse(r => r.url().endsWith('/admin/api/overview'));
    await page.click('button[data-save=' + k + ']');
    await refreshed;
  };
  // the page redraws after each action, so the next one waits for that
  const act = async what => {
    const refreshed = page.waitForResponse(r => r.url().endsWith('/admin/api/overview'));
    await page.click('button[data-do=' + what + ']');
    await refreshed;
  };
  // a row for the rematch table, which shares the page with the day shift field
  sql("INSERT OR REPLACE INTO persona_day (day, kind, stake, matches, rm_human, rm_human_yes) VALUES (99999, 'public', 7777, 4, 2, 1)");
  await page.fill('#pid', g.id);
  await page.fill('#dsdays', '3');
  await save('rewardtest', '1');
  await expect(page.locator('#rtwarn')).toBeVisible();
  await act('dshift');
  await expect(page.locator('#log tr', { hasText: 'dshift' }).filter({ hasText: g.id }).first()).toBeVisible();
  await page.click('button[data-do=show]');
  await expect(page.locator('#pinfo')).toContainText('"rewards"');
  await expect(page.locator('#pinfo')).toContainText('"dshift": 3');
  await page.fill('#dsdays', '0');
  await act('dshift');
  await save('rewardtest', '0');
  await expect(page.locator('#rtwarn')).toBeHidden();
  await expect(page.locator('#days tr', { hasText: '7777' })).toHaveCount(1);
  sql('DELETE FROM persona_day WHERE stake = 7777');
});
