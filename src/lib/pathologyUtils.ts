import { supabase } from './supabaseClient';
import { getMoroccoTodayStr, parseClinicDate, toClinicIsoString } from './timeUtils';
import { parseExercisesFromPatient, parsePainLogsFromPatient } from './exercisesService';

export interface PatientPathologyEpisode {
  id: string;
  motif: string;
  nombre_seances_prescrites: number;
  date_debut: string; // YYYY-MM-DD
  started_at: string; // ISO timestamp
  medecin_prescripteur?: string;
  statut: 'En cours' | 'Terminé';
  archived_performed_count?: number;
  total_facture?: number;
  created_at?: string;
  source?: 'treatments' | 'notes_antecedents' | 'patient_legacy';
}

export interface NewScheduledSessionInput {
  date: string;
  time: string;
  motif: string;
  therapistId?: string;
  statut?: 'Confirmé' | 'Planifié';
  duree?: number;
}

const TH_TAG_GLOBAL_REGEX = /\|\|TH_ID:([a-f0-9-]+)\|\|/gi;
const PATHO_TAG_GLOBAL_REGEX = /\|\|PATHO:([a-zA-Z0-9_-]+)\|\|/gi;

/**
 * Extracts `||TH_ID:...||` and `||PATHO:...||` metadata tags from `appointments.notes_seance`
 * in any order, returning the clean user-facing text.
 */
export function parseAppointmentNoteMetadata(rawNotes: string | null | undefined): {
  therapistId: string | null;
  pathologyId: string | null;
  cleanText: string;
} {
  const raw = String(rawNotes || '');
  let therapistId: string | null = null;
  let pathologyId: string | null = null;

  const thMatch = /\|\|TH_ID:([a-f0-9-]+)\|\|/i.exec(raw);
  if (thMatch && thMatch[1]) {
    therapistId = thMatch[1];
  }

  const pathoMatch = /\|\|PATHO:([a-zA-Z0-9_-]+)\|\|/i.exec(raw);
  if (pathoMatch && pathoMatch[1]) {
    pathologyId = pathoMatch[1];
  }

  const cleanText = raw
    .replace(TH_TAG_GLOBAL_REGEX, '')
    .replace(PATHO_TAG_GLOBAL_REGEX, '')
    .trim();

  return { therapistId, pathologyId, cleanText };
}

/**
 * Builds `appointments.notes_seance` preserving optional therapist & pathology metadata tags.
 */
export function buildAppointmentNoteWithMetadata(params: {
  text: string;
  therapistId?: string | null;
  pathologyId?: string | null;
}): string {
  const cleanText = String(params.text || '')
    .replace(TH_TAG_GLOBAL_REGEX, '')
    .replace(PATHO_TAG_GLOBAL_REGEX, '')
    .trim();

  let prefix = '';
  if (params.therapistId) {
    prefix += `||TH_ID:${params.therapistId}||`;
  }
  if (params.pathologyId && params.pathologyId !== 'legacy') {
    prefix += `||PATHO:${params.pathologyId}||`;
  }
  return `${prefix}${cleanText}`;
}

export function getClinicDayKey(dateInput: string | Date | null | undefined): string {
  if (!dateInput) return '';
  if (typeof dateInput === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateInput.trim())) {
    return dateInput.trim();
  }
  const parsed = dateInput instanceof Date ? dateInput : parseClinicDate(String(dateInput));
  if (isNaN(parsed.getTime())) return '';
  const y = parsed.getFullYear();
  const m = String(parsed.getMonth() + 1).padStart(2, '0');
  const d = String(parsed.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Safely parses `pathologies` stored inside `patients.notes_antecedents` JSON.
 */
export function parsePathologiesFromNotes(rawNotesAntecedents: any): PatientPathologyEpisode[] {
  if (!rawNotesAntecedents) return [];
  try {
    const parsed =
      typeof rawNotesAntecedents === 'string'
        ? rawNotesAntecedents.trim().startsWith('{')
          ? JSON.parse(rawNotesAntecedents)
          : null
        : rawNotesAntecedents;

    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.pathologies)) {
      return parsed.pathologies
        .filter((item: any) => item && typeof item === 'object' && item.motif)
        .map((item: any) => ({
          id: String(item.id || `patho_${Date.now()}`),
          motif: String(item.motif || '').trim(),
          nombre_seances_prescrites: Number(item.nombre_seances_prescrites) || 0,
          date_debut: item.date_debut ? String(item.date_debut).split('T')[0] : '',
          started_at: item.started_at || item.created_at || '1970-01-01T00:00:00.000Z',
          medecin_prescripteur: item.medecin_prescripteur ? String(item.medecin_prescripteur) : '',
          statut: item.statut === 'Terminé' ? 'Terminé' : 'En cours',
          archived_performed_count:
            typeof item.archived_performed_count === 'number'
              ? item.archived_performed_count
              : undefined,
          total_facture: typeof item.total_facture === 'number' ? item.total_facture : undefined,
          created_at: item.created_at || item.started_at,
          source: 'notes_antecedents' as const,
        }));
    }
  } catch (e) {
    console.warn('Could not parse pathologies from notes_antecedents', e);
  }
  return [];
}

