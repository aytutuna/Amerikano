const fs = require('fs');
const path = require('path');
const Catalog = require('../../www/js/catalog.js');
const { test, expect, season, guest, fakeStore, sql, place, iphone17, small, cutLabels, cutOff, seedLeague } = require('./fixtures');

const out = path.join(__dirname, 'out');

// WebKit's screenshots add an inline stylesheet, which the page's policy refuses; the other specs run under the policy
test.use({ bypassCSP: true });
const variants = [
  { name: 'phone', w: 844, h: 390 },
  { name: 'large-text', w: 844, h: 390, scale: 1.3 },
  { name: 'ipad-mini', w: 1133, h: 744 },
  { name: 'ipad-air', w: 1180, h: 820 },
  { name: 'ipad-pro-13', w: 1376, h: 1032 },
];

// rows that are known and explained; each line is "project | variant | screen | element | text"
const baseline = (() => {
  try { return fs.readFileSync(path.join(__dirname, 'cutoff-baseline.txt'), 'utf8').split(/\r?\n/).filter(l => l && !l.startsWith('#')); } catch (e) { return []; }
})();

// the profile with its achievements loaded and one of them opened, so the guards read the grid and its line
async function achOpen(page) {
  await expect(page.locator('.sheet .ach-c')).toHaveCount(20);
  await page.locator('[data-k=ach-friends_10]').click();
  await expect(page.locator('[data-k=ach-detail]')).toBeVisible();
}

// a title from the pass and two weekly badges, so the profile draws its honours row
function honours(id) {
  sql("UPDATE players SET title = 'title-2' WHERE id = '" + id + "'");
  sql("INSERT OR IGNORE INTO league_badge (who, week, tier, place) VALUES ('" + id + "', 2900, 1, 2), ('" + id + "', 2901, 2, 3)");
}

