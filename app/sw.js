// Offline support: precache the app shell, then serve network-first so updates
// show up immediately when online. GitHub API calls are never intercepted.
const CACHE = 'tracker-v2.9.0';
const ASSETS = [
  './',
  'index.html',
  'quick-add.html',
  'manifest.webmanifest',
  'css/styles.css',
  'help/guide.md',
  'icons/icon.svg',
  'icons/icon-maskable.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'icons/apple-touch-icon.png',
  'js/androidApp.js',
  'js/app.js',
  'js/assist.js',
  'js/assistant.js',
  'js/assistantSteps.js',
  'js/assistantChats.js',
  'js/assistantChatStore.js',
  'js/fences.js',
  'js/askFind.js',
  'js/asyncConnection.js',
  'js/asyncLlm.js',
  'js/changes.js',
  'js/commands.js',
  'js/devices.js',
  'js/docSpeech.js',
  'js/editorFiles.js',
  'js/editorLinks.js',
  'js/files.js',
  'js/findAsk.js',
  'js/findSources.js',
  'js/localRepo.js',
  'js/localData.js',
  'js/moveData.js',
  'js/format.js',
  'js/github.js',
  'js/handoff.js',
  'js/itemLinks.js',
  'js/kv.js',
  'js/llm.js',
  'js/localFetch.js',
  'js/claude.js',
  'js/providers.js',
  'js/main.js',
  'js/markdown.js',
  'js/model.js',
  'js/notifier.js',
  'js/platform.js',
  'js/boards.js',
  'js/boardStore.js',
  'js/plans.js',
  'js/planStore.js',
  'js/push.js',
  'js/quickAddPage.js',
  'js/reader.js',
  'js/saveFile.js',
  'js/settings.js',
  'js/sharedItems.js',
  'js/speech.js',
  'js/store.js',
  'js/sync.js',
  'js/syncManager.js',
  'js/theme-boot.js',
  'js/version.js',
  'js/windowLayout.js',
  'js/ui/assist.js',
  'js/ui/assistantPanel.js',
  'js/ui/assistantChats.js',
  'js/ui/components.js',
  'js/ui/days.js',
  'js/ui/boardDrawer.js',
  'js/ui/boardLinks.js',
  'js/ui/boardParts.js',
  'js/ui/boardTimeline.js',
  'js/ui/boardViews.js',
  'js/ui/releaseBoard.js',
  'js/ui/dictation.js',
  'js/ui/fileViewer.js',
  'js/ui/found.js',
  'js/ui/handoff.js',
  'js/ui/help.js',
  'js/ui/icons.js',
  'js/ui/itemFind.js',
  'js/ui/itemModal.js',
  'js/ui/itemWindows.js',
  'js/ui/listen.js',
  'js/ui/modelCard.js',
  'js/ui/notificationsCard.js',
  'js/ui/plans.js',
  'js/ui/projects.js',
  'js/ui/readAlong.js',
  'js/ui/readAloud.js',
  'js/ui/readAloudCard.js',
  'js/ui/settingsView.js',
  'js/ui/sharedDialog.js',
  'js/ui/views.js',
  'js/ui/voicePicker.js',
  'vendor/anthropic.js',
  'vendor/marked.js',
  'vendor/preact-htm.js',
  'vendor/purify.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(ASSETS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  // A navigate-mode Request cannot be re-fetched with an init object, so use its URL.
  const network = request.mode === 'navigate' ? fetch(request.url, { cache: 'no-cache' }) : fetch(request, { cache: 'no-cache' });
  event.respondWith(
    network
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request, { ignoreSearch: true });
        if (cached) return cached;
        if (request.mode === 'navigate') return caches.match('index.html');
        return Response.error();
      }),
  );
});

// ---- Push notifications (sent by the Claude connector) ----------------------

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data?.json() ?? {};
  } catch {
    data = { title: 'Rumbo', body: event.data?.text() ?? '' };
  }
  // A board's notification opens it (only links into the app).
  const hash = data.itemId ? `#/item/${encodeURIComponent(data.itemId)}` : /^#\/release-board\/[\w%/-]*$/.test(data.href ?? '') ? data.href : '#/';
  const url = new URL(hash, self.registration.scope).href;
  event.waitUntil(
    (async () => {
      // Every push must show a notification (Safari revokes permission otherwise).
      await self.registration.showNotification(data.title || 'Rumbo', {
        body: data.body || '',
        tag: data.tag || 'tracker',
        icon: 'icons/icon-192.png',
        data: { url },
      });
      // Let open windows pull the change right away.
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) client.postMessage({ type: 'tracker:changed' });
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url || self.registration.scope;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = windows.find((c) => c.url.startsWith(self.registration.scope));
      if (open) {
        await open.focus();
        open.postMessage({ type: 'tracker:open', url });
        return;
      }
      await self.clients.openWindow(url);
    })(),
  );
});
