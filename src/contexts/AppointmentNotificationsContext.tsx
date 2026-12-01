import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { supabase } from '../lib/supabaseClient';
import { playNotificationChime } from '../lib/audio';
import { toClinicIsoString, parseClinicDate } from '../lib/timeUtils';
import { sendPatientNotification } from '../lib/patientNotificationsService';
import {
  showServiceWorkerNotification,
  syncExistingStaffPushSubscription,
  syncPatientBackgroundReminders,
} from '../lib/pwaServiceWorker';
import { shouldRunFocusRefetch } from '../lib/queryCache';
import { invalidateClinicDatasets } from '../lib/clinicDataCache';

export interface AppointmentRequest {
  id: string;
  patient_id: string;
  patient_name: string;
  patient_phone: string;
  patient_email?: string;
  date_heure: string;
  statut: string;
  type: 'nouveau_rdv' | 'changement_rdv';
  requested_date?: string;
  requested_time?: string;
  motif?: string;
  notes_seance: string;
  created_at: string;
}

interface AppointmentNotificationsContextType {
  requests: AppointmentRequest[];
  pendingCount: number;
  loading: boolean;
  soundEnabled: boolean;
  setSoundEnabled: (enabled: boolean) => void;
  refreshRequests: () => Promise<void>;
  approveRequest: (request: AppointmentRequest) => Promise<boolean>;
  rejectRequest: (request: AppointmentRequest) => Promise<boolean>;
  latestNotification: AppointmentRequest | null;
  clearLatestNotification: () => void;
  actionError: string | null;
  clearActionError: () => void;
}

const AppointmentNotificationsContext = createContext<AppointmentNotificationsContextType | undefined>(undefined);

