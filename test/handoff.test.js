// Links into the web app handed to the Rumbo app (app/js/handoff.js), and the links the apps read
// (electron/appLinks.cjs for the desktop app, androidApp.js's routeOfLink for Android's).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import {
  APP_PACKAGE,
  appLink,
  appPlatform,
  handoffPlan,
  handoffTarget,
  handsOff,
  intentLink,
  isMarked,
  linksNeedApproval,
  markedHref,
  RELEASES_URL,
  routeLabel,
  routePath,
  WEB_HOST,
  WEB_PATH,
  withoutMark,
} from '../app/js/handoff.js';
import { routeOfLink as androidRoute } from '../app/js/androidApp.js';
import { WEB_APP_URL } from '../app/js/itemLinks.js';

const require = createRequire(import.meta.url);
const desktop = require('../electron/appLinks.cjs');

const ID = 'mz1example-0123456789abcdef';
const WEB = 'https://divaor.github.io/tracking_app/';
const UA = {
  windowsChrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
  windowsEdge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0',
  windowsFirefox: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:145.0) Gecko/20100101 Firefox/145.0',
  macSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15',
  linuxFirefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0',
  androidChrome: 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36',
  androidTablet: 'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
  samsung: 'Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36',
  androidFirefox: 'Mozilla/5.0 (Android 15; Mobile; rv:145.0) Gecko/145.0 Firefox/145.0',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1',
  chromebook: 'Mozilla/5.0 (X11; CrOS x86_64 16000.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
};

test('the route a link names, as a clean path', () => {
  assert.equal(routePath(`#/item/${ID}`), `item/${ID}`);
  assert.equal(routePath('#/release-board/acme-web/feature/F%201'), 'release-board/acme-web/feature/F%201');
  assert.equal(routePath('#/release-board/acme-web/feature/F 1'), 'release-board/acme-web/feature/F%201', 'encoded once');
  assert.equal(routePath('#/days/2026-11-02'), 'days/2026-11-02');
  assert.equal(routePath('#/list/task/pending'), 'list/task/pending');
  assert.equal(routePath(`#/item/${ID}?from=claude`), `item/${ID}`, 'a query in the hash is not part of the route');
  assert.equal(routePath('#/item/../settings'), 'item/settings', 'no dot segments');
  for (const home of ['', '#', '#/', '#//']) assert.equal(routePath(home), '', JSON.stringify(home));
  assert.equal(routePath('#/item/%E0%A4%A'), 'item/%25E0%25A4%25A', 'a broken escape stays text');
});

test('which views hand off: items, boards, days, lists; not the Overview or Settings', () => {
  for (const path of [`item/${ID}`, 'release-board/acme', 'release-board', 'days/2026-11-02', 'days', 'list', 'board/idea', 'projects']) assert.ok(handsOff(path), path);
  for (const path of ['', 'settings', 'nonsense', 'item-x']) assert.ok(!handsOff(path), path);
  assert.equal(routeLabel(`item/${ID}`), 'this item');
  assert.equal(routeLabel('release-board/acme'), 'this release board');
  assert.equal(routeLabel('days'), 'Days');
});

test('which Rumbo app a device can have', () => {
  for (const ua of ['windowsChrome', 'windowsEdge', 'windowsFirefox', 'macSafari', 'linuxFirefox']) assert.equal(appPlatform(UA[ua]), 'desktop', ua);
  for (const ua of ['androidChrome', 'androidTablet', 'samsung', 'androidFirefox']) assert.equal(appPlatform(UA[ua]), 'android', ua);
  assert.equal(appPlatform(UA.iphone), null, 'no app on an iPhone');
  assert.equal(appPlatform(UA.macSafari, 5), null, 'an iPad says it is a Mac, with a touch screen');
  assert.equal(appPlatform(UA.chromebook), null);
  assert.equal(appPlatform(''), null);
});

test('the apps’ links: tracker-app:// for every route, Chrome’s intent:// on Android', () => {
  assert.equal(appLink(`item/${ID}`), `tracker-app://item/${ID}`, 'items as every version of the apps reads them');
  assert.equal(appLink('release-board/acme/feature/F%201'), 'tracker-app://open/release-board/acme/feature/F%201');
  assert.equal(appLink(''), 'tracker-app://open');
  const fallback = markedHref(`${WEB}#/item/${ID}`, `item/${ID}`);
  assert.equal(fallback, `${WEB}?in=browser#/item/${ID}`);
  assert.equal(
    intentLink(`item/${ID}`, fallback),
    `intent://item/${ID}#Intent;scheme=tracker-app;package=${APP_PACKAGE};S.browser_fallback_url=${encodeURIComponent(fallback)};end`,
  );
  // One #, the intent's own (Android reads the last one): the fallback is escaped.
  assert.equal(intentLink('days/2026-11-02', fallback).split('#').length, 2);
  assert.equal(intentLink('release-board/acme'), `intent://open/release-board/acme#Intent;scheme=tracker-app;package=${APP_PACKAGE};end`);
  assert.deepEqual(handoffTarget(`item/${ID}`, { href: `${WEB}#/item/${ID}`, userAgent: UA.windowsEdge }), { platform: 'desktop', url: `tracker-app://item/${ID}`, install: RELEASES_URL });
  assert.equal(handoffTarget(`item/${ID}`, { href: `${WEB}#/item/${ID}`, userAgent: UA.androidChrome }).url, intentLink(`item/${ID}`, fallback));
  assert.equal(handoffTarget(`item/${ID}`, { href: `${WEB}#/item/${ID}`, userAgent: UA.iphone }), null);
});

