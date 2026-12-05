const { test, expect, guest, pickBorn, signedIn, fakeStore, confirmSale, sql } = require('./fixtures');

test('guest sign-in reaches the lobby', async ({ page }) => {
  await page.goto(process.env.AMK_WEB + '/');
  await expect(page.locator('[data-k=guest]')).toBeVisible();
  await pickBorn(page);
  await page.click('[data-k=guest]');
  await expect(page.locator('[data-k=me]')).toBeVisible();
  await expect(page.locator('[data-k=quick]')).toBeEnabled();
});

// One step for the human at a Training table, from what the app says the phase is. Returns what it did.
async function humanStep(page) {
  const s = await page.evaluate(() => {
    const st = App.state();
    return { phase: st.phase, mine: st.turn === 0, claim: st.phase === 'claim' && Game.claimer(st) === 0, picked: App.sel.size };
  });
  if (s.phase === 'choose' && s.mine) {
    await page.locator('.sheet .tk').first().click();
    return 'choose';
  }
  if (s.claim) {
    await page.locator('.sheet .btn.plain').click();
    return 'pass';
  }
  if (s.phase === 'draw' && s.mine) {
    await page.click('#stock');
    return 'draw';
  }
  if (s.phase === 'play' && s.mine) {
    if (!s.picked) await page.locator('#hand .rc').first().click();
    await page.click('#discard');
    return 'discard';
  }
  return '';
}

test('a Training hand: draw and discard', async ({ page }) => {
  await guest(page);
  await page.click('[data-k=go]');
  await page.click('.sheet .btn.primary');
  await expect(page.locator('#game')).toBeVisible();
  const did = new Set();
  await expect.poll(async () => {
    const d = await humanStep(page);
    if (d) did.add(d);
    return did.has('draw') && did.has('discard');
  }, { timeout: 60000, intervals: [200] }).toBe(true);
  // the discard went through: the turn moved on to someone else
  await expect.poll(() => page.evaluate(() => App.state().turn), { timeout: 15000 }).not.toBe(0);
});

test('quick play to the end of an online match', async ({ page }) => {
  await guest(page);
  await page.click('[data-k=quick]');
  await expect(page.locator('#game')).toBeVisible({ timeout: 60000 });
  // the turn clock runs fast on the test server, so the computer plays for the person when they do not
  await expect.poll(() => page.evaluate(() => App.state().phase), { timeout: 200000, intervals: [500] }).toBe('matchend');
  await expect(page.locator('.sw.paper .hero')).toBeVisible();
});

test('after two missed turns the seat shows away with a button to take it back', async ({ page }) => {
  await guest(page);
  await page.click('[data-k=quick]');
  await expect(page.locator('#game')).toBeVisible({ timeout: 60000 });
  const idle = page.locator('#idle');
  await expect(idle).toBeHidden();
  // the clock runs fast on the test server: the first missed turn is played for the person, the second sets the seat away
  await expect(idle).toBeVisible({ timeout: 90000 });
  await expect(idle).toContainText('Your time ran out');
  // two missed turns can pass in about a second on the test server, so the note can be back before a poll sees it gone
  await page.evaluate(() => {
    const e = document.getElementById('idle');
    new MutationObserver((_, o) => { if (e.hidden) { window.backSeen = true; o.disconnect(); } }).observe(e, { attributes: true });
  });
  await page.click('#here');
  await page.waitForFunction(() => window.backSeen, null, { timeout: 15000 });
  // the count starts over, so it takes two more missed turns to show again
  await expect(idle).toBeVisible({ timeout: 90000 });
});

test('an online table never says bot, and a computer player away reads like anyone away', async ({ page }) => {
  // every match sends one computer player away for a while, an odds setting only the test server reads
  sql("INSERT OR REPLACE INTO settings (key, value) VALUES ('awayodds', '1')");
  try {
    await guest(page);
    // the test server makes the time away a fraction of a second and it can come before the table is checked,
    // so every change to the page is watched from before the seat is taken
    await page.evaluate(() => {
      const o = new MutationObserver(() => {
        const e = document.querySelector('.seat.away:not([data-p="0"]) .aw');
        if (e && e.textContent) { window.awaySeen = e.textContent; o.disconnect(); }
      });
      o.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    });
    await page.click('[data-k=quick]');
    await expect(page.locator('#game')).toBeVisible({ timeout: 60000 });
    await expect(page.locator('.seat .tw', { hasText: 'Bot' })).toHaveCount(0);
    const word = await page.evaluate(() => I18n.t('away'));
    const seen = await page.waitForFunction(() => window.awaySeen, null, { timeout: 90000 });
    expect(await seen.jsonValue()).toBe(word);
    // and it comes back
    await expect(page.locator('.seat.away:not([data-p="0"])')).toHaveCount(0, { timeout: 90000 });
    await expect(page.locator('.seat .tw', { hasText: 'Bot' })).toHaveCount(0);
  } finally {
    sql("DELETE FROM settings WHERE key = 'awayodds'");
  }
});

