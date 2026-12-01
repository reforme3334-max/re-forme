import { supabase } from './supabaseClient';
import { fetchAllRows } from './financeUtils';
import { cachedFetchSWR, getCachedValue, revalidateCacheTag } from './queryCache';

export type ClinicDomain =
  | 'patients'
  | 'appointments'
  | 'billings'
  | 'treatments'
  | 'expenses'
  | 'therapists'
  | 'motifs'
  | 'all';

const PATIENT_CORE_COLS =
  'id, nom, prenom, created_at, pathologie, telephone, email, date_naissance, cin, adresse, nombre_seances, atcd, forfait_seances, has_access, last_follow_up_date, follow_up_status, notes_antecedents';

const APPOINTMENT_CORE_COLS =
  'id, patient_id, therapist_id, date_heure, duree, statut, notes_seance, created_at';

const BILLING_CORE_COLS =
  'id, patient_id, appointment_id, montant, type_paiement, statut, date_facturation, patients(id, nom, prenom, atcd), appointments(id, date_heure, statut)';

const TREATMENT_CORE_COLS =
  'id, patient_id, motif, nombre_seances_prescrites, date_debut, medecin_prescripteur, statut, created_at';

const EXPENSE_CORE_COLS = 'id, amount, category, description, date';

const THERAPIST_CORE_COLS = 'id, nom, prenom, specialite, email, tel, created_at';

export function invalidateClinicDatasets(...domains: ClinicDomain[]): void {
  const list = domains.length === 0 ? (['all'] as ClinicDomain[]) : domains;
  for (const d of list) {
    if (d === 'all' || d === 'patients') {
      revalidateCacheTag('clinic:patients');
      revalidateCacheTag('agenda_patients');
      revalidateCacheTag('patients_data');
      revalidateCacheTag('dashboard_data');
    }
    if (d === 'all' || d === 'appointments') {
      revalidateCacheTag('clinic:appointments');
      revalidateCacheTag('agenda_appointments');
      revalidateCacheTag('dashboard_data');
    }
    if (d === 'all' || d === 'billings') {
      revalidateCacheTag('clinic:billings');
      revalidateCacheTag('finance_data');
      revalidateCacheTag('dashboard_data');
    }
    if (d === 'all' || d === 'treatments') {
      revalidateCacheTag('clinic:treatments');
      revalidateCacheTag('agenda_treatments');
      revalidateCacheTag('dashboard_data');
    }
    if (d === 'all' || d === 'expenses') {
      revalidateCacheTag('clinic:expenses');
      revalidateCacheTag('finance_data');
    }
    if (d === 'all' || d === 'therapists') {
      revalidateCacheTag('therapists');
    }
    if (d === 'all' || d === 'motifs') {
      revalidateCacheTag('motifs');
    }
  }
}

export function hasCachedClinicBundle(keys: ('patients' | 'appointments' | 'billings' | 'treatments' | 'expenses')[]): boolean {
  const map: Record<string, string> = {
    patients: 'clinic:patients:full',
    appointments: 'clinic:appointments:full',
    billings: 'clinic:billings:full',
    treatments: 'clinic:treatments:all',
    expenses: 'clinic:expenses:all',
  };
  return keys.every((k) => Boolean(getCachedValue(map[k], true)));
}

export async function fetchClinicPatientsSWR(options?: {
  forceRefresh?: boolean;
  onRevalidate?: (data: any[]) => void;
}) {
  return cachedFetchSWR<any[]>(
    'clinic:patients:full',
    () =>
      fetchAllRows('patients', PATIENT_CORE_COLS, {
        column: 'created_at',
        ascending: false,
      }),
    {
      ttlMs: 30_000,
      staleMs: 300_000,
      tags: ['clinic:patients', 'agenda_patients', 'patients_data'],
      forceRefresh: options?.forceRefresh,
      onRevalidate: options?.onRevalidate,
    }
  );
}

export async function fetchClinicAppointmentsSWR(options?: {
  forceRefresh?: boolean;
  onRevalidate?: (data: any[]) => void;
}) {
  return cachedFetchSWR<any[]>(
    'clinic:appointments:full',
    () =>
      fetchAllRows('appointments', APPOINTMENT_CORE_COLS, {
        column: 'date_heure',
        ascending: false,
      }),
    {
      ttlMs: 25_000,
      staleMs: 240_000,
      tags: ['clinic:appointments', 'agenda_appointments'],
      forceRefresh: options?.forceRefresh,
      onRevalidate: options?.onRevalidate,
    }
  );
}

export async function fetchClinicBillingsSWR(options?: {
  forceRefresh?: boolean;
  onRevalidate?: (data: any[]) => void;
}) {
  return cachedFetchSWR<any[]>(
    'clinic:billings:full',
    () =>
      fetchAllRows('billings', BILLING_CORE_COLS, {
        column: 'date_facturation',
        ascending: false,
      }),
    {
      ttlMs: 25_000,
      staleMs: 240_000,
      tags: ['clinic:billings', 'finance_data'],
      forceRefresh: options?.forceRefresh,
      onRevalidate: options?.onRevalidate,
    }
  );
}

export async function fetchClinicTreatmentsSWR(options?: {
  forceRefresh?: boolean;
  onRevalidate?: (data: any[]) => void;
}) {
  return cachedFetchSWR<any[]>(
    'clinic:treatments:all',
    () =>
      fetchAllRows('treatments', TREATMENT_CORE_COLS, {
        column: 'created_at',
        ascending: false,
      }),
    {
      ttlMs: 35_000,
      staleMs: 300_000,
      tags: ['clinic:treatments', 'agenda_treatments'],
      forceRefresh: options?.forceRefresh,
      onRevalidate: options?.onRevalidate,
    }
  );
}

export async function fetchClinicExpensesSWR(options?: {
  forceRefresh?: boolean;
  onRevalidate?: (data: any[]) => void;
}) {
  return cachedFetchSWR<any[]>(
    'clinic:expenses:all',
    () =>
      fetchAllRows('expenses', EXPENSE_CORE_COLS, {
        column: 'date',
        ascending: false,
      }),
    {
      ttlMs: 35_000,
      staleMs: 300_000,
      tags: ['clinic:expenses', 'finance_data'],
      forceRefresh: options?.forceRefresh,
      onRevalidate: options?.onRevalidate,
    }
  );
}

export async function fetchClinicTherapistsSWR(options?: {
  forceRefresh?: boolean;
  onRevalidate?: (data: any[]) => void;
}) {
  return cachedFetchSWR<any[]>(
    'therapists:all',
    async () => {
      const { data } = await supabase
        .from('therapists')
        .select(THERAPIST_CORE_COLS)
        .order('nom');
      return data || [];
    },
    {
      ttlMs: 120_000,
      staleMs: 600_000,
      tags: ['therapists'],
      forceRefresh: options?.forceRefresh,
      onRevalidate: options?.onRevalidate,
    }
  );
}

export async function fetchClinicMotifsSWR(options?: {
  forceRefresh?: boolean;
  onRevalidate?: (data: { nom: string }[]) => void;
}) {
  return cachedFetchSWR<{ nom: string }[]>(
    'seance_motifs:all',
    async () => {
      const { data } = await supabase.from('seance_motifs').select('nom');
      return (data || []) as { nom: string }[];
    },
    {
      ttlMs: 120_000,
      staleMs: 600_000,
      tags: ['motifs'],
      forceRefresh: options?.forceRefresh,
      onRevalidate: options?.onRevalidate,
    }
  );
}