test('the mark: where a hand-off falls back to, read once and taken off', () => {
  const marked = markedHref('http://localhost:8080/?x=1#/list', 'release-board/acme');
  assert.equal(marked, 'http://localhost:8080/?x=1&in=browser#/release-board/acme');
  assert.ok(isMarked(marked));
  assert.equal(withoutMark(marked), 'http://localhost:8080/?x=1#/release-board/acme');
  assert.equal(withoutMark(`${WEB}?in=browser#/item/${ID}`), `${WEB}#/item/${ID}`, 'no empty ? left');
  assert.ok(!isMarked(`${WEB}#/item/${ID}`));
  assert.ok(!isMarked('not a url'));
});

test('when the page hands a link to the app', () => {
  const href = `${WEB}#/item/${ID}`;
  const fresh = { href, userAgent: UA.windowsChrome, settings: { storage: 'local' } };
  // A browser that never had Rumbo's data: at once, to the desktop app.
  assert.deepEqual(handoffPlan(fresh), { path: `item/${ID}`, platform: 'desktop', url: `tracker-app://item/${ID}`, install: RELEASES_URL, auto: true, why: 'empty' });
  assert.equal(handoffPlan({ ...fresh, userAgent: UA.androidChrome }).url, intentLink(`item/${ID}`, markedHref(href, `item/${ID}`)), 'Android: the intent link');
  assert.equal(handoffPlan({ ...fresh, href: `${WEB}#/release-board/acme/decision/D2` }).url, 'tracker-app://open/release-board/acme/decision/D2', 'any route');
  // Never in the apps, nor where there is none, nor for the Overview or Settings.
  assert.equal(handoffPlan({ ...fresh, inApp: true }), null);
  assert.equal(handoffPlan({ ...fresh, userAgent: UA.iphone }), null);
  assert.equal(handoffPlan({ ...fresh, href: WEB }), null);
  assert.equal(handoffPlan({ ...fresh, href: `${WEB}#/settings` }), null);
  assert.equal(handoffPlan({ ...fresh, href: 'not a url' }), null);
  // Where Rumbo is set up: here, as before.
  assert.equal(handoffPlan({ ...fresh, hasData: true }), null, 'items or projects kept in this browser');
  assert.equal(handoffPlan({ ...fresh, settings: { storage: 'github', owner: 'me', repo: 'data' }, hasToken: true }), null, 'syncing with GitHub');
  assert.ok(handoffPlan({ ...fresh, settings: { storage: 'github', owner: 'me', repo: 'data' }, hasToken: false }), 'GitHub named but no token: not syncing');
  // Open here instead, remembered.
  assert.equal(handoffPlan({ ...fresh, settings: { linksHere: true } }), null);
  // Open links in the app: every link, whatever this browser holds.
  assert.equal(handoffPlan({ ...fresh, hasData: true, settings: { openItemsInApp: true, storage: 'github', owner: 'me', repo: 'data' }, hasToken: true }).why, 'always');
  // Opened again (reload, Back from the browser's page): the screen, not another try by itself.
  assert.equal(handoffPlan({ ...fresh, navigationType: 'reload' }).auto, false);
  assert.equal(handoffPlan({ ...fresh, navigationType: 'back_forward' }).auto, false);
  // The fallback (the app did not take it): the screen, no try, even after Open here instead.
  const back = handoffPlan({ ...fresh, href: markedHref(href, `item/${ID}`), userAgent: UA.androidChrome });
  assert.equal(back.why, 'not-opened');
  assert.equal(back.auto, false);
  assert.equal(handoffPlan({ ...fresh, href: markedHref(href, `item/${ID}`), settings: { linksHere: true } }).why, 'not-opened');
});

