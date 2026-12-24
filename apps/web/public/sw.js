// Echo Chamber service worker: receives Web Push for critical alerts and shows them even when the app is closed.
// No offline caching (the app needs live data, and stale code after an update would be worse).
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('push', event => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = { title: 'Echo Chamber', body: event.data ? event.data.text() : '' }; }
  const critical = d.critical !== false;
  event.waitUntil((async () => {
    await self.registration.showNotification(d.title || 'Echo Chamber alert', {
      body: (d.body || '').replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g, t => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })), // UTC to the phone's time
      tag: d.tag || 'echo-alert',
      renotify: true,                       // buzz again when the same incident escalates or recurs
      requireInteraction: critical,         // stays on screen until tapped or dismissed (where the OS allows)
      vibrate: critical ? [200, 100, 200] : [150],
      icon: '/icon-192.png?v=2',
      badge: '/badge-72.png?v=2',
      timestamp: Date.now(),
      data: { url: d.url || '/incidents' },
      actions: [{ action: 'open', title: 'Open alert' }]
    });
    // Tell an open app window too.
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) w.postMessage({ type: 'echo-push', payload: d });
  })());
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || '/incidents', self.location.origin).href;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).origin === self.location.origin) { await w.focus(); return w.navigate(url); }
    }
    return self.clients.openWindow(url);
  })());
});
