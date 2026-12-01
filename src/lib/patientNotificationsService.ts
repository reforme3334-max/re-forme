import { supabase } from './supabaseClient';
import { parseExercisesFromPatient, parsePainLogsFromPatient } from './exercisesService';
import { parseClinicDate } from './timeUtils';
import { getVapidPublicKey, showServiceWorkerNotification } from './pwaServiceWorker';

export type PatientNotificationType = 'eva_encouragement' | 'rdv_reminder' | 'general';

export interface PatientNotificationItem {
  id: string;
  type: PatientNotificationType;
  title: string;
  message: string;
  createdAt: string;
  createdBy?: string;
  appointmentId?: string;
  appointmentDate?: string;
  readAt?: string | null;
}

async function dispatchServerWebPush(params: {
  patientId: string;
  title: string;
  body: string;
  tag: string;
  url?: string;
}): Promise<{ sent: number; configured: boolean }> {
  try {
    const vapid = await getVapidPublicKey();
    if (!vapid.apiReachable || !vapid.serverConfigured) {
      return { sent: 0, configured: false };
    }

    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session?.access_token) {
      return { sent: 0, configured: false };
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
        tag: params.tag,
        url: params.url || '/#espace-patient',
      }),
    });

    if (!response.ok) {
      return { sent: 0, configured: false };
    }

    const result = await response.json();
    return {
      sent: Number(result?.sent || 0),
      configured: Boolean(result?.configured),
    };
  } catch {
    return { sent: 0, configured: false };
  }
}

const LOCAL_NOTIFS_PREFIX = 'reforme_patient_notifs_';
const BROWSER_NOTIF_DAY_PREFIX = 'reforme_browser_notif_day_';

export function formatWhatsAppPhone(phone?: string | null): string {
  if (!phone) return '';
  let digits = String(phone).replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.startsWith('0')) digits = '212' + digits.slice(1);
  if (!digits.startsWith('212') && digits.length === 9) digits = '212' + digits;
  return digits;
}

export function buildEvaWhatsAppUrl(patient: {
  nom?: string;
  prenom?: string;
  telephone?: string;
}): string | null {
  const waPhone = formatWhatsAppPhone(patient.telephone);
  if (!waPhone) return null;
  const fullName = [patient.prenom, patient.nom].filter(Boolean).join(' ').trim() || 'Bonjour';
  const text = `Bonjour ${fullName},\n\nVotre kinésithérapeute du Centre ReForme vous invite à évaluer votre niveau de douleur aujourd'hui sur votre Espace Patient (Échelle EVA de 1 à 10).\n\nCela ne prend que 10 secondes et nous aide à adapter vos séances pour accélérer votre récupération !\n\nÀ très bientôt,\nL'équipe ReForme Center`;
  return `https://wa.me/${waPhone}?text=${encodeURIComponent(text)}`;
}

