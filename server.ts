import 'dotenv/config';
import http from 'http';
import express from 'express';
import type { Request, Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
import type webpushTypes from 'web-push';
import { createClient } from '@supabase/supabase-js';
import type { SupabaseClient, User } from '@supabase/supabase-js';

const require = createRequire(import.meta.url);
const webpush = require('web-push') as typeof webpushTypes;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://tcoetmkdirgvweqvrdzn.supabase.co';
const SUPABASE_ANON_KEY =
  process.env.SUPABASE_ANON_KEY || 'sb_publishable_4auIo4JL0y9_1eYR0ZiRnw_zkH6iQGJ';

const PRIMARY_ADMIN_EMAILS = ['admin@reforme.com', 'reforme3334@gmail.com'];
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (
    h === 'localhost' ||
    h === '0.0.0.0' ||
    h === '::1' ||
    h === '[::1]' ||
    h.endsWith('.local') ||
    h.endsWith('.internal')
  ) {
    return true;
  }
  if (/^127\./.test(h) || /^10\./.test(h) || /^169\.254\./.test(h) || /^192\.168\./.test(h)) {
    return true;
  }
  const m172 = h.match(/^172\.(\d{1,3})\./);
  if (m172) {
    const oct = Number(m172[1]);
    if (oct >= 16 && oct <= 31) return true;
  }
  return false;
}

function validatePushSubscription(sub: any): {
  endpoint: string;
  keys: { p256dh: string; auth: string };
} | null {
  if (!sub || typeof sub !== 'object') return null;
  if (typeof sub.endpoint !== 'string' || sub.endpoint.length < 10 || sub.endpoint.length > 2048) {
    return null;
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(sub.endpoint);
  } catch {
    return null;
  }
  if (parsedUrl.protocol !== 'https:' || isPrivateOrLoopbackHost(parsedUrl.hostname)) {
    return null;
  }
  if (!sub.keys || typeof sub.keys !== 'object') return null;
  const p256dh = typeof sub.keys.p256dh === 'string' ? sub.keys.p256dh.trim() : '';
  const auth = typeof sub.keys.auth === 'string' ? sub.keys.auth.trim() : '';
  if (!p256dh || !auth || p256dh.length > 512 || auth.length > 512) {
    return null;
  }
  return {
    endpoint: parsedUrl.toString(),
    keys: { p256dh, auth },
  };
}

function sanitizeRelativeUrl(rawUrl: unknown): string {
  if (typeof rawUrl !== 'string') return '/#espace-patient';
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return '/#espace-patient';
  }
  return trimmed.slice(0, 256);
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

async function isClinicStaffUser(client: SupabaseClient, user: User): Promise<boolean> {
  const email = (user.email || '').trim().toLowerCase();
  if (PRIMARY_ADMIN_EMAILS.includes(email)) return true;
  if (email.endsWith('@patient.reforme.center') || email.endsWith('@club.reforme.center')) {
    return false;
  }

  const { data: profile } = await client
    .from('profiles')
    .select('id, role, permissions')
    .eq('id', user.id)
    .maybeSingle();

  if (!profile) return false;
  const perms: string[] = Array.isArray(profile.permissions) ? profile.permissions : [];
  if (perms.some((p) => typeof p === 'string' && p.startsWith('__blocked'))) {
    return false;
  }
  const role = String(profile.role || '').toLowerCase();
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

function parseNotesObject(rawNotes: any): {
  extraFields: Record<string, any>;
  subscriptions: StoredPushSubscription[];
} {
  let parsedObj: Record<string, any> = {};
  if (typeof rawNotes === 'string' && rawNotes.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(rawNotes);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        parsedObj = parsed;
      }
    } catch {
      parsedObj = {};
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

  if (!patient) return [];

  const sameRows = await findSamePersonPatientRows(client, patient);
  const mergedMap = new Map<string, StoredPushSubscription>();

  for (const row of sameRows.length > 0 ? sameRows : [patient]) {
    const { subscriptions } = parseNotesObject(row.notes_antecedents);
    for (const s of subscriptions) {
      mergedMap.set(s.endpoint, s);
    }
  }

  const nextSubscriptions = updater(Array.from(mergedMap.values())).slice(-10);
  const { extraFields } = parseNotesObject(patient.notes_antecedents);
  const payload = JSON.stringify({
    ...extraFields,
    pushSubscriptions: nextSubscriptions,
  });

  const targetIds = (sameRows.length > 0 ? sameRows : [patient]).map((r) => r.id);
  await client.from('patients').update({ notes_antecedents: payload }).in('id', targetIds);

  return nextSubscriptions;
}

async function startServer() {
  const app = express();
  const httpServer = http.createServer(app);
  app.use(express.json({ limit: '100kb' }));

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
      const endpoints = new Set<string>();
      for (const row of sameRows.length > 0 ? sameRows : [patient]) {
        const { subscriptions } = parseNotesObject(row.notes_antecedents);
        subscriptions.forEach((s) => endpoints.add(s.endpoint));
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

      const patientId = typeof req.body?.patientId === 'string' ? req.body.patientId.trim() : '';
      if (!UUID_REGEX.test(patientId)) {
        res.status(400).json({ error: 'Identifiant patient invalide.' });
        return;
      }

      const validatedSub = validatePushSubscription(req.body?.subscription);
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

      const patientId = typeof req.body?.patientId === 'string' ? req.body.patientId.trim() : '';
      const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint.trim() : '';
      if (!UUID_REGEX.test(patientId) || !endpoint) {
        res.status(400).json({ error: 'Paramètres invalides.' });
        return;
      }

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

      const patientId = typeof req.body?.patientId === 'string' ? req.body.patientId.trim() : '';
      const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 140) : '';
      const body = typeof req.body?.body === 'string' ? req.body.body.trim().slice(0, 500) : '';
      const tag =
        typeof req.body?.tag === 'string' && req.body.tag.trim()
          ? req.body.tag.trim().slice(0, 80)
          : `reforme-${Date.now()}`;
      const url = sanitizeRelativeUrl(req.body?.url);

      if (!UUID_REGEX.test(patientId) || !title || !body) {
        res.status(400).json({ error: 'patientId, title et body sont obligatoires.' });
        return;
      }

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
      const subsByEndpoint = new Map<string, StoredPushSubscription>();
      for (const row of sameRows.length > 0 ? sameRows : [patient]) {
        const { subscriptions } = parseNotesObject(row.notes_antecedents);
        for (const s of subscriptions) {
          subsByEndpoint.set(s.endpoint, s);
        }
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

      webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
      const pushPayload = JSON.stringify({ title, body, tag, url });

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
              { TTL: 86400 }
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

  if (process.env.NODE_ENV !== 'production') {
    const disableHmr = process.env.DISABLE_HMR === 'true';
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
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
