// Links into the web app (https://divaor.github.io/tracking_app/#/…, what Claude and the
// notifications give) handed to the Rumbo app. A browser that opens such a link and holds none of
// the person's data (or that was told to) goes to the app at once: the desktop app through
// tracker-app:// (Windows lets only the default browser take https links), Android's through an
// intent:// link (Chrome's way: the app by its package, back to this page when it is not there).
// The app's own pages (the desktop app, the Android app's WebView) never hand off. Pure: the page
// (main.js, ui/handoff.js) passes what it knows. electron/appLinks.cjs and androidApp.js's
// routeOfLink read the links made here (test/handoff.test.js keeps the three in step).
import { LINK_SCHEME, WEB_APP_URL } from './itemLinks.js';

export const APP_PACKAGE = 'com.divaor.tracker';
// The Android app and the desktop installers.
export const RELEASES_URL = 'https://github.com/divaor/tracking_app/releases/latest';
// Where the web app is: the Android app takes links there (its intent filter, approved once).
export const WEB_HOST = new URL(WEB_APP_URL).host;
export const WEB_PATH = new URL(WEB_APP_URL).pathname.replace(/\/$/, '');
// The address a hand-off falls back to (the app did not take it): `?in=browser`, so it never hands off again.
const MARK = ['in', 'browser'];
// The views a link hands to the app (the Overview and Settings stay: setting a browser up must work there).
export const HANDOFF_VIEWS = new Set(['item', 'board', 'list', 'days', 'release-board', 'projects']);

const safeDecode = (part) => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

/** The route a hash names as a clean path ('item/<id>', 'release-board/acme/feature/F1'); '' for the Overview. */
export function routePath(hash) {
  return String(hash ?? '')
    .replace(/^#/, '')
    .split('?')[0]
    .split('/')
    .map(safeDecode)
    .filter((part) => part && part !== '.' && part !== '..')
    .map(encodeURIComponent)
    .join('/');
}

/** The page's hash for a route path. */
export const hashOf = (path) => `#/${path ?? ''}`;

/** Whether a route path is one a link hands to the app. */
export const handsOff = (path) => HANDOFF_VIEWS.has(String(path ?? '').split('/')[0]);

/** What a route opens, in words ("this item", "this release board"). */
export function routeLabel(path) {
  const [view, slug] = String(path ?? '').split('/');
  if (view === 'item') return 'this item';
  if (view === 'release-board') return slug ? 'this release board' : 'the release boards';
  if (view === 'days') return slug ? 'this day' : 'Days';
  if (view === 'board') return 'the board';
  if (view === 'list') return 'the list';
  if (view === 'projects') return 'projects';
  return 'Rumbo';
}

/**
 * Which Rumbo app this browser's device can have: 'desktop' (Windows, macOS, Linux), 'android',
 * or null (iPhone and iPad: no app; Chromebooks and other devices: none that takes links).
 * `touchPoints`: an iPad says it is a Mac, but has a touch screen.
 */
export function appPlatform(userAgent = '', touchPoints = 0) {
  const ua = String(userAgent);
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1)) return null;
  if (/CrOS|Mobile|Tablet|Silk|KAIOS|webOS|BlackBerry/i.test(ua)) return null;
  return /Windows|Macintosh|Mac OS X|Linux|X11/.test(ua) ? 'desktop' : null;
}

/**
 * The app's link for a route: tracker-app://item/<id> for an item (as every version of the apps
 * reads it), tracker-app://open/<route> for the rest, tracker-app://open for the Overview.
 */
export function appLink(path = '') {
  const item = /^item\/([^/]+)$/.exec(path);
  if (item) return `${LINK_SCHEME}://item/${item[1]}`;
  return path ? `${LINK_SCHEME}://open/${path}` : `${LINK_SCHEME}://open`;
}

/**
 * Chrome's link to an Android app (also Edge's, Samsung Internet's, Firefox's): the app by its
 * package with the same tracker-app:// address; without the app, the browser goes to `fallback`.
 */
export function intentLink(path, fallback = '') {
  const target = appLink(path).slice(`${LINK_SCHEME}://`.length);
  const back = fallback ? `S.browser_fallback_url=${encodeURIComponent(fallback)};` : '';
  return `intent://${target}#Intent;scheme=${LINK_SCHEME};package=${APP_PACKAGE};${back}end`;
}

/** This page's address for a route, marked so that it stays in the browser (where a hand-off falls back to). */
export function markedHref(href, path) {
  const url = new URL(href);
  url.searchParams.set(MARK[0], MARK[1]);
  url.hash = path ? hashOf(path) : '';
  return url.href;
}

/** Whether an address carries the mark. */
export function isMarked(href) {
  try {
    return new URL(href).searchParams.get(MARK[0]) === MARK[1];
  } catch {
    return false;
  }
}

/** The address without the mark (the page takes it off once it has read it). */
export function withoutMark(href) {
  const url = new URL(href);
  url.searchParams.delete(MARK[0]);
  return url.href;
}

/** How this browser reaches the app for a route: { platform, url, install }, or null where there is no app. */
export function handoffTarget(path, { href, userAgent = '', touchPoints = 0 }) {
  const platform = appPlatform(userAgent, touchPoints);
  if (!platform) return null;
  const url = platform === 'android' ? intentLink(path, markedHref(href, path)) : appLink(path);
  return { platform, url, install: RELEASES_URL };
}

/**
 * Whether the page, opened on `href`, hands the link to the app, and how:
 * { path, platform, url, install, auto, why } or null (it opens here).
 *  - never in the apps themselves (`inApp`), nor where there is no app (iPhone), nor for the
 *    Overview and Settings;
 *  - 'not-opened': the mark (the app was tried and did not take it): the screen, nothing tried;
 *  - a browser told to keep links (Open here instead: setting `linksHere`) keeps them;
 *  - 'always': setting `openItemsInApp` (Settings → Open links in the app);
 *  - 'empty': this browser holds none of the person's data: no items or projects kept here
 *    (`hasData`; local mode copies everything it has into the same store, GitHub sync too) and
 *    no GitHub sync set up with a token. A browser that syncs opens links here, as before.
 * Opened again (reload, Back): the screen without trying again by itself (`auto` false), so a
 * browser's error page for an app it does not know never brings the person back to it.
 */
export function handoffPlan({ href, inApp = false, userAgent = '', touchPoints = 0, navigationType = 'navigate', settings = {}, hasToken = false, hasData = false }) {
  if (inApp) return null;
  let path;
  try {
    path = routePath(new URL(href).hash);
  } catch {
    return null;
  }
  if (!handsOff(path)) return null;
  const target = handoffTarget(path, { href, userAgent, touchPoints });
  if (!target) return null;
  const plan = (why, auto) => ({ path, ...target, auto, why });
  if (isMarked(href)) return plan('not-opened', false);
  if (settings.linksHere) return null;
  const again = navigationType === 'reload' || navigationType === 'back_forward';
  if (settings.openItemsInApp) return plan('always', !again);
  const syncing = settings.storage === 'github' && Boolean(settings.owner && settings.repo) && hasToken;
  if (syncing || hasData) return null;
  return plan('empty', !again);
}

/**
 * The Android app: whether links to the web app open in a browser instead of here (Android 12 and
 * later open them in the app only once it is approved: Open by default → Add link). `state` is
 * the plugin's linkState(): { state: verified | selected | none | unknown | unsupported, allowed }.
 */
export const linksNeedApproval = (state) => Boolean(state) && (state.state === 'none' || (state.allowed === false && state.state !== 'unsupported'));
