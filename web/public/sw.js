// TDZ's service worker. It does two things and nothing else:
//   push              show the notification the server sent ({ title, body, tag, url, sessionId } as JSON)
//   notificationclick bring an open TDZ window to the front and send it to that url, or open one
// No fetch handler and no cache: the app is always loaded from the server, and works the same
// with or without this worker. It is registered only when the person turns push on (System page).
// Changing this file in any way makes browsers install the new one; skipWaiting/claim below make
// it take over at once instead of waiting for every tab to close.
const VERSION = 3;

self.addEventListener('install', () => {
  self.skipWaiting();
});
self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

/**
 * The path inside the app that an address names, or null when it leads anywhere else. "Starts
 * with a slash" is not proof ("//host", "/\\host" and "/<tab>/host" name other sites): the address
 * is resolved as the browser would and must land on this origin. (The same rule as inAppPath in
 * src/lib/notify.ts; this file cannot import it.)
 */
function inAppPath(address) {
  if (typeof address !== 'string') return null;
  try {
    const url = new URL(address, self.location.origin);
    return url.origin === self.location.origin ? url.pathname + url.search + url.hash : null;
  } catch {
    return null;
  }
}

/** The payload as a notice. A push must always end in a notification (Safari withdraws the subscription of a worker that stays silent), so anything unreadable is shown as plain text. */
function noticeOf(data) {
  const fallback = { title: 'TDZ', body: '', tag: 'tdz', url: '/', icons: '/icons/' };
  if (!data) return fallback;
  try {
    const sent = data.json();
    if (sent && typeof sent === 'object') {
      return {
        title: typeof sent.title === 'string' && sent.title ? sent.title : fallback.title,
        body: typeof sent.body === 'string' ? sent.body : '',
        tag: typeof sent.tag === 'string' && sent.tag ? sent.tag : fallback.tag,
        // only paths inside the app: a tap never leads anywhere else
        url: inAppPath(sent.url) || fallback.url,
        // the chosen theme's (shared/themes.ts)
        icons: /^\/icons\/([a-z-]+\/)?$/.test(sent.icons) ? sent.icons : fallback.icons,
      };
    }
  } catch {
    // not JSON: fall through to the text
  }
  return { ...fallback, body: data.text() };
}

self.addEventListener('push', (event) => {
  const notice = noticeOf(event.data);
  event.waitUntil(
    self.registration.showNotification(notice.title, {
      body: notice.body,
      tag: notice.tag,
      // a second message about the same session replaces the first, and says so again
      renotify: true,
      icon: notice.icons + 'icon-192.png',
      badge: notice.icons + 'badge-96.png',
      data: { url: notice.url, version: VERSION },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  // checked again where it is used: a notification's data is only as good as whoever showed it
  const url = inAppPath(event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      // the window already in front, else any
      const open = windows.find((w) => w.focused) || windows[0];
      if (!open) {
        await self.clients.openWindow(url);
        return;
      }
      // the app moves itself (no reload, the terminal's page is simply shown); see components/signals/useWorkerMessages
      open.postMessage({ t: 'tdz-open', url });
      await open.focus().catch(() => undefined);
    })(),
  );
});