/**
 * Merges pathology episodes from `treatments` table, `patients.notes_antecedents.pathologies`,
 * and fallback legacy `patient.pathologie` for old patients.
 * Returned sorted with active (`En cours`) first, then newest first.
 */
export function resolvePatientPathologies(
  patient: any,
  dbTreatments: any[] = []
): PatientPathologyEpisode[] {
  const patientId = patient?.id;
  const scopedTreatments = (dbTreatments || []).filter(
    (t) => !patientId || !t.patient_id || t.patient_id === patientId
  );

  const notesPathologies = parsePathologiesFromNotes(patient?.notes_antecedents);
  const merged = new Map<string, PatientPathologyEpisode>();

  const normKey = (motif: string, dateDebut: string) =>
    `${(motif || '').trim().toLowerCase()}__${(dateDebut || '').split('T')[0]}`;

  const bySemanticKey = new Map<string, string>();

  // 1. Add cloud notes pathologies first
  for (const np of notesPathologies) {
    merged.set(np.id, np);
    bySemanticKey.set(normKey(np.motif, np.date_debut), np.id);
  }

  // 2. Merge DB treatments rows
  for (const tr of scopedTreatments) {
    const trId = String(tr.id);
    const trMotif = String(tr.motif || '').trim();
    const trDateDebut = tr.date_debut ? String(tr.date_debut).split('T')[0] : '';
    const semantic = normKey(trMotif, trDateDebut);

    const existingId = merged.has(trId) ? trId : bySemanticKey.get(semantic);
    if (existingId && merged.has(existingId)) {
      const prev = merged.get(existingId)!;
      merged.set(existingId, {
        ...prev,
        id: trId, // prefer DB UUID if present
        motif: trMotif || prev.motif,
        nombre_seances_prescrites:
          Number(tr.nombre_seances_prescrites) || prev.nombre_seances_prescrites,
        date_debut: trDateDebut || prev.date_debut,
        medecin_prescripteur: tr.medecin_prescripteur ?? prev.medecin_prescripteur,
        statut: tr.statut === 'Terminé' || prev.statut === 'Terminé' ? 'Terminé' : 'En cours',
        total_facture: tr.total_facture ?? prev.total_facture,
        created_at: tr.created_at || prev.created_at,
        started_at: prev.started_at || tr.created_at || '1970-01-01T00:00:00.000Z',
        source: 'treatments',
      });
      if (existingId !== trId) {
        merged.delete(existingId);
        bySemanticKey.set(semantic, trId);
      }
    } else if (trMotif) {
      merged.set(trId, {
        id: trId,
        motif: trMotif,
        nombre_seances_prescrites: Number(tr.nombre_seances_prescrites) || 0,
        date_debut: trDateDebut,
        started_at: tr.created_at || (trDateDebut ? `${trDateDebut}T00:00:00.000Z` : '1970-01-01T00:00:00.000Z'),
        medecin_prescripteur: tr.medecin_prescripteur || '',
        statut: tr.statut === 'Terminé' ? 'Terminé' : 'En cours',
        total_facture: tr.total_facture,
        created_at: tr.created_at,
        source: 'treatments',
      });
      bySemanticKey.set(semantic, trId);
    }
  }

  const list = Array.from(merged.values());

  // 3. Fallback for ancient patients with only `patient.pathologie`
  if (list.length === 0 && (patient?.pathologie || Number(patient?.nombre_seances) > 0)) {
    list.push({
      id: 'legacy',
      motif: String(patient?.pathologie || 'Soins de kinésithérapie').trim(),
      nombre_seances_prescrites: Number(patient?.nombre_seances) || 0,
      date_debut: patient?.created_at ? getClinicDayKey(patient.created_at) : '',
      started_at: patient?.created_at || '1970-01-01T00:00:00.000Z',
      medecin_prescripteur: '',
      statut: 'En cours',
      created_at: patient?.created_at,
      source: 'patient_legacy',
    });
  }

  // Sort: Active ('En cours') first, then newest started_at / date_debut / created_at
  return list.sort((a, b) => {
    if (a.statut === 'En cours' && b.statut !== 'En cours') return -1;
    if (a.statut !== 'En cours' && b.statut === 'En cours') return 1;
    const tA = new Date(a.started_at || a.date_debut || a.created_at || 0).getTime() || 0;
    const tB = new Date(b.started_at || b.date_debut || b.created_at || 0).getTime() || 0;
    return tB - tA;
  });
}