for (const v of variants) {
  test('Arabic screens, ' + v.name, async ({ page }, info) => {
    await page.setViewportSize({ width: v.w, height: v.h });
    await fakeStore(page);
    await guest(page, 'ar');
    if (v.scale) {
      await page.evaluate(s => document.documentElement.style.setProperty('font-size', 17 * s + 'px', 'important'), v.scale);
      // the stage reads the new size on a resize and then marks the root zoomed
      await expect(async () => {
        await page.evaluate(() => window.dispatchEvent(new Event('resize')));
        expect(await page.locator('html').getAttribute('class')).toContain('zoomed');
      }).toPass();
    }
    const dir = path.join(out, 'shots');
    fs.mkdirSync(dir, { recursive: true });
    const lines = [];
    async function shot(screen) {
      await page.waitForTimeout(600);
      await page.screenshot({ path: path.join(dir, info.project.name + '-' + v.name + '-' + screen + '.png') });
      for (const c of await page.evaluate(cutOff)) lines.push([info.project.name, v.name, screen, c.el, JSON.stringify(c.text), 'content ' + c.scroll, 'box ' + c.box].join(' | '));
    }
    const sheet = async (k, ready, name) => {
      // in Arabic the top bar runs off the screen, so these buttons cannot be reached by a real click (reported in the cut-off list)
      await page.locator(`[data-k=${k}]`).dispatchEvent('click');
      await expect(page.locator(ready)).toBeVisible();
      if (k === 'me') await achOpen(page);
      await shot(name || k);
      await page.evaluate(() => Sheet.closeAll());
      await expect(page.locator('.sw')).toHaveCount(0);
    };

    await shot('lobby');
    await sheet('me', '.sw');
    await sheet('set', '.sw');
    // the Today sheet, both tabs
    await page.locator('[data-k=today]').dispatchEvent('click');
    await expect(page.locator('.sheet .ms')).toHaveCount(3);
    await shot('today');
    await page.locator('[data-k=today_wheel]').click();
    await expect(page.locator('.sheet .odds li')).toHaveCount(8);
    await shot('today-wheel');
    await page.locator('[data-k=today_pass]').click();
    await expect(page.locator('[data-k=ps-sign]')).toBeVisible();
    await shot('today-season-locked');
    await page.evaluate(() => Sheet.closeAll());
    await expect(page.locator('.sw')).toHaveCount(0);
    await sheet('tokens', '.sw .shop-top');
    // an adult with an account in a place where chips are sold: the Chips tab, and the sheet before a purchase
    const id = await page.evaluate(() => JSON.parse(localStorage.getItem('amerikano.account')).id);
    sql("UPDATE players SET apple = 'test-' || id WHERE id = '" + id + "'");
    place(page, 'CA');
    await page.evaluate(() => Account.refresh());
    sql("INSERT INTO pass_xp (player, season, xp) VALUES ('" + id + "', " + season() + ', 6600)');
    await page.evaluate(() => Account.refresh().then(() => UI.redraw()));
    await page.locator('[data-k=today]').dispatchEvent('click');
    await expect(page.locator('.sheet .ms')).toHaveCount(3);
    await page.locator('[data-k=today_pass]').click();
    await expect(page.locator('.sheet .ps-c.ready').first()).toBeVisible();
    await shot('today-season');
    await page.evaluate(() => Sheet.closeAll());
    await expect(page.locator('.sw')).toHaveCount(0);
    // the profile with a title and the league badge row under the name
    honours(id);
    await sheet('me', '.sw', 'profile-honours');
    // the league view of the leaderboard, with a full group
    seedLeague(id);
    await page.locator('[data-k=tabtop]').dispatchEvent('click');
    await page.locator('.frs .tabs.sub .tab').nth(2).dispatchEvent('click');
    await expect(page.locator('.lgl li')).toHaveCount(15);
    await shot('league');
    await page.locator('[data-k=tabrooms]').dispatchEvent('click');
    await page.locator('[data-k=tokens]').dispatchEvent('click');
    const first = page.locator('.sheet .itile').first();
    await expect(first.locator('.btn.primary')).toBeEnabled();
    await expect(page.locator('.sheet .shop .tab').first()).toHaveAttribute('aria-selected', 'true');
    await shot('chips');
    // the month's limited items at the top of the frame tab
    await page.locator('[data-k=tabframe]').dispatchEvent('click');
    if (Catalog.monthly().length) await expect(page.locator('.sheet .lim .itile')).toHaveCount(1);
    await shot('frames');
    await page.locator('[data-k=tabchips]').dispatchEvent('click');
    // the tab strip scrolls inside the sheet; it never widens the shop
    expect(await page.evaluate(() => { const e = document.querySelector('.sheet .shop'); return e.scrollWidth - e.clientWidth; }), 'the shop is wider than its sheet').toBeLessThanOrEqual(1);
    await first.locator('.btn.primary').dispatchEvent('click');
    await expect(page.locator('.sheet:has(.sale)')).toBeVisible();
    await shot('sale');
    await page.evaluate(() => Sheet.closeAll());
    await expect(page.locator('.sw')).toHaveCount(0);
    await page.click('[data-k=go]');
    await page.click('.sheet .btn.primary');
    await expect(page.locator('#hand .rc').first()).toBeVisible();
    // the first game opens with the task to pick
    await page.locator('.sheet .tk').first().click();
    await expect(page.locator('.sw')).toHaveCount(0);
    await shot('table');
    // an online table the player does not touch: the banner that says the seat is being played for them
    await page.evaluate(() => App.leave(false));
    // a quick play can be refused for a moment while the lobby loads, so the click is tried again until the table shows
    await expect(async () => {
      if (!await page.locator('#game').isVisible()) await page.click('[data-k=quick]');
      await expect(page.locator('#game')).toBeVisible({ timeout: 15000 });
    }).toPass({ timeout: 60000 });
    await expect(page.locator('#idle')).toBeVisible({ timeout: 90000 });
    await shot('away');

    fs.appendFileSync(path.join(out, 'cutoff.txt'), lines.map(l => l + '\n').join(''));
    expect(await page.locator('html').getAttribute('class')).toContain('rtl');
    const key = l => l.split(' | ').slice(0, 4).join(' | ');
    expect(lines.filter(l => !baseline.some(b => key(b) === key(l))), 'text that does not fit').toEqual([]);
  });
}

