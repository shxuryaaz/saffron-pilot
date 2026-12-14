// Saffron's service worker. It keeps nothing on the phone: every request goes to the network.
// It is here so the app can be installed and can show notifications.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});

self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Saffron', {
    body: d.body || '', icon: '/icon-192.png', badge: '/icon-192.png', tag: d.tag || 'saffron', data: { url: d.url || '/' },
  }));
});

// Tapping a notification opens the app (or brings it forward) on what the notification is about.
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL(e.notification.data.url || '/', self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async list => {
    const open = list.find(c => c.url.startsWith(self.location.origin));
    // Already open: tell the page (iPhone cannot move an open app to a new address), then bring it forward.
    if (open) { open.postMessage({ open: url }); return open.focus(); }
    return self.clients.openWindow(url);
  }));
});
