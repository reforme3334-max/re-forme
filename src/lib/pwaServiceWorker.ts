import { registerSW } from 'virtual:pwa-register';
import { supabase } from './supabaseClient';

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

export async function getVapidPublicKey(): Promise<{
  publicKey: string | null;
  serverConfigured: boolean;
}> {
  const envKey = (import.meta.env.VITE_VAPID_PUBLIC_KEY || '').trim();
  try {
    const res = await fetch('/api/push/vapid-public-key');
    if (res.ok) {
      const data = await res.json();
      const serverKey = typeof data?.publicKey === 'string' ? data.publicKey.trim() : '';
      return {
        publicKey: envKey || serverKey || null,
        serverConfigured: Boolean(data?.configured),
      };
    }
  } catch {
    // Offline or static preview
  }
  return {
    publicKey: envKey || null,
    serverConfigured: false,
  };
}

async function persistSubscriptionToServer(
  patientId: string,
  subscription: PushSubscription
): Promise<boolean> {
  try {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session?.access_token) return false;

    const res = await fetch('/api/push/subscribe', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({
        patientId,
        subscription: subscription.toJSON(),
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function ensurePushSubscription(patientId?: string): Promise<{
  permission: NotificationPermission | 'unsupported';
  subscribed: boolean;
  serverSynced: boolean;
  serverConfigured: boolean;
}> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return {
      permission: 'unsupported',
      subscribed: false,
      serverSynced: false,
      serverConfigured: false,
    };
  }

  let permission = window.Notification.permission;
  if (permission === 'default') {
    permission = await window.Notification.requestPermission();
  }
  if (permission !== 'granted') {
    return {
      permission,
      subscribed: false,
      serverSynced: false,
      serverConfigured: false,
    };
  }

  let serverSynced = false;
  let serverConfigured = false;

  try {
    if ('serviceWorker' in navigator && 'PushManager' in window) {
      const registration = await navigator.serviceWorker.ready;
      let subscription = await registration.pushManager.getSubscription();
      const vapidInfo = await getVapidPublicKey();
      serverConfigured = vapidInfo.serverConfigured;

      if (!subscription && vapidInfo.publicKey) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidInfo.publicKey) as BufferSource,
        });
      }

      if (subscription) {
        try {
          localStorage.setItem('reforme_push_subscription', JSON.stringify(subscription.toJSON()));
        } catch {}

        if (patientId) {
          serverSynced = await persistSubscriptionToServer(patientId, subscription);
        }
      }

      return {
        permission,
        subscribed: true,
        serverSynced,
        serverConfigured,
      };
    }
  } catch (err) {
    console.debug('Push subscription setup notice:', err);
  }

  return {
    permission,
    subscribed: true,
    serverSynced,
    serverConfigured,
  };
}

export async function syncExistingPushSubscription(patientId: string): Promise<{
  serverSynced: boolean;
  serverConfigured: boolean;
}> {
  if (
    typeof window === 'undefined' ||
    !('Notification' in window) ||
    window.Notification.permission !== 'granted' ||
    !patientId
  ) {
    return { serverSynced: false, serverConfigured: false };
  }

  const res = await ensurePushSubscription(patientId);
  return {
    serverSynced: res.serverSynced,
    serverConfigured: res.serverConfigured,
  };
}

export interface ServerPushSendResult {
  ok: boolean;
  configured: boolean;
  sent: number;
  failed: number;
  pruned: number;
  reason?: string;
  error?: string;
}

export async function sendServerTestPush(params: {
  patientId: string;
  title: string;
  body: string;
  url?: string;
  tag?: string;
}): Promise<ServerPushSendResult> {
  try {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session?.access_token) {
      return {
        ok: false,
        configured: false,
        sent: 0,
        failed: 0,
        pruned: 0,
        error: 'Session non authentifiée.',
      };
    }

    const response = await fetch('/api/push/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({
        patientId: params.patientId,
        title: params.title,
        body: params.body,
        url: params.url || '/#espace-patient',
        tag: params.tag || `test-push-${Date.now()}`,
      }),
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      return {
        ok: false,
        configured: Boolean(data?.configured),
        sent: 0,
        failed: 0,
        pruned: 0,
        error: data?.error || `Erreur HTTP ${response.status}`,
      };
    }

    return {
      ok: true,
      configured: Boolean(data?.configured),
      sent: Number(data?.sent || 0),
      failed: Number(data?.failed || 0),
      pruned: Number(data?.pruned || 0),
      reason: data?.reason,
    };
  } catch (err: any) {
    return {
      ok: false,
      configured: false,
      sent: 0,
      failed: 0,
      pruned: 0,
      error: err?.message || 'Erreur réseau lors de l’envoi push.',
    };
  }
}