for (const scale of [1, 1.2, 1.3]) {
  test('nothing a player reads is under 12px on an iPhone 17, text at ' + scale, async ({ page }) => {
    await iphone17(page, scale);
    const seen = {};
    const check = async screen => { await page.waitForTimeout(400); seen[screen] = await page.evaluate(small); };
    const sheet = async (k, ready, screen) => {
      await page.locator(`[data-k=${k}]`).dispatchEvent('click');
      await expect(page.locator(ready)).toBeVisible();
      if (k === 'me') await achOpen(page);
      await check(screen || k);
      await page.evaluate(() => Sheet.closeAll());
      await expect(page.locator('.sw')).toHaveCount(0);
    };
    await check('lobby');
    await sheet('me', '.sw', 'profile');
    await sheet('set', '.sw', 'settings');
    const id = await page.evaluate(() => JSON.parse(localStorage.getItem('amerikano.account')).id);
    sql("UPDATE players SET apple = 'test-' || id WHERE id = '" + id + "'");
    place(page, 'CA');
    await page.evaluate(() => Account.refresh().then(() => UI.redraw()));
    await check('lobby, signed in');
    honours(id);
    await sheet('me', '.sw', 'profile, signed in');
    await page.locator('[data-k=today]').dispatchEvent('click');
    await expect(page.locator('.sheet .ms')).toHaveCount(3);
    await check('today missions');
    await page.locator('[data-k=today_wheel]').click();
    await expect(page.locator('.sheet .odds li')).toHaveCount(8);
    await check('today wheel');
    sql("INSERT INTO pass_xp (player, season, xp) VALUES ('" + id + "', " + season() + ', 6600)');
    await page.locator('[data-k=today_pass]').click();
    await expect(page.locator('.sheet .ps-c.ready').first()).toBeVisible();
    await check('today season');
    await page.evaluate(() => Sheet.closeAll());
    await expect(page.locator('.sw')).toHaveCount(0);
    seedLeague(id);
    await page.locator('[data-k=tabtop]').click();
    await page.locator('.frs .tabs.sub .tab').nth(2).click();
    await expect(page.locator('.lgl li')).toHaveCount(15);
    await check('league');
    await page.locator('[data-k=tabrooms]').click();
    await page.locator('[data-k=tokens]').dispatchEvent('click');
    await page.locator('[data-k=tabframe]').click();
    if (Catalog.monthly().length) await expect(page.locator('.sheet .lim .itile')).toHaveCount(1);
    await check('shop frames');
    await page.locator('[data-k=tabchips]').click();
    // the Chips tab with every pack drawn and buyable, not the Tokens tab or a half-drawn shop
    await expect(page.locator('.sheet .shop .tab').first()).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.sheet .itile')).toHaveCount(7);
    await expect(page.locator('.sheet .itile').first().locator('.btn.primary')).toBeEnabled();
    if (scale === 1) {
      // the adults line under the packs is the last thing in the sheet and shows without scrolling
      expect(await page.evaluate(() => { const b = document.querySelector('.sheet .sh-body'); return b.scrollHeight - b.clientHeight; }), 'the Chips tab scrolls').toBeLessThanOrEqual(1);
    }
    await check('shop chips');
    await page.evaluate(() => Sheet.closeAll());
    await expect(page.locator('.sw')).toHaveCount(0);
    await page.click('[data-k=go]');
    await page.click('.sheet .btn.primary');
    await expect(page.locator('#hand .rc').first()).toBeVisible();
    await check('task picker');
    await page.locator('.sheet .tk').first().click();
    await expect(page.locator('.sw')).toHaveCount(0);
    await check('table');
    expect(seen, 'text under 12px').toEqual({ lobby: [], profile: [], settings: [], 'lobby, signed in': [], 'today missions': [], 'today wheel': [], 'today season': [], league: [], 'profile, signed in': [], 'shop frames': [], 'shop chips': [], 'task picker': [], table: [] });
  });
}

