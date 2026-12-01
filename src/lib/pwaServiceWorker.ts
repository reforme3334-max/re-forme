import { registerSW } from 'virtual:pwa-register';
import { supabase } from './supabaseClient';

let swInitialized = false;

export function initPWAServiceWorker(): void {
  if (swInitialized || typeof window === 'undefined') return;
  swInitialized = true;

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (event) => {
      const data = event?.data;
      if (!data || typeof data !== 'object') return;

      if (data.type === 'NOTIFICATION_CLICK' && typeof data.url === 'string') {
        const hashIdx = data.url.indexOf('#');
        if (hashIdx >= 0) {
          const nextHash = data.url.slice(hashIdx);
          if (window.location.hash !== nextHash) {
            window.location.hash = nextHash;
          }
        }
      } else if (data.type === 'PUSH_SUBSCRIPTION_CHANGED' && data.subscription) {
        try {
          localStorage.setItem('reforme_push_subscription', JSON.stringify(data.subscription));
          window.dispatchEvent(
            new CustomEvent('reforme_sw_subscription_changed', { detail: data.subscription })
          );
        } catch {}
      }
    });
  }

  try {
    registerSW({
      immediate: true,
      onRegisteredSW(_swUrl, registration) {
        if (registration) {
          registration.update().catch(() => {});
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
          renotify: true,
          data: { url },
        } as NotificationOptions & { renotify?: boolean });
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

export interface PushDiagnostics {
  supported: boolean;
  hasNotificationApi: boolean;
  hasServiceWorker: boolean;
  hasPushManager: boolean;
  permission: NotificationPermission | 'unsupported';
  isStandalone: boolean;
}

export function getPushSubscriptionDiagnostics(): PushDiagnostics {
  if (typeof window === 'undefined') {
    return {
      supported: false,
      hasNotificationApi: false,
      hasServiceWorker: false,
      hasPushManager: false,
      permission: 'unsupported',
      isStandalone: false,
    };
  }
  const hasNotificationApi = 'Notification' in window;
  const hasServiceWorker = 'serviceWorker' in navigator;
  const hasPushManager = 'PushManager' in window;
  const isStandalone =
    window.matchMedia?.('(display-mode: standalone)')?.matches === true ||
    (window.navigator as any).standalone === true;

  return {
    supported: hasNotificationApi && hasServiceWorker && hasPushManager,
    hasNotificationApi,
    hasServiceWorker,
    hasPushManager,
    permission: hasNotificationApi ? window.Notification.permission : 'unsupported',
    isStandalone,
  };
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

function uint8ArraysEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

async function getActivePushSubscription(
  registration: ServiceWorkerRegistration,
  publicKey: string
): Promise<PushSubscription> {
  const expectedKey = urlBase64ToUint8Array(publicKey);
  let subscription = await registration.pushManager.getSubscription();

  if (subscription) {
    const currentKeyBuffer = subscription.options?.applicationServerKey;
    if (currentKeyBuffer) {
      const currentKey = new Uint8Array(currentKeyBuffer);
      if (!uint8ArraysEqual(currentKey, expectedKey)) {
        // Unsubscribe stale subscription created with a different VAPID key
        try {
          await subscription.unsubscribe();
        } catch {}
        subscription = null;
      }
    }
  }

  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: expectedKey as BufferSource,
    });
  }

  return subscription;
}

export interface VapidPublicKeyStatus {
  publicKey: string | null;
  serverConfigured: boolean;
  apiReachable: boolean;
}

let cachedVapidStatus: { value: VapidPublicKeyStatus; expiresAt: number } | null = null;
let inflightVapidProbe: Promise<VapidPublicKeyStatus> | null = null;

export async function getVapidPublicKey(forceRefresh = false): Promise<VapidPublicKeyStatus> {
  if (!forceRefresh && cachedVapidStatus && cachedVapidStatus.expiresAt > Date.now()) {
    return cachedVapidStatus.value;
  }
  if (!forceRefresh && inflightVapidProbe) {
    return inflightVapidProbe;
  }

  const probe = (async (): Promise<VapidPublicKeyStatus> => {
    const envKey = (import.meta.env.VITE_VAPID_PUBLIC_KEY || '').trim();
    try {
      const res = await fetch('/api/push/vapid-public-key', {
        headers: { Accept: 'application/json' },
      });
      const contentType = res.headers.get('content-type') || '';
      if (res.ok && contentType.includes('application/json')) {
        const data = await res.json();
        const serverKey = typeof data?.publicKey === 'string' ? data.publicKey.trim() : '';
        const value: VapidPublicKeyStatus = {
          publicKey: serverKey || envKey || null,
          serverConfigured: Boolean(data?.configured),
          apiReachable: true,
        };
        cachedVapidStatus = { value, expiresAt: Date.now() + 120_000 };
        return value;
      }
    } catch {
      // Offline or static host
    }
    const fallback: VapidPublicKeyStatus = {
      publicKey: envKey || null,
      serverConfigured: false,
      apiReachable: false,
    };
    cachedVapidStatus = { value: fallback, expiresAt: Date.now() + 30_000 };
    return fallback;
  })();

  inflightVapidProbe = probe;
  try {
    return await probe;
  } finally {
    if (inflightVapidProbe === probe) {
      inflightVapidProbe = null;
    }
  }
}

export async function enableLocalNotificationsOnly(): Promise<{
  permission: NotificationPermission | 'unsupported';
  swReady: boolean;
}> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return { permission: 'unsupported', swReady: false };
  }
  let permission = window.Notification.permission;
  if (permission === 'default') {
    permission = await window.Notification.requestPermission();
  }
  let swReady = false;
  if (permission === 'granted' && 'serviceWorker' in navigator) {
    try {
      const reg = await navigator.serviceWorker.ready;
      swReady = Boolean(reg);
    } catch {
      swReady = false;
    }
  }
  return { permission, swReady };
}