/**
 * Partitions a patient's appointments across their pathology episodes deterministically:
 * 1. Explicit `||PATHO:<id>||` tag always binds the appointment to that pathology.
 * 2. Otherwise, appointments are assigned chronologically using each newer episode's
 *    `date_debut` and `started_at` boundary so ancient sessions stay with ancient pathologies.
 */
export function getAppointmentsForEpisode(
  appointments: any[],
  targetEpisode: PatientPathologyEpisode | null,
  allEpisodes: PatientPathologyEpisode[]
): any[] {
  if (!targetEpisode) return appointments || [];
  if (!allEpisodes || allEpisodes.length <= 1) return appointments || [];

  const episodeIds = new Set(allEpisodes.map((e) => e.id));

  // Sort ascending chronologically (oldest -> newest)
  const episodesAsc = [...allEpisodes].sort((a, b) => {
    // Legacy/oldest always first if timestamps match
    if (a.source === 'patient_legacy' && b.source !== 'patient_legacy') return -1;
    if (b.source === 'patient_legacy' && a.source !== 'patient_legacy') return 1;
    const tA = new Date(a.started_at || a.date_debut || a.created_at || 0).getTime() || 0;
    const tB = new Date(b.started_at || b.date_debut || b.created_at || 0).getTime() || 0;
    if (tA !== tB) return tA - tB;
    return (a.date_debut || '').localeCompare(b.date_debut || '');
  });

  return (appointments || []).filter((app) => {
    const { pathologyId } = parseAppointmentNoteMetadata(app.notes_seance);
    if (pathologyId && episodeIds.has(pathologyId)) {
      return pathologyId === targetEpisode.id;
    }

    // Untagged appointment: find the newest episode (index >= 1) whose boundary matches this appointment
    const appDay = getClinicDayKey(app.date_heure);
    const appDateTs = parseClinicDate(app.date_heure).getTime() || 0;
    const appCreatedTs = app.created_at ? new Date(app.created_at).getTime() || 0 : 0;

    let assignedId = episodesAsc[0].id;

    for (let i = 1; i < episodesAsc.length; i++) {
      const ep = episodesAsc[i];
      const epDay = ep.date_debut || getClinicDayKey(ep.started_at);
      const epStartedTs = ep.started_at ? new Date(ep.started_at).getTime() || 0 : 0;
      const epStartedDay = ep.started_at ? getClinicDayKey(ep.started_at) : '';

      if (!epDay) continue;

      const isBackdated = Boolean(epStartedDay && epDay < epStartedDay);
      if (isBackdated) {
        if (appDay && appDay >= epDay) {
          assignedId = ep.id;
        }
      } else {
        if (appDay && appDay > epDay) {
          assignedId = ep.id;
        } else if (appDay && appDay === epDay) {
          if (
            (appCreatedTs > 0 && epStartedTs > 0 && appCreatedTs >= epStartedTs) ||
            (appDateTs > 0 && epStartedTs > 0 && appDateTs >= epStartedTs)
          ) {
            assignedId = ep.id;
          }
        }
      }
    }

    return assignedId === targetEpisode.id;
  });
}

export function getActivePathologySummary(
  patient: any,
  appointments: any[],
  dbTreatments: any[] = []
) {
  const patientAppts = (appointments || []).filter(
    (a) => !patient?.id || !a.patient_id || a.patient_id === patient.id
  );
  const episodes = resolvePatientPathologies(patient, dbTreatments);
  const activeEpisode = episodes.find((e) => e.statut === 'En cours') || episodes[0] || null;
  const previousEpisodes = activeEpisode
    ? episodes.filter((e) => e.id !== activeEpisode.id)
    : [];

  const activeAppointments = getAppointmentsForEpisode(patientAppts, activeEpisode, episodes);
  const activePerformedAppointments = activeAppointments.filter(
    (a) => a.statut === 'Effectué' || a.statut === 'Impayé'
  );

  const activePathologyName =
    activeEpisode?.motif || patient?.pathologie || 'Non renseigné';
  const activePrescribedCount =
    activeEpisode && activeEpisode.nombre_seances_prescrites > 0
      ? activeEpisode.nombre_seances_prescrites
      : Number(patient?.nombre_seances) || 0;

  return {
    episodes,
    activeEpisode,
    previousEpisodes,
    activeAppointments,
    activePerformedAppointments,
    activePerformedCount: activePerformedAppointments.length,
    activePrescribedCount,
    activePathologyName,
  };
}