// what is wrong with the table on screen: parts that overlap, plates and bubbles that leave the stage
function tableProblems(o) {
  const box = e => { const r = e && e.getBoundingClientRect(); return r && r.width && r.height ? r : null; };
  const meet = (a, b) => a && b && a.left < b.right - .5 && b.left < a.right - .5 && a.top < b.bottom - .5 && b.top < a.bottom - .5;
  const u = Stage.u;
  const stage = box(document.getElementById('stage'));
  const out = [];
  const status = box(document.getElementById('status'));
  const idle = box(document.getElementById('idle'));
  const piles = box(document.getElementById('piles'));
  const lip = box(document.querySelector('.lip'));
  if (meet(status, piles)) out.push('status over the piles');
  if (meet(status, lip)) out.push('status over the rinfo line');
  const kil = box(document.querySelector('.kil'));
  if (status && kil && status.bottom > kil.top) out.push('status on the stripe');
  // the move buttons beside the hand line and the piles, hit areas included
  for (const b of document.querySelectorAll('.lip > *')) {
    const r = box(b);
    if (r && piles && meet({ left: r.left - 4, right: r.right + 4, top: r.top - 4, bottom: r.bottom + 4 }, { left: piles.left, right: piles.right, top: piles.top, bottom: piles.bottom + 2 * u })) out.push('move button over the piles');
  }
  const melds = box(document.getElementById('melds'));
  // the part of each meld that shows in the box
  const shown = [];
  for (const m of document.querySelectorAll('.meld')) {
    const r = box(m);
    if (!r || !melds) continue;
    const seen = { left: r.left, right: r.right, top: Math.max(r.top, melds.top), bottom: Math.min(r.bottom, melds.bottom) };
    if (seen.bottom > seen.top) shown.push(seen);
  }
  for (const seen of shown) {
    if (meet(status, seen)) out.push('status over a meld');
    if (meet(idle, seen)) out.push('away note over a meld');
    for (const si of document.querySelectorAll('.seat .si')) if (meet(box(si), seen)) out.push('plate over a meld: ' + si.textContent.slice(0, 20));
  }
  if (o && o.row && shown.length) {
    const c = document.querySelector('.meld .mc').getBoundingClientRect();
    const first = document.querySelector('.meld').getBoundingClientRect();
    if (c.width < Math.round(30 * u) - 1) out.push('meld cards under 30u: ' + Math.round(c.width / u));
    if (first.bottom > melds.bottom - 8 * u + 1) out.push('first meld row in the fade');
  }
  const inside = r => r.left >= stage.left - .5 && r.right <= stage.right + .5;
  const seats = [...document.querySelectorAll('.seat')];
  for (const seat of seats) {
    const si = seat.querySelector('.si');
    const name = si.textContent.slice(0, 24);
    const r = box(si);
    if (!r) continue;
    if (!inside(r)) out.push('plate outside the stage: ' + name);
    if (meet(r, piles)) out.push('plate over the piles: ' + name);
    if (si.scrollWidth > si.clientWidth + 1) out.push('plate content wider than the plate: ' + name);
    for (const other of seats) if (other !== seat && meet(r, box(other.querySelector('.av')))) out.push('plate over another picture: ' + name);
    for (const c of si.querySelectorAll('*')) {
      const q = box(c);
      if (q && (!inside(q) || q.right > r.right + 1 || q.left < r.left - 1)) out.push('plate content outside: ' + name + ' > ' + c.className);
    }
    const tag = box(seat.querySelector('.aw'));
    if (tag && !inside(tag)) out.push('tag outside the stage: ' + name);
    // the level badge stays on top of the away tag
    const lv = seat.querySelector('.lv');
    if (tag && box(lv)) {
      const l = box(lv);
      const hit = document.elementFromPoint(l.left + l.width / 2, l.top + l.height / 2);
      if (hit !== lv) out.push('level badge under ' + (hit ? hit.className : 'nothing') + ': ' + name);
    }
  }
  const claim = box(document.querySelector('.sw.claim .sheet'));
  if (idle && claim) {
    if (meet(idle, claim)) out.push('away note under the claim sheet');
    if (claim.top < stage.top - .5) out.push('claim sheet above the stage');
  }
  if (idle) {
    for (const seat of seats) if (meet(idle, box(seat.querySelector('.av')))) out.push('away note over a picture');
    if (meet(idle, box(document.getElementById('tinfo')))) out.push('away note over the task box');
    if (!inside(idle)) out.push('away note outside the stage');
  }
  // the claim sheet's own layer takes the hit test, so bubbles are judged without it
  for (const b of o && o.noBubbles ? [] : document.querySelectorAll('.bub')) {
    const r = box(b);
    if (!r) continue;
    if (!inside(r)) out.push('bubble outside the stage');
    // pointer-events are off on bubbles, so the hit test needs them on
    b.style.pointerEvents = 'auto';
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    b.style.pointerEvents = '';
    if (!top || !b.contains(top)) out.push('bubble under ' + (top ? top.id || top.className : 'nothing'));
  }
  return out;
}

