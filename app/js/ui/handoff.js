// A link into the app handed to the Rumbo app (handoff.js decides): the screen a browser shows
// meanwhile, the button for a link this browser cannot open, and the move itself.
import { html, useEffect, useState } from '../../vendor/preact-htm.js';
import { handoffTarget, routeLabel, routePath } from '../handoff.js';
import { saveSettings } from '../settings.js';
import { Icon } from './icons.js';

const TRIED = 'tracker.handoff';
// How long the screen waits before it offers the button again and the app's download.
const LATE_MS = 3000;
// A try of the same link in this tab within this long is not made again by itself (a page reloaded, brought back).
const AGAIN_MS = 2 * 60 * 1000;

/** Notes a try of a link in this tab (triedLately). */
function noteTry(url) {
  try {
    sessionStorage.setItem(TRIED, JSON.stringify({ url, at: Date.now() }));
  } catch {
    // storage blocked: nothing noted
  }
}

/** Goes to the app: tracker-app://… or an intent://… link (noted for this tab first). */
export function goToApp(url) {
  noteTry(url);
  location.href = url;
}

/** Whether this tab tried this link a moment ago. */
export function triedLately(url) {
  try {
    const last = JSON.parse(sessionStorage.getItem(TRIED) ?? 'null');
    return last?.url === url && Date.now() - last.at < AGAIN_MS;
  } catch {
    return false;
  }
}

/** Whether this page is one of the apps' own (never hands off). */
export const inApp = () => Boolean(window.desktop || globalThis.Capacitor?.isNativePlatform?.() || /\bElectron\//.test(navigator.userAgent));

/** How this browser reaches the app for a hash ('#/item/<id>'): { platform, url, install }, or null (the apps, an iPhone). */
export function browserTarget(hash) {
  if (inApp()) return null;
  return handoffTarget(routePath(hash), { href: location.href, userAgent: navigator.userAgent, touchPoints: navigator.maxTouchPoints ?? 0 });
}

const deviceWord = (platform) => (platform === 'android' ? 'phone' : 'computer');

/**
 * The screen of a link handed to the app (`plan`: handoffPlan's): it tries at once when `plan.auto`,
 * then, after a few seconds or once the person is back, offers the button (a click is what some
 * browsers wait for) and the app's download. Open here instead stays, and this browser remembers it.
 */
export function HandoffScreen({ plan, onStay }) {
  const [late, setLate] = useState(!plan.auto);
  const [away, setAway] = useState(false);
  useEffect(() => {
    if (!plan.auto) return undefined;
    // After the screen is drawn: a browser's question about opening the app comes over it.
    const go = setTimeout(() => goToApp(plan.url), 80);
    const timer = setTimeout(() => setLate(true), LATE_MS);
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') setAway(true);
      else setLate(true);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearTimeout(go);
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);
  const stay = () => {
    saveSettings({ linksHere: true, openItemsInApp: false });
    onStay();
  };
  const device = deviceWord(plan.platform);
  const what = routeLabel(plan.path);
  const notOpened = plan.why === 'not-opened';
  const why = notOpened
    ? `The Rumbo app did not take the link. Is it installed on this ${device}?`
    : plan.why === 'always'
      ? `This browser sends links to the Rumbo app on this ${device} (Settings → Use it everywhere).`
      : `This browser doesn’t have your Rumbo data, so the link goes to the Rumbo app on this ${device}.`;
  const hint =
    plan.platform === 'android'
      ? 'Nothing happened? Tap Open in Rumbo.'
      : 'Nothing happened? Click Open in Rumbo. Your browser may ask first: allow it (tick Always allow and it won’t ask again).';
  return html`<main class="handoff" aria-live="polite">
    <div class="handoff-card">
      <img src="icons/icon.svg" alt="" width="56" height="56" />
      <h1>${notOpened ? 'Rumbo did not open' : `Opening ${what} in Rumbo…`}</h1>
      <p class="handoff-why">${why}</p>
      ${late &&
      html`${away && !notOpened && html`<p class="handoff-note">If Rumbo opened, you can close this tab.</p>`}
        <a class="btn primary handoff-open" href=${plan.url} onClick=${() => noteTry(plan.url)}><${Icon} name="external" size=${16} />Open in Rumbo</a>
        ${!notOpened && html`<p class="muted small">${hint}</p>`}`}
      <button type="button" class="btn handoff-stay" onClick=${stay}>Open here instead</button>
      ${late &&
      html`<p class="muted small handoff-get">No Rumbo app on this ${device} yet? <a href=${plan.install} target="_blank" rel="noopener">Get the app</a></p>`}
    </div>
  </main>`;
}

/** "Open it in the Rumbo app" for a route this browser does not have (a board not here): nothing where there is no app. */
export function OpenInAppButton({ hash, label = 'Open it in the Rumbo app' }) {
  const target = browserTarget(hash);
  if (!target) return null;
  return html`<a class="btn sm open-in-app" href=${target.url} onClick=${() => noteTry(target.url)}><${Icon} name="external" size=${15} />${label}</a>`;
}
