// Service worker: lets the app be installed, and shows alerts pushed by the server.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});

// iOS revokes a push subscription whose pushes do not end in a visible
// notification, so one is shown for every push, even an unreadable one.
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { /* unreadable payload: show the generic text */ }
  event.waitUntil(self.registration.showNotification(data.title || 'SmartShopper', {
    body: data.body || 'A price you are watching changed.',
    data: { url: data.url || '/' },
    icon: '/icon.svg',
    tag: data.url || 'smartshopper',
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url || '/';
  event.waitUntil(self.clients.openWindow(url));
});