// buttons and tabs whose wording runs out of them
const spots = [
  { name: '4 seats', n: 4 },
  { name: '3 seats', n: 3 },
  { name: '5 seats', n: 5 },
  { name: '5 seats, Russian, own and left seat away', n: 5, lang: 'ru', away: [0, 1] },
  { name: '4 seats, Arabic, own and left seat away', n: 4, lang: 'ar', away: [0, 1] },
  { name: '4 seats, three players opened', n: 4, openers: [1, 2, 3], row: true },
  { name: '5 seats, three opened, top-left seat away', n: 5, away: [0, 2], openers: [1, 3, 4], row: true },
  { name: '4 seats, German, top seat away, away note', n: 4, lang: 'de', away: [2], openers: [1, 3], idle: true, tight: true },
  { name: '4 seats, Indonesian, own seat away', n: 4, lang: 'id', away: [0, 3] },
  { name: '4 seats, away note under a claim sheet', n: 4, idle: true, claim: true },
];
const stages = [
  { name: 'iPhone 17', scale: 1 },
  { name: 'iPhone 17', scale: 1.3 },
  { name: '844 x 390', scale: 1, short: true },
  { name: '844 x 390', scale: 1.3, short: true },
];

for (const st of stages) {
  for (const sp of spots) {
    // a short stage at large text has no room for melds under a tall top plate and a three-line away note
    if (sp.tight && st.short && st.scale > 1) continue;
    test('the table keeps its parts apart on ' + st.name + ': ' + sp.name + ', text at ' + st.scale, async ({ page }) => {
      await iphone17(page, st.scale, sp.lang, st.short);
      // the top bar ends inside the stage
      const edge = await page.evaluate(() => document.querySelector('[data-k=set]').getBoundingClientRect().right - document.getElementById('stage').getBoundingClientRect().right);
      expect(edge, 'the top bar runs past the stage').toBeLessThanOrEqual(0);
      await page.evaluate(n => App.newMatch({ players: n, games: 4, level: 'relaxed' }), sp.n);
      await expect(page.locator('#hand .rc').first()).toBeVisible();
      await page.locator('.sheet .tk').first().click();
      await expect(page.locator('.sw')).toHaveCount(0);
      await expect(page.locator('#status')).not.toBeEmpty();
      await page.evaluate(({ away, openers, n, idle, claim }) => {
        const st = App.state();
        for (const i of away || []) st.players[i].away = true;
        let k = 0;
        for (const owner of openers || []) {
          st.players[owner].opened = true;
          for (let m = 0; m < 2; m++) {
            const cards = [];
            for (let i = 0; i < 4; i++) cards.push(Game.CARDS[k++]);
            st.melds.push({ id: st.mid++, t: 'set', cards: cards, owner: owner });
          }
        }
        // a quick phrase from the right-hand opponent, or from the one at the top right
        let at = 0;
        for (let i = 1; i < n; i++) if (Table.seat(i).dataset.at === 'r' || (!at && Table.seat(i).dataset.at === 'tr')) at = i;
        // one card selected shows both move buttons
        App.tapCard(st.players[0].hand[1].id);
        Social.said({ p: at, k: 'hurry' });
        if (idle) {
          document.getElementById('idle').hidden = false;
          document.getElementById('idle').firstChild.textContent = 'You were away for a while. Tap to come back.';
          window.dispatchEvent(new Event('resize'));
        }
        if (claim) {
          const body = document.createElement('div');
          body.textContent = 'Take the card or pass.';
          Sheet.open({ kind: 'claim', modal: false, dismiss: false, title: 'Take the card?', body: body, actions: [{ label: 'Take', kind: 'primary', fn: () => {} }, { label: 'Pass', kind: 'plain', fn: () => {} }] });
        }
      }, { away: sp.away, openers: sp.openers, n: sp.n, idle: sp.idle, claim: sp.claim });
      await expect(page.locator('.bub')).toBeVisible();
      // cards still flying to their places have no settled position
      await expect(page.locator('#flights > *')).toHaveCount(0);
      await page.evaluate(() => document.fonts.ready);
      // the plate watcher moves the melds a frame later, which a loaded runner can delay past a fixed wait
      // the 30u meld row is asked for at text 1; at 1.3 on the short stage the status leaves no room for it
      await expect.poll(() => page.evaluate(tableProblems, { row: !!sp.row && st.scale === 1, noBubbles: !!sp.claim }), { timeout: 8000 }).toEqual([]);
    });
  }
}