test('shop: buy a token pack and wear a cosmetic', async ({ page }) => {
  await fakeStore(page);
  await guest(page);
  await signedIn(page);
  await page.click('[data-k=tokens]');
  const tiles = page.locator('.sheet .itile');
  // the store's prices arrive after the sheet opens
  await expect(tiles.nth(1).locator('.btn.primary')).toBeEnabled();
  await tiles.nth(1).locator('.btn.primary').click();
  await confirmSale(page);
  // the sheet's own sync is still inside the server's ten second gap, so the app waits it out
  await expect(page.locator('.shop-bal')).toContainText('500', { timeout: 40000 });
  await page.click('[data-k=tabframe]');
  // the month's limited frame may sit first, so pick the brass one by name
  const frame = page.locator('.sheet .itile').filter({ hasText: 'Brass ring' });
  await frame.locator('.btn.primary').click();
  await frame.locator('.btn.primary').click();
  await expect(frame.locator('.btn.plain')).toBeVisible();
  await expect(page.locator('.shop-bal')).toContainText('250');
  await frame.locator('.btn.plain').click();
  await expect(page.locator('.sheet .itile.worn')).toHaveCount(1);
  const worn = await page.evaluate(() => Account.call('GET', '/api/shop'));
  expect(worn.worn.frame).toBe('frame-brass');
});

test('a quick phrase and an emote at an online table', async ({ page }) => {
  await guest(page);
  await page.click('[data-k=quick]');
  await expect(page.locator('#chat')).toBeVisible({ timeout: 60000 });
  await page.click('#chat');
  const phrase = page.locator('.sheet .says .btn').first();
  const said = await phrase.textContent();
  await phrase.click();
  await expect(page.locator('.seat[data-p="0"] .bub:not(.emo)', { hasText: said })).toHaveCount(1);
  await page.click('#chat');
  await page.locator('.sheet .emos .emo').first().click();
  await expect(page.locator('.seat[data-p="0"] .bub.emo use[href="#e-smile"]')).toHaveCount(1);
  // leaving a public table can cost chips, and the pause sheet says so
  await page.click('#menu');
  await expect(page.locator('.sheet .note', { hasText: 'Leaving a public table can cost chips' })).toBeVisible();
});

test('a 1,000 cup from joining to the result', async ({ page }) => {
  test.setTimeout(360000);
  await guest(page);
  await signedIn(page);
  await page.click('[data-k=tabcups]');
  await page.click('[data-k=cup1000]');
  await expect(page.locator('#cup')).toBeVisible({ timeout: 60000 });
  const title = page.locator('.sw.paper:has(.hero) .sh-title');
  // A first round that ends with a place in the final shows "Through" and moves on to the final by itself when the other table
  // is done, so the sheet may or may not still be there to press. Anything else is the result.
  await expect.poll(async () => {
    if (!await title.count()) return 'playing';
    if (/^Through/.test(await title.first().textContent())) return 'through';
    return 'result';
  }, { timeout: 300000, intervals: [500] }).toBe('result');
  await page.locator('.sw .sh-acts .btn.primary').click();
  await expect(page.locator('[data-k=tabcups]')).toBeVisible();
});

test('no pace switch, and the friend table form takes any stake in tens', async ({ page }) => {
  await guest(page);
  await signedIn(page);
  await expect(page.locator('[data-f^=mode]')).toHaveCount(0);
  await expect(page.locator('#home')).not.toContainText(/Fast/);
  await page.click('[data-k=friends]');
  const stake = page.locator('.sheet [data-f=stake]');
  await expect(stake).toHaveValue('100');
  await expect(page.locator('.sheet [data-f^=level]')).toHaveCount(0);
  await expect(page.locator('.sheet [data-f^=mode]')).toHaveCount(0);
  await stake.fill('15');
  await page.locator('.sheet .sh-acts .btn.primary').click();
  await expect(page.getByText('The stake must be a multiple of 10.')).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();
  await page.click('[data-k=friends]');
  await stake.fill('100');
  await page.locator('.sheet .sh-acts .btn.primary').click();
  await expect(page.getByText('A friend table with a stake needs 10 finished matches').first()).toBeVisible();
});

