import type { SupabaseClient } from '@supabase/supabase-js';
import { getCachedAuthSnapshot } from './queryCache';
import { UUID_REGEX } from './validationSchemas';

export type AppointmentErrorCategory =
  | 'VALIDATION'
  | 'RLS_PERMISSION'
  | 'FOREIGN_KEY'
  | 'NOT_NULL'
  | 'CHECK_CONSTRAINT'
  | 'INVALID_SYNTAX'
  | 'DUPLICATE'
  | 'NETWORK'
  | 'UNKNOWN';

export interface AppointmentInsertLogPayload {
  flow: 'agenda_modal' | 'patient_dossier_modal';
  patient_id: string;
  therapist_id_column: string | null;
  therapist_id_metadata: string | null;
  pathology_id_metadata: string | null;
  date_heure: string;
  statut: string;
  duree: number;
}

export interface AppointmentErrorDiagnosis {
  category: AppointmentErrorCategory;
  code: string | null;
  status: number | null;
  userMessage: string;
  technicalSummary: string;
  checks: {
    hasSession: boolean;
    sessionExpired: boolean;
    authUserId: string | null;
    cachedRole: string | null;
    cachedPermissions: string[];
    patientIdValidUuid: boolean;
    patientExistsInDb: boolean | null;
    patientLookupError: string | null;
  };
}

function extractErrorMeta(err: any): {
  code: string | null;
  status: number | null;
  message: string;
  details: string;
  hint: string;
} {
  if (!err) {
    return { code: null, status: null, message: 'Erreur inconnue', details: '', hint: '' };
  }
  const code = typeof err.code === 'string' ? err.code : null;
  const status = typeof err.status === 'number' ? err.status : null;
  const message = String(err.message || err.error_description || err.msg || 'Erreur inconnue');
  const details = typeof err.details === 'string' ? err.details : '';
  const hint = typeof err.hint === 'string' ? err.hint : '';
  return { code, status, message, details, hint };
}