export function buildRdvWhatsAppUrl(
  patient: { nom?: string; prenom?: string; telephone?: string },
  apptDateInput: string,
  motif?: string
): string | null {
  const waPhone = formatWhatsAppPhone(patient.telephone);
  if (!waPhone) return null;
  const fullName = [patient.prenom, patient.nom].filter(Boolean).join(' ').trim() || 'Bonjour';
  const d = parseClinicDate(apptDateInput);
  const dateLabel = d.toLocaleDateString('fr-FR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
  const timeLabel = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const cleanMotif = (motif || '').replace(/\|\|[^|]+\|\|/g, '').replace(/\[DEMANDE.*?\]/g, '').trim();

  const text = `Bonjour ${fullName},\n\nRappel de votre prochain rendez-vous au Centre ReForme :\n📅 ${dateLabel} à ${timeLabel}${cleanMotif ? `\n💆 Soin : ${cleanMotif}` : ''}\n\nAvant votre séance, pensez à renseigner votre score de douleur (Échelle EVA) sur votre Espace Patient.\n\nEn cas d'empêchement, merci de nous prévenir à l'avance.\nL'équipe ReForme Center`;
  return `https://wa.me/${waPhone}?text=${encodeURIComponent(text)}`;
}

export function downloadRdvCalendarIcs(
  appt: { date_heure: string; duree?: number; notes_seance?: string },
  patientName?: string
): void {
  const start = parseClinicDate(appt.date_heure);
  if (isNaN(start.getTime())) return;
  const durationMin = Number(appt.duree) || 30;
  const end = new Date(start.getTime() + durationMin * 60000);

  const toIcsDate = (d: Date) => {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
  };

  const cleanNote = String(appt.notes_seance || 'Séance de kinésithérapie')
    .replace(/\|\|[^|]+\|\|/g, '')
    .replace(/\[DEMANDE.*?\]/g, '')
    .trim();

  const icsLines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//ReForme Center//Espace Patient//FR',
    'BEGIN:VEVENT',
    `UID:reforme-rdv-${start.getTime()}@reformecenter.ma`,
    `DTSTAMP:${toIcsDate(new Date())}`,
    `DTSTART:${toIcsDate(start)}`,
    `DTEND:${toIcsDate(end)}`,
    `SUMMARY:Séance ReForme Center - ${cleanNote}`,
    `DESCRIPTION:Rendez-vous de suivi au Centre ReForme${patientName ? ` (${patientName})` : ''}. Pensez à remplir votre score EVA avant la séance.`,
    'LOCATION:ReForme Center',
    'END:VEVENT',
    'END:VCALENDAR',
  ];

  const blob = new Blob([icsLines.join('\r\n')], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `rdv-reforme-${start.toISOString().split('T')[0]}.ics`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function triggerBrowserNotificationIfAllowed(
  title: string,
  body: string,
  dedupeKey: string
): boolean {
  if (typeof window === 'undefined' || !('Notification' in window)) return false;
  if (window.Notification.permission !== 'granted') return false;

  try {
    const storageKey = `${BROWSER_NOTIF_DAY_PREFIX}${dedupeKey}`;
    if (window.localStorage.getItem(storageKey)) {
      return false;
    }
    window.localStorage.setItem(storageKey, new Date().toISOString());
    void showServiceWorkerNotification(title, body, dedupeKey, '/#espace-patient');
    return true;
  } catch {
    return false;
  }
}

export function parsePatientNotifications(
  rawInput: any,
  patientId?: string
): PatientNotificationItem[] {
  const list: PatientNotificationItem[] = [];

  const extractFromInput = (input: any) => {
    if (!input) return;
    if (Array.isArray(input)) {
      for (const entry of input) {
        if (!entry || typeof entry !== 'object') continue;
        if ('title' in entry && 'message' in entry && 'createdAt' in entry) {
          list.push({
            id: String(entry.id || Date.now()),
            type: entry.type || 'general',
            title: String(entry.title),
            message: String(entry.message),
            createdAt: String(entry.createdAt),
            createdBy: entry.createdBy ? String(entry.createdBy) : undefined,
            appointmentId: entry.appointmentId ? String(entry.appointmentId) : undefined,
            appointmentDate: entry.appointmentDate ? String(entry.appointmentDate) : undefined,
            readAt: entry.readAt ?? null,
          });
        } else if ('notes_antecedents' in entry && entry.notes_antecedents) {
          extractFromInput(entry.notes_antecedents);
        }
      }
    } else if (typeof input === 'object') {
      if ('notes_antecedents' in input) {
        extractFromInput(input.notes_antecedents);
      } else if (Array.isArray(input.patientNotifications)) {
        extractFromInput(input.patientNotifications);
      }
    } else if (typeof input === 'string') {
      const trimmed = input.trim();
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
          const parsed = JSON.parse(trimmed);
          if (parsed && typeof parsed === 'object' && Array.isArray(parsed.patientNotifications)) {
            extractFromInput(parsed.patientNotifications);
          } else if (Array.isArray(parsed)) {
            extractFromInput(parsed);
          }
        } catch {}
      }
    }
  };

  extractFromInput(rawInput);

  if (patientId && typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
    try {
      const localRaw = window.localStorage.getItem(`${LOCAL_NOTIFS_PREFIX}${patientId}`);
      if (localRaw) {
        const localParsed = JSON.parse(localRaw);
        if (Array.isArray(localParsed)) {
          extractFromInput(localParsed);
        }
      }
    } catch {}
  }

  // Deduplicate by id, keeping readAt if either copy is read
  const byId = new Map<string, PatientNotificationItem>();
  for (const item of list) {
    if (!item.id) continue;
    const prev = byId.get(item.id);
    if (!prev) {
      byId.set(item.id, item);
    } else {
      byId.set(item.id, {
        ...prev,
        ...item,
        readAt: prev.readAt || item.readAt || null,
      });
    }
  }

  return Array.from(byId.values()).sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
}