for (const lang of ['ru', 'de']) {
  test('no button label is cut in ' + lang, async ({ page }) => {
    await iphone17(page, 1, lang);
    expect(await page.evaluate(cutLabels), 'lobby').toEqual([]);
    await page.click('[data-k=go]');
    await expect(page.locator('.sheet .btn.primary')).toBeVisible();
    expect(await page.evaluate(cutLabels), 'training').toEqual([]);
    await page.click('.sheet .btn.primary');
    await expect(page.locator('#hand .rc').first()).toBeVisible();
    await page.locator('.sheet .tk').first().click();
    await expect(page.locator('.sw')).toHaveCount(0);
    await page.waitForTimeout(300);
    expect(await page.evaluate(cutLabels), 'table').toEqual([]);
  });
}

test('melds of two opened players stay readable on an iPhone 17 and at 844 x 390', async ({ page }) => {
  await iphone17(page, 1);
  await page.click('[data-k=go]');
  await page.click('.sheet .btn.primary');
  await expect(page.locator('#hand .rc').first()).toBeVisible();
  await page.locator('.sheet .tk').first().click();
  await expect(page.locator('.sw')).toHaveCount(0);
  // a meld of four cards for each of two players, laid straight into the game
  await page.evaluate(() => {
    const st = App.state();
    let n = 0;
    for (const owner of [1, 2]) {
      const cards = [];
      for (let i = 0; i < 4; i++) cards.push(Game.CARDS[n++]);
      st.melds.push({ id: st.mid++, t: 'set', cards: cards, owner: owner });
    }
    const id = st.players[0].hand[0].id;
    App.tapCard(id);
    App.tapCard(id);
  });
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator('#flights > *')).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(await page.evaluate(tableProblems, { row: true })).toEqual([]);
  await page.setViewportSize({ width: 844, height: 390 });
  await page.evaluate(() => {
    for (const k of ['left', 'right', 'bottom']) document.documentElement.style.removeProperty('--safe-area-inset-' + k);
    window.dispatchEvent(new Event('resize'));
  });
  await expect(async () => {
    expect(await page.evaluate(() => Math.round(Stage.u * 100))).toBe(100);
  }).toPass();
  await page.evaluate(() => { const id = App.state().players[0].hand[0].id; App.tapCard(id); App.tapCard(id); });
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator('#flights > *')).toHaveCount(0);
  // the plate watcher moves the melds a frame later, which a loaded runner can delay past a fixed wait
  await expect.poll(() => page.evaluate(tableProblems, { row: true }), { timeout: 8000 }).toEqual([]);
});

