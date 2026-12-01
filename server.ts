import 'dotenv/config';
import http from 'http';
import express from 'express';
import type { Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
import type webpushTypes from 'web-push';
import { createClient } from '@supabase/supabase-js';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import {
  UUID_REGEX,
  formatZodError,
  sanitizeRelativeAppUrl,
  pushSubscriptionSchema,
  pushSubscribeBodySchema,
  pushUnsubscribeBodySchema,
  pushRotateBodySchema,
  pushSendBodySchema,
  pushStaffSubscribeBodySchema,
  pushStaffUnsubscribeBodySchema,
  pushStaffNotifyBodySchema,
  pushSyncRemindersBodySchema,
} from './src/lib/validationSchemas';

const require = createRequire(import.meta.url);
const webpush = require('web-push') as typeof webpushTypes;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const SUPABASE_URL = (process.env.SUPABASE_URL || 'https://tcoetmkdirgvweqvrdzn.supabase.co').trim();
const SUPABASE_ANON_KEY = (
  process.env.SUPABASE_ANON_KEY || 'sb_publishable_4auIo4JL0y9_1eYR0ZiRnw_zkH6iQGJ'
).trim();

const PRIMARY_ADMIN_EMAILS = ['admin@reforme.com', 'reforme3334@gmail.com'];
const PUSH_STORE_PATH = path.join(__dirname, '.reforme-push-store.json');
const STAFF_PUSH_TAG_PREFIX = '__staff_push:';

interface StoredPushSubscription {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  createdAt: string;
  userAgent?: string;
}

function getVapidConfig() {
  const publicKey = (process.env.VAPID_PUBLIC_KEY || process.env.VITE_VAPID_PUBLIC_KEY || '').trim();
  const privateKey = (process.env.VAPID_PRIVATE_KEY || '').trim();
  const subject = (process.env.VAPID_SUBJECT || 'mailto:reforme3334@gmail.com').trim();
  return {
    publicKey,
    privateKey,
    subject,
    configured: Boolean(publicKey && privateKey),
  };
}

function validatePushSubscription(sub: any): {
  endpoint: string;
  keys: { p256dh: string; auth: string };
} | null {
  const parsed = pushSubscriptionSchema.safeParse(sub);
  if (!parsed.success) return null;
  return {
    endpoint: new URL(parsed.data.endpoint).toString(),
    keys: parsed.data.keys,
  };
}

function sanitizeRelativeUrl(rawUrl: unknown): string {
  return sanitizeRelativeAppUrl(rawUrl, '/#espace-patient');
}

function normalizePhoneTail(phone?: string | null): string {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.slice(-8);
}

function extractPatientPhoneFromAuthEmail(email?: string | null): string {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean.endsWith('@patient.reforme.center')) return '';
  const local = clean.slice(0, -'@patient.reforme.center'.length);
  return local.replace(/\.v[a-z0-9]+$/i, '');
}

async function verifySupabaseAuth(req: Request): Promise<{
  user: User;
  client: SupabaseClient;
} | null> {
  const authHeader = req.headers.authorization || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = match ? match[1].trim() : '';
  if (!token) return null;

  const userClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
    global: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });

  const { data, error } = await userClient.auth.getUser(token);
  if (error || !data?.user) return null;

  return { user: data.user, client: userClient };
}

type ActorRole = 'admin' | 'therapeute' | 'secretaire' | 'patient' | 'club' | 'blocked';

async function getAuthenticatedActorRole(
  client: SupabaseClient,
  user: User
): Promise<ActorRole> {
  const email = (user.email || '').trim().toLowerCase();
  if (PRIMARY_ADMIN_EMAILS.includes(email)) return 'admin';
  if (email.endsWith('@patient.reforme.center')) return 'patient';
  if (email.endsWith('@club.reforme.center')) return 'club';

  const { data: profile } = await client
    .from('profiles')
    .select('id, role, permissions')
    .eq('id', user.id)
    .maybeSingle();

  if (!profile) return 'blocked';
  const perms: string[] = Array.isArray(profile.permissions) ? profile.permissions : [];
  if (
    perms.some(
      (p) =>
        typeof p === 'string' &&
        (p.startsWith('__blocked') || p.startsWith('__club_revoked:'))
    )
  ) {
    return 'blocked';
  }
  if (perms.some((p) => typeof p === 'string' && p.startsWith('__club_id:'))) {
    return 'club';
  }
  const role = String(profile.role || '').toLowerCase();
  if (role === 'admin' || role === 'therapeute' || role === 'secretaire') {
    return role;
  }
  if (role === 'patient') return 'patient';
  if (role === 'club') return 'club';
  return 'blocked';
}

async function isClinicStaffUser(client: SupabaseClient, user: User): Promise<boolean> {
  const role = await getAuthenticatedActorRole(client, user);
  return role === 'admin' || role === 'therapeute' || role === 'secretaire';
}

async function canAccessPatientPush(
  client: SupabaseClient,
  user: User,
  patientRow: { id: string; telephone?: string | null; email?: string | null }
): Promise<boolean> {
  if (await isClinicStaffUser(client, user)) return true;

  const userEmail = (user.email || '').trim().toLowerCase();
  if (patientRow.email && patientRow.email.trim().toLowerCase() === userEmail) {
    return true;
  }

  const { data: profile } = await client
    .from('profiles')
    .select('id, role, permissions')
    .eq('id', user.id)
    .maybeSingle();

  const perms: string[] = Array.isArray(profile?.permissions) ? profile.permissions : [];
  const boundIdTag = perms.find((p) => typeof p === 'string' && p.startsWith('__patient_id:'));
  if (boundIdTag && boundIdTag.slice('__patient_id:'.length).trim() === patientRow.id) {
    return true;
  }

  const authPhone = extractPatientPhoneFromAuthEmail(userEmail);
  const authTail = normalizePhoneTail(authPhone);
  const patientTail = normalizePhoneTail(patientRow.telephone);
  if (authTail.length === 8 && !/^0+$/.test(authTail) && authTail === patientTail) {
    return true;
  }

  return false;
}