export function AppointmentNotificationsProvider({ children }: { children: React.ReactNode }) {
  const [requests, setRequests] = useState<AppointmentRequest[]>([]);
  const [loading, setLoading] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [latestNotification, setLatestNotification] = useState<AppointmentRequest | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  
  const prevCountRef = useRef<number>(0);
  const isInitialLoad = useRef<boolean>(true);

  const fetchRequests = useCallback(async () => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return;
    }

    try {
      // Fetch appointments with embedded patient details in a single relational join query
      let apptData: any[] | null = null;
      let apptError: any = null;

      const joinedRes = await supabase
        .from('appointments')
        .select('id, patient_id, date_heure, statut, notes_seance, created_at, patients(id, nom, prenom, telephone, email)')
        .or('statut.eq.En attente,notes_seance.ilike.%DEMANDE%,notes_seance.ilike.%REPORT%')
        .order('created_at', { ascending: false })
        .range(0, 99);

      if (joinedRes.error) {
        const plainRes = await supabase
          .from('appointments')
          .select('id, patient_id, date_heure, statut, notes_seance, created_at')
          .or('statut.eq.En attente,notes_seance.ilike.%DEMANDE%,notes_seance.ilike.%REPORT%')
          .order('created_at', { ascending: false })
          .range(0, 99);
        apptData = plainRes.data;
        apptError = plainRes.error;
      } else {
        apptData = joinedRes.data;
      }

      if (apptError) {
        console.warn('Avertissement chargement demandes:', apptError.message);
        return;
      }

      if (!apptData || apptData.length === 0) {
        setRequests([]);
        prevCountRef.current = 0;
        isInitialLoad.current = false;
        return;
      }

      // Filter only those that are genuinely pending (statut is 'En attente' or contains active demand tags and not completed/cancelled)
      const pendingAppointments = apptData.filter(a => {
        if (a.statut === 'Effectué' || a.statut === 'Annulé') return false;
        if (a.statut === 'En attente') return true;
        const notes = (a.notes_seance || '').toUpperCase();
        return notes.includes('[DEMANDE_RDV]') || notes.includes('[DEMANDE EN LIGNE]') || notes.includes('[DEMANDE_REPORT]');
      });

      if (pendingAppointments.length === 0) {
        setRequests([]);
        prevCountRef.current = 0;
        isInitialLoad.current = false;
        return;
      }

      // Fallback patient lookup only for rows where embedded relation was absent
      const missingPatientIds = [
        ...new Set(
          pendingAppointments
            .filter((a) => !a.patients)
            .map((a) => a.patient_id)
            .filter(Boolean)
        ),
      ];
      const patientMap = new Map<string, any>();
      if (missingPatientIds.length > 0) {
        const { data: patientsData } = await supabase
          .from('patients')
          .select('id, nom, prenom, telephone, email')
          .in('id', missingPatientIds);
        for (const p of patientsData || []) {
          patientMap.set(p.id, p);
        }
      }

      // Map into structured requests
      const parsedRequests: AppointmentRequest[] = pendingAppointments.map(app => {
        const embeddedPatient = Array.isArray(app.patients) ? app.patients[0] : app.patients;
        const patient = embeddedPatient || patientMap.get(app.patient_id);
        const notes = app.notes_seance || '';
        const isChange = notes.includes('[DEMANDE_REPORT]') || notes.toUpperCase().includes('REPORT');

        let requestedDate = '';
        let requestedTime = '';
        let motif = '';

        if (isChange) {
          // Parse report details: e.g. [DEMANDE_REPORT] Date souhaitée: 2026-09-25 à 15:00 | Motif: Raison
          const dateMatch = notes.match(/Date souhaitée:\s*([^\s|]+)\s*(?:à|a)?\s*([^\s|]+)?/i);
          if (dateMatch) {
            requestedDate = dateMatch[1] || '';
            requestedTime = dateMatch[2] || '';
          }
          const motifMatch = notes.match(/Motif:\s*([^|]+)/i);
          motif = motifMatch ? motifMatch[1].trim() : notes.replace(/\[.*?\]/g, '').trim();
        } else {
          // Parse new appointment request
          const motifMatch = notes.match(/Motif:\s*(.*)/i);
          motif = motifMatch ? motifMatch[1].trim() : notes.replace(/\[.*?\]/g, '').trim();
        }

        return {
          id: app.id,
          patient_id: app.patient_id,
          patient_name: patient ? `${patient.prenom} ${patient.nom}` : 'Patient non identifié',
          patient_phone: patient?.telephone || '',
          patient_email: patient?.email || '',
          date_heure: app.date_heure,
          statut: app.statut,
          type: isChange ? 'changement_rdv' : 'nouveau_rdv',
          requested_date: requestedDate,
          requested_time: requestedTime,
          motif: motif || (isChange ? 'Changement d’horaire demandé' : 'Consultation'),
          notes_seance: notes,
          created_at: app.created_at || app.date_heure
        };
      });

      // Sort by creation time (most recent first)
      parsedRequests.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

      // Trigger notification if new request arrived
      if (!isInitialLoad.current && parsedRequests.length > prevCountRef.current) {
        const newest = parsedRequests[0];
        setLatestNotification(newest);
        if (soundEnabled) {
          playNotificationChime();
        }
        if (typeof window !== 'undefined' && 'Notification' in window && window.Notification.permission === 'granted') {
          const title = newest.type === 'changement_rdv' ? 'Demande de report de RDV' : 'Nouvelle demande de RDV';
          const body =
            newest.type === 'changement_rdv'
              ? `${newest.patient_name} souhaite reporter son RDV${newest.requested_date ? ` au ${newest.requested_date}` : ''}.`
              : `${newest.patient_name} demande un RDV pour le ${parseClinicDate(newest.date_heure).toLocaleDateString('fr-FR')} à ${parseClinicDate(newest.date_heure).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}.`;
          void showServiceWorkerNotification(title, body, `staff-req-${newest.id}`, '/#agenda');
        }
      }

      prevCountRef.current = parsedRequests.length;
      isInitialLoad.current = false;
      setRequests(parsedRequests);
    } catch (err) {
      console.warn('Avertissement réseau dans fetchRequests:', err);
    }
  }, [soundEnabled]);

  useEffect(() => {
    if (shouldRunFocusRefetch('push:staff_sync', 300_000)) {
      void syncExistingStaffPushSubscription();
    }
  }, []);

  useEffect(() => {
    fetchRequests();

    // Poll every 45 seconds when tab is visible
    const interval = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) {
        fetchRequests();
      }
    }, 45000);

    const handleVisibilityOrOnline = () => {
      if (
        (typeof document === 'undefined' || !document.hidden) &&
        shouldRunFocusRefetch('notif_requests:poll', 20_000)
      ) {
        fetchRequests();
      }
    };

    window.addEventListener('online', handleVisibilityOrOnline);
    document.addEventListener('visibilitychange', handleVisibilityOrOnline);

    return () => {
      clearInterval(interval);
      window.removeEventListener('online', handleVisibilityOrOnline);
      document.removeEventListener('visibilitychange', handleVisibilityOrOnline);
    };
  }, [fetchRequests]);

  const refreshRequests = async () => {
    setLoading(true);
    await fetchRequests();
    setLoading(false);
  };

  const approveRequest = async (request: AppointmentRequest): Promise<boolean> => {
    setActionError(null);
    try {
      const updatePayload: any = {
        statut: 'Programmé'
      };

      if (request.type === 'changement_rdv' && request.requested_date) {
        const newDateStr = request.requested_date.trim();
        const rawTime = (request.requested_time || '10:00').trim();
        const hm = rawTime.slice(0, 5);
        updatePayload.date_heure = /^\d{4}-\d{2}-\d{2}$/.test(newDateStr)
          ? toClinicIsoString(newDateStr, /^\d{2}:\d{2}$/.test(hm) ? hm : '10:00')
          : `${newDateStr}T${rawTime.length === 5 ? rawTime + ':00' : rawTime}`;
        updatePayload.notes_seance = `Report validé le ${new Date().toLocaleDateString('fr-FR')} - ${request.motif || 'Séance de suivi'}`;
      } else {
        updatePayload.notes_seance = `Confirmé par le secrétariat - ${request.motif || 'Consultation'}`;
      }

      const { error } = await supabase
        .from('appointments')
        .update(updatePayload)
        .eq('id', request.id);

      if (error) throw error;

      invalidateClinicDatasets('appointments', 'patients');

      // Update local state immediately
      setRequests(prev => prev.filter(r => r.id !== request.id));
      prevCountRef.current = Math.max(0, prevCountRef.current - 1);

      // Push notification to patient & sync background reminders (non-blocking)
      const confirmedIso = updatePayload.date_heure || request.date_heure;
      const confirmedDate = parseClinicDate(confirmedIso);
      const dateStr = !isNaN(confirmedDate.getTime())
        ? confirmedDate.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })
        : '';
      const timeStr = !isNaN(confirmedDate.getTime())
        ? confirmedDate.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
        : '';

      void sendPatientNotification({
        patientId: request.patient_id,
        patientTelephone: request.patient_phone,
        type: 'rdv_reminder',
        title: request.type === 'changement_rdv' ? 'Report de RDV validé ✓' : 'Rendez-vous confirmé ✓',
        message: dateStr
          ? `Votre séance au Centre ReForme est confirmée pour le ${dateStr} à ${timeStr}.`
          : 'Votre demande de rendez-vous a été confirmée par le secrétariat.',
        createdBy: 'Secrétariat ReForme',
        appointmentId: request.id,
        appointmentDate: confirmedIso,
      });

      void supabase
        .from('appointments')
        .select('id, date_heure, statut, notes_seance')
        .eq('patient_id', request.patient_id)
        .neq('statut', 'Annulé')
        .neq('statut', 'Effectué')
        .then(({ data: appts }) => {
          if (appts) {
            void syncPatientBackgroundReminders({
              patientId: request.patient_id,
              patientName: request.patient_name,
              appointments: appts.map((a: any) => ({
                id: a.id,
                date_heure: a.date_heure,
                statut: a.statut,
                motif: a.notes_seance,
              })),
            });
          }
        });

      return true;
    } catch (err: any) {
      console.error('Erreur lors de l’approbation de la demande:', err.message);
      setActionError("Erreur lors de l'approbation : " + (err.message || 'Erreur réseau'));
      return false;
    }
  };

  const rejectRequest = async (request: AppointmentRequest): Promise<boolean> => {
    setActionError(null);
    try {
      const { error } = await supabase
        .from('appointments')
        .update({
          statut: 'Annulé',
          notes_seance: `Demande refusée / annulée par le secrétariat - ${request.motif || ''}`
        })
        .eq('id', request.id);

      if (error) throw error;

      invalidateClinicDatasets('appointments', 'patients');

      setRequests(prev => prev.filter(r => r.id !== request.id));
      prevCountRef.current = Math.max(0, prevCountRef.current - 1);

      void sendPatientNotification({
        patientId: request.patient_id,
        patientTelephone: request.patient_phone,
        type: 'general',
        title: 'Mise à jour de votre demande de RDV',
        message: 'Le créneau demandé n’est malheureusement pas disponible. Contactez le secrétariat ou proposez un autre horaire.',
        createdBy: 'Secrétariat ReForme',
        appointmentId: request.id,
      });

      void supabase
        .from('appointments')
        .select('id, date_heure, statut, notes_seance')
        .eq('patient_id', request.patient_id)
        .neq('statut', 'Annulé')
        .neq('statut', 'Effectué')
        .then(({ data: appts }) => {
          if (appts) {
            void syncPatientBackgroundReminders({
              patientId: request.patient_id,
              patientName: request.patient_name,
              appointments: appts.map((a: any) => ({
                id: a.id,
                date_heure: a.date_heure,
                statut: a.statut,
                motif: a.notes_seance,
              })),
            });
          }
        });

      return true;
    } catch (err: any) {
      console.error('Erreur lors du refus de la demande:', err.message);
      setActionError("Erreur lors de l'annulation : " + (err.message || 'Erreur réseau'));
      return false;
    }
  };

  const clearLatestNotification = () => {
    setLatestNotification(null);
  };

  const clearActionError = () => {
    setActionError(null);
  };

  return (
    <AppointmentNotificationsContext.Provider
      value={{
        requests,
        pendingCount: requests.length,
        loading,
        soundEnabled,
        setSoundEnabled,
        refreshRequests,
        approveRequest,
        rejectRequest,
        latestNotification,
        clearLatestNotification,
        actionError,
        clearActionError
      }}
    >
      {children}
    </AppointmentNotificationsContext.Provider>
  );
}

export function useAppointmentNotifications() {
  const context = useContext(AppointmentNotificationsContext);
  if (!context) {
    throw new Error('useAppointmentNotifications must be used within an AppointmentNotificationsProvider');
  }
  return context;
}