test('melds move down when a top plate grows after they are laid', async ({ page }) => {
  await iphone17(page, 1);
  await page.click('[data-k=go]');
  await page.click('.sheet .btn.primary');
  await expect(page.locator('#hand .rc').first()).toBeVisible();
  await page.locator('.sheet .tk').first().click();
  await expect(page.locator('.sw')).toHaveCount(0);
  await page.evaluate(() => {
    const st = App.state();
    st.melds.push({ id: st.mid++, t: 'set', cards: Game.CARDS.slice(0, 4), owner: 1 });
    const id = st.players[0].hand[0].id;
    App.tapCard(id);
    App.tapCard(id);
  });
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator('#flights > *')).toHaveCount(0);
  await page.waitForTimeout(300);
  // grow every top plate without rendering
  await page.evaluate(() => {
    for (const si of document.querySelectorAll('.seat[data-at=t] .si, .seat[data-at=tl] .si, .seat[data-at=tr] .si')) si.style.minHeight = Math.round(70 * Stage.u) + 'px';
  });
  await expect(async () => {
    expect(await page.evaluate(tableProblems, {})).toEqual([]);
  }).toPass({ timeout: 5000 });
});

test('the first meld laid on an empty table runs left to right inside the box', async ({ page }) => {
  await iphone17(page, 1);
  await page.evaluate(() => App.newMatch({ players: 4, games: 4, level: 'relaxed' }));
  await expect(page.locator('#hand .rc').first()).toBeVisible();
  await page.locator('.sheet .tk').first().click();
  await expect(page.locator('.sw')).toHaveCount(0);
  await expect(page.locator('#nomelds')).not.toBeEmpty();
  // a bot lays its first meld: the box has shown the empty-table note until this render
  await page.evaluate(() => {
    const st = App.state();
    st.players[1].opened = true;
    st.melds.push({ id: st.mid++, t: 'set', cards: [0, 1, 2, 3].map(i => Game.CARDS[i]), owner: 1 });
    App.tapCard(st.players[0].hand[0].id);
    App.tapCard(st.players[0].hand[0].id);
  });
  const look = () => page.evaluate(() => {
    const box = document.getElementById('melds').getBoundingClientRect();
    const cards = [...document.querySelectorAll('.meld .mc')].map(c => c.getBoundingClientRect());
    return {
      ordered: cards.every((c, i) => !i || c.left > cards[i - 1].left),
      inside: cards.every(c => c.left >= box.left - 1 && c.right <= box.right + 1),
      step: parseFloat(getComputedStyle(document.querySelector('.meld')).getPropertyValue('--st')),
      count: cards.length,
    };
  });
  await page.waitForTimeout(300);
  for (const when of ['after the first render', 'after a re-layout']) {
    const m = await look();
    expect(m.count, when).toBe(4);
    expect(m.step, 'step ' + when).toBeGreaterThan(0);
    expect(m.ordered, 'left to right ' + when).toBe(true);
    expect(m.inside, 'inside the box ' + when).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event('resize')));
    await page.waitForTimeout(200);
  }
});
