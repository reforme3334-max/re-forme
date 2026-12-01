// Independent Service Worker Push & Notification Lifecycle Script
// Synchronously imported at the top level of the Service Worker so all event
// listeners register during initial worker evaluation without main-thread coupling.

(function initReformePushServiceWorker(sw) {
  if (sw.__reformePushSwRegistered) return;
  sw.__reformePushSwRegistered = true;

  var DEFAULT_TITLE = 'ReForme Center';
  var DEFAULT_BODY = 'Vous avez un nouveau rappel de suivi ou de rendez-vous.';
  var DEFAULT_URL = '/#espace-patient';
  var DEFAULT_ICON = '/pwa-192x192.png';

  function sanitizeRelativeUrl(rawUrl) {
    if (typeof rawUrl !== 'string') return DEFAULT_URL;
    var trimmed = rawUrl.trim();
    if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
      return DEFAULT_URL;
    }
    return trimmed.slice(0, 256);
  }

  function buildFallbackTag() {
    return 'reforme-push-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
  }

  function urlBase64ToUint8Array(base64String) {
    var padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    var base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    var rawData = sw.atob(base64);
    var outputArray = new Uint8Array(rawData.length);
    for (var i = 0; i < rawData.length; i++) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }

  function parsePushPayload(event) {
    var payload = {
      title: DEFAULT_TITLE,
      body: DEFAULT_BODY,
      url: DEFAULT_URL,
      tag: buildFallbackTag(),
      icon: DEFAULT_ICON,
      badge: DEFAULT_ICON,
      requireInteraction: false,
      silent: false,
    };

    if (!event || !event.data) {
      return payload;
    }

    try {
      var parsed = event.data.json();
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        var source =
          parsed.notification && typeof parsed.notification === 'object'
            ? parsed.notification
            : parsed;

        if (typeof source.title === 'string' && source.title.trim()) {
          payload.title = source.title.trim().slice(0, 140);
        }
        var rawBody =
          typeof source.body === 'string'
            ? source.body
            : typeof source.message === 'string'
            ? source.message
            : typeof parsed.body === 'string'
            ? parsed.body
            : typeof parsed.message === 'string'
            ? parsed.message
            : '';
        if (rawBody.trim()) {
          payload.body = rawBody.trim().slice(0, 500);
        }

        var rawUrl =
          source.url ||
          (source.data && source.data.url) ||
          parsed.url ||
          (parsed.data && parsed.data.url);
        payload.url = sanitizeRelativeUrl(rawUrl);

        var rawTag = source.tag || parsed.tag;
        if (typeof rawTag === 'string' && rawTag.trim()) {
          payload.tag = rawTag.trim().slice(0, 100);
        }

        if (typeof source.icon === 'string' && source.icon.startsWith('/')) {
          payload.icon = source.icon;
        }
        if (typeof source.badge === 'string' && source.badge.startsWith('/')) {
          payload.badge = source.badge;
        }
        payload.requireInteraction = Boolean(source.requireInteraction || parsed.requireInteraction);
        payload.silent = Boolean(source.silent || parsed.silent);
        return payload;
      }
    } catch (_jsonErr) {
      // Fallback to plain text below
    }

    try {
      var text = event.data.text();
      if (typeof text === 'string' && text.trim()) {
        payload.body = text.trim().slice(0, 500);
      }
    } catch (_textErr) {
      // Keep default fallback payload
    }

    return payload;
  }

  function showNotificationSafe(payload) {
    var safeTag = payload.tag || buildFallbackTag();
    var fullOptions = {
      body: payload.body || DEFAULT_BODY,
      icon: payload.icon || DEFAULT_ICON,
      badge: payload.badge || DEFAULT_ICON,
      tag: safeTag,
      renotify: true,
      requireInteraction: Boolean(payload.requireInteraction),
      silent: Boolean(payload.silent),
      vibrate: payload.silent ? undefined : [150, 75, 150],
      timestamp: Date.now(),
      data: {
        url: sanitizeRelativeUrl(payload.url),
        receivedAt: new Date().toISOString(),
      },
    };

    return sw.registration
      .showNotification(payload.title || DEFAULT_TITLE, fullOptions)
      .catch(function () {
        // Guaranteed minimal fallback so OS-specific unsupported options never drop a push alert
        return sw.registration.showNotification(payload.title || DEFAULT_TITLE, {
          body: payload.body || DEFAULT_BODY,
          icon: DEFAULT_ICON,
          tag: safeTag,
          data: { url: sanitizeRelativeUrl(payload.url) },
        });
      });
  }

  function broadcastToWindowClients(message) {
    return sw.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then(function (clientList) {
        for (var i = 0; i < clientList.length; i++) {
          try {
            clientList[i].postMessage(message);
          } catch (_err) {
            // Ignore detached clients
          }
        }
      })
      .catch(function () {
        // Non-blocking: main thread may be completely closed
      });
  }

  sw.addEventListener('install', function () {
    sw.skipWaiting();
  });

  sw.addEventListener('activate', function (event) {
    event.waitUntil(
      sw.clients.claim().catch(function () {
        // Safe no-op if already claimed
      })
    );
  });

  sw.addEventListener('push', function (event) {
    var payload = parsePushPayload(event);
    event.waitUntil(
      Promise.all([
        showNotificationSafe(payload),
        broadcastToWindowClients({
          type: 'PUSH_RECEIVED',
          payload: payload,
        }),
      ])
    );
  });

  sw.addEventListener('message', function (event) {
    var data = event.data;
    if (!data || typeof data !== 'object') return;

    if (data.type === 'SKIP_WAITING') {
      sw.skipWaiting();
      return;
    }

    if (data.type === 'PING_PUSH_SW') {
      var reply = { ok: true, topLevelRegistered: true };
      if (event.ports && event.ports[0]) {
        event.ports[0].postMessage(reply);
      } else if (event.source && typeof event.source.postMessage === 'function') {
        event.source.postMessage(reply);
      }
      return;
    }

    if (data.type === 'SHOW_NOTIFICATION') {
      event.waitUntil(
        showNotificationSafe({
          title: typeof data.title === 'string' && data.title.trim() ? data.title.trim() : DEFAULT_TITLE,
          body: typeof data.body === 'string' ? data.body : '',
          tag: typeof data.tag === 'string' && data.tag.trim() ? data.tag.trim() : buildFallbackTag(),
          url: sanitizeRelativeUrl(data.url),
          icon: DEFAULT_ICON,
          badge: DEFAULT_ICON,
        })
      );
    }
  });

  sw.addEventListener('notificationclick', function (event) {
    event.notification.close();
    var rawUrl = event.notification.data && event.notification.data.url;
    var safePath = sanitizeRelativeUrl(rawUrl);
    var targetUrl = new URL(safePath, sw.location.origin).href;
    var targetUrlObj = new URL(targetUrl);

    event.waitUntil(
      sw.clients
        .matchAll({ type: 'window', includeUncontrolled: true })
        .then(function (clientList) {
          var preferredClient = null;
          for (var i = 0; i < clientList.length; i++) {
            var candidate = clientList[i];
            try {
              if (new URL(candidate.url).origin === sw.location.origin) {
                preferredClient = candidate;
                if (candidate.focused || candidate.visibilityState === 'visible') {
                  break;
                }
              }
            } catch (_urlErr) {
              // Ignore invalid client URL
            }
          }

          if (preferredClient) {
            return Promise.resolve()
              .then(function () {
                if ('focus' in preferredClient) {
                  return preferredClient.focus();
                }
                return preferredClient;
              })
              .catch(function () {
                return preferredClient;
              })
              .then(function (activeClient) {
                var targetClient = activeClient || preferredClient;
                try {
                  targetClient.postMessage({
                    type: 'NOTIFICATION_CLICK',
                    url: safePath,
                  });
                } catch (_postErr) {
                  // Ignore postMessage failure
                }

                try {
                  var currentUrlObj = new URL(targetClient.url);
                  if (
                    currentUrlObj.pathname !== targetUrlObj.pathname &&
                    'navigate' in targetClient
                  ) {
                    return targetClient.navigate(targetUrl).catch(function () {
                      return targetClient;
                    });
                  }
                } catch (_navErr) {
                  // Ignore navigate failure
                }
                return targetClient;
              });
          }

          if (sw.clients.openWindow) {
            return sw.clients.openWindow(targetUrl);
          }
          return null;
        })
    );
  });

  function resolveSubscriptionPromise(event) {
    if (event.newSubscription) {
      return Promise.resolve(event.newSubscription);
    }

    return sw.registration.pushManager.getSubscription().then(function (existing) {
      if (existing) return existing;

      var existingAppKey =
        event.oldSubscription &&
        event.oldSubscription.options &&
        event.oldSubscription.options.applicationServerKey;

      if (existingAppKey) {
        return sw.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: existingAppKey,
        });
      }

      return fetch('/api/push/vapid-public-key', { cache: 'no-store' })
        .then(function (res) {
          return res.ok ? res.json() : null;
        })
        .then(function (data) {
          var key = data && typeof data.publicKey === 'string' ? data.publicKey.trim() : '';
          if (!key) return null;
          return sw.registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(key),
          });
        });
    });
  }

  sw.addEventListener('pushsubscriptionchange', function (event) {
    var oldEndpoint =
      event.oldSubscription && typeof event.oldSubscription.endpoint === 'string'
        ? event.oldSubscription.endpoint
        : '';

    event.waitUntil(
      resolveSubscriptionPromise(event)
        .then(function (newSubscription) {
          if (!newSubscription) return null;
          var subJson =
            typeof newSubscription.toJSON === 'function' ? newSubscription.toJSON() : newSubscription;

          var tasks = [
            broadcastToWindowClients({
              type: 'PUSH_SUBSCRIPTION_CHANGED',
              oldEndpoint: oldEndpoint || null,
              subscription: subJson,
            }),
          ];

          if (oldEndpoint) {
            tasks.push(
              fetch('/api/push/rotate', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  oldEndpoint: oldEndpoint,
                  subscription: subJson,
                }),
              }).catch(function () {
                return null;
              })
            );
          }

          return Promise.all(tasks);
        })
        .catch(function () {
          return null;
        })
    );
  });
})(self);