// a second player in a browser of their own, from an address of their own
async function otherGuest(browser) {
  const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  const ip = '10.8.' + Math.floor(Math.random() * 250) + '.' + Math.floor(Math.random() * 250);
  await page.route('**/api/guest', route => route.continue({ headers: Object.assign({}, route.request().headers(), { 'cf-connecting-ip': ip }) }));
  await page.addInitScript(() => localStorage.setItem('amerikano.settings', JSON.stringify({ lang: 'en', speed: 'fast' })));
  await page.goto(process.env.AMK_WEB + '/');
  await pickBorn(page);
  await page.click('[data-k=guest]');
  await page.waitForSelector('[data-k=quick]');
  await signedIn(page);
  return { ctx, page };
}

async function makeTable(page) {
  await page.click('[data-k=friends]');
  await expect(page.locator('.sheet [data-k=code]')).toHaveCount(0);
  await page.fill('.sheet [data-f=stake]', '0');
  await page.locator('.sheet .sh-acts .btn.primary').click();
  await expect(page.locator('.wt-table')).toBeVisible({ timeout: 30000 });
  return page.evaluate(() => Net.code());
}

test('a friend table is joined by an invitation, and a code or a link opens nothing', async ({ page, browser }) => {
  await guest(page);
  await signedIn(page);
  const code = await makeTable(page);
  expect(code).toMatch(/^[A-Z]{4}$/);
  await expect(page.locator('[data-f=share]')).toHaveCount(0);

  const other = await otherGuest(browser);
  const ids = [page, other.page].map(p => p.evaluate(() => Account.id()));
  const [host, guest2] = await Promise.all(ids);
  await page.evaluate(id => Account.call('POST', '/api/friend', { id: id }), guest2);
  await other.page.evaluate(id => Account.call('POST', '/api/friend', { id: id }), host);

  await expect(page.locator('.wt-table .ws:not(.free)')).toHaveCount(1);
  await page.click('[data-f=invite]');
  await page.locator('.sheet [data-pid="' + guest2 + '"]').click();
  await other.page.locator('#toast .btn.primary').click();
  await expect(page.locator('.wt-table .ws:not(.free)')).toHaveCount(2, { timeout: 30000 });
  await expect(other.page.locator('.wt-table')).toBeVisible();

  // a push for the same invitation asks first, and the invitation still stands after leaving
  await other.page.locator('.sheet .btn.plain', { hasText: 'Leave' }).click();
  await expect(page.locator('.wt-table .ws:not(.free)')).toHaveCount(1, { timeout: 30000 });
  await other.page.evaluate(c => UI.invited(c), code);
  await expect(other.page.locator('.sheet .sh-title')).toHaveText('Join this table?');
  await other.page.locator('.sheet .sh-acts .btn.primary').click();
  await expect(page.locator('.wt-table .ws:not(.free)')).toHaveCount(2, { timeout: 30000 });
  await other.ctx.close();
});

test('a host with free seats opens the table at a public stake, and is told when someone cannot take it', async ({ page }) => {
  await guest(page);
  await signedIn(page);
  await makeTable(page);
  await expect(page.locator('.wt-side [data-f^=openStake]')).toHaveCount(5);
  await expect(page.locator('.wt-side [data-f=start]')).toHaveText('Open to others');
  await page.locator('.wt-side [data-f=start]').click();
  await expect(page.getByText('Someone at the table cannot play at that stake.')).toBeVisible();
  await expect(page.locator('.wt-side [data-f=start]')).toBeEnabled();
});

test('a cooldown from leaving locks the tables it covers and shows the time left', async ({ page }) => {
  await guest(page);
  await signedIn(page, 10, ', cool_until = ' + (Date.now() + 14 * 60000) + ', cool_stake = 500');
  await expect(page.locator('[data-k=room100]')).toBeEnabled();
  for (const s of [500, 2500]) {
    await expect(page.locator('[data-k=room' + s + ']')).toBeDisabled();
    await expect(page.locator('[data-k=room' + s + ']')).toContainText('Wait 14 min');
  }
});

