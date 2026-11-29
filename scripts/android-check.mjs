// The Android check (.github/workflows/android-check.yml): installs a debug APK (built with
// WebView debugging on) on the emulator that is running, opens the app and checks, in its real
// WebView over Chrome's DevTools protocol and with adb as a person would: the page and its bridge,
// secrets kept by the phone, a model server on the computer next to the phone (no CORS, plain
// http), the phone's voices, Share → Tracker (text, and a picture), a tracker-app:// link, Claude's
// https links to the web app (sent to the app, then approved as the person would and sent to no app
// in particular) and whether Android lets the app take them, Back,
// an attachment opened with another app, saving a file, and the change notifications while the
// app is closed (a fake GitHub API on this machine). Writes android-check/report.json,
// screenshots and the WebView's console lines; exits 1 when a check fails.
//   node scripts/android-check.mjs path/to/app-debug.apk
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _android as android } from 'playwright-core';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PKG = 'com.divaor.tracker';
const OUT = path.join(ROOT, 'android-check');
// This machine, as the emulator reaches it.
const HOST = 'http://10.0.2.2:8790';
const apk = process.argv[2];
if (!apk) throw new Error('Usage: node scripts/android-check.mjs app-debug.apk');
fs.mkdirSync(OUT, { recursive: true });