interface ScheduledAppointmentItem {
  id: string;
  date_heure: string;
  statut: string;
  motif?: string;
}

interface PatientReminderRecord {
  patientId: string;
  patientName: string;
  evaLoggedDate?: string;
  appointments: ScheduledAppointmentItem[];
  updatedAt: string;
}

interface PushStoreData {
  patientSubscriptions: Record<string, StoredPushSubscription[]>;
  staffSubscriptions: Record<string, StoredPushSubscription[]>;
  patientReminders: Record<string, PatientReminderRecord>;
  sentReminderKeys: Record<string, string>;
}

function loadPushStore(): PushStoreData {
  const empty: PushStoreData = {
    patientSubscriptions: {},
    staffSubscriptions: {},
    patientReminders: {},
    sentReminderKeys: {},
  };
  try {
    if (!fs.existsSync(PUSH_STORE_PATH)) return empty;
    const raw = fs.readFileSync(PUSH_STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return empty;
    return {
      patientSubscriptions:
        parsed.patientSubscriptions && typeof parsed.patientSubscriptions === 'object'
          ? parsed.patientSubscriptions
          : {},
      staffSubscriptions:
        parsed.staffSubscriptions && typeof parsed.staffSubscriptions === 'object'
          ? parsed.staffSubscriptions
          : {},
      patientReminders:
        parsed.patientReminders && typeof parsed.patientReminders === 'object'
          ? parsed.patientReminders
          : {},
      sentReminderKeys:
        parsed.sentReminderKeys && typeof parsed.sentReminderKeys === 'object'
          ? parsed.sentReminderKeys
          : {},
    };
  } catch {
    return empty;
  }
}

function savePushStore(data: PushStoreData): void {
  try {
    fs.writeFileSync(PUSH_STORE_PATH, JSON.stringify(data, null, 2), 'utf8');
  } catch (err) {
    console.warn('Could not persist push store:', err);
  }
}

function getMoroccoDateParts(date = new Date()): {
  dateStr: string;
  tomorrowStr: string;
  hour: number;
  minute: number;
} {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Casablanca',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = fmt.formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || '00';
  const dateStr = `${get('year')}-${get('month')}-${get('day')}`;
  const tomorrowFmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Casablanca',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const tomorrowStr = tomorrowFmt.format(new Date(date.getTime() + 24 * 60 * 60 * 1000));
  return {
    dateStr,
    tomorrowStr,
    hour: Number(get('hour')) % 24,
    minute: Number(get('minute')),
  };
}

function formatMoroccoTimeLabel(isoOrDate: string): string {
  const d = new Date(isoOrDate);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('fr-FR', {
    timeZone: 'Africa/Casablanca',
    hour: '2-digit',
    minute: '2-digit',
  });
}

async function sendWebPushToSubscriptions(
  subscriptions: StoredPushSubscription[],
  payload: { title: string; body: string; tag: string; url: string }
): Promise<{ sent: number; failed: number; expiredEndpoints: Set<string> }> {
  const vapid = getVapidConfig();
  if (!vapid.configured || subscriptions.length === 0) {
    return { sent: 0, failed: 0, expiredEndpoints: new Set<string>() };
  }

  webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  const pushPayload = JSON.stringify(payload);

  let sent = 0;
  let failed = 0;
  const expiredEndpoints = new Set<string>();

  await Promise.all(
    subscriptions.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: sub.keys,
          },
          pushPayload,
          {
            TTL: 86400,
            headers: {
              Urgency: 'high',
            },
          }
        );
        sent += 1;
      } catch (err: any) {
        failed += 1;
        const statusCode = Number(err?.statusCode || 0);
        if (statusCode === 404 || statusCode === 410) {
          expiredEndpoints.add(sub.endpoint);
        }
      }
    })
  );

  return { sent, failed, expiredEndpoints };
}

function parseNotesObject(rawNotes: any): {
  extraFields: Record<string, any>;
  subscriptions: StoredPushSubscription[];
} {
  let parsedObj: Record<string, any> = {};
  if (typeof rawNotes === 'string') {
    const trimmed = rawNotes.trim();
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          parsedObj = parsed;
        }
      } catch {
        parsedObj = { legacyNotesText: rawNotes };
      }
    } else if (trimmed.length > 0) {
      parsedObj = { legacyNotesText: rawNotes };
    }
  } else if (rawNotes && typeof rawNotes === 'object' && !Array.isArray(rawNotes)) {
    parsedObj = rawNotes;
  }

  const rawSubs = Array.isArray(parsedObj.pushSubscriptions) ? parsedObj.pushSubscriptions : [];
  const validSubs: StoredPushSubscription[] = [];
  const seenEndpoints = new Set<string>();
  for (const item of rawSubs) {
    const validated = validatePushSubscription(item);
    if (validated && !seenEndpoints.has(validated.endpoint)) {
      seenEndpoints.add(validated.endpoint);
      validSubs.push({
        ...validated,
        createdAt: typeof item?.createdAt === 'string' ? item.createdAt : new Date().toISOString(),
        userAgent: typeof item?.userAgent === 'string' ? item.userAgent.slice(0, 200) : undefined,
      });
    }
  }

  const { pushSubscriptions: _ps, ...extraFields } = parsedObj;
  return { extraFields, subscriptions: validSubs };
}