test('deleting an account tells a VIP subscriber to stop the subscription first, and nobody else', async ({ page }) => {
  await guest(page);
  const ask = async () => {
    await page.click('[data-k=me]');
    await page.click('.sheet [data-f=delete]');
    await expect(page.locator('.sheet [data-f=deleteGo]')).toBeVisible();
  };
  await ask();
  await expect(page.locator('.sheet [data-f=deleteVip]')).toHaveCount(0);
  const id = await page.evaluate(() => JSON.parse(localStorage.getItem('amerikano.account')).id);
  sql("UPDATE players SET vip_until = " + (Date.now() + 30 * 86400000) + " WHERE id = '" + id + "'");
  await page.reload();
  await page.waitForSelector('[data-k=quick]');
  await ask();
  await expect(page.locator('.sheet [data-f=deleteVip]')).toContainText('does not cancel your VIP subscription');
});

test('tables above the player level are locked and say what they need', async ({ page }) => {
  await guest(page);
  await expect(page.locator('[data-k=room100]')).toBeEnabled();
  await expect(page.locator('[data-k=room100]')).toContainText('fee 5');
  await expect(page.locator('[data-k=room500]')).toBeDisabled();
  await expect(page.locator('[data-k=room500]')).toContainText('Lv 4');
  // a guest is shut out of the larger tables whatever the level, and a signed-in account sees the level instead
  await expect(page.locator('.hl-hd .note')).toHaveText('Sign in to play here');
  await expect(page.locator('[data-k=room2500]')).not.toContainText('Sign in to play here');
  await page.click('[data-k=room2500]');
  await expect(page.locator('.sheet')).toContainText('Keep your progress');
  await page.locator('.sheet .sh-acts .btn.quiet').click();
  await signedIn(page);
  await expect(page.locator('[data-k=room2500]')).toContainText('Lv 10');
  await signedIn(page, 4);
  await expect(page.locator('[data-k=room500]')).toBeEnabled();
});

// A friend table that waits for its host, with the second seat held by a test client: the app's quick play is answered with that
// seat, but only when the test says so, so the finding sheet stays up as long as the test wants.
async function waitingSeat(page) {
  const WebSocket = require('../../server/node_modules/ws');
  const ws = path => new WebSocket(process.env.AMK_API.replace('http', 'ws') + path);
  let n = Math.floor(Math.random() * 15000);
  const account = async () => {
    n++;
    const r = await fetch(process.env.AMK_API + '/api/guest', { method: 'POST', headers: { 'cf-connecting-ip': '10.7.' + Math.floor(n / 250) + '.' + (n % 250) }, body: JSON.stringify({ born: '1990-01-15' }) });
    const g = await r.json();
    // a friend table is for accounts with an identity
    sql("UPDATE players SET apple = 'test-' || id WHERE id = '" + g.id + "'");
    return g.id + '.' + g.secret;
  };
  const talk = (sock, hello) => new Promise((res, rej) => {
    const seen = [];
    sock.on('open', () => sock.send(JSON.stringify(hello)));
    sock.on('error', rej);
    sock.on('message', d => {
      const m = JSON.parse(d.toString());
      seen.push(m);
      if (m.t === 'joined') res(Object.assign(m, { seen: seen }));
    });
  });
  const [a, b] = [await account(), await account()];
  const host = ws('/ws/new');
  const first = await talk(host, { t: 'create', auth: a, players: 4, games: 4, stake: 0 });
  const other = ws('/ws/' + first.code);
  // the dev server seats a join without an invitation when the test says so
  const second = await talk(other, { t: 'join', auth: b, pass: true });
  let release = null;
  await page.routeWebSocket(/\/ws\/hub$/, route => {
    const server = route.connectToServer();
    route.onMessage(m => {
      let t = '';
      try { t = JSON.parse(m).t; } catch (e) { /* a ping */ }
      if (t !== 'quick') return server.send(m);
      release = () => route.send(JSON.stringify({ t: 'seated', code: second.code, seat: second.seat, token: second.token }));
    });
    server.onMessage(m => route.send(m));
  });
  const rooms = [];
  host.on('message', d => { const m = JSON.parse(d.toString()); if (m.t === 'room') rooms.push(m); });
  return {
    answer: () => release(),
    seats: () => (rooms.length ? rooms[rooms.length - 1].seats.filter(Boolean).length : 2),
    close: () => { host.close(); other.close(); },
  };
}