async function persistNotificationsPayload(
  patientId: string,
  notifications: PatientNotificationItem[],
  patientTelephone?: string
): Promise<{ success: boolean; error?: string }> {
  const trimmed = notifications.slice(0, 40);

  if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
    try {
      window.localStorage.setItem(`${LOCAL_NOTIFS_PREFIX}${patientId}`, JSON.stringify(trimmed));
    } catch {}
  }

  try {
    const { data, error: readErr } = await supabase
      .from('patients')
      .select('id, nom, prenom, telephone, notes_antecedents, follow_up_status, last_follow_up_date')
      .eq('id', patientId)
      .maybeSingle();

    if (readErr || !data) {
      return { success: false, error: readErr?.message || 'Dossier patient introuvable' };
    }

    const exercises = parseExercisesFromPatient(data.notes_antecedents, patientId);
    const painLogs = parsePainLogsFromPatient(data, patientId);

    let extraFields: Record<string, any> = {};
    if (typeof data.notes_antecedents === 'string' && data.notes_antecedents.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(data.notes_antecedents);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const {
            exercises: _ex,
            painLogs: _pl,
            patientNotifications: _pn,
            ...rest
          } = parsed;
          extraFields = rest;
        }
      } catch {}
    }

    const MAX_DATA_URL_LENGTH = 6000000;
    const cloudSafeExercises = exercises.filter(
      (item) => !(item.url && item.url.startsWith('data:') && item.url.length > MAX_DATA_URL_LENGTH)
    );

    const payload = JSON.stringify({
      ...extraFields,
      exercises: cloudSafeExercises,
      painLogs: painLogs.slice(0, 90),
      patientNotifications: trimmed,
    });

    const { error: updateErr } = await supabase
      .from('patients')
      .update({ notes_antecedents: payload })
      .eq('id', patientId);

    if (updateErr) {
      return { success: false, error: updateErr.message };
    }

    // Sync across duplicate patient rows sharing the same phone or full name
    try {
      const phoneToUse = patientTelephone || data.telephone || '';
      const digitsOnly = phoneToUse.replace(/\D/g, '');
      const tail = digitsOnly.slice(-8);
      const hasValidTail = tail.length === 8 && !/^0+$/.test(tail);
      const normName = (v: string) => (v || '').trim().toLowerCase();
      const pNom = normName(data.nom || '');
      const pPrenom = normName(data.prenom || '');

      const { data: allPatients } = await supabase
        .from('patients')
        .select('id, nom, prenom, telephone');

      if (allPatients && allPatients.length > 0) {
        const duplicateIds = allPatients
          .filter((p) => {
            if (p.id === patientId) return false;
            const pTail = (p.telephone || '').replace(/\D/g, '').slice(-8);
            const phoneMatch = hasValidTail && pTail.length === 8 && pTail === tail;
            const nameMatch = pNom && pPrenom && normName(p.nom) === pNom && normName(p.prenom) === pPrenom;
            return phoneMatch || nameMatch;
          })
          .map((p) => p.id);

        if (duplicateIds.length > 0) {
          await supabase
            .from('patients')
            .update({ notes_antecedents: payload })
            .in('id', duplicateIds);
        }
      }
    } catch {}

    if (typeof window !== 'undefined') {
      try {
        window.dispatchEvent(
          new CustomEvent('reforme_patient_notif_updated', {
            detail: { patientId, notifications: trimmed },
          })
        );
      } catch {}
    }

    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Erreur inattendue' };
  }
}

export async function sendPatientNotification(params: {
  patientId: string;
  patientTelephone?: string;
  type: PatientNotificationType;
  title: string;
  message: string;
  createdBy?: string;
  appointmentId?: string;
  appointmentDate?: string;
}): Promise<{
  success: boolean;
  notification?: PatientNotificationItem;
  pushSent?: number;
  pushConfigured?: boolean;
  error?: string;
}> {
  const newItem: PatientNotificationItem = {
    id: `notif_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    type: params.type,
    title: params.title.trim(),
    message: params.message.trim(),
    createdAt: new Date().toISOString(),
    createdBy: params.createdBy || 'Centre ReForme',
    appointmentId: params.appointmentId,
    appointmentDate: params.appointmentDate,
    readAt: null,
  };

  try {
    const { data } = await supabase
      .from('patients')
      .select('notes_antecedents')
      .eq('id', params.patientId)
      .maybeSingle();

    const existing = parsePatientNotifications(data?.notes_antecedents, params.patientId);
    const updated = [newItem, ...existing];
    const res = await persistNotificationsPayload(params.patientId, updated, params.patientTelephone);
    if (!res.success) {
      return { success: false, error: res.error };
    }

    const pushResult = await dispatchServerWebPush({
      patientId: params.patientId,
      title: newItem.title,
      body: newItem.message,
      tag: newItem.id,
      url: '/#espace-patient',
    });

    return {
      success: true,
      notification: newItem,
      pushSent: pushResult.sent,
      pushConfigured: pushResult.configured,
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Erreur lors de l’envoi' };
  }
}

export async function markPatientNotificationRead(
  patientId: string,
  notificationIds: string[],
  patientTelephone?: string
): Promise<{ success: boolean }> {
  if (!notificationIds.length) return { success: true };
  try {
    const { data } = await supabase
      .from('patients')
      .select('notes_antecedents')
      .eq('id', patientId)
      .maybeSingle();

    const existing = parsePatientNotifications(data?.notes_antecedents, patientId);
    const idSet = new Set(notificationIds);
    const nowIso = new Date().toISOString();
    const updated = existing.map((n) =>
      idSet.has(n.id) && !n.readAt ? { ...n, readAt: nowIso } : n
    );
    const res = await persistNotificationsPayload(patientId, updated, patientTelephone);
    return { success: res.success };
  } catch {
    return { success: false };
  }
}
