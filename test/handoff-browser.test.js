// The hand-off in a real browser (Chromium through Playwright): a link into the app opened in a
// browser without Rumbo's data tries the app at once (tracker-app://, intent:// on Android) and
// shows its screen; Open here instead stays and is remembered; a browser that is set up, or that
// holds data, opens the link here. Skipped where Playwright and its Chromium are not installed
// (CI's npm ci has none): with them installed globally, NODE_PATH=$(npm root -g) node --test test/handoff-browser.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const playwright = (() => {
  for (const name of ['playwright', 'playwright-core']) {
    try {
      return require(name);
    } catch {
      // not installed
    }
  }
  return null;
})();

const appDir = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'app');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.md': 'text/markdown', '.webmanifest': 'application/manifest+json' };
const ID = 'mz1example-0123456789abcdef';
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36';
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';

function serve() {
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    const file = path.normalize(path.join(appDir, decodeURIComponent(pathname.endsWith('/') ? `${pathname}index.html` : pathname)));
    if (!file.startsWith(appDir + path.sep)) return res.writeHead(403).end();
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const tried = (page) => page.evaluate(() => JSON.parse(sessionStorage.getItem('tracker.handoff') ?? 'null')?.url ?? null);

test('a link opened in a browser without Rumbo’s data goes to the app', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  let browser;
  try {
    browser = await playwright.chromium.launch();
  } catch (err) {
    // Playwright without its browser (npx playwright install chromium).
    t.skip(`Chromium does not start: ${String(err?.message ?? err).split('\n')[0]}`);
    return;
  }
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}/`;
  t.after(async () => {
    await browser.close();
    server.close();
  });
  // Nothing goes to GitHub from here.
  const context = async (options = {}) => {
    const c = await browser.newContext({ serviceWorkers: 'block', ...options });
    await c.route(/api\.github\.com/, (route) => route.fulfill({ status: 404, body: '{}' }));
    return c;
  };

  await t.test('a fresh browser on a computer: tracker-app:// at once, the screen, Open here instead remembered', async () => {
    const c = await context({ userAgent: DESKTOP_UA });
    const page = await c.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${base}#/item/${ID}`);
    await page.waitForSelector('.handoff');
    assert.equal(await page.textContent('.handoff h1'), 'Opening this item in Rumbo…');
    assert.match(await page.textContent('.handoff-why'), /doesn’t have your Rumbo data/);
    await page.waitForFunction(() => sessionStorage.getItem('tracker.handoff'));
    assert.equal(await tried(page), `tracker-app://item/${ID}`, 'it tried the app by itself');
    // A few seconds on: the button (the sure way: a click) and the app's download.
    await page.waitForSelector('.handoff-open', { timeout: 6000 });
    assert.equal(await page.getAttribute('.handoff-open', 'href'), `tracker-app://item/${ID}`);
    assert.equal(await page.getAttribute('.handoff-get a', 'href'), 'https://github.com/divaor/tracking_app/releases/latest');
    await page.click('.handoff-stay');
    await page.waitForSelector('.topbar');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('tracker.settings.v1')).linksHere), true);
    // Here, the item is not there: the toast offers the app.
    await page.waitForSelector('.toast', { timeout: 10000 });
    assert.match(await page.textContent('.toast'), /not in this browser. Open it in the Rumbo app on this computer\?/);
    // Remembered: the next link opens here.
    const next = await c.newPage();
    await next.goto(`${base}#/release-board/acme`);
    await next.waitForSelector('.topbar');
    assert.equal(await next.$('.handoff'), null);
    assert.equal(await tried(next), null);
    assert.deepEqual(errors, []);
    await c.close();
  });

  await t.test('an Android browser: Chrome’s intent:// link, any route, back here when the app is not there', async () => {
    const c = await context({ userAgent: ANDROID_UA, viewport: { width: 400, height: 800 }, isMobile: true, hasTouch: true });
    const page = await c.newPage();
    await page.goto(`${base}#/release-board/acme/decision/D2`);
    await page.waitForSelector('.handoff');
    assert.equal(await page.textContent('.handoff h1'), 'Opening this release board in Rumbo…');
    await page.waitForFunction(() => sessionStorage.getItem('tracker.handoff'));
    const url = await tried(page);
    const fallback = `${base}?in=browser#/release-board/acme/decision/D2`;
    assert.equal(url, `intent://open/release-board/acme/decision/D2#Intent;scheme=tracker-app;package=com.divaor.tracker;S.browser_fallback_url=${encodeURIComponent(fallback)};end`);
    // Where the browser falls back to: the screen, saying so, and nothing tried by itself.
    const back = await c.newPage();
    await back.goto(fallback);
    await back.waitForSelector('.handoff');
    assert.equal(await back.textContent('.handoff h1'), 'Rumbo did not open');
    assert.ok(await back.$('.handoff-open'), 'the button at once');
    assert.equal(back.url(), `${base}#/release-board/acme/decision/D2`, 'the mark is taken off the address');
    await c.close();
  });

  await t.test('a browser that syncs with GitHub opens the link here', async () => {
    const c = await context({ userAgent: DESKTOP_UA });
    await c.addInitScript(() => {
      if (localStorage.getItem('tracker.settings.v1')) return;
      localStorage.setItem('tracker.settings.v1', JSON.stringify({ storage: 'github', owner: 'me', repo: 'data', path: 'tracker.json' }));
      localStorage.setItem('tracker.token', 'not-a-real-token');
    });
    const page = await c.newPage();
    await page.goto(`${base}#/item/${ID}`);
    await page.waitForSelector('.topbar');
    assert.equal(await page.$('.handoff'), null);
    assert.equal(await tried(page), null);
    await c.close();
  });

  await t.test('a browser that holds data opens the link here; Open links in the app sends it on', async () => {
    const c = await context({ userAgent: DESKTOP_UA });
    const page = await c.newPage();
    await page.goto(base);
    await page.waitForSelector('.topbar');
    await page.evaluate(async () => (await import('/js/store.js')).store.add({ title: 'Kept in this browser' }));
    await page.waitForTimeout(300);
    const link = await c.newPage();
    await link.goto(`${base}#/item/${ID}`);
    await link.waitForSelector('.topbar');
    assert.equal(await link.$('.handoff'), null);
    // Settings → Use it everywhere → Open links in the app.
    await link.goto(`${base}#/settings`);
    await link.waitForSelector('.links-field input');
    await link.check('.links-field input');
    const always = await c.newPage();
    await always.goto(`${base}#/days`);
    await always.waitForSelector('.handoff');
    assert.match(await always.textContent('.handoff-why'), /sends links to the Rumbo app/);
    await always.waitForFunction(() => sessionStorage.getItem('tracker.handoff'));
    assert.equal(await tried(always), 'tracker-app://open/days');
    await c.close();
  });
});