/**
 * Reads existing `notes_antecedents` JSON (preserving exercises and painLogs)
 * and persists the updated `pathologies` array safely to Supabase.
 */
export async function savePathologiesToPatientNotes(
  patientId: string,
  pathologies: PatientPathologyEpisode[]
): Promise<{ success: boolean; notesPayload?: string; error?: string }> {
  try {
    const { data } = await supabase
      .from('patients')
      .select('notes_antecedents, follow_up_status, last_follow_up_date')
      .eq('id', patientId)
      .maybeSingle();

    const exercises = parseExercisesFromPatient(data?.notes_antecedents, patientId);
    const painLogs = parsePainLogsFromPatient(data || null, patientId);

    let extraFields: Record<string, any> = {};
    if (typeof data?.notes_antecedents === 'string' && data.notes_antecedents.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(data.notes_antecedents);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const { exercises: _ex, painLogs: _pl, pathologies: _pa, ...rest } = parsed;
          extraFields = rest;
        }
      } catch {}
    }

    const payload = JSON.stringify({
      ...extraFields,
      exercises,
      painLogs: painLogs.slice(0, 90),
      pathologies,
    });

    const { error } = await supabase
      .from('patients')
      .update({ notes_antecedents: payload })
      .eq('id', patientId);

    if (error) {
      return { success: false, error: error.message };
    }
    return { success: true, notesPayload: payload };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Erreur sauvegarde pathologies' };
  }
}

/**
 * Adds a new pathology episode for an existing ("ancien") patient, optionally archiving
 * their previous pathology, resetting the active session counter to 0/N, updating
 * `patients.pathologie` & `patients.nombre_seances`, and scheduling any initial new sessions.
 */