test('Cancel on the finding sheet withdraws the seat and no table sheet follows', async ({ page }) => {
  const table = await waitingSeat(page);
  await guest(page);
  await page.click('[data-k=quick]');
  await expect(page.locator('.sheet .sh-title')).toHaveText('Finding players');
  await page.locator('.sheet .btn', { hasText: 'Cancel' }).click();
  await expect(page.locator('.sw')).toHaveCount(0);
  await expect(page.locator('[data-k=quick]')).toBeVisible();
  // the hub's answer comes back: the app sits down, leaves again and shows nothing
  table.answer();
  await expect.poll(() => table.seats(), { timeout: 10000 }).toBe(1);
  await page.waitForTimeout(3000);
  await expect(page.locator('.sw')).toHaveCount(0);
  await expect(page.locator('[data-k=quick]')).toBeVisible();
  table.close();
});

test('Cancel after the hub seated the player but before the table answered still leaves', async ({ page }) => {
  const table = await waitingSeat(page);
  const held = [];
  let hold = true;
  await page.routeWebSocket(/\/ws\/(?!hub$|new$)[^/]+$/, route => {
    const server = route.connectToServer();
    route.onMessage(m => server.send(m));
    server.onMessage(m => {
      if (hold) held.push(m);
      else route.send(m);
    });
    page.release = () => { hold = false; held.splice(0).forEach(m => route.send(m)); };
  });
  await guest(page);
  await page.click('[data-k=quick]');
  await expect(page.locator('.sw')).toHaveCount(1);
  table.answer();
  await expect.poll(() => held.length).toBeGreaterThan(0);
  await page.locator('.sheet .btn', { hasText: 'Cancel' }).click();
  await expect(page.locator('.sw')).toHaveCount(0);
  page.release();
  await expect.poll(() => table.seats(), { timeout: 10000 }).toBe(1);
  await page.waitForTimeout(3000);
  await expect(page.locator('.sw')).toHaveCount(0);
  await expect(page.locator('[data-k=quick]')).toBeVisible();
  table.close();
});

test('Escape and a tap outside cancel the finding sheet', async ({ page }) => {
  const table = await waitingSeat(page);
  await guest(page);
  await page.click('[data-k=quick]');
  await expect(page.locator('.sw')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('.sw')).toHaveCount(0);
  table.answer();
  await expect.poll(() => table.seats(), { timeout: 10000 }).toBe(1);
  await expect(page.locator('.sw')).toHaveCount(0);
  table.close();
});

test('a tap outside the finding sheet cancels it', async ({ page }) => {
  const table = await waitingSeat(page);
  await guest(page);
  await page.click('[data-k=quick]');
  await expect(page.locator('.sw')).toHaveCount(1);
  await page.locator('.scrim').click({ position: { x: 5, y: 5 } });
  await expect(page.locator('.sw')).toHaveCount(0);
  table.answer();
  await expect.poll(() => table.seats(), { timeout: 10000 }).toBe(1);
  await expect(page.locator('.sw')).toHaveCount(0);
  table.close();
});

test('the best-value ribbon sits on the pack that gives the most tokens, and the VIP card still says the pass is coming', async ({ page }) => {
  await fakeStore(page);
  await guest(page);
  await signedIn(page);
  await page.click('[data-k=tokens]');
  const tiles = page.locator('.sheet .itile');
  await expect(tiles.nth(1).locator('.btn.primary')).toBeEnabled();
  const ribbons = await page.evaluate(() => [...document.querySelectorAll('.sheet .itile')].map(t => (t.querySelector('.rbn') || {}).textContent || ''));
  // seven packs: the 1,200 one is called popular and the largest gives the most tokens for the money
  expect(ribbons.filter(Boolean)).toEqual(['Popular', 'Best value']);
  expect(ribbons[2]).toBe('Popular');
  expect(ribbons[ribbons.length - 1]).toBe('Best value');
  await page.click('[data-k=tabvip]');
  await expect(page.locator('.sheet')).toContainText('Premium season pass included');
});

test('voice stays off in the build even when the server says it is on', async ({ page }) => {
  await guest(page);
  await page.evaluate(() => Voice.hub(true));
  expect(await page.evaluate(() => [Voice.can(), Voice.on()])).toEqual([false, false]);
  await page.click('[data-k=quick]');
  await expect(page.locator('#hand .rc').first()).toBeVisible({ timeout: 60000 });
  await expect(page.locator('#mic')).toBeHidden();
  await expect(page.locator('#spk')).toBeHidden();
});