test('the links made here open the same route in both apps', () => {
  const routes = [`item/${ID}`, 'release-board/acme-web', 'release-board/acme-web/feature/F%201', 'release-board/acme-web/features/missing', 'days/2026-11-02', 'list/task/pending', 'board/idea', 'projects'];
  for (const path of routes) {
    const hash = `#/${path}`;
    const link = appLink(path);
    assert.equal(desktop.routeOfLink(link), hash, `desktop: ${link}`);
    const android = androidRoute(link);
    if (path.startsWith('item/')) assert.deepEqual(android, { kind: 'item', id: ID }, link);
    else assert.deepEqual(android, { kind: 'route', hash }, `android: ${link}`);
    // The intent link is the same address under Chrome's scheme.
    assert.equal(intentLink(path).replace(/^intent:/, 'tracker-app:').replace(/#Intent;.*$/, ''), link);
    // Claude's own link to it, taken by either app.
    assert.equal(desktop.routeOfLink(`${WEB}${hash}`), hash, `desktop: ${WEB}${hash}`);
    assert.deepEqual(androidRoute(`${WEB}${hash}`), android, `android: ${WEB}${hash}`);
    assert.deepEqual(androidRoute(`${WEB}?in=browser${hash}`), android, 'marked');
  }
  assert.equal(desktop.itemOfRoute(`#/item/${ID}`), ID);
  assert.equal(desktop.itemOfRoute('#/release-board/acme'), null);
});

test('links the apps do not take', () => {
  assert.equal(desktop.routeOfLink('tracker-app://open'), '#/');
  assert.deepEqual(androidRoute('tracker-app://open'), { kind: 'open' });
  for (const link of [
    'tracker-app://open/../settings',
    'tracker-app://open/release-board/a b',
    'https://divaor.github.io/tracker-editor/#/file/1',
    'https://divaor.github.io/#/item/x',
    'https://divaor.github.io.example.com/tracking_app/#/item/x',
    'https://example.com/tracking_app/#/item/x',
    'tracker-editor://file/1',
    'javascript:alert(1)',
    '',
  ]) {
    assert.equal(desktop.routeOfLink(link), null, `desktop: ${link}`);
    assert.equal(androidRoute(link), null, `android: ${link}`);
  }
  // The web app's own home stays a web page in the desktop app (a click there opens the browser); Android just opens.
  assert.equal(desktop.routeOfLink(WEB), null);
  assert.equal(desktop.routeOfLink(`${WEB}#/`), null);
  assert.deepEqual(androidRoute(WEB), { kind: 'open' });
  // The page without its slash, or as index.html.
  assert.equal(desktop.routeOfLink(`https://divaor.github.io/tracking_app#/item/${ID}`), `#/item/${ID}`);
  assert.equal(desktop.routeOfLink(`https://divaor.github.io/tracking_app/index.html#/days`), '#/days');
  assert.deepEqual(androidRoute(`https://divaor.github.io/tracking_app/index.html#/days`), { kind: 'route', hash: '#/days' });
});

test('the addresses agree: the web app, the Android filter, the desktop parser', async () => {
  assert.equal(WEB_APP_URL, WEB);
  assert.equal(desktop.WEB_APP_URL, WEB);
  assert.equal(WEB_HOST, 'divaor.github.io');
  assert.equal(WEB_PATH, '/tracking_app');
  const manifest = await readFile(new URL('../android/app/src/main/AndroidManifest.xml', import.meta.url), 'utf8');
  const filter = /<intent-filter android:autoVerify="true">([\s\S]*?)<\/intent-filter>/.exec(manifest)?.[1] ?? '';
  for (const needed of ['android.intent.action.VIEW', 'android.intent.category.DEFAULT', 'android.intent.category.BROWSABLE', 'android:scheme="https"', `android:host="${WEB_HOST}"`, `android:pathPrefix="${WEB_PATH}"`]) {
    assert.ok(filter.includes(needed), `the https filter has ${needed}`);
  }
  const plugin = await readFile(new URL('../android/app/src/main/java/com/divaor/tracker/TrackerNativePlugin.java', import.meta.url), 'utf8');
  assert.ok(plugin.includes(`WEB_HOST = "${WEB_HOST}"`) && plugin.includes(`WEB_PATH = "${WEB_PATH}"`), 'the plugin takes the same links');
  // Both apps hand routes to the page.
  const main = await readFile(new URL('../electron/main.cjs', import.meta.url), 'utf8');
  const preload = await readFile(new URL('../electron/preload.cjs', import.meta.url), 'utf8');
  const bridge = await readFile(new URL('../app/js/androidApp.js', import.meta.url), 'utf8');
  assert.match(main, /require\('\.\/appLinks\.cjs'\)/);
  assert.match(main, /send\('open-route'/);
  assert.match(preload, /ipcRenderer\.on\('open-route'/);
  assert.match(bridge, /onOpenRoute\(callback\)/);
});

test('the Android app asks once when Android keeps Claude’s links in the browser', () => {
  assert.ok(linksNeedApproval({ state: 'none', allowed: true }));
  assert.ok(linksNeedApproval({ state: 'selected', allowed: false }), 'links turned off for the app');
  assert.ok(!linksNeedApproval({ state: 'selected', allowed: true }));
  assert.ok(!linksNeedApproval({ state: 'verified', allowed: true }));
  assert.ok(!linksNeedApproval({ state: 'unsupported', allowed: true }), 'before Android 12 the phone asks which app');
  assert.ok(!linksNeedApproval({ state: 'unknown', allowed: true }));
  assert.ok(!linksNeedApproval(null));
});