const adb = (...args) => execFileSync('adb', args, { encoding: 'utf8', timeout: 180_000 });
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`.slice(0, 600) : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// What the phone's screen shows (uiautomator's dump): the texts on it.
const screenTexts = () => {
  try {
    adb('shell', 'uiautomator', 'dump', '/sdcard/window.xml');
    return [...adb('shell', 'cat', '/sdcard/window.xml').matchAll(/text="([^"]*)"/g)].map((m) => m[1]).filter(Boolean);
  } catch {
    return [];
  }
};
const screencap = (name) => fs.writeFileSync(path.join(OUT, name), execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 64 * 1024 * 1024 }));
// One part failing does not stop the others.
const part = async (name, run) => {
  try {
    await run();
  } catch (err) {
    check(name, false, err.stack ?? String(err));
  }
};

// A model server and a GitHub API on this machine (the phone's network, as far as it knows).
const asked = [];
let commitDate = null;
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    asked.push({ method: req.method, url: req.url, auth: req.headers.authorization ?? '', body });
    if (req.url === '/v1/chat/completions') {
      // The assistant (2.5): asked to add a task, it adds it with a step; told it is done, it says so.
      let asking = null;
      try {
        asking = JSON.parse(body);
      } catch {}
      // Find by asking (2.6): the plan, then the pick of the first candidate.
      const system = String(asking?.messages?.[0]?.content ?? '');
      if (system.startsWith('You turn a question') || system.startsWith('The person asked their app a question')) {
        const text = system.startsWith('You turn') ? '{"intent": "find", "terms": ["tyre pressure", "tyres"]}' : '{"results": [{"id": "c1", "why": "about checking the tyre pressure"}]}';
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`);
        return;
      }
      if (asking?.messages?.[0]?.content?.includes('You are the assistant inside Rumbo')) {
        const done = String(asking.messages.at(-1).content).startsWith('Results of the steps');
        const text = done ? 'Added it.' : 'Adding it.\n```tracker-steps\n[{"op": "add-items", "items": [{"title": "Check the tyres", "due": "2026-12-01"}]}]\n```';
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`);
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n');
      setTimeout(() => res.end('data: {"choices":[{"delta":{"content":"from your computer"}}]}\n\ndata: [DONE]\n\n'), 300);
      return;
    }
    if (/^\/repos\/me\/data\/commits/.test(req.url)) {
      // Made after the app started looking (a minute after the first look), the same each time.
      commitDate ??= new Date(Date.now() + 60_000).toISOString().replace(/\.\d+Z$/, 'Z');
      const date = commitDate;
      const commit = (sha, message) => ({ sha, commit: { message, committer: { date }, author: { date } } });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify([commit('b2', 'Tracker: add “Check the oil” (via Claude)'), commit('b1', 'Tracker: sync from Phone (1 added)')]));
      return;
    }
    res.writeHead(404).end();
  });
});
await new Promise((r) => server.listen(8790, '0.0.0.0', r));

let device;
try {
  console.log(adb('shell', 'getprop', 'ro.build.version.release').trim(), '| WebView', adb('shell', 'dumpsys', 'package', 'com.google.android.webview').match(/versionName=(\S+)/)?.[1] ?? '?');
  adb('install', '-r', '-g', apk);
  adb('shell', 'svc', 'power', 'stayon', 'true');
  adb('shell', 'input', 'keyevent', 'KEYCODE_WAKEUP');
  adb('shell', 'wm', 'dismiss-keyguard');
  adb('logcat', '-c');
  adb('shell', 'am', 'start', '-W', '-n', `${PKG}/.MainActivity`);
  [device] = await android.devices({ omitDriverInstall: true });
  const webview = await device.webView({ pkg: PKG }, { timeout: 120_000 });
  const page = await webview.page();
  page.setDefaultTimeout(60_000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.waitForSelector('.topbar', { state: 'attached' });
  const until = async (fn, ms = 20_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await wait(400)) {
      try {
        if (await fn()) return true;
      } catch {}
    }
    return false;
  };
  const modalText = () => page.evaluate(() => document.querySelector('.modal')?.textContent ?? '');
  const closeAll = async () => {
    for (let i = 0; i < 4 && (await page.$('.modal')); i++) {
      adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
      await wait(700);
    }
  };

  await part('the page and its bridge', async () => {
    const info = await page.evaluate(async () => ({
      href: location.href,
      platform: window.desktop?.platform,
      native: document.documentElement.dataset.native,
      sw: Boolean(await navigator.serviceWorker?.getRegistration?.()),
      device: (await import('/js/settings.js')).getSettings().device,
    }));
    check('the app’s page loads with its bridge (no service worker)', info.platform === 'android' && info.native === 'android' && !info.sw && info.device === 'Phone', info);
  });

  await part('secrets', async () => {
    const value = await page.evaluate(async () => {
      await window.desktop.secrets.set('github-token', 'check-token');
      return window.desktop.secrets.get('github-token');
    });
    check('a secret is kept by the phone and read back', value === 'check-token', value);
  });

  await part('a model server on the network', async () => {
    const reply = await page.evaluate(async (host) => {
      const { localFetch } = await import('/js/localFetch.js');
      const parts = [];
      const res = await localFetch(`${host}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"stream":true}' });
      const reader = res.body.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        parts.push(new TextDecoder().decode(value));
      }
      return { status: res.status, type: res.headers.get('content-type'), parts };
    }, HOST);
    check('a model on the computer is reached by the app (plain http, no CORS), its answer streamed', reply.status === 200 && reply.parts.join('').includes('from your computer') && reply.parts.length >= 2, reply);
    check('…with the request as the page made it', asked.some((a) => a.url === '/v1/chat/completions' && a.method === 'POST' && a.body === '{"stream":true}'));
  });

  await part('the assistant', async () => {
    await page.evaluate(async (host) => (await import('/js/settings.js')).saveSettings({ llm: { enabled: true, provider: 'openai', baseUrl: `${host}/v1`, chatModel: 'fake', service: 'local' } }), HOST);
    await page.waitForSelector('.assistant-btn', { timeout: 15_000 });
    await page.click('.assistant-btn');
    await page.waitForSelector('.assistant-panel .aip-input textarea');
    await page.fill('.assistant-panel .aip-input textarea', 'Add a task: check the tyres');
    await page.click('.assistant-panel .aip-send');
    const added = await until(() => page.evaluate(async () => Boolean((await import('/js/store.js')).store.visible().find((i) => i.title === 'Check the tyres'))));
    await until(() => page.evaluate(() => Boolean(document.querySelector('.assistant-panel .aip-step.st-ok'))), 5000);
    const card = await page.evaluate(() => document.querySelector('.assistant-panel .aip-step.st-ok')?.textContent ?? '');
    check('the assistant adds an item when asked, on a card with Undo', added && /Add 1 item/.test(card) && /Undo/.test(card), card);
    const box = await page.evaluate(() => {
      const r = document.querySelector('.assistant-panel').getBoundingClientRect();
      return { x: r.x, width: r.width, window: innerWidth };
    });
    check('…its panel takes the whole screen', box.x === 0 && Math.abs(box.width - box.window) < 1, box);
    screencap('assistant.png');
    // Its box has the keyboard up: the first Back closes the keyboard, the next the panel.
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
    if (!(await until(async () => !(await page.$('.assistant-panel')), 2500))) adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
    check('Back closes the assistant', await until(async () => !(await page.$('.assistant-panel'))));
    await page.evaluate(async () => (await import('/js/settings.js')).saveSettings({ llm: { enabled: false } }));
  });

  await part('Find by asking', async () => {
    await page.evaluate(async (host) => {
      (await import('/js/settings.js')).saveSettings({ llm: { enabled: true, provider: 'openai', baseUrl: `${host}/v1`, chatModel: 'fake', service: 'local' } });
      (await import('/js/store.js')).store.add({ title: 'Check the tyre pressure', notes: 'Before the long drive: 2.4 bar front, 2.2 back.' });
    }, HOST);
    await page.fill('.search input', 'the note where I wrote the tyre pressure');
    await page.waitForSelector('.ask-find-btn', { timeout: 10_000 });
    await page.press('.search input', 'Enter');
    const found = await until(() => page.evaluate(() => [...document.querySelectorAll('.found-items .row')].some((r) => r.textContent.includes('Check the tyre pressure') && r.textContent.includes('about checking the tyre pressure'))));
    check('Find by asking: a question in the search box finds the item, with the model’s reason', found, await page.evaluate(() => document.querySelector('.found-view')?.textContent?.slice(0, 300) ?? ''));
    screencap('find-by-asking.png');
    await page.click('.found-chip .icon-btn');
    check('…and its chip goes back to the list', await until(async () => !(await page.$('.found-view'))));
    await page.evaluate(async () => (await import('/js/settings.js')).saveSettings({ llm: { enabled: false } }));
  });

  await part('the phone’s voices', async () => {
    const tts = await page.evaluate(async () => {
      const t = window.desktop?.android?.tts;
      if (!t) return { error: 'no tts bridge' };
      const out = {};
      try {
        let voices = await t.loadVoices();
        for (let i = 0; i < 8 && !voices.length; i++) voices = await new Promise((r) => setTimeout(r, 2000)).then(() => t.loadVoices());
        out.voices = voices.length;
      } catch (err) {
        return { ...out, error: err.message };
      }
      if (!out.voices) return out;
      out.spoken = await Promise.race([
        t.speak({ text: 'Hello from the tracker.', lang: 'en-US' }).then(() => 'done', (err) => `error: ${err.message}`),
        new Promise((r) => setTimeout(() => r('no answer in 20 s'), 20_000)),
      ]);
      return out;
    });
    if (/no text-to-speech engine/.test(tts.error ?? '')) return check('the phone’s voices (no engine on this emulator)', true, tts);
    check('Listen: the phone’s voices, and one speaks', !tts.error && tts.voices > 0 && tts.spoken === 'done', tts);
  });

  await part('Share → Rumbo: text', async () => {
    adb('shell', 'am', 'start', '-a', 'android.intent.action.SEND', '-t', 'text/plain', '--es', 'android.intent.extra.TEXT', '"Read this later https://example.com/article"', '-n', `${PKG}/.MainActivity`);
    const ok = await until(async () => (await page.evaluate(() => [...document.querySelectorAll('.modal input')].map((i) => i.value).join(' | '))).includes('https://example.com/article'));
    const fields = await page.evaluate(() => [...document.querySelectorAll('.modal input')].map((i) => i.value).filter(Boolean));
    check('shared text opens a new item with its title and link', ok && fields.some((v) => v.startsWith('Read this later')), fields);
    screencap('shared-text.png');
    // The title has the keyboard up: the first Back closes the keyboard, the next the item (as in any app).
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
    if (!(await until(async () => !(await page.$('.modal')), 2500))) adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
    check('Back closes it', await until(async () => !(await page.$('.modal'))));
  });

  await part('Share → Rumbo: a picture', async () => {
    // A picture in the phone's Pictures, through the media store (a content:// address, as a gallery shares it).
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const local = path.join(OUT, 'tracker-check.png');
    fs.writeFileSync(local, png);
    adb('push', local, '/sdcard/Pictures/tracker-check.png');
    adb('shell', 'am', 'broadcast', '-a', 'android.intent.action.MEDIA_SCANNER_SCAN_FILE', '-d', 'file:///sdcard/Pictures/tracker-check.png');
    let uri = '';
    for (let i = 0; i < 15 && !uri; i++) {
      await wait(1000);
      const found = adb('shell', 'content', 'query', '--uri', 'content://media/external/images/media', '--projection', '_id:_display_name').split('\n').find((l) => l.includes('tracker-check.png'));
      const id = /_id=(\d+)/.exec(found ?? '')?.[1];
      if (id) uri = `content://media/external/images/media/${id}`;
    }
    if (!uri) return check('a shared picture (this emulator did not list it in its media store: not checked)', true);
    // As a gallery shares it: the picture, and the right to read it (am grants it for the intent's data).
    adb('shell', 'am', 'start', '-a', 'android.intent.action.SEND', '-t', 'image/png', '-d', uri, '--eu', 'android.intent.extra.STREAM', uri, '--grant-read-uri-permission', '-n', `${PKG}/.MainActivity`);
    const asked2 = await until(() => page.$('.shared-dialog'));
    const why = asked2 ? '' : await page.evaluate((u) => globalThis.Capacitor.nativePromise('TrackerNative', 'read', { uri: u }).then((r) => `readable (${r.length} bytes)`, (err) => `not readable: ${err?.message ?? err}`), uri);
    check('a shared picture asks where it goes', asked2, why ? `${uri}: ${why}` : '');
    if (!asked2) return;
    screencap('shared-picture.png');
    await page.fill('.shared-dialog .shared-new input', 'Shared from the gallery');
    await page.click('.shared-dialog .shared-new button');
    // A picture shows as a thumbnail (its name only in its attributes): the item's files say what it holds.
    const filesOf = () =>
      page.evaluate(async () => {
        const item = (await import('/js/store.js')).store.visible().find((i) => i.title === 'Shared from the gallery');
        return { item: Boolean(item), files: item?.files.map((f) => `${f.name} ${f.size}`) ?? [], open: document.querySelector('.modal .item-title')?.textContent ?? '', thumbs: document.querySelectorAll('.modal .file-pictures img').length };
      });
    const made = await until(async () => {
      const now = await filesOf();
      return now.files.some((f) => f.startsWith('tracker-check')) && now.open === 'Shared from the gallery';
    });
    check('…a new item with the picture on it, opened', made, await filesOf());
    await closeAll();
  });

  await part('a link to an item', async () => {
    const id = await page.evaluate(async () => (await import('/js/store.js')).store.add({ title: 'Linked from a message', notes: 'Hello.' }).id);
    adb('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', `tracker-app://item/${id}`, '-n', `${PKG}/.MainActivity`);
    check('tracker-app://item/<id> opens it', await until(async () => (await page.evaluate(() => document.querySelector('.modal .item-title')?.textContent ?? '')) === 'Linked from a message'));
    await closeAll();
    adb('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', 'tracker-app://new', '-n', `${PKG}/.MainActivity`);
    check('the Quick add shortcut focuses quick add', await until(() => page.evaluate(() => Boolean(document.activeElement?.closest?.('.quick-add')))));
  });

  // Claude's links are the web app's (https://divaor.github.io/tracking_app/#/item/<id>): the app's
  // https intent filter takes them. Sent to the app by its package, they need no approval.
  const openTitle = () => page.evaluate(() => document.querySelector('.modal .item-title')?.textContent ?? '');
  const viewLink = (url, ...target) => adb('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-c', 'android.intent.category.BROWSABLE', '-d', `'${url}'`, ...target);
  await part('Claude’s links to the web app', async () => {
    await closeAll();
    const id = await page.evaluate(async () => (await import('/js/store.js')).store.add({ title: 'Linked from Claude', notes: 'Hello.' }).id);
    viewLink(`https://divaor.github.io/tracking_app/#/item/${id}`, '-p', PKG);
    check('https://divaor.github.io/tracking_app/#/item/<id> opens the item in the app', await until(async () => (await openTitle()) === 'Linked from Claude'));
    await closeAll();
    viewLink('https://divaor.github.io/tracking_app/#/release-board/check-board/decision/D1', '-p', PKG);
    check('…and any other route (a release board’s record)', await until(() => page.evaluate(() => location.hash === '#/release-board/check-board/decision/D1')));
    // What a browser without the data hands over (handoff.js): tracker-app://open/<route>.
    viewLink('tracker-app://open/days', '-n', `${PKG}/.MainActivity`);
    check('tracker-app://open/<route> opens that route', await until(() => page.evaluate(() => location.hash === '#/days')));
    await page.evaluate(() => (location.hash = '#/'));
  });

  await part('Android’s approval of Claude’s links', async () => {
    const sdk = Number(adb('shell', 'getprop', 'ro.build.version.sdk').trim());
    const state = await page.evaluate(() => window.desktop.android.links.state().then((s) => s, (err) => ({ error: err.message })));
    const known = sdk >= 31 ? ['none', 'selected', 'verified'] : ['unsupported'];
    const pm = sdk >= 31 ? adb('shell', 'pm', 'get-app-links', PKG).trim() : '';
    check('the app reads whether Android lets it take the links, without errors', !state.error && known.includes(state.state) && typeof state.allowed === 'boolean' && state.host === 'divaor.github.io', { state, pm: pm.slice(0, 400) });
    if (sdk < 31) return;
    // divaor.github.io publishes no assetlinks.json, so nothing verifies it: the app says once how to approve it.
    if (state.state === 'none') {
      const told = await until(() => page.evaluate(async () => (await import('/js/settings.js')).getSettings().linkPromptShown), 10_000);
      check('…not approved yet: the app said once how (Open by default → Add link)', told);
    }
    // The person's approval, as adb gives it: then Claude's link, sent to no app in particular, opens here.
    adb('shell', 'pm', 'set-app-links-user-selection', '--user', '0', '--package', PKG, 'true', 'divaor.github.io');
    const approved = await page.evaluate(() => window.desktop.android.links.state());
    check('approved: the state says so', ['selected', 'verified'].includes(approved.state) && approved.allowed, approved);
    const id = await page.evaluate(async () => (await import('/js/store.js')).store.add({ title: 'Opened from any app' }).id);
    viewLink(`https://divaor.github.io/tracking_app/#/item/${id}`);
    check('…and a plain https link (as from Claude’s app) opens the item in the app', await until(async () => (await openTitle()) === 'Opened from any app'), screenTexts().slice(0, 8));
    screencap('claude-link.png');
    await closeAll();
  });

  await part('Back on the Overview', async () => {
    await page.evaluate(() => (location.hash = '#/list'));
    await wait(500);
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
    check('Back on another view goes to the Overview', await until(() => page.evaluate(() => !location.hash.replace(/^#\/?/, ''))));
  });

  await part('an attachment opened with another app', async () => {
    const opened = await page.evaluate(() =>
      window.desktop.openFile('notes.txt', new TextEncoder().encode('Some notes.')).then(
        () => 'ok',
        (err) => err.message,
      ),
    );
    await wait(1500);
    const texts = screenTexts();
    check('the phone offers apps to open it with (or says none can)', opened === 'ok' || /No app/.test(opened), { opened, screen: texts.slice(0, 8) });
    screencap('open-with.png');
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
    await wait(800);
  });

  await part('saving a file', async () => {
    const saving = page.evaluate(() => window.desktop.saveFile('export.json', new TextEncoder().encode('{}'), 'application/json'));
    await wait(3000);
    const texts = screenTexts();
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
    const saved = await saving.catch((err) => `error: ${err.message}`);
    check('Download / Export asks the phone where to save (cancelled: nothing saved)', saved === null && texts.some((t) => /export\.json|Save|Downloads|Recent/i.test(t)), { saved, screen: texts.slice(0, 10) });
  });

  await part('notifications while the app is closed', async () => {
    await page.evaluate(async () => {
      const s = await import('/js/settings.js');
      s.saveSettings({ storage: 'github', owner: 'me', repo: 'data', path: 'tracker.json', branch: '', device: 'Phone' });
    });
    await wait(800);
    // The checks against the fake GitHub on this machine.
    const state = await page.evaluate(async (api) => {
      const n = window.desktop.android.notifications;
      await n.configure({ enabled: true, api, owner: 'me', repo: 'data', branch: '', device: 'Phone', items: true, documents: true, devices: false });
      return n.state();
    }, HOST);
    check('the checks are scheduled (JobScheduler)', state.enabled && state.scheduled, state);
    const looked = await page.evaluate(() => window.desktop.android.notifications.check().then((r) => r, (err) => ({ error: err.message })));
    check('a look finds what Claude did (not this phone’s own sync)', looked.shown === 1, looked);
    check('…asking GitHub with the token', asked.some((a) => /^\/repos\/me\/data\/commits\?per_page=30&since=/.test(a.url) && a.auth === 'Bearer check-token'));
    await wait(1500);
    const shade = adb('shell', 'dumpsys', 'notification', '--noredact');
    check('…and tells it in a notification', /Check the oil/.test(shade) && /Claude on your tracker/.test(shade), shade.match(/Check the oil.{0,80}/)?.[0] ?? '');
    adb('shell', 'cmd', 'statusbar', 'expand-notifications');
    await wait(1200);
    screencap('notification.png');
    adb('shell', 'cmd', 'statusbar', 'collapse');
    const again = await page.evaluate(() => window.desktop.android.notifications.check().then((r) => r, (err) => ({ error: err.message })));
    check('the next look tells nothing twice', again.shown === 0, again);
  });

  screencap('app.png');
  check('no page errors', errors.length === 0, errors.join(' | '));
} catch (err) {
  check('ran', false, err.stack ?? String(err));
} finally {
  try {
    // The WebView's console only (never the app's own log).
    fs.writeFileSync(path.join(OUT, 'webview-console.txt'), adb('logcat', '-d', '-s', 'chromium:*', 'Capacitor/Console:*', 'Tracker:*'));
  } catch {
    // no log
  }
  await device?.close().catch(() => {});
  server.close();
}
fs.writeFileSync(path.join(OUT, 'report.json'), `${JSON.stringify(results, null, 2)}\n`);
const failed = results.filter((r) => !r.ok);
console.log(failed.length ? `${failed.length} of ${results.length} failed` : `all ${results.length} passed`);
process.exit(failed.length ? 1 : 0);
