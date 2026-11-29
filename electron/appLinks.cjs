// The links the desktop app opens (main.cjs): tracker-app://item/<id> (an item),
// tracker-app://open/<route> (any of the page's routes: a release board, a day…, as
// app/js/handoff.js makes them when a browser hands a link over), tracker-app://open
// (just the app), and links into the web app (…/tracking_app/#/<route>) clicked in it.
// Pure, so the Node tests can require it; androidApp.js's routeOfLink reads the same links
// (test/handoff.test.js keeps them in step).

const LINK_SCHEME = 'tracker-app';
const WEB_APP_URL = 'https://divaor.github.io/tracking_app/';
// A route's part: what a hash's path may hold (no dot segments, nothing that ends it).
const PART = /^[A-Za-z0-9\-._~!$&'()*+,;=:@%]+$/;

/** The hash for a route path ('item/x' → '#/item/x'), or null when it is not one. */
function hashOfPath(path) {
  const parts = String(path ?? '').split('/').filter(Boolean);
  if (parts.some((p) => !PART.test(p) || p === '.' || p === '..')) return null;
  return `#/${parts.join('/')}`;
}

/** Whether `url` (a URL) is the web app's page (its folder, with or without the slash, or index.html). */
function isWebApp(url, webAppUrl = WEB_APP_URL) {
  const home = new URL(webAppUrl);
  const base = home.pathname.replace(/\/$/, '');
  return url.origin === home.origin && (url.pathname === base || url.pathname === `${base}/` || url.pathname === `${base}/index.html`);
}

/**
 * The page route (a hash) a link opens in the app: '#/item/<id>', '#/release-board/…', '#/' for
 * tracker-app://open; null for other links (and for the web app's own home, which a click in the
 * app leaves to the browser).
 */
function routeOfLink(link, { webAppUrl = WEB_APP_URL } = {}) {
  const text = String(link ?? '').trim();
  // As written (a URL parser would resolve "open/../x" first).
  const own = new RegExp(`^${LINK_SCHEME}://([^?#]*)`, 'i').exec(text);
  if (own) {
    const path = own[1].replace(/^\/+|\/+$/g, '');
    const item = /^item\/([^/]+)$/.exec(path);
    if (item) return hashOfPath(`item/${item[1]}`);
    if (path === 'open') return '#/';
    return path.startsWith('open/') ? hashOfPath(path.slice(5)) : null;
  }
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (!['https:', 'http:'].includes(url.protocol) || !isWebApp(url, webAppUrl)) return null;
  const hash = hashOfPath(url.hash.replace(/^#\/?/, '').split('?')[0]);
  return hash && hash !== '#/' ? hash : null;
}

/** The item a route opens, or null. */
function itemOfRoute(hash) {
  const m = /^#\/item\/([^/?#]+)$/.exec(hash ?? '');
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return null;
  }
}

module.exports = { LINK_SCHEME, WEB_APP_URL, routeOfLink, itemOfRoute, hashOfPath, isWebApp };