export async function addNewPathologyForPatient(params: {
  patient: any;
  existingAppointments: any[];
  existingTreatments: any[];
  newMotif: string;
  newNombreSeances: number;
  dateDebut: string;
  medecinPrescripteur?: string;
  archivePrevious?: boolean;
  canEditSessionCount: boolean;
  newSessions?: NewScheduledSessionInput[];
}): Promise<{
  success: boolean;
  error?: string;
  newEpisode?: PatientPathologyEpisode;
  updatedPathologies?: PatientPathologyEpisode[];
  createdAppointmentsCount?: number;
}> {
  const {
    patient,
    existingAppointments,
    existingTreatments,
    newMotif,
    newNombreSeances,
    dateDebut,
    medecinPrescripteur = '',
    archivePrevious = true,
    canEditSessionCount,
    newSessions = [],
  } = params;

  const trimmedMotif = newMotif.trim();
  if (!trimmedMotif) {
    return { success: false, error: 'Veuillez saisir le nom de la nouvelle pathologie.' };
  }

  const nowIso = new Date().toISOString();
  const effectiveDateDebut = dateDebut || getMoroccoTodayStr();
  const prescribedCount = canEditSessionCount
    ? Math.max(1, Number(newNombreSeances) || 1)
    : Number(newNombreSeances) > 0
    ? Number(newNombreSeances)
    : 10;

  // 1. Resolve current pathology episodes before adding the new one
  const currentEpisodes = resolvePatientPathologies(patient, existingTreatments);
  const nextEpisodes: PatientPathologyEpisode[] = [];

  for (const ep of currentEpisodes) {
    const epPerformedCount =
      typeof ep.archived_performed_count === 'number'
        ? ep.archived_performed_count
        : getAppointmentsForEpisode(existingAppointments, ep, currentEpisodes).filter(
            (a) => a.statut === 'Effectué' || a.statut === 'Impayé'
          ).length;

    const shouldArchive = archivePrevious && ep.statut === 'En cours';
    const nextStatus: 'En cours' | 'Terminé' = shouldArchive ? 'Terminé' : ep.statut;

    let finalId = ep.id;

    // Persist legacy ancient pathology into `treatments` table if possible (ignoring RLS block silently)
    if (ep.source === 'patient_legacy') {
      finalId = `legacy_${Date.now()}`;
      try {
        const { data: insertedLegacy } = await supabase
          .from('treatments')
          .insert([
            {
              patient_id: patient.id,
              motif: ep.motif,
              nombre_seances_prescrites: ep.nombre_seances_prescrites || epPerformedCount || 1,
              date_debut: ep.date_debut || null,
              medecin_prescripteur: ep.medecin_prescripteur || '',
              statut: nextStatus,
            },
          ])
          .select('id')
          .maybeSingle();
        if (insertedLegacy?.id) {
          finalId = String(insertedLegacy.id);
        }
      } catch {}
    } else if (shouldArchive && ep.source === 'treatments') {
      try {
        await supabase
          .from('treatments')
          .update({ statut: 'Terminé' })
          .eq('id', ep.id);
      } catch {}
    }

    nextEpisodes.push({
      ...ep,
      id: finalId,
      statut: nextStatus,
      archived_performed_count: nextStatus === 'Terminé' ? epPerformedCount : ep.archived_performed_count,
      source: ep.source === 'patient_legacy' ? 'notes_antecedents' : ep.source,
    });
  }

  // 2. Create the NEW pathology episode
  let newEpisodeId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `patho_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  let resolvedSource: PatientPathologyEpisode['source'] = 'notes_antecedents';

  try {
    const { data: insertedNew, error: trInsErr } = await supabase
      .from('treatments')
      .insert([
        {
          patient_id: patient.id,
          motif: trimmedMotif,
          nombre_seances_prescrites: prescribedCount,
          date_debut: effectiveDateDebut,
          medecin_prescripteur: medecinPrescripteur.trim(),
          statut: 'En cours',
        },
      ])
      .select('id, created_at')
      .maybeSingle();

    if (!trInsErr && insertedNew?.id) {
      newEpisodeId = String(insertedNew.id);
      resolvedSource = 'treatments';
    }
  } catch {}

  const newEpisode: PatientPathologyEpisode = {
    id: newEpisodeId,
    motif: trimmedMotif,
    nombre_seances_prescrites: prescribedCount,
    date_debut: effectiveDateDebut,
    started_at: nowIso,
    medecin_prescripteur: medecinPrescripteur.trim(),
    statut: 'En cours',
    created_at: nowIso,
    source: resolvedSource,
  };

  const finalEpisodes = [newEpisode, ...nextEpisodes];

  // 3. Persist pathologies array inside `patients.notes_antecedents` (guaranteed even if treatments RLS blocks)
  const notesRes = await savePathologiesToPatientNotes(patient.id, finalEpisodes);
  if (!notesRes.success) {
    return { success: false, error: notesRes.error || 'Impossible de sauvegarder la pathologie.' };
  }

  // 4. Update `patients.pathologie` & `patients.nombre_seances` for global consistency
  const patientUpdate: Record<string, any> = {
    pathologie: trimmedMotif,
  };
  if (canEditSessionCount || !patient?.nombre_seances) {
    patientUpdate.nombre_seances = prescribedCount;
  }

  const { error: patErr } = await supabase
    .from('patients')
    .update(patientUpdate)
    .eq('id', patient.id);

  if (patErr) {
    return { success: false, error: patErr.message };
  }

  // 5. Optionally insert any scheduled new appointments linked specifically to this new pathology
  let createdAppointmentsCount = 0;
  const validSessions = (newSessions || []).filter((s) => s.date && s.time);

  if (validSessions.length > 0) {
    const rowsToInsert = validSessions.map((s) => ({
      patient_id: patient.id,
      therapist_id: null,
      date_heure: toClinicIsoString(s.date, s.time),
      duree: s.duree || 30,
      statut: s.statut || 'Confirmé',
      notes_seance: buildAppointmentNoteWithMetadata({
        text: (s.motif || 'Séance de Suivi').trim(),
        therapistId: s.therapistId || null,
        pathologyId: newEpisode.id,
      }),
    }));

    const { error: apptErr } = await supabase.from('appointments').insert(rowsToInsert);
    if (apptErr) {
      return {
        success: true,
        newEpisode,
        updatedPathologies: finalEpisodes,
        createdAppointmentsCount: 0,
        error: `Pathologie enregistrée, mais erreur lors de l'ajout des séances : ${apptErr.message}`,
      };
    }
    createdAppointmentsCount = rowsToInsert.length;
  }

  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(
        new CustomEvent('reforme_pathology_updated', {
          detail: { patientId: patient.id, pathology: newEpisode },
        })
      );
    } catch {}
  }

  return {
    success: true,
    newEpisode,
    updatedPathologies: finalEpisodes,
    createdAppointmentsCount,
  };
}