export async function diagnoseAppointmentSaveFailure(
  supabase: SupabaseClient,
  err: any,
  payload: AppointmentInsertLogPayload
): Promise<AppointmentErrorDiagnosis> {
  const { code, status, message, details, hint } = extractErrorMeta(err);
  const lowerMsg = `${message} ${details} ${hint}`.toLowerCase();
  const snapshot = getCachedAuthSnapshot();
  const patientIdValidUuid = UUID_REGEX.test(payload.patient_id || '');

  let hasSession = false;
  let sessionExpired = false;
  let authUserId: string | null = null;
  let patientExistsInDb: boolean | null = null;
  let patientLookupError: string | null = null;

  try {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    hasSession = Boolean(session?.user);
    authUserId = session?.user?.id || null;
    if (session?.expires_at) {
      sessionExpired = session.expires_at * 1000 < Date.now();
    }
  } catch {
    // Ignore diagnostic session check errors
  }

  // Only probe patients table on FK / permission-related errors when patient_id is a valid UUID
  if (
    hasSession &&
    patientIdValidUuid &&
    (code === '23503' || code === '42501' || lowerMsg.includes('foreign key') || lowerMsg.includes('patient'))
  ) {
    try {
      const { data: patRow, error: patErr } = await supabase
        .from('patients')
        .select('id')
        .eq('id', payload.patient_id)
        .maybeSingle();
      if (patErr) {
        patientLookupError = `${patErr.code || ''} ${patErr.message}`.trim();
      } else {
        patientExistsInDb = Boolean(patRow?.id);
      }
    } catch (lookupEx: any) {
      patientLookupError = lookupEx?.message || 'Erreur lors de la vérification du patient';
    }
  }

  const checks = {
    hasSession,
    sessionExpired,
    authUserId,
    cachedRole: snapshot?.role || null,
    cachedPermissions: snapshot?.permissions || [],
    patientIdValidUuid,
    patientExistsInDb,
    patientLookupError,
  };

  let category: AppointmentErrorCategory = 'UNKNOWN';
  let userMessage = '';

  const isRlsOrAuth =
    code === '42501' ||
    status === 401 ||
    status === 403 ||
    lowerMsg.includes('row-level security') ||
    lowerMsg.includes('permission denied') ||
    lowerMsg.includes('jwt') ||
    lowerMsg.includes('not authenticated');

  const isForeignKey =
    code === '23503' ||
    lowerMsg.includes('foreign key constraint') ||
    lowerMsg.includes('violates foreign key');

  const isNetwork =
    lowerMsg.includes('failed to fetch') ||
    lowerMsg.includes('networkerror') ||
    lowerMsg.includes('network request failed') ||
    lowerMsg.includes('load failed') ||
    lowerMsg.includes('aborterror') ||
    lowerMsg.includes('timeout');

  if (isRlsOrAuth) {
    category = 'RLS_PERMISSION';
    if (!hasSession || sessionExpired) {
      userMessage =
        "Session expirée ou non authentifiée (RLS). Veuillez vous reconnecter puis réessayer d'ajouter le rendez-vous.";
    } else {
      userMessage =
        "Accès refusé par les règles de sécurité (RLS) sur la table rendez-vous. Vérifiez que votre compte dispose de la permission « Agenda » ou « Patients » et que votre profil est bien rattaché.";
    }
  } else if (isForeignKey) {
    category = 'FOREIGN_KEY';
    if (lowerMsg.includes('patient_id') || patientExistsInDb === false) {
      userMessage =
        "Erreur de clé étrangère (23503) : le patient sélectionné n'existe plus ou est introuvable dans la base. Actualisez la page et sélectionnez à nouveau le patient.";
    } else if (lowerMsg.includes('therapist_id')) {
      userMessage =
        'Erreur de clé étrangère (23503) sur le praticien sélectionné. Essayez sans praticien ou actualisez la liste des praticiens.';
    } else if (lowerMsg.includes('treatment_id')) {
      userMessage =
        'Erreur de clé étrangère (23503) sur le traitement / dossier pathologie lié.';
    } else {
      userMessage = `Erreur de contrainte de clé étrangère (23503) sur la table appointments : ${details || message}`;
    }
  } else if (code === '23502') {
    category = 'NOT_NULL';
    userMessage = `Champ obligatoire manquant dans la base de données (23502) : ${details || message}`;
  } else if (code === '23514') {
    category = 'CHECK_CONSTRAINT';
    userMessage = `Valeur refusée par une contrainte de validation SQL (23514) : ${details || message}`;
  } else if (code === '22P02' || !patientIdValidUuid) {
    category = 'INVALID_SYNTAX';
    userMessage = !patientIdValidUuid
      ? 'Identifiant patient invalide (UUID attendu). Veuillez re-sélectionner le patient.'
      : `Format de données invalide (22P02) : ${details || message}`;
  } else if (code === '23505') {
    category = 'DUPLICATE';
    userMessage = 'Un rendez-vous identique existe déjà pour ce créneau (23505).';
  } else if (isNetwork) {
    category = 'NETWORK';
    userMessage =
      'Impossible de joindre le serveur (erreur réseau). Vérifiez votre connexion internet et réessayez.';
  } else {
    category = 'UNKNOWN';
    userMessage = `Erreur lors de l'enregistrement du rendez-vous${code ? ` (${code})` : ''} : ${message}`;
  }

  const technicalSummary = [
    `category=${category}`,
    code ? `code=${code}` : null,
    status ? `status=${status}` : null,
    `hasSession=${hasSession}`,
    `sessionExpired=${sessionExpired}`,
    `role=${checks.cachedRole || 'unknown'}`,
    `patientExists=${patientExistsInDb === null ? 'unchecked' : patientExistsInDb}`,
    `msg=${message}`,
    details ? `details=${details}` : null,
    hint ? `hint=${hint}` : null,
  ]
    .filter(Boolean)
    .join(' | ');

  // Structured non-PII diagnostic logs in browser DevTools
  console.groupCollapsed(`[AppointmentSave][DIAGNOSTIC] ${category}${code ? ` (${code})` : ''} - ${payload.flow}`);
  console.error('Supabase / Runtime error:', {
    code,
    status,
    message,
    details,
    hint,
  });
  console.info('Insert payload metadata (non-PII):', payload);
  console.info('RLS & FK diagnostic checks:', checks);
  console.info('Summary:', technicalSummary);
  console.groupEnd();

  return {
    category,
    code,
    status,
    userMessage,
    technicalSummary,
    checks,
  };
}
