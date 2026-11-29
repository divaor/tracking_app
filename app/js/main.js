import { html, render } from '../vendor/preact-htm.js';
import { App } from './app.js';
import { assistantChats } from './assistantChatStore.js';
import { handoffPlan, isMarked, withoutMark } from './handoff.js';
import { requestPersistence } from './kv.js';
import { applyTheme, getSettings, getToken, onSettings } from './settings.js';
import { store } from './store.js';
import { startSync } from './syncManager.js';
import { HandoffScreen, inApp, triedLately } from './ui/handoff.js';

const root = document.getElementById('root');

function startApp() {
  render(html`<${App} />`, root);
  // The assistant's chats are written a moment after each answer: at once when the app is hidden or closed.
  const keepChats = () => assistantChats.flush().catch(() => {});
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && keepChats());
  window.addEventListener('pagehide', keepChats);
  startSync();
  requestPersistence();
}

/**
 * A link into the app (Claude's, a notification's) opened in a browser that is not where the
 * person's data is goes to the Rumbo app (handoff.js): the plan, or null to open it here.
 */
async function linkPlan() {
  const href = location.href;
  // The address a hand-off fell back to: read once, then gone from the address bar.
  if (isMarked(href)) history.replaceState(history.state, '', withoutMark(href));
  if (inApp()) return null;
  const plan = handoffPlan({
    href,
    userAgent: navigator.userAgent,
    touchPoints: navigator.maxTouchPoints ?? 0,
    navigationType: performance.getEntriesByType?.('navigation')?.[0]?.type ?? 'navigate',
    settings: getSettings(),
    hasToken: Boolean(await getToken()),
    hasData: store.all().length > 0 || store.allProjects().length > 0,
  });
  return plan && { ...plan, auto: plan.auto && !triedLately(plan.url) };
}

try {
  applyTheme();
  onSettings((s) => applyTheme(s.theme));
  await Promise.all([store.load(), assistantChats.ready()]);
  const plan = await linkPlan();
  if (plan) render(html`<${HandoffScreen} plan=${plan} onStay=${startApp} />`, root);
  else startApp();
} catch (err) {
  console.error(err);
  root.textContent = `Rumbo could not start: ${err?.message ?? err}`;
  root.className = 'fatal';
}

// Not in the Android app: it carries the files itself (and its https://localhost would get one).
const canUseServiceWorker = (location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname)) && window.desktop?.platform !== 'android';
if ('serviceWorker' in navigator && canUseServiceWorker) {
  navigator.serviceWorker.register('sw.js').catch((err) => console.warn('Service worker registration failed', err));
}
