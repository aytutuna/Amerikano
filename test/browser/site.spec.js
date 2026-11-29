const { test, expect } = require('./fixtures');

test('an unknown address gets a real 404 page in English and Turkish', async ({ page }) => {
  const r = await page.goto(process.env.AMK_WEB + '/no/such/page');
  expect(r.status()).toBe(404);
  await expect(page.locator('#en h1')).toHaveText('Page not found');
  await expect(page.locator('#tr h1')).toHaveText('Sayfa bulunamadı');
  await expect(page.locator('#en a')).toHaveAttribute('href', '/');
  // the page is styled from a file, which the policy allows, and not from the address it was asked at
  expect(await page.locator('#en h1').evaluate(e => getComputedStyle(e).fontFamily)).toContain('Yeseva One');
});

test('an old table link is not a way in any more', async ({ page }) => {
  const r = await page.goto(process.env.AMK_WEB + '/t/ABCD');
  expect(r.status()).toBe(404);
  await expect(page.locator('#en h1')).toHaveText('Page not found');
});

test('every page carries the security headers', async ({ page }) => {
  for (const p of ['/', '/t/ABCD', '/privacy.html', '/terms.html', '/delete.html', '/legal/terms-ar.html', '/missing']) {
    const h = (await page.goto(process.env.AMK_WEB + p)).headers();
    expect(h['x-content-type-options'], p).toBe('nosniff');
    expect(h['referrer-policy'], p).toBe('strict-origin-when-cross-origin');
    expect(h['permissions-policy'], p).toBe('camera=(), geolocation=(), microphone=()');
    const csp = h['content-security-policy'];
    expect(csp, p).toContain("frame-ancestors 'none'");
    expect(csp, p).toContain("default-src 'self'");
    expect(csp, p).toContain('https://appleid.cdn-apple.com');
    expect(csp, p).toContain('https://appleid.apple.com');
    for (const g of ['gsi/client', 'gsi/style', 'gsi/;']) expect(csp, p).toContain('https://accounts.google.com/' + g);
    // an inline style or script would need an exception that is not there
    expect(csp, p).not.toContain('unsafe-inline');
    expect(h['cross-origin-opener-policy'], p).toBeUndefined();
  }
});

test('the privacy page keeps its look without an inline style', async ({ page }) => {
  await page.goto(process.env.AMK_WEB + '/privacy.html');
  expect(await page.locator('style').count()).toBe(0);
  expect(await page.locator('h1').first().evaluate(e => getComputedStyle(e).fontFamily)).toContain('Yeseva One');
});

test('the terms and the privacy page read in English, Turkish and each other language', async ({ page }) => {
  for (const [file, h1] of [['terms', 'Terms of Use'], ['privacy', 'Privacy policy']]) {
    const r = await page.goto(process.env.AMK_WEB + '/' + file + '.html');
    expect(r.status()).toBe(200);
    await expect(page.locator('#en h1')).toHaveText(h1);
    await expect(page.locator('#tr h1')).toHaveText(file === 'terms' ? 'Kullanım Koşulları' : 'Gizlilik politikası');
    // eighteen languages are offered from each, the page's own left out
    await expect(page.locator('#en nav a')).toHaveCount(17);
    await expect(page.locator('#tr nav a')).toHaveCount(17);
    expect(await page.locator('style').count()).toBe(0);
    expect(await page.locator('h1').first().evaluate(e => getComputedStyle(e).fontFamily)).toContain('Yeseva One');
    const de = await page.goto(process.env.AMK_WEB + '/legal/' + file + '-de.html');
    expect(de.status()).toBe(200);
    await expect(page.locator('p.note')).toContainText('englischen');
  }
});

test('Arabic and the other translations carry their language and direction and link back', async ({ page }) => {
  await page.goto(process.env.AMK_WEB + '/legal/terms-ar.html');
  expect(await page.locator('html').getAttribute('dir')).toBe('rtl');
  expect(await page.locator('html').getAttribute('lang')).toBe('ar');
  await page.locator('nav a[hreflang=en]').click();
  await expect(page.locator('#en h1')).toHaveText('Terms of Use');
  await page.goto(process.env.AMK_WEB + '/legal/privacy-ja.html');
  await page.locator('p.more a').click();
  await expect(page).toHaveURL(/\/legal\/terms-ja\.html$/);
});