async function findSamePersonPatientRows(
  client: SupabaseClient,
  primaryPatient: { id: string; nom?: string | null; prenom?: string | null; telephone?: string | null }
): Promise<Array<{ id: string; notes_antecedents?: any }>> {
  const { data: allRows } = await client
    .from('patients')
    .select('id, nom, prenom, telephone, notes_antecedents');

  if (!allRows || allRows.length === 0) return [];

  const primaryTail = normalizePhoneTail(primaryPatient.telephone);
  const hasValidTail = primaryTail.length === 8 && !/^0+$/.test(primaryTail);
  const norm = (v?: string | null) => String(v || '').trim().toLowerCase();
  const pNom = norm(primaryPatient.nom);
  const pPrenom = norm(primaryPatient.prenom);

  return allRows.filter((row) => {
    if (row.id === primaryPatient.id) return true;
    const rowTail = normalizePhoneTail(row.telephone);
    const phoneMatch = hasValidTail && rowTail.length === 8 && rowTail === primaryTail;
    const nameMatch = pNom && pPrenom && norm(row.nom) === pNom && norm(row.prenom) === pPrenom;
    return phoneMatch || nameMatch;
  });
}

function getStoredPatientSubscriptions(patientIds: string[]): StoredPushSubscription[] {
  const store = loadPushStore();
  const byEndpoint = new Map<string, StoredPushSubscription>();
  for (const id of patientIds) {
    const list = store.patientSubscriptions[id] || [];
    for (const s of list) {
      const validated = validatePushSubscription(s);
      if (validated) {
        byEndpoint.set(validated.endpoint, {
          ...validated,
          createdAt: s.createdAt || new Date().toISOString(),
          userAgent: s.userAgent,
        });
      }
    }
  }
  return Array.from(byEndpoint.values());
}

async function saveSubscriptionsForPatientTree(
  client: SupabaseClient,
  patientId: string,
  updater: (current: StoredPushSubscription[]) => StoredPushSubscription[]
): Promise<StoredPushSubscription[]> {
  const { data: patient } = await client
    .from('patients')
    .select('id, nom, prenom, telephone, notes_antecedents')
    .eq('id', patientId)
    .maybeSingle();

  const sameRows = patient ? await findSamePersonPatientRows(client, patient) : [];
  const targetIds = Array.from(
    new Set([patientId, ...sameRows.map((r) => r.id)].filter(Boolean))
  );

  const mergedMap = new Map<string, StoredPushSubscription>();
  for (const row of sameRows.length > 0 ? sameRows : patient ? [patient] : []) {
    const { subscriptions } = parseNotesObject(row.notes_antecedents);
    for (const s of subscriptions) {
      mergedMap.set(s.endpoint, s);
    }
  }
  for (const s of getStoredPatientSubscriptions(targetIds)) {
    mergedMap.set(s.endpoint, s);
  }

  const nextSubscriptions = updater(Array.from(mergedMap.values())).slice(-10);

  // Persist in server store so background scheduler & push endpoints always retain valid subscriptions
  const store = loadPushStore();
  for (const tid of targetIds) {
    store.patientSubscriptions[tid] = nextSubscriptions;
  }
  savePushStore(store);

  if (patient) {
    const { extraFields } = parseNotesObject(patient.notes_antecedents);
    const payload = JSON.stringify({
      ...extraFields,
      pushSubscriptions: nextSubscriptions,
    });

    const { error: updateErr } = await client
      .from('patients')
      .update({ notes_antecedents: payload })
      .in('id', targetIds);
    if (updateErr) {
      console.warn('Supabase patient push subscription sync notice:', updateErr.message);
    }
  }

  return nextSubscriptions;
}

function parseStaffSubsFromPermissions(permissions: any): StoredPushSubscription[] {
  if (!Array.isArray(permissions)) return [];
  const subs: StoredPushSubscription[] = [];
  for (const tag of permissions) {
    if (typeof tag === 'string' && tag.startsWith(STAFF_PUSH_TAG_PREFIX)) {
      try {
        const rawJson = tag.slice(STAFF_PUSH_TAG_PREFIX.length);
        const parsed = JSON.parse(rawJson);
        const validated = validatePushSubscription(parsed);
        if (validated) {
          subs.push({
            ...validated,
            createdAt: typeof parsed?.createdAt === 'string' ? parsed.createdAt : new Date().toISOString(),
            userAgent: typeof parsed?.userAgent === 'string' ? parsed.userAgent.slice(0, 200) : undefined,
          });
        }
      } catch {
        // Ignore malformed tag
      }
    }
  }
  return subs;
}