function formatPushHttpError(res: Response, parsedData: any): string {
  if (res.status === 404) {
    return 'Service Push (/api/push) indisponible sur cet hébergement statique.';
  }
  if (parsedData?.error && typeof parsedData.error === 'string') {
    return parsedData.error;
  }
  return `Erreur HTTP ${res.status}`;
}

async function persistSubscriptionToServer(
  patientId: string,
  subscription: PushSubscription
): Promise<{ ok: boolean; error?: string }> {
  try {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session?.access_token) {
      return { ok: false, error: 'Session non authentifiée.' };
    }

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
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      const errMsg = formatPushHttpError(res, data);
      console.warn('Patient push sync warning:', errMsg);
      return { ok: false, error: errMsg };
    }
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Erreur réseau.' };
  }
}

export async function ensurePushSubscription(patientId?: string): Promise<{
  permission: NotificationPermission | 'unsupported';
  subscribed: boolean;
  serverSynced: boolean;
  serverConfigured: boolean;
  error?: string;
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

  let subscribed = false;
  let serverSynced = false;
  let serverConfigured = false;
  let error: string | undefined;

  try {
    if ('serviceWorker' in navigator && 'PushManager' in window) {
      const registration = await navigator.serviceWorker.ready;
      const vapidInfo = await getVapidPublicKey();
      serverConfigured = vapidInfo.serverConfigured;

      if (!vapidInfo.apiReachable) {
        return {
          permission,
          subscribed: false,
          serverSynced: false,
          serverConfigured: false,
          error: 'Service Push (/api/push) inaccessible (404). Vérifiez le déploiement serveur.',
        };
      }

      if (!vapidInfo.publicKey || !vapidInfo.serverConfigured) {
        return {
          permission,
          subscribed: false,
          serverSynced: false,
          serverConfigured: false,
          error: 'Les clés VAPID (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY) ne sont pas configurées sur le serveur.',
        };
      }

      const subscription = await getActivePushSubscription(registration, vapidInfo.publicKey);

      if (subscription) {
        subscribed = true;
        try {
          localStorage.setItem('reforme_push_subscription', JSON.stringify(subscription.toJSON()));
        } catch {}

        if (patientId) {
          const syncRes = await persistSubscriptionToServer(patientId, subscription);
          serverSynced = syncRes.ok;
          if (!syncRes.ok) error = syncRes.error;
        }
      }
    }
  } catch (err: any) {
    error = err?.message;
    console.debug('Push subscription setup notice:', err);
  }

  return {
    permission,
    subscribed,
    serverSynced,
    serverConfigured,
    error,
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

export async function getStaffPushStatus(forceRefresh = false): Promise<{
  configured: boolean;
  subscriptionCount: number;
}> {
  try {
    const vapidInfo = await getVapidPublicKey(forceRefresh);
    if (!vapidInfo.apiReachable) {
      return { configured: false, subscriptionCount: 0 };
    }
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session?.access_token) {
      return { configured: vapidInfo.serverConfigured, subscriptionCount: 0 };
    }
    const res = await fetch('/api/push/staff/status', {
      headers: {
        Authorization: `Bearer ${session.access_token}`,
      },
    });
    if (!res.ok) return { configured: vapidInfo.serverConfigured, subscriptionCount: 0 };
    const data = await res.json();
    return {
      configured: Boolean(data?.configured),
      subscriptionCount: Number(data?.subscriptionCount || 0),
    };
  } catch {
    return { configured: false, subscriptionCount: 0 };
  }
}

export async function ensureStaffPushSubscription(): Promise<{
  permission: NotificationPermission | 'unsupported';
  subscribed: boolean;
  serverSynced: boolean;
  serverConfigured: boolean;
  subscriptionCount: number;
  error?: string;
}> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return {
      permission: 'unsupported',
      subscribed: false,
      serverSynced: false,
      serverConfigured: false,
      subscriptionCount: 0,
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
      subscriptionCount: 0,
    };
  }

  let subscribed = false;
  let serverSynced = false;
  let serverConfigured = false;
  let subscriptionCount = 0;
  let error: string | undefined;

  try {
    if ('serviceWorker' in navigator && 'PushManager' in window) {
      const registration = await navigator.serviceWorker.ready;
      const vapidInfo = await getVapidPublicKey();
      serverConfigured = vapidInfo.serverConfigured;

      if (!vapidInfo.apiReachable) {
        return {
          permission,
          subscribed: false,
          serverSynced: false,
          serverConfigured: false,
          subscriptionCount: 0,
          error: 'Service Push (/api/push) inaccessible (404). Vérifiez le déploiement serveur.',
        };
      }

      if (!vapidInfo.publicKey || !vapidInfo.serverConfigured) {
        return {
          permission,
          subscribed: false,
          serverSynced: false,
          serverConfigured: false,
          subscriptionCount: 0,
          error: 'Les clés VAPID (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY) ne sont pas configurées sur le serveur.',
        };
      }

      const subscription = await getActivePushSubscription(registration, vapidInfo.publicKey);

      if (subscription) {
        subscribed = true;
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (session?.access_token) {
          const res = await fetch('/api/push/staff/subscribe', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${session.access_token}`,
            },
            body: JSON.stringify({ subscription: subscription.toJSON() }),
          });
          const data = await res.json().catch(() => ({}));
          if (res.ok) {
            serverSynced = true;
            subscriptionCount = Number(data?.subscriptionCount || 1);
          } else {
            error = formatPushHttpError(res, data);
          }
        } else {
          error = 'Session non authentifiée.';
        }
      }
    }
  } catch (err: any) {
    error = err?.message;
    console.debug('Staff push setup notice:', err);
  }

  return {
    permission,
    subscribed,
    serverSynced,
    serverConfigured,
    subscriptionCount,
    error,
  };
}

export async function syncExistingStaffPushSubscription(): Promise<{
  serverSynced: boolean;
  serverConfigured: boolean;
}> {
  if (
    typeof window === 'undefined' ||
    !('Notification' in window) ||
    window.Notification.permission !== 'granted'
  ) {
    return { serverSynced: false, serverConfigured: false };
  }

  const res = await ensureStaffPushSubscription();
  return {
    serverSynced: res.serverSynced,
    serverConfigured: res.serverConfigured,
  };
}

export async function notifyStaffViaPush(params: {
  alertType: 'rdv_request' | 'reschedule_request' | 'eva_alert';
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

    const vapidInfo = await getVapidPublicKey();
    if (!vapidInfo.apiReachable || !vapidInfo.serverConfigured) {
      return {
        ok: false,
        configured: false,
        sent: 0,
        failed: 0,
        pruned: 0,
        error: !vapidInfo.apiReachable
          ? 'Mode local actif (serveur push non disponible sur cet hébergement).'
          : 'Clés VAPID serveur non configurées.',
      };
    }

    const res = await fetch('/api/push/staff/notify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({
        alertType: params.alertType,
        title: params.title,
        body: params.body,
        url: params.url || '/#agenda',
        tag: params.tag || `staff-${params.alertType}-${Date.now()}`,
      }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        configured: Boolean(data?.configured),
        sent: 0,
        failed: 0,
        pruned: 0,
        error: formatPushHttpError(res, data),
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
      error: err?.message || 'Erreur réseau.',
    };
  }
}

export interface BackgroundReminderSyncItem {
  patientId: string;
  patientName?: string;
  evaLoggedDate?: string;
  appointments: Array<{
    id: string;
    date_heure: string;
    statut: string;
    motif?: string;
  }>;
}

export async function syncPatientBackgroundReminders(
  item: BackgroundReminderSyncItem
): Promise<boolean> {
  return syncPatientsBatchBackgroundReminders([item]);
}

export async function syncPatientsBatchBackgroundReminders(
  items: BackgroundReminderSyncItem[]
): Promise<boolean> {
  if (!items || items.length === 0) return false;
  try {
    const vapidInfo = await getVapidPublicKey();
    if (!vapidInfo.apiReachable || !vapidInfo.serverConfigured) return false;

    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session?.access_token) return false;

    const res = await fetch('/api/push/sync-reminders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({ items }),
    });
    return res.ok;
  } catch {
    return false;
  }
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
        error: formatPushHttpError(response, data),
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
