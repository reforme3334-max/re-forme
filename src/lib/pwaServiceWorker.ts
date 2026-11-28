import { registerSW } from 'virtual:pwa-register';

let swInitialized = false;

export function initPWAServiceWorker(): void {
  if (swInitialized || typeof window === 'undefined') return;
  swInitialized = true;

  try {
    registerSW({
      immediate: true,
      onRegisteredSW(_swUrl, registration) {
        if (registration) {
          setInterval(() => {
            registration.update().catch(() => {});
          }, 60 * 60 * 1000);
        }
      },
      onRegisterError(error) {
        console.debug('PWA Service Worker registration skipped/warning:', error);
      },
    });
  } catch (err) {
    console.debug('PWA registration unavailable:', err);
  }
}

export async function showServiceWorkerNotification(
  title: string,
  body: string,
  tag: string,
  url = '/#espace-patient'
): Promise<boolean> {
  if (typeof window === 'undefined' || !('Notification' in window)) return false;
  if (window.Notification.permission !== 'granted') return false;

  try {
    if ('serviceWorker' in navigator) {
      const registration = await navigator.serviceWorker.ready;
      if (registration && typeof registration.showNotification === 'function') {
        await registration.showNotification(title, {
          body,
          icon: '/pwa-192x192.png',
          badge: '/pwa-192x192.png',
          tag,
          data: { url },
        });
        return true;
      }
    }
  } catch {
    // Fallback below
  }

  try {
    new window.Notification(title, { body, tag, icon: '/pwa-192x192.png' });
    return true;
  } catch {
    return false;
  }
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export async function ensurePushSubscription(): Promise<{
  permission: NotificationPermission | 'unsupported';
  subscribed: boolean;
}> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return { permission: 'unsupported', subscribed: false };
  }

  let permission = window.Notification.permission;
  if (permission === 'default') {
    permission = await window.Notification.requestPermission();
  }
  if (permission !== 'granted') {
    return { permission, subscribed: false };
  }

  try {
    if ('serviceWorker' in navigator && 'PushManager' in window) {
      const registration = await navigator.serviceWorker.ready;
      const existing = await registration.pushManager.getSubscription();
      if (existing) {
        return { permission, subscribed: true };
      }
      const vapidKey = import.meta.env.VITE_VAPID_PUBLIC_KEY;
      if (vapidKey) {
        const sub = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidKey) as BufferSource,
        });
        try {
          localStorage.setItem('reforme_push_subscription', JSON.stringify(sub.toJSON()));
        } catch {}
        return { permission, subscribed: true };
      }
      // Service Worker notifications enabled even without remote VAPID server
      return { permission, subscribed: true };
    }
  } catch (err) {
    console.debug('Push subscription setup notice:', err);
  }

  return { permission, subscribed: true };
}