async function saveStaffSubscriptionsForUser(
  client: SupabaseClient,
  userId: string,
  updater: (current: StoredPushSubscription[]) => StoredPushSubscription[]
): Promise<StoredPushSubscription[]> {
  const store = loadPushStore();
  const merged = new Map<string, StoredPushSubscription>();

  for (const s of store.staffSubscriptions[userId] || []) {
    const validated = validatePushSubscription(s);
    if (validated) merged.set(validated.endpoint, s);
  }

  const { data: profile } = await client
    .from('profiles')
    .select('id, permissions')
    .eq('id', userId)
    .maybeSingle();

  for (const s of parseStaffSubsFromPermissions(profile?.permissions)) {
    merged.set(s.endpoint, s);
  }

  const nextSubs = updater(Array.from(merged.values())).slice(-8);
  store.staffSubscriptions[userId] = nextSubs;
  savePushStore(store);

  if (profile) {
    const existingPerms: string[] = Array.isArray(profile.permissions)
      ? profile.permissions.filter((p: any) => typeof p === 'string' && !p.startsWith(STAFF_PUSH_TAG_PREFIX))
      : [];
    const subTags = nextSubs.map((s) => `${STAFF_PUSH_TAG_PREFIX}${JSON.stringify(s)}`);
    const { error: updateErr } = await client
      .from('profiles')
      .update({ permissions: [...existingPerms, ...subTags] })
      .eq('id', userId);
    if (updateErr) {
      console.warn('Supabase staff push subscription sync notice:', updateErr.message);
    }
  }

  return nextSubs;
}

async function collectAllStaffSubscriptions(client?: SupabaseClient): Promise<StoredPushSubscription[]> {
  const store = loadPushStore();
  const byEndpoint = new Map<string, StoredPushSubscription>();

  for (const list of Object.values(store.staffSubscriptions)) {
    for (const s of list || []) {
      const validated = validatePushSubscription(s);
      if (validated) {
        byEndpoint.set(validated.endpoint, {
          ...validated,
          createdAt: s.createdAt || new Date().toISOString(),
          userAgent: s.userAgent,
        });
      }
    }
  }

  if (client) {
    try {
      const { data: staffProfiles } = await client
        .from('profiles')
        .select('id, role, permissions')
        .in('role', ['admin', 'therapeute', 'secretaire']);
      for (const prof of staffProfiles || []) {
        for (const s of parseStaffSubsFromPermissions(prof.permissions)) {
          byEndpoint.set(s.endpoint, s);
        }
      }
    } catch {
      // Ignore if caller role cannot list staff profiles
    }
  }

  return Array.from(byEndpoint.values());
}

function pruneExpiredFromStore(expiredEndpoints: Set<string>): void {
  if (expiredEndpoints.size === 0) return;
  const store = loadPushStore();
  for (const pid of Object.keys(store.patientSubscriptions)) {
    store.patientSubscriptions[pid] = (store.patientSubscriptions[pid] || []).filter(
      (s) => !expiredEndpoints.has(s.endpoint)
    );
  }
  for (const uid of Object.keys(store.staffSubscriptions)) {
    store.staffSubscriptions[uid] = (store.staffSubscriptions[uid] || []).filter(
      (s) => !expiredEndpoints.has(s.endpoint)
    );
  }
  savePushStore(store);
}

async function runBackgroundReminderTick(): Promise<void> {
  const vapid = getVapidConfig();
  if (!vapid.configured) return;

  const store = loadPushStore();
  const now = new Date();
  const nowMs = now.getTime();
  const { dateStr: todayStr, tomorrowStr, hour: moroccoHour } = getMoroccoDateParts(now);

  let storeDirty = false;
  const sevenDaysAgoMs = nowMs - 7 * 24 * 60 * 60 * 1000;
  for (const [key, ts] of Object.entries(store.sentReminderKeys)) {
    const parsedMs = new Date(ts).getTime();
    if (!parsedMs || parsedMs < sevenDaysAgoMs) {
      delete store.sentReminderKeys[key];
      storeDirty = true;
    }
  }

  const allExpired = new Set<string>();

  for (const record of Object.values(store.patientReminders)) {
    const subs = getStoredPatientSubscriptions([record.patientId]);
    if (subs.length === 0) continue;

    let hasUpcomingWithin14Days = false;

    for (const appt of record.appointments || []) {
      if (!appt?.id || !appt?.date_heure) continue;
      if (appt.statut === 'Annulé' || appt.statut === 'Effectué') continue;

      const apptDate = new Date(appt.date_heure);
      const apptMs = apptDate.getTime();
      if (isNaN(apptMs)) continue;

      const diffMin = (apptMs - nowMs) / 60000;
      if (diffMin > 0 && diffMin <= 14 * 24 * 60) {
        hasUpcomingWithin14Days = true;
      }

      const apptParts = getMoroccoDateParts(apptDate);
      const timeLabel = formatMoroccoTimeLabel(appt.date_heure);

      // 1. Imminent reminder (~2h before session)
      if (diffMin >= 10 && diffMin <= 125) {
        const h2Key = `h2_${record.patientId}_${appt.id}`;
        if (!store.sentReminderKeys[h2Key]) {
          const res = await sendWebPushToSubscriptions(subs, {
            title: `Rappel RDV à ${timeLabel} — ReForme Center`,
            body: `Votre séance de kinésithérapie commence bientôt (${timeLabel}). Pensez à noter votre score EVA avant votre arrivée.`,
            tag: h2Key,
            url: '/#espace-patient',
          });
          res.expiredEndpoints.forEach((e) => allExpired.add(e));
          if (res.sent > 0) {
            store.sentReminderKeys[h2Key] = now.toISOString();
            storeDirty = true;
          }
        }
      } else if (apptParts.dateStr === todayStr && diffMin > 125 && moroccoHour >= 8) {
        // 2a. Morning reminder for today's appointment
        const dayKey = `day_${record.patientId}_${appt.id}_${todayStr}`;
        if (!store.sentReminderKeys[dayKey]) {
          const res = await sendWebPushToSubscriptions(subs, {
            title: `Séance aujourd'hui à ${timeLabel}`,
            body: `Rappel : votre rendez-vous au Centre ReForme est prévu aujourd'hui à ${timeLabel}.`,
            tag: dayKey,
            url: '/#espace-patient',
          });
          res.expiredEndpoints.forEach((e) => allExpired.add(e));
          if (res.sent > 0) {
            store.sentReminderKeys[dayKey] = now.toISOString();
            storeDirty = true;
          }
        }
      } else if (apptParts.dateStr === tomorrowStr && moroccoHour >= 17) {
        // 2b. Evening J-1 reminder for tomorrow's appointment
        const j1Key = `j1_${record.patientId}_${appt.id}_${todayStr}`;
        if (!store.sentReminderKeys[j1Key]) {
          const res = await sendWebPushToSubscriptions(subs, {
            title: `Rappel RDV demain à ${timeLabel}`,
            body: `Votre prochaine séance au Centre ReForme est programmée demain à ${timeLabel}.`,
            tag: j1Key,
            url: '/#espace-patient',
          });
          res.expiredEndpoints.forEach((e) => allExpired.add(e));
          if (res.sent > 0) {
            store.sentReminderKeys[j1Key] = now.toISOString();
            storeDirty = true;
          }
        }
      }
    }

    // 3. Daily EVA reminder in the evening if patient has upcoming care & hasn't logged EVA today
    if (
      hasUpcomingWithin14Days &&
      record.evaLoggedDate !== todayStr &&
      moroccoHour >= 18 &&
      moroccoHour <= 21
    ) {
      const evaKey = `eva_${record.patientId}_${todayStr}`;
      if (!store.sentReminderKeys[evaKey]) {
        const res = await sendWebPushToSubscriptions(subs, {
          title: 'Suivi douleur EVA du jour',
          body: 'Prenez 10 secondes pour noter votre niveau de douleur (1 à 10) dans votre Espace Patient.',
          tag: evaKey,
          url: '/#espace-patient',
        });
        res.expiredEndpoints.forEach((e) => allExpired.add(e));
        if (res.sent > 0) {
          store.sentReminderKeys[evaKey] = now.toISOString();
          storeDirty = true;
        }
      }
    }
  }

  if (storeDirty) {
    savePushStore(store);
  }
  if (allExpired.size > 0) {
    pruneExpiredFromStore(allExpired);
  }
}

