// Custom Service Worker extension for Push Notifications & Notification Click handling
// Imported automatically by vite-plugin-pwa generated service worker

self.addEventListener('push', function (event) {
  let payload = {
    title: 'ReForme Center',
    body: 'Vous avez un nouveau rappel de suivi ou de rendez-vous.',
    url: '/#espace-patient',
    tag: 'reforme-push-' + Date.now(),
  };

  if (event.data) {
    try {
      const json = event.data.json();
      payload = {
        title: json.title || payload.title,
        body: json.body || json.message || payload.body,
        url: json.url || payload.url,
        tag: json.tag || payload.tag,
      };
    } catch (e) {
      const text = event.data.text();
      if (text) payload.body = text;
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: '/pwa-192x192.png',
      badge: '/pwa-192x192.png',
      tag: payload.tag,
      renotify: true,
      vibrate: [150, 75, 150],
      data: { url: payload.url },
    })
  );
});

self.addEventListener('message', function (event) {
  if (!event.data || event.data.type !== 'SHOW_NOTIFICATION') return;
  const { title, body, tag, url } = event.data;
  event.waitUntil(
    self.registration.showNotification(title || 'ReForme Center', {
      body: body || '',
      icon: '/pwa-192x192.png',
      badge: '/pwa-192x192.png',
      tag: tag || 'reforme-local-push',
      renotify: true,
      vibrate: [120, 60, 120],
      data: { url: url || '/#espace-patient' },
    })
  );
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/#espace-patient';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clientList) {
      for (let i = 0; i < clientList.length; i++) {
        const client = clientList[i];
        if ('focus' in client) {
          client.focus();
          if ('navigate' in client && targetUrl.startsWith('/')) {
            return client.navigate(targetUrl).catch(function () { return client; });
          }
          return client;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});

self.addEventListener('pushsubscriptionchange', function (event) {
  event.waitUntil(
    self.registration.pushManager
      .getSubscription()
      .then(function (existing) {
        if (existing) return existing;
        if (event.oldSubscription && event.oldSubscription.options) {
          return self.registration.pushManager.subscribe(event.oldSubscription.options);
        }
        return null;
      })
      .catch(function () {
        return null;
      })
  );
});