function createSlidingWindowRateLimiter(maxRequests: number, windowMs: number) {
  const buckets = new Map<string, number[]>();
  return (req: Request, res: Response, next: () => void) => {
    const ip =
      String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown')
        .split(',')[0]
        .trim() || 'unknown';
    const now = Date.now();
    const recent = (buckets.get(ip) || []).filter((ts) => now - ts < windowMs);
    if (recent.length >= maxRequests) {
      res.status(429).json({ error: 'Trop de requêtes. Veuillez réessayer dans quelques instants.' });
      return;
    }
    recent.push(now);
    buckets.set(ip, recent);
    if (buckets.size > 2000) {
      for (const [k, list] of buckets.entries()) {
        if (list.every((ts) => now - ts >= windowMs)) buckets.delete(k);
      }
    }
    next();
  };
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  const httpServer = http.createServer(app);

  // Baseline security headers (keep iframe embeddable — no X-Frame-Options)
  app.use((_req: Request, res: Response, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    next();
  });

  app.use(express.json({ limit: '100kb' }));
  app.use('/api/push', createSlidingWindowRateLimiter(80, 60_000));
  const rotateRateLimiter = createSlidingWindowRateLimiter(15, 60_000);

  app.get('/api/push/vapid-public-key', (_req: Request, res: Response) => {
    const vapid = getVapidConfig();
    res.json({
      configured: vapid.configured,
      publicKey: vapid.publicKey || null,
    });
  });

  app.get('/api/push/patient-status/:patientId', async (req: Request, res: Response) => {
    try {
      const auth = await verifySupabaseAuth(req);
      if (!auth) {
        res.status(401).json({ error: 'Authentification requise.' });
        return;
      }

      const patientId = String(req.params.patientId || '').trim();
      if (!UUID_REGEX.test(patientId)) {
        res.status(400).json({ error: 'Identifiant patient invalide.' });
        return;
      }

      const { data: patient } = await auth.client
        .from('patients')
        .select('id, nom, prenom, telephone, email, notes_antecedents')
        .eq('id', patientId)
        .maybeSingle();

      if (!patient) {
        res.status(404).json({ error: 'Patient introuvable.' });
        return;
      }

      const allowed = await canAccessPatientPush(auth.client, auth.user, patient);
      if (!allowed) {
        res.status(403).json({ error: 'Accès non autorisé.' });
        return;
      }

      const sameRows = await findSamePersonPatientRows(auth.client, patient);
      const targetIds = Array.from(new Set([patientId, ...sameRows.map((r) => r.id)]));
      const endpoints = new Set<string>();
      for (const row of sameRows.length > 0 ? sameRows : [patient]) {
        const { subscriptions } = parseNotesObject(row.notes_antecedents);
        subscriptions.forEach((s) => endpoints.add(s.endpoint));
      }
      for (const s of getStoredPatientSubscriptions(targetIds)) {
        endpoints.add(s.endpoint);
      }

      const vapid = getVapidConfig();
      res.json({
        configured: vapid.configured,
        subscriptionCount: endpoints.size,
      });
    } catch {
      res.status(500).json({ error: 'Erreur lors de la vérification du statut push.' });
    }
  });

  app.post('/api/push/subscribe', async (req: Request, res: Response) => {
    try {
      const auth = await verifySupabaseAuth(req);
      if (!auth) {
        res.status(401).json({ error: 'Authentification requise.' });
        return;
      }

      const parsed = pushSubscribeBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: formatZodError(parsed.error, 'Souscription Web Push invalide.') });
        return;
      }
      const { patientId } = parsed.data;
      const validatedSub = validatePushSubscription(parsed.data.subscription);
      if (!validatedSub) {
        res.status(400).json({ error: 'Souscription Web Push invalide.' });
        return;
      }

      const { data: patient } = await auth.client
        .from('patients')
        .select('id, nom, prenom, telephone, email')
        .eq('id', patientId)
        .maybeSingle();

      if (!patient) {
        res.status(404).json({ error: 'Patient introuvable.' });
        return;
      }

      const allowed = await canAccessPatientPush(auth.client, auth.user, patient);
      if (!allowed) {
        res.status(403).json({ error: 'Accès non autorisé à ce dossier patient.' });
        return;
      }

      const userAgent =
        typeof req.headers['user-agent'] === 'string'
          ? req.headers['user-agent'].slice(0, 200)
          : undefined;

      const updated = await saveSubscriptionsForPatientTree(auth.client, patientId, (current) => {
        const filtered = current.filter((item) => item.endpoint !== validatedSub.endpoint);
        return [
          ...filtered,
          {
            ...validatedSub,
            createdAt: new Date().toISOString(),
            userAgent,
          },
        ];
      });

      res.json({
        success: true,
        subscriptionCount: updated.length,
      });
    } catch {
      res.status(500).json({ error: "Impossible d'enregistrer l'abonnement push." });
    }
  });

  app.post('/api/push/unsubscribe', async (req: Request, res: Response) => {
    try {
      const auth = await verifySupabaseAuth(req);
      if (!auth) {
        res.status(401).json({ error: 'Authentification requise.' });
        return;
      }

      const parsed = pushUnsubscribeBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: formatZodError(parsed.error, 'Paramètres invalides.') });
        return;
      }
      const { patientId, endpoint } = parsed.data;

      const { data: patient } = await auth.client
        .from('patients')
        .select('id, telephone, email')
        .eq('id', patientId)
        .maybeSingle();

      if (!patient) {
        res.status(404).json({ error: 'Patient introuvable.' });
        return;
      }

      const allowed = await canAccessPatientPush(auth.client, auth.user, patient);
      if (!allowed) {
        res.status(403).json({ error: 'Accès non autorisé.' });
        return;
      }

      const updated = await saveSubscriptionsForPatientTree(auth.client, patientId, (current) =>
        current.filter((item) => item.endpoint !== endpoint)
      );

      res.json({
        success: true,
        subscriptionCount: updated.length,
      });
    } catch {
      res.status(500).json({ error: "Impossible de supprimer l'abonnement push." });
    }
  });

  app.post('/api/push/rotate', rotateRateLimiter, (req: Request, res: Response) => {
    try {
      const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
      if (fetchSite === 'cross-site') {
        res.status(403).json({ error: 'Origine cross-site non autorisée.' });
        return;
      }

      const parsed = pushRotateBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: formatZodError(parsed.error, 'Paramètres de rotation invalides.') });
        return;
      }
      const oldEndpoint = new URL(parsed.data.oldEndpoint).toString();
      const validatedNew = validatePushSubscription(parsed.data.subscription);
      if (!validatedNew) {
        res.status(400).json({ error: 'Paramètres de rotation invalides.' });
        return;
      }

      const userAgent =
        typeof req.headers['user-agent'] === 'string'
          ? req.headers['user-agent'].slice(0, 200)
          : undefined;
      const nowIso = new Date().toISOString();

      const store = loadPushStore();
      let rotated = false;

      for (const pid of Object.keys(store.patientSubscriptions)) {
        const list = store.patientSubscriptions[pid] || [];
        if (list.some((s) => s.endpoint === oldEndpoint)) {
          store.patientSubscriptions[pid] = list
            .filter((s) => s.endpoint !== oldEndpoint && s.endpoint !== validatedNew.endpoint)
            .concat([{ ...validatedNew, createdAt: nowIso, userAgent }])
            .slice(-10);
          rotated = true;
        }
      }

      for (const uid of Object.keys(store.staffSubscriptions)) {
        const list = store.staffSubscriptions[uid] || [];
        if (list.some((s) => s.endpoint === oldEndpoint)) {
          store.staffSubscriptions[uid] = list
            .filter((s) => s.endpoint !== oldEndpoint && s.endpoint !== validatedNew.endpoint)
            .concat([{ ...validatedNew, createdAt: nowIso, userAgent }])
            .slice(-8);
          rotated = true;
        }
      }

      if (rotated) {
        savePushStore(store);
      }

      res.json({ success: true });
    } catch {
      res.status(500).json({ error: 'Erreur lors de la rotation de souscription push.' });
    }
  });

  app.post('/api/push/send', async (req: Request, res: Response) => {
    try {
      const auth = await verifySupabaseAuth(req);
      if (!auth) {
        res.status(401).json({ error: 'Authentification requise.' });
        return;
      }

      const isStaff = await isClinicStaffUser(auth.client, auth.user);
      if (!isStaff) {
        res.status(403).json({ error: 'Seule équipe du cabinet peut envoyer une notification push.' });
        return;
      }

      const parsed = pushSendBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: formatZodError(parsed.error, 'patientId, title et body sont obligatoires.') });
        return;
      }

      const vapid = getVapidConfig();
      if (!vapid.configured) {
        res.json({
          configured: false,
          sent: 0,
          failed: 0,
          pruned: 0,
          reason: 'VAPID keys not configured on server',
        });
        return;
      }

      const { patientId, title, body } = parsed.data;
      const tag = parsed.data.tag || `reforme-${Date.now()}`;
      const url = sanitizeRelativeUrl(parsed.data.url);

      const { data: patient } = await auth.client
        .from('patients')
        .select('id, nom, prenom, telephone, notes_antecedents')
        .eq('id', patientId)
        .maybeSingle();

      if (!patient) {
        res.status(404).json({ error: 'Patient introuvable.' });
        return;
      }

      const sameRows = await findSamePersonPatientRows(auth.client, patient);
      const targetIds = Array.from(new Set([patientId, ...sameRows.map((r) => r.id)]));
      const subsByEndpoint = new Map<string, StoredPushSubscription>();
      for (const row of sameRows.length > 0 ? sameRows : [patient]) {
        const { subscriptions } = parseNotesObject(row.notes_antecedents);
        for (const s of subscriptions) {
          subsByEndpoint.set(s.endpoint, s);
        }
      }
      for (const s of getStoredPatientSubscriptions(targetIds)) {
        subsByEndpoint.set(s.endpoint, s);
      }

      const subscriptions = Array.from(subsByEndpoint.values());
      if (subscriptions.length === 0) {
        res.json({
          configured: true,
          sent: 0,
          failed: 0,
          pruned: 0,
          reason: 'No subscribed devices for this patient',
        });
        return;
      }

      const { sent, failed, expiredEndpoints } = await sendWebPushToSubscriptions(subscriptions, {
        title,
        body,
        tag,
        url,
      });

      if (expiredEndpoints.size > 0) {
        await saveSubscriptionsForPatientTree(auth.client, patientId, (current) =>
          current.filter((item) => !expiredEndpoints.has(item.endpoint))
        );
      }

      res.json({
        configured: true,
        sent,
        failed,
        pruned: expiredEndpoints.size,
      });
    } catch {
      res.status(500).json({ error: "Erreur lors de l'envoi de la notification push." });
    }
  });

  app.get('/api/push/staff/status', async (req: Request, res: Response) => {
    try {
      const auth = await verifySupabaseAuth(req);
      if (!auth) {
        res.status(401).json({ error: 'Authentification requise.' });
        return;
      }
      const isStaff = await isClinicStaffUser(auth.client, auth.user);
      if (!isStaff) {
        res.status(403).json({ error: 'Accès réservé à l’équipe du cabinet.' });
        return;
      }
      const subs = await collectAllStaffSubscriptions(auth.client);
      const vapid = getVapidConfig();
      res.json({
        configured: vapid.configured,
        subscriptionCount: subs.length,
      });
    } catch {
      res.status(500).json({ error: 'Erreur lors de la vérification du statut push équipe.' });
    }
  });

  app.post('/api/push/staff/subscribe', async (req: Request, res: Response) => {
    try {
      const auth = await verifySupabaseAuth(req);
      if (!auth) {
        res.status(401).json({ error: 'Authentification requise.' });
        return;
      }
      const isStaff = await isClinicStaffUser(auth.client, auth.user);
      if (!isStaff) {
        res.status(403).json({ error: 'Accès réservé à l’équipe du cabinet.' });
        return;
      }
      const parsed = pushStaffSubscribeBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: formatZodError(parsed.error, 'Souscription Web Push invalide.') });
        return;
      }
      const validatedSub = validatePushSubscription(parsed.data.subscription);
      if (!validatedSub) {
        res.status(400).json({ error: 'Souscription Web Push invalide.' });
        return;
      }

      const userAgent =
        typeof req.headers['user-agent'] === 'string'
          ? req.headers['user-agent'].slice(0, 200)
          : undefined;

      const updated = await saveStaffSubscriptionsForUser(auth.client, auth.user.id, (current) => {
        const filtered = current.filter((item) => item.endpoint !== validatedSub.endpoint);
        return [
          ...filtered,
          {
            ...validatedSub,
            createdAt: new Date().toISOString(),
            userAgent,
          },
        ];
      });

      res.json({
        success: true,
        subscriptionCount: updated.length,
      });
    } catch {
      res.status(500).json({ error: "Impossible d'enregistrer l'abonnement push équipe." });
    }
  });

  app.post('/api/push/staff/unsubscribe', async (req: Request, res: Response) => {
    try {
      const auth = await verifySupabaseAuth(req);
      if (!auth) {
        res.status(401).json({ error: 'Authentification requise.' });
        return;
      }
      const isStaff = await isClinicStaffUser(auth.client, auth.user);
      if (!isStaff) {
        res.status(403).json({ error: 'Accès réservé à l’équipe du cabinet.' });
        return;
      }
      const parsed = pushStaffUnsubscribeBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: formatZodError(parsed.error, 'Endpoint invalide.') });
        return;
      }
      const endpoint = parsed.data.endpoint;

      const updated = await saveStaffSubscriptionsForUser(auth.client, auth.user.id, (current) =>
        current.filter((item) => item.endpoint !== endpoint)
      );

      res.json({
        success: true,
        subscriptionCount: updated.length,
      });
    } catch {
      res.status(500).json({ error: "Impossible de supprimer l'abonnement push équipe." });
    }
  });

  app.post('/api/push/staff/notify', async (req: Request, res: Response) => {
    try {
      const auth = await verifySupabaseAuth(req);
      if (!auth) {
        res.status(401).json({ error: 'Authentification requise.' });
        return;
      }

      const actorRole = await getAuthenticatedActorRole(auth.client, auth.user);
      if (actorRole === 'blocked' || actorRole === 'club') {
        res.status(403).json({ error: 'Accès non autorisé pour ce profil.' });
        return;
      }

      const parsed = pushStaffNotifyBodySchema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({ error: formatZodError(parsed.error, 'Charge utile de notification invalide.') });
        return;
      }

      const isStaff =
        actorRole === 'admin' || actorRole === 'therapeute' || actorRole === 'secretaire';
      const { alertType } = parsed.data;
      const allowedPatientAlertTypes = ['rdv_request', 'reschedule_request', 'eva_alert'];

      if (!isStaff && (actorRole !== 'patient' || !allowedPatientAlertTypes.includes(alertType))) {
        res.status(403).json({ error: 'Type de notification non autorisé.' });
        return;
      }

      const vapid = getVapidConfig();
      if (!vapid.configured) {
        res.json({ configured: false, sent: 0, failed: 0, pruned: 0 });
        return;
      }

      const title = parsed.data.title || 'Nouvelle demande ReForme Center';
      const body = parsed.data.body || 'Un patient vient d’envoyer une demande sur son portail.';
      const url = sanitizeRelativeUrl(parsed.data.url || '/#agenda');
      const tag = parsed.data.tag || `staff-${alertType}-${Date.now()}`;

      const staffSubs = await collectAllStaffSubscriptions(isStaff ? auth.client : undefined);
      if (staffSubs.length === 0) {
        res.json({
          configured: true,
          sent: 0,
          failed: 0,
          pruned: 0,
          reason: 'No subscribed staff devices',
        });
        return;
      }

      const { sent, failed, expiredEndpoints } = await sendWebPushToSubscriptions(staffSubs, {
        title,
        body,
        tag,
        url,
      });

      if (expiredEndpoints.size > 0) {
        pruneExpiredFromStore(expiredEndpoints);
      }

      res.json({
        configured: true,
        sent,
        failed,
        pruned: expiredEndpoints.size,
      });
    } catch {
      res.status(500).json({ error: "Erreur lors de l'envoi push vers le cabinet." });
    }
  });

  app.post('/api/push/sync-reminders', async (req: Request, res: Response) => {
    try {
      const auth = await verifySupabaseAuth(req);
      if (!auth) {
        res.status(401).json({ error: 'Authentification requise.' });
        return;
      }

      const actorRole = await getAuthenticatedActorRole(auth.client, auth.user);
      if (actorRole === 'blocked' || actorRole === 'club') {
        res.status(403).json({ error: 'Accès non autorisé pour ce profil.' });
        return;
      }

      const parsed = pushSyncRemindersBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: formatZodError(parsed.error, 'Aucun rappel valide à synchroniser.') });
        return;
      }

      const isStaff =
        actorRole === 'admin' || actorRole === 'therapeute' || actorRole === 'secretaire';
      const rawItems = 'items' in parsed.data ? parsed.data.items : [parsed.data];

      if (!isStaff && rawItems.length > 1) {
        res.status(403).json({ error: 'Synchronisation multiple réservée à l’équipe.' });
        return;
      }

      const store = loadPushStore();
      let syncedCount = 0;

      for (const item of rawItems) {
        const patientId = item.patientId;

        if (!isStaff) {
          const { data: patRow } = await auth.client
            .from('patients')
            .select('id, telephone, email')
            .eq('id', patientId)
            .maybeSingle();
          if (!patRow || !(await canAccessPatientPush(auth.client, auth.user, patRow))) {
            continue;
          }
        }

        const appts: ScheduledAppointmentItem[] = (item.appointments || []).map((a) => ({
          id: a.id,
          date_heure: a.date_heure,
          statut: a.statut || 'Programmé',
          motif: a.motif,
        }));

        store.patientReminders[patientId] = {
          patientId,
          patientName: item.patientName || 'Patient',
          evaLoggedDate: item.evaLoggedDate,
          appointments: appts,
          updatedAt: new Date().toISOString(),
        };
        syncedCount += 1;
      }

      savePushStore(store);
      res.json({ success: true, syncedCount });
    } catch {
      res.status(500).json({ error: 'Erreur lors de la synchronisation des rappels.' });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const disableHmr = process.env.DISABLE_HMR === 'true';
    app.use((req: Request, res: Response, next) => {
      if (
        req.path === '/sw-push.js' ||
        req.path === '/sw.js' ||
        req.path === '/dev-sw.js'
      ) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('Service-Worker-Allowed', '/');
      }
      next();
    });
    const vite = await import('vite');
    const viteServer = await vite.createServer({
      server: {
        middlewareMode: true,
        hmr: disableHmr ? false : { server: httpServer },
        ws: disableHmr ? false : undefined,
      },
      appType: 'spa',
    });
    app.use(viteServer.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(
      express.static(distDir, {
        setHeaders(res, filePath) {
          if (filePath.endsWith('sw.js') || filePath.endsWith('sw-push.js')) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            res.setHeader('Service-Worker-Allowed', '/');
          }
        },
      })
    );
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`ReForme server listening on http://0.0.0.0:${PORT}`);
    setTimeout(() => {
      void runBackgroundReminderTick().catch(() => {});
    }, 15_000);
    setInterval(() => {
      void runBackgroundReminderTick().catch(() => {});
    }, 60_000);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
