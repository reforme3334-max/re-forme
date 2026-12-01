import React, { useState, useEffect } from 'react';
import { supabase, supabaseUrl, supabaseAnonKey, clearStoredAuthSession } from '../lib/supabaseClient';
import { LogOut, AlertCircle, Calendar, Clock, CheckCircle, CreditCard, Activity, User, Key, FileText, Settings, Phone, MessageCircle, Plus, Download, Camera, Upload, Trash2, Image as ImageIcon, Play, HeartPulse, ExternalLink, CheckCircle2, ChevronRight, Trophy, ShieldCheck, Bell, BellRing, Sparkles, CalendarPlus, X, Check, Home } from 'lucide-react';
import { Card, CardContent } from '../components/ui/card';
import { Button } from '../components/ui/button';
import { ReviewSection } from '../components/reviews/ReviewSection';
import { Modal } from '../components/ui/modal';
import { PainEvolutionChart } from '../components/patients/PainEvolutionChart';
import { parseExercisesFromPatient, parsePainLogsFromPatient, savePainLogsForPatient, extractPainDayKey, ExerciseItem, PainLogItem } from '../lib/exercisesService';
import { getMoroccoNow, getMoroccoTodayStr, parseClinicDate, toClinicIsoString } from '../lib/timeUtils';
import { parsePatientMutuelle, serializeAtcdWithMutuelle } from '../lib/mutuelleUtils';
import { sanitizeBillings, formatMoney, sumMoney, isUnpaidBillingStatus, isPaidBillingStatus, getBillDate, fetchAllRows } from '../lib/financeUtils';
import {
  isPatientSyntheticEmail,
  extractPhoneFromPatientAuthEmail,
  normalizePatientPhone,
  parsePatientProfileAuthMeta,
  provisionOrResetPatientAccess,
} from '../lib/patientAuthUtils';
import {
  fetchDocumentTemplates,
  getCachedDocumentTemplates,
  fetchCustomInvoiceRefs,
  getCachedCustomInvoiceRefs,
  getBillingDisplayReference,
  exportPatientReceiptPDF,
} from '../lib/documentTemplates';
import {
  parseAppointmentNoteMetadata,
  buildAppointmentNoteWithMetadata,
  getActivePathologySummary,
} from '../lib/pathologyUtils';
import {
  parsePatientNotifications,
  markPatientNotificationRead,
  downloadRdvCalendarIcs,
  triggerBrowserNotificationIfAllowed,
  PatientNotificationItem,
} from '../lib/patientNotificationsService';
import { PWAInstallButton } from '../components/pwa/PWAInstallButton';
import {
  ensurePushSubscription,
  syncExistingPushSubscription,
  notifyStaffViaPush,
  syncPatientBackgroundReminders,
  getPushSubscriptionDiagnostics,
} from '../lib/pwaServiceWorker';
import { resolveOrBindCollaboratorSession, isPrimaryAdminEmail } from '../lib/teamUtils';
import { isClubSyntheticEmail, isClubProfile } from '../lib/clubPortalUtils';
import {
  painLogInputSchema,
  appointmentRequestSchema,
  patientSelfProfileSchema,
  passwordChangeSchema,
  formatZodError,
} from '../lib/validationSchemas';

export function PatientPortal() {
  const [patient, setPatient] = useState<any>(null);
  const [appointments, setAppointments] = useState<any[]>([]);
  const [billings, setBillings] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Navigation
  const [activeTab, setActiveTab] = useState('accueil');

  // Password Change State
  const [isPasswordModalOpen, setIsPasswordModalOpen] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordLoading, setPasswordLoading] = useState(false);
  const [passwordMessage, setPasswordMessage] = useState({ type: '', text: '' });

  // Appointment Request State
  const [isApptModalOpen, setIsApptModalOpen] = useState(false);
  const [apptDate, setApptDate] = useState('');
  const [apptTime, setApptTime] = useState('');
  const [apptMotif, setApptMotif] = useState('');
  const [apptLoading, setApptLoading] = useState(false);
  const [apptMessage, setApptMessage] = useState({ type: '', text: '' });

  // Reschedule / Change Appointment State
  const [rescheduleModalOpen, setRescheduleModalOpen] = useState(false);
  const [selectedApptToReschedule, setSelectedApptToReschedule] = useState<any>(null);
  const [newRescheduleDate, setNewRescheduleDate] = useState('');
  const [newRescheduleTime, setNewRescheduleTime] = useState('');
  const [rescheduleMotif, setRescheduleMotif] = useState('');
  const [rescheduleLoading, setRescheduleLoading] = useState(false);
  const [rescheduleMessage, setRescheduleMessage] = useState({ type: '', text: '' });

  // Profile Edit State
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);
  const [profileForm, setProfileForm] = useState({
    telephone: '',
    email: '',
    adresse: '',
    pathologie: '',
    atcd: ''
  });
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileMessage, setProfileMessage] = useState({ type: '', text: '' });

 
  // Local Documents State (simulated)
  
  
  // Daily Pain Evaluation State (Échelle EVA 1-10)
  const [painLevel, setPainLevel] = useState<number>(3);
  const [painNote, setPainNote] = useState<string>('');
  const [painLogs, setPainLogs] = useState<PainLogItem[]>([]);
  const [painSaving, setPainSaving] = useState(false);
  const [painSuccessMsg, setPainSuccessMsg] = useState('');
  const [showPainHistory, setShowPainHistory] = useState(true);
  const [painViewMode, setPainViewMode] = useState<'chart' | 'list'>('chart');

  const [exercises, setExercises] = useState<ExerciseItem[]>([]);
  const [localDocs, setLocalDocs] = useState<any[]>([]);
  const [isStaffPreview, setIsStaffPreview] = useState(false);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  // Patient Notifications & Reminders State
  const [clinicNotifications, setClinicNotifications] = useState<PatientNotificationItem[]>([]);
  const [isNotifOpen, setIsNotifOpen] = useState(false);
  const [evaDismissedToday, setEvaDismissedToday] = useState<boolean>(() => {
    try {
      return localStorage.getItem(`reforme_eva_banner_dismissed_${getMoroccoTodayStr()}`) === '1';
    } catch {
      return false;
    }
  });
  const [evaHighlight, setEvaHighlight] = useState(false);
  const [browserNotifPermission, setBrowserNotifPermission] = useState<string>(() => {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      return window.Notification.permission;
    }
    return 'unsupported';
  });
  const [pushServerSynced, setPushServerSynced] = useState(false);
  const [pushActivating, setPushActivating] = useState(false);
  const [pushFeedback, setPushFeedback] = useState('');
  const [pushDiag] = useState(() => getPushSubscriptionDiagnostics());
  const evaSectionRef = React.useRef<HTMLElement>(null);
  const notifDropdownRef = React.useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetchPatientData(false);

    // Auto-refresh when tab gains focus so new exercises / notifications added by the kiné appear immediately
    const handleFocus = () => fetchPatientData(true);
    const handleNotifEvent = () => fetchPatientData(true);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('reforme_patient_notif_updated', handleNotifEvent);

    // Background sync every 20 seconds
    const interval = setInterval(() => {
      fetchPatientData(true);
    }, 20000);

    return () => {
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('reforme_patient_notif_updated', handleNotifEvent);
      clearInterval(interval);
    };
  }, []);

  // Close notification dropdown on outside click
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (notifDropdownRef.current && !notifDropdownRef.current.contains(event.target as Node)) {
        setIsNotifOpen(false);
      }
    };
    if (isNotifOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isNotifOpen]);

  // Realtime listener for live notifications & appointment changes
  useEffect(() => {
    if (!patient?.id) return;
    const channel = supabase
      .channel(`patient-portal-live-${patient.id}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'patients', filter: `id=eq.${patient.id}` },
        () => fetchPatientData(true)
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'appointments', filter: `patient_id=eq.${patient.id}` },
        () => fetchPatientData(true)
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [patient?.id]);

  // Automatically sync push subscription to the backend when notifications are already permitted
  useEffect(() => {
    if (!patient?.id || isStaffPreview) return;
    if (browserNotifPermission !== 'granted') return;
    void syncExistingPushSubscription(patient.id).then((res) => {
      setPushServerSynced(Boolean(res.serverSynced));
    });
  }, [patient?.id, isStaffPreview, browserNotifPermission]);

  // Trigger native browser notification (once per day) inside useEffect instead of render
  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      browserNotifPermission !== 'granted' ||
      isStaffPreview ||
      !patient?.id
    ) {
      return;
    }

    const nowTime = getMoroccoNow();
    const dayStr = getMoroccoTodayStr();
    const todayStart = new Date(nowTime.getFullYear(), nowTime.getMonth(), nowTime.getDate());

    const nextUpcoming = appointments
      .filter(
        (a) =>
          parseClinicDate(a.date_heure) > nowTime &&
          a.statut !== 'Annulé' &&
          a.statut !== 'En attente' &&
          !a.notes_seance?.includes('[DEMANDE')
      )
      .sort((a, b) => parseClinicDate(a.date_heure).getTime() - parseClinicDate(b.date_heure).getTime())[0];

    if (nextUpcoming) {
      const apptDateObj = parseClinicDate(nextUpcoming.date_heure);
      const apptStart = new Date(apptDateObj.getFullYear(), apptDateObj.getMonth(), apptDateObj.getDate());
      const diffDays = Math.round((apptStart.getTime() - todayStart.getTime()) / (1000 * 60 * 60 * 24));
      if (diffDays <= 1) {
        const timeLabel = apptDateObj.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
        const fullDateLabel = apptDateObj.toLocaleDateString('fr-FR', {
          weekday: 'long',
          day: 'numeric',
          month: 'long',
        });
        const badgeLabel = diffDays === 0 ? `Aujourd'hui à ${timeLabel}` : `Demain à ${timeLabel}`;
        triggerBrowserNotificationIfAllowed(
          `Rappel RDV — ${badgeLabel}`,
          `Séance au Centre ReForme le ${fullDateLabel} à ${timeLabel}.`,
          `rdv_${patient.id}_${nextUpcoming.id}_${dayStr}`
        );
      }
    }

    const loggedToday = painLogs.some((p) => extractPainDayKey(p.date) === dayStr);
    if (!loggedToday) {
      triggerBrowserNotificationIfAllowed(
        'Suivi douleur EVA du jour',
        'Prenez 10 secondes pour noter votre niveau de douleur (1 à 10) sur votre Espace Patient.',
        `eva_${patient.id}_${dayStr}`
      );
    }

    const unreadClinic = clinicNotifications.filter((n) => !n.readAt);
    if (unreadClinic.length > 0) {
      const latestUnread = unreadClinic[0];
      triggerBrowserNotificationIfAllowed(
        latestUnread.title,
        latestUnread.message,
        `clinic_${latestUnread.id}`
      );
    }
  }, [patient?.id, appointments, painLogs, clinicNotifications, browserNotifPermission, isStaffPreview]);

  const fetchPatientData = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        window.location.hash = 'login';
        return;
      }

      const userEmail = session.user.email || '';
      const safeCols = 'id, nom, prenom, telephone, email, date_naissance, cin, adresse, pathologie, nombre_seances, atcd, forfait_seances, has_access, last_follow_up_date, follow_up_status, notes_antecedents, created_at';
      const fallbackCols = 'id, nom, prenom, telephone, email, date_naissance, cin, adresse, pathologie, nombre_seances, atcd, forfait_seances, has_access, last_follow_up_date, follow_up_status, created_at';

      let patientDataList: any[] | null = null;
      let fetchError: any = null;
      let explicitBoundPatientId = '';

      if (isPatientSyntheticEmail(userEmail)) {
        setIsStaffPreview(false);

        // 1. Check if this auth user is explicitly linked to a specific patient_id in `profiles` or `sessionStorage`
        try {
          const { data: ownProfile } = await supabase
            .from('profiles')
            .select('id, role, permissions, created_at')
            .eq('id', session.user.id)
            .maybeSingle();
          const meta = parsePatientProfileAuthMeta(ownProfile);
          if (meta?.patientId) {
            explicitBoundPatientId = meta.patientId;
          }
        } catch {
          // Ignore non-blocking profile metadata lookup error
        }

        if (!explicitBoundPatientId) {
          try {
            explicitBoundPatientId = sessionStorage.getItem('reforme_portal_patient_id') || '';
          } catch {}
        }

        // 2. Extract canonical phone (stripping any `.v<token>` password-reset suffix)
        const canonicalPhone = extractPhoneFromPatientAuthEmail(userEmail);
        const tail = canonicalPhone.slice(-8);
        const validTail = tail.length === 8 && !/^0+$/.test(tail);

        const matchedIds = new Set<string>();
        if (explicitBoundPatientId) {
          matchedIds.add(explicitBoundPatientId);
        }

        if (canonicalPhone) {
          try {
            let candidatePhones: any[] | null = null;
            if (validTail) {
              const { data: tailRows } = await supabase
                .from('patients')
                .select('id, telephone')
                .ilike('telephone', `%${tail}`)
                .limit(20);
              if (tailRows && tailRows.length > 0) {
                candidatePhones = tailRows;
              }
            }
            if (!candidatePhones) {
              candidatePhones = await fetchAllRows('patients', 'id, telephone');
            }
            for (const row of candidatePhones || []) {
              const rowNorm = normalizePatientPhone(row.telephone || '');
              if (!rowNorm) continue;
              if (rowNorm === canonicalPhone || (validTail && rowNorm.slice(-8) === tail)) {
                matchedIds.add(row.id);
              }
            }
          } catch {
            // Fallback to direct query below
          }
        }

        let res;
        if (matchedIds.size > 0) {
          res = await supabase
            .from('patients')
            .select(safeCols)
            .in('id', Array.from(matchedIds))
            .order('created_at', { ascending: false });
          if (res.error) {
            res = await supabase
              .from('patients')
              .select(fallbackCols)
              .in('id', Array.from(matchedIds));
          }
        } else {
          res = await supabase
            .from('patients')
            .select(safeCols)
            .ilike('telephone', `%${canonicalPhone}%`)
            .order('created_at', { ascending: false });
          if (res.error) {
            res = await supabase
              .from('patients')
              .select(fallbackCols)
              .ilike('telephone', `%${canonicalPhone}%`);
          }
        }

        patientDataList = res.data;
        fetchError = res.error;
      } else {
        // Check if user is a patient with a standard email or verified clinic staff previewing a patient's portal
        const res = await supabase.from('patients').select(safeCols).ilike('email', userEmail.trim());
        if (!res.error && res.data && res.data.length > 0 && !isPrimaryAdminEmail(userEmail)) {
          patientDataList = res.data;
          setIsStaffPreview(false);
        } else {
          const staffProf = await resolveOrBindCollaboratorSession(supabase, {
            id: session.user.id,
            email: userEmail,
          });
          const isAuthorizedClinicStaff =
            !staffProf?.__blocked &&
            !isClubSyntheticEmail(userEmail) &&
            !isClubProfile(staffProf) &&
            (isPrimaryAdminEmail(userEmail) ||
              ['admin', 'therapeute', 'secretaire'].includes(staffProf?.role || ''));

          if (!isAuthorizedClinicStaff) {
            if (!res.error && res.data && res.data.length > 0) {
              patientDataList = res.data;
              setIsStaffPreview(false);
            } else {
              setIsStaffPreview(false);
              setError('Accès non autorisé à ce portail patient.');
              setLoading(false);
              return;
            }
          } else {
            setIsStaffPreview(true);
            let previewId: string | null = null;
            try {
              previewId = localStorage.getItem('reforme_preview_patient_id');
            } catch {}

            if (previewId) {
              const pRes = await supabase.from('patients').select(safeCols).eq('id', previewId);
              if (!pRes.error && pRes.data && pRes.data.length > 0) {
                patientDataList = pRes.data;
              }
            }

            if (!patientDataList || patientDataList.length === 0) {
              const withExRes = await supabase
                .from('patients')
                .select(safeCols)
                .not('notes_antecedents', 'is', null)
                .limit(1);
              if (!withExRes.error && withExRes.data && withExRes.data.length > 0) {
                patientDataList = withExRes.data;
              } else {
                const anyRes = await supabase.from('patients').select(safeCols).limit(1);
                patientDataList = anyRes.data;
              }
            }
          }
        }
      }

      if (fetchError || !patientDataList || patientDataList.length === 0) {
        setError('Aucun dossier patient trouvé pour cet identifiant.');
        setLoading(false);
        return;
      }

      // Prefer explicit bound patient_id first, then record with exercises, then has_access = true
      const patientData =
        (explicitBoundPatientId
          ? patientDataList.find((p: any) => p.id === explicitBoundPatientId)
          : null) ||
        patientDataList.find((p: any) => p.notes_antecedents && String(p.notes_antecedents).trim().length > 2) ||
        patientDataList.find((p: any) => p.has_access) ||
        patientDataList[0];

      setPatient(patientData);

      // Compute all IDs belonging to this exact person (handles duplicate cards without mixing family members sharing a phone)
      const normName = (v: any) => String(v || '').trim().toLowerCase();
      const primaryNom = normName(patientData.nom);
      const primaryPrenom = normName(patientData.prenom);
      const samePersonRows =
        primaryNom || primaryPrenom
          ? patientDataList.filter(
              (p: any) =>
                p.id === patientData.id ||
                (normName(p.nom) === primaryNom && normName(p.prenom) === primaryPrenom)
            )
          : [patientData];
      const samePersonIds = Array.from(new Set(samePersonRows.map((p: any) => p.id)));

      // 1. Load documents
      try {
        const storedDocs = localStorage.getItem(`reforme_docs_${patientData.id}`);
        if (storedDocs) {
          setLocalDocs(JSON.parse(storedDocs));
        }
      } catch(e) { console.warn('Erreur lecture docs', e); }

      // 2. Load exercises from matching rows for this patient + localStorage
      try {
        const loadedExercises = parseExercisesFromPatient(samePersonRows, patientData.id);
        setExercises(loadedExercises);
      } catch(e) { console.warn('Erreur lecture exercices', e); }

      // 3. Load full pain evaluations history from Supabase + localStorage
      try {
        const loadedPainLogs = parsePainLogsFromPatient(samePersonRows, patientData.id);
        setPainLogs(loadedPainLogs);

        const todayStr = getMoroccoTodayStr();
        const todayLog = loadedPainLogs.find((p) => extractPainDayKey(p.date) === todayStr);
        if (todayLog && !silent) {
          setPainLevel(todayLog.score);
          setPainNote(todayLog.note || '');
        }
      } catch (err) {
        console.error('Erreur chargement douleur:', err);
      }

      // 4. Load clinic-sent notifications (EVA encouragement & RDV reminders)
      try {
        const loadedNotifs = parsePatientNotifications(samePersonRows, patientData.id);
        setClinicNotifications(loadedNotifs);
      } catch (err) {
        console.warn('Erreur chargement notifications patient:', err);
      }

      const parsedMut = parsePatientMutuelle(patientData);
      setProfileForm({
        telephone: patientData.telephone || '',
        email: patientData.email || '',
        adresse: patientData.adresse || '',
        pathologie: patientData.pathologie || '',
        atcd: parsedMut.cleanAtcd || ''
      });
      
      const [{ data: appts }, { data: bills }] = await Promise.all([
        supabase
          .from('appointments')
          .select('id, patient_id, therapist_id, date_heure, duree, statut, notes_seance, created_at')
          .in('patient_id', samePersonIds)
          .order('date_heure', { ascending: true })
          .range(0, 199),
        supabase
          .from('billings')
          .select('id, patient_id, appointment_id, montant, type_paiement, statut, date_facturation')
          .in('patient_id', samePersonIds)
          .order('date_facturation', { ascending: false })
          .range(0, 199),
      ]);

      let loadedAppts: any[] = [];
      if (appts) {
        loadedAppts = appts.map((app: any) => {
          const meta = parseAppointmentNoteMetadata(app.notes_seance);
          return {
            ...app,
            therapist_id: meta.therapistId || app.therapist_id,
            pathology_id: meta.pathologyId,
            notes_seance: meta.cleanText,
          };
        });
        setAppointments(loadedAppts);
      }

      if (bills) setBillings(sanitizeBillings(bills, loadedAppts));

      // Sync patient's upcoming appointments & EVA status with backend background scheduler
      try {
        const dayStr = getMoroccoTodayStr();
        const loadedLogs = parsePainLogsFromPatient(samePersonRows, patientData.id);
        const loggedEvaToday = loadedLogs.some((p) => extractPainDayKey(p.date) === dayStr);
        void syncPatientBackgroundReminders({
          patientId: patientData.id,
          patientName: `${patientData.prenom || ''} ${patientData.nom || ''}`.trim() || 'Patient',
          evaLoggedDate: loggedEvaToday ? dayStr : undefined,
          appointments: loadedAppts
            .filter((a: any) => a.statut !== 'Annulé' && a.statut !== 'Effectué')
            .map((a: any) => ({
              id: a.id,
              date_heure: a.date_heure,
              statut: a.statut,
              motif: a.notes_seance,
            })),
        });
      } catch {
        // Non-blocking sync
      }

    } catch (err) {
      console.error(err);
      setError('Erreur lors du chargement des données.');
    } finally {
      setLoading(false);
    }
  };

  
  const getPainDetails = (score: number) => {
    if (score <= 2) return { 
      label: 'Douleur très légère', 
      desc: 'Inconfort minime ou quasi inexistant, aucune gêne dans vos gestes.', 
      badgeBg: 'bg-emerald-50 text-emerald-700 border-emerald-200', 
      btnActive: 'bg-emerald-500 text-white shadow-md shadow-emerald-500/20 border-emerald-500', 
      dotColor: 'bg-emerald-500',
      emoji: '😊' 
    };
    if (score <= 4) return { 
      label: 'Douleur légère à modérée', 
      desc: 'Supportable, sensation présente lors de certains mouvements.', 
      badgeBg: 'bg-lime-50 text-lime-800 border-lime-200', 
      btnActive: 'bg-lime-500 text-white shadow-md shadow-lime-500/20 border-lime-500', 
      dotColor: 'bg-lime-500',
      emoji: '🙂' 
    };
    if (score <= 6) return { 
      label: 'Douleur modérée', 
      desc: 'Gêne sensible au quotidien et fatigue musculaire associée.', 
      badgeBg: 'bg-amber-50 text-amber-800 border-amber-200', 
      btnActive: 'bg-amber-500 text-white shadow-md shadow-amber-500/20 border-amber-500', 
      dotColor: 'bg-amber-500',
      emoji: '😐' 
    };
    if (score <= 8) return { 
      label: 'Douleur intense', 
      desc: 'Forte intensité, mouvements limités, nécessite du repos.', 
      badgeBg: 'bg-orange-50 text-orange-800 border-orange-200', 
      btnActive: 'bg-orange-600 text-white shadow-md shadow-orange-600/20 border-orange-600', 
      dotColor: 'bg-orange-600',
      emoji: '😣' 
    };
    return { 
      label: 'Douleur insupportable', 
      desc: 'Douleur très aiguë invalidante, contactez votre praticien si besoin.', 
      badgeBg: 'bg-rose-50 text-rose-800 border-rose-200', 
      btnActive: 'bg-rose-600 text-white shadow-md shadow-rose-600/20 border-rose-600', 
      dotColor: 'bg-rose-600',
      emoji: '😫' 
    };
  };

  const handleSavePain = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!patient) return;
    const parsedPain = painLogInputSchema.safeParse({
      score: Number(painLevel),
      note: painNote,
    });
    if (!parsedPain.success) {
      setPainSuccessMsg(formatZodError(parsedPain.error));
      return;
    }
    setPainSaving(true);
    setPainSuccessMsg('');
    try {
      const now = getMoroccoNow();
      const todayStr = getMoroccoTodayStr();
      const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      
      const newEntry: PainLogItem = {
        id: Date.now().toString(),
        score: parsedPain.data.score,
        note: parsedPain.data.note,
        date: `${todayStr}T${timeStr}:00.000Z`,
        author: 'patient'
      };

      const filtered = painLogs.filter(p => !(p.date && p.date.startsWith(todayStr)));
      const updated = [newEntry, ...filtered];
      setPainLogs(updated);
      setShowPainHistory(true);

      const res = await savePainLogsForPatient(patient.id, updated, patient.telephone);

      if (res && res.success === false) {
        console.warn('Sync cloud warning:', res.error);
        setPainSuccessMsg("Évaluation enregistrée sur votre appareil (synchronisation cloud en cours...)");
      } else {
        setPainSuccessMsg("Votre niveau de douleur a été enregistré et synchronisé en direct avec le cabinet !");
      }

      // Sync EVA completion so evening background push reminder stops for today
      void syncPatientBackgroundReminders({
        patientId: patient.id,
        patientName: `${patient.prenom || ''} ${patient.nom || ''}`.trim() || 'Patient',
        evaLoggedDate: todayStr,
        appointments: appointments
          .filter((a: any) => a.statut !== 'Annulé' && a.statut !== 'Effectué')
          .map((a: any) => ({
            id: a.id,
            date_heure: a.date_heure,
            statut: a.statut,
            motif: a.notes_seance,
          })),
      });

      // Alert clinic staff immediately via Web Push if patient reports intense pain (>= 7)
      if (!isStaffPreview && painLevel >= 7) {
        void notifyStaffViaPush({
          alertType: 'eva_alert',
          title: `Alerte douleur EVA ${painLevel}/10`,
          body: `${patient.prenom} ${patient.nom} vient de déclarer une douleur à ${painLevel}/10${painNote.trim() ? ` (${painNote.trim()})` : ''}.`,
          url: '/#patients',
          tag: `eva-alert-${patient.id}-${todayStr}`,
        });
      }

      setTimeout(() => setPainSuccessMsg(''), 4500);
    } catch (err: any) {
      console.error('Erreur sauvegarde douleur:', err);
    } finally {
      setPainSaving(false);
    }
  };

  const handleLogout = async () => {
    try {
      sessionStorage.removeItem('reforme_portal_patient_phone');
      sessionStorage.removeItem('reforme_portal_patient_id');
    } catch {}
    clearStoredAuthSession();
    await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
    window.location.hash = 'login';
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedPwd = passwordChangeSchema.safeParse({
      password: newPassword,
      confirmPassword,
    });
    if (!parsedPwd.success) {
      setPasswordMessage({ type: 'error', text: formatZodError(parsedPwd.error) });
      return;
    }
    const cleanNewPassword = parsedPwd.data.password;

    setPasswordLoading(true);
    setPasswordMessage({ type: '', text: '' });

    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const sessEmail = (session?.user?.email || '').trim().toLowerCase();
      const isLoggedAsStaff =
        isStaffPreview || (Boolean(sessEmail) && !isPatientSyntheticEmail(sessEmail));

      if (isLoggedAsStaff) {
        // CRITICAL: Never overwrite the logged-in practitioner/admin password when previewing a patient's portal!
        if (!patient?.id || !patient?.telephone) {
          throw new Error('Ce patient doit avoir un numéro de téléphone renseigné.');
        }
        const res = await provisionOrResetPatientAccess(
          supabase,
          supabaseUrl,
          supabaseAnonKey,
          { id: patient.id, telephone: patient.telephone },
          cleanNewPassword
        );
        setPatient({ ...patient, has_access: true });
        setPasswordMessage({
          type: 'success',
          text: `Mot de passe du patient (${res.canonicalPhone}) mis à jour avec succès !`,
        });
      } else {
        const { error } = await supabase.auth.updateUser({ password: cleanNewPassword });
        if (error) throw error;
        setPasswordMessage({ type: 'success', text: 'Mot de passe mis à jour avec succès !' });
      }

      setNewPassword('');
      setConfirmPassword('');
      setTimeout(() => setIsPasswordModalOpen(false), 2000);
    } catch (err: any) {
      setPasswordMessage({ type: 'error', text: err.message || 'Erreur lors de la mise à jour.' });
    } finally {
      setPasswordLoading(false);
    }
  };

  const handleRequestAppointment = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedReq = appointmentRequestSchema.safeParse({
      date: apptDate,
      time: apptTime,
      motif: apptMotif,
    });
    if (!parsedReq.success) {
      setApptMessage({ type: 'error', text: formatZodError(parsedReq.error) });
      return;
    }
    setApptLoading(true);
    try {
      // Create a pending appointment request with statut: 'En attente'
      const { error } = await supabase.from('appointments').insert({
        patient_id: patient.id,
        date_heure: toClinicIsoString(parsedReq.data.date, parsedReq.data.time),
        statut: 'En attente',
        duree: 30, // Default duration
        notes_seance: `[DEMANDE_RDV] Motif: ${parsedReq.data.motif || 'Séance de kinésithérapie'}`
      });
      if (error) throw error;

      // Send immediate Web Push to clinic staff devices even if dashboard is closed
      void notifyStaffViaPush({
        alertType: 'rdv_request',
        title: 'Nouvelle demande de RDV',
        body: `${patient.prenom} ${patient.nom} souhaite un rendez-vous le ${parsedReq.data.date} à ${parsedReq.data.time}${parsedReq.data.motif ? ` (${parsedReq.data.motif})` : ''}.`,
        url: '/#agenda',
      });

      setApptMessage({ type: 'success', text: 'Demande envoyée ! Le secrétariat a été notifié et va valider votre créneau.' });
      setApptDate('');
      setApptTime('');
      setApptMotif('');
      fetchPatientData(true);
      setTimeout(() => {
        setIsApptModalOpen(false);
        setApptMessage({ type: '', text: '' });
      }, 2000);
    } catch (err: any) {
      setApptMessage({ type: 'error', text: err.message || 'Erreur lors de la demande.' });
    } finally {
      setApptLoading(false);
    }
  };

  const handleRequestReschedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedApptToReschedule) {
      setRescheduleMessage({ type: 'error', text: 'Séance introuvable.' });
      return;
    }
    const parsedResched = appointmentRequestSchema.safeParse({
      date: newRescheduleDate,
      time: newRescheduleTime,
      motif: rescheduleMotif,
    });
    if (!parsedResched.success) {
      setRescheduleMessage({ type: 'error', text: formatZodError(parsedResched.error) });
      return;
    }
    setRescheduleLoading(true);
    try {
      const origDateStr = selectedApptToReschedule.date_heure;
      const notesFormatted = buildAppointmentNoteWithMetadata({
        text: `[DEMANDE_REPORT] Date souhaitée: ${parsedResched.data.date} à ${parsedResched.data.time} | Motif: ${parsedResched.data.motif || 'Empêchement'} || Initial: ${origDateStr}`,
        therapistId: selectedApptToReschedule.therapist_id || null,
        pathologyId: selectedApptToReschedule.pathology_id || null,
      });

      const { error } = await supabase
        .from('appointments')
        .update({
          statut: 'En attente',
          notes_seance: notesFormatted
        })
        .eq('id', selectedApptToReschedule.id);

      if (error) throw error;

      // Send immediate Web Push to clinic staff devices even if dashboard is closed
      void notifyStaffViaPush({
        alertType: 'reschedule_request',
        title: 'Demande de report de RDV',
        body: `${patient.prenom} ${patient.nom} souhaite reporter sa séance au ${newRescheduleDate} à ${newRescheduleTime}.`,
        url: '/#agenda',
      });

      setRescheduleMessage({ 
        type: 'success', 
        text: 'Votre demande de changement a été notifiée au secrétariat avec succès ! Vous recevrez une confirmation.' 
      });
      fetchPatientData(true);
      setTimeout(() => {
        setRescheduleModalOpen(false);
        setSelectedApptToReschedule(null);
        setNewRescheduleDate('');
        setNewRescheduleTime('');
        setRescheduleMotif('');
        setRescheduleMessage({ type: '', text: '' });
      }, 2000);
    } catch (err: any) {
      setRescheduleMessage({ type: 'error', text: err.message || 'Erreur lors de l’envoi de la demande.' });
    } finally {
      setRescheduleLoading(false);
    }
  };

  
  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !patient) return;

    const reader = new FileReader();
    reader.onloadend = () => {
      const newDoc = {
        id: Date.now().toString(),
        name: file.name,
        type: file.type,
        date: new Date().toISOString(),
        dataUrl: reader.result as string
      };
      
      const updatedDocs = [newDoc, ...localDocs];
      setLocalDocs(updatedDocs);
      try {
        localStorage.setItem(`reforme_docs_${patient.id}`, JSON.stringify(updatedDocs));
      } catch (err) {
        console.warn('Stockage local saturé.');
      }
    };
    reader.readAsDataURL(file);
  };
  
  const handleDeleteDoc = (id: string) => {
    const updatedDocs = localDocs.filter(d => d.id !== id);
    setLocalDocs(updatedDocs);
    localStorage.setItem(`reforme_docs_${patient.id}`, JSON.stringify(updatedDocs));
  };
const handleUpdateProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedProf = patientSelfProfileSchema.safeParse(profileForm);
    if (!parsedProf.success) {
      setProfileMessage({ type: 'error', text: formatZodError(parsedProf.error) });
      return;
    }
    setProfileLoading(true);
    try {
      const existingMut = parsePatientMutuelle(patient);
      const cleanProfileAtcd = (parsedProf.data.atcd || '').trim();
      const preservedAtcd = existingMut.hasExplicitTag
        ? serializeAtcdWithMutuelle(cleanProfileAtcd, existingMut.isMutualiste, existingMut.organisme, existingMut.club)
        : existingMut.hasClubTag && existingMut.club
          ? [cleanProfileAtcd, `[[CLUB:${existingMut.club}]]`].filter(Boolean).join(' ')
          : cleanProfileAtcd;
      const payloadToSave = {
        ...parsedProf.data,
        atcd: preservedAtcd,
      };
      const { error } = await supabase.from('patients').update(payloadToSave).eq('id', patient.id);
      if (error) throw error;
      setProfileMessage({ type: 'success', text: 'Profil mis à jour avec succès !' });
      fetchPatientData();
      setTimeout(() => setIsProfileModalOpen(false), 2000);
    } catch (err: any) {
      setProfileMessage({ type: 'error', text: err.message || 'Erreur lors de la mise à jour.' });
    } finally {
      setProfileLoading(false);
    }
  };

  const downloadReceipt = async (billing: any, appt: any) => {
    const [tpl, customRefs] = await Promise.all([
      fetchDocumentTemplates(supabase).catch(() => getCachedDocumentTemplates()),
      fetchCustomInvoiceRefs(supabase).catch(() => getCachedCustomInvoiceRefs()),
    ]);
    await exportPatientReceiptPDF(tpl, {
      patient,
      billing,
      appointment: appt,
      receiptNumber: getBillingDisplayReference(billing, tpl, customRefs),
    });
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <Activity className="h-8 w-8 text-mint-500 animate-pulse" />
      </div>
    );
  }

  if (error || !patient) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <Card className="w-full max-w-md shadow-lg border-0">
          <CardContent className="pt-8 pb-8 px-6 text-center">
            <AlertCircle className="h-12 w-12 text-red-500 mx-auto mb-4" />
            <h2 className="text-xl font-bold text-slate-900 mb-2">Erreur</h2>
            <p className="text-slate-600 mb-6">{error || 'Dossier patient introuvable.'}</p>
            <Button onClick={handleLogout} variant="outline" className="w-full">
              Se déconnecter
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const now = getMoroccoNow();
  const todayStr = getMoroccoTodayStr();
  
  // Pending Requests (Appointments in 'En attente' or notes containing [DEMANDE])
  const pendingRequests = appointments.filter(
    a => a.statut === 'En attente' || (a.notes_seance && a.notes_seance.includes('[DEMANDE'))
  );

  // Scheduled Upcoming Appointments (confirmed or planned)
  const upcomingAppointments = appointments
    .filter(a => parseClinicDate(a.date_heure) > now && a.statut !== 'Annulé' && a.statut !== 'En attente' && !a.notes_seance?.includes('[DEMANDE'))
    .sort((a, b) => parseClinicDate(a.date_heure).getTime() - parseClinicDate(b.date_heure).getTime());

  const nextAppointment = upcomingAppointments[0] || null;
  
  const pastAppointments = appointments
    .filter(
      a =>
        a.statut !== 'Annulé' &&
        a.statut !== 'En attente' &&
        !a.notes_seance?.includes('[DEMANDE') &&
        (parseClinicDate(a.date_heure) <= now || a.statut === 'Effectué' || a.statut === 'Impayé')
    )
    .sort((a, b) => parseClinicDate(b.date_heure).getTime() - parseClinicDate(a.date_heure).getTime());

  const unpaidPortalBillings = billings.filter(b => isUnpaidBillingStatus(b.statut));
  const unpaidPortalTotal = sumMoney(unpaidPortalBillings, b => b.montant);
  const unpaidAppointments = pastAppointments.filter(a => a.statut !== 'Effectué');

  const mutuelleInfo = parsePatientMutuelle(patient);
  const isClubPlayer = Boolean(mutuelleInfo.club && mutuelleInfo.club.trim());
  const clubName = mutuelleInfo.club?.trim();

  // Compute EVA today status & Next Appointment countdown
  const todayPainLog = painLogs.find((p) => extractPainDayKey(p.date) === todayStr) || null;
  const hasLoggedEvaToday = Boolean(todayPainLog);

  const nextApptMeta = (() => {
    if (!nextAppointment) return null;
    const apptDate = parseClinicDate(nextAppointment.date_heure);
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const apptStart = new Date(apptDate.getFullYear(), apptDate.getMonth(), apptDate.getDate());
    const diffDays = Math.round((apptStart.getTime() - todayStart.getTime()) / (1000 * 60 * 60 * 24));
    const timeLabel = apptDate.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    const fullDateLabel = apptDate.toLocaleDateString('fr-FR', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    });

    let badgeLabel = `Dans ${diffDays} jours`;
    let urgency: 'today' | 'tomorrow' | 'soon' | 'later' = 'later';
    if (diffDays === 0) {
      badgeLabel = `Aujourd'hui à ${timeLabel}`;
      urgency = 'today';
    } else if (diffDays === 1) {
      badgeLabel = `Demain à ${timeLabel}`;
      urgency = 'tomorrow';
    } else if (diffDays <= 3) {
      badgeLabel = `Dans ${diffDays} jours`;
      urgency = 'soon';
    }

    return { apptDate, diffDays, timeLabel, fullDateLabel, badgeLabel, urgency };
  })();

  const unreadClinicNotifs = clinicNotifications.filter((n) => !n.readAt);
  const activeReminderCount =
    unreadClinicNotifs.length +
    (!hasLoggedEvaToday ? 1 : 0) +
    (nextApptMeta && nextApptMeta.diffDays <= 7 ? 1 : 0);

  const scrollToEvaSection = () => {
    setActiveTab('accueil');
    setIsNotifOpen(false);
    setTimeout(() => {
      evaSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setEvaHighlight(true);
      setTimeout(() => setEvaHighlight(false), 2200);
    }, 80);
  };

  const handleMarkClinicNotifsRead = async (ids: string[]) => {
    if (!patient?.id || ids.length === 0) return;
    const idSet = new Set(ids);
    const nowIso = new Date().toISOString();
    setClinicNotifications((prev) =>
      prev.map((n) => (idSet.has(n.id) && !n.readAt ? { ...n, readAt: nowIso } : n))
    );
    await markPatientNotificationRead(patient.id, ids, patient.telephone);
  };

  const handleEnableBrowserNotifications = async () => {
    setPushActivating(true);
    setPushFeedback('');
    try {
      const res = await ensurePushSubscription(patient?.id);
      setBrowserNotifPermission(res.permission);
      const activeOk = Boolean(res.serverSynced || (res.permission === 'granted' && (!res.apiReachable || !res.serverConfigured)));
      setPushServerSynced(activeOk);

      if (res.permission === 'granted' && res.serverSynced) {
        triggerBrowserNotificationIfAllowed(
          'ReForme Center — Alertes activées',
          'Vous recevrez vos rappels de rendez-vous et EVA même lorsque l’application est fermée.',
          `welcome_${patient.id}_${todayStr}`
        );
      } else if (res.permission === 'granted' && (!res.apiReachable || !res.serverConfigured)) {
        triggerBrowserNotificationIfAllowed(
          'ReForme Center — Notifications activées',
          'Vous recevrez vos rappels de rendez-vous et messages du cabinet dans votre navigateur.',
          `welcome_local_${patient.id}_${todayStr}`
        );
      } else if (res.permission === 'denied') {
        setPushFeedback('Les notifications sont bloquées dans les paramètres de votre navigateur.');
      } else if (res.permission === 'granted' && !res.serverSynced && res.error) {
        setPushFeedback(res.error);
      }
    } catch {
      setPushFeedback("Impossible d'activer les notifications sur ce navigateur.");
    } finally {
      setPushActivating(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 pb-24 lg:pb-12 font-sans">
      {isStaffPreview && (
        <div className="bg-slate-900 text-white px-4 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium truncate">
            Aperçu Espace Patient : <strong className="text-mint-400">{patient.prenom} {patient.nom}</strong>
            {patient.telephone ? ` (${normalizePatientPhone(patient.telephone) || patient.telephone})` : ''}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleLogout}
              className="min-h-[36px] bg-mint-600 hover:bg-mint-700 text-white font-bold px-3 py-1 rounded-lg whitespace-nowrap transition-colors"
            >
              Tester la connexion patient
            </button>
            <button
              type="button"
              onClick={() => {
                window.location.hash = 'patient-detail';
              }}
              className="min-h-[36px] bg-white/10 hover:bg-white/20 text-white font-bold px-3 py-1 rounded-lg whitespace-nowrap transition-colors"
            >
              ← Retour à la fiche patient
            </button>
          </div>
        </div>
      )}

      {/* Top App Bar (non-sticky on mobile so total sticky height <= 15%, sticky on desktop) */}
      <header className="bg-white/95 backdrop-blur-md border-b border-slate-200/80 pt-safe lg:sticky lg:top-0 lg:z-30">
        <div className="max-w-lg lg:max-w-5xl mx-auto px-4 h-16 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="h-9 w-9 rounded-xl bg-slate-50 border border-slate-200/80 flex items-center justify-center shrink-0 overflow-hidden p-1">
              <img
                src="/pwa-192x192.png"
                alt="ReForme"
                decoding="async"
                className="h-full w-full object-contain"
              />
            </div>
            <div className="min-w-0">
              <p className="text-sm sm:text-base font-bold text-slate-900 tracking-tight truncate">
                Bonjour, {patient.prenom}
              </p>
              <p className="text-[11px] text-slate-500 font-medium truncate">
                Espace Patient{clubName ? ` · ${clubName}` : ''}
              </p>
            </div>
          </div>

          {/* Desktop Navigation Tabs */}
          <nav className="hidden lg:flex items-center gap-1 bg-slate-100 p-1 rounded-xl" aria-label="Navigation principale">
            <button
              type="button"
              onClick={() => setActiveTab('accueil')}
              className={`min-h-[38px] px-3.5 rounded-lg text-xs font-semibold transition-all whitespace-nowrap cursor-pointer ${
                activeTab === 'accueil' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Accueil
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('exercices')}
              className={`min-h-[38px] px-3.5 rounded-lg text-xs font-semibold transition-all whitespace-nowrap flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'exercices' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Exercices
              {exercises.length > 0 && (
                <span className="text-[11px] font-bold text-rose-600 tabular-nums">({exercises.length})</span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('documents')}
              className={`min-h-[38px] px-3.5 rounded-lg text-xs font-semibold transition-all whitespace-nowrap cursor-pointer ${
                activeTab === 'documents' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Documents
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('profil')}
              className={`min-h-[38px] px-3.5 rounded-lg text-xs font-semibold transition-all whitespace-nowrap cursor-pointer ${
                activeTab === 'profil' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Mon Profil
            </button>
          </nav>

          {/* Header Actions (>= 44px touch hitboxes) */}
          <div className="flex items-center gap-1" ref={notifDropdownRef}>
            <PWAInstallButton variant="compact" />

            <div className="relative">
              <button
                type="button"
                onClick={() => setIsNotifOpen((prev) => !prev)}
                className={`relative min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl transition-colors cursor-pointer ${
                  isNotifOpen
                    ? 'bg-amber-100 text-amber-800'
                    : activeReminderCount > 0
                    ? 'bg-amber-50 text-amber-600 hover:bg-amber-100'
                    : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900'
                }`}
                title="Mes notifications & rappels"
                aria-label="Mes notifications et rappels"
              >
                <Bell className={`h-5 w-5 ${unreadClinicNotifs.length > 0 ? 'animate-wiggle' : ''}`} />
                {activeReminderCount > 0 && (
                  <span className="absolute top-1.5 right-1.5 h-4 min-w-4 px-1 rounded-full bg-rose-500 text-white text-[10px] font-bold flex items-center justify-center ring-2 ring-white tabular-nums">
                    {activeReminderCount}
                  </span>
                )}
              </button>

              {isNotifOpen && (
                <div className="fixed inset-x-3 top-16 sm:absolute sm:inset-auto sm:right-0 sm:top-auto sm:mt-2 sm:w-[370px] bg-white rounded-2xl shadow-2xl border border-slate-200 z-50 overflow-hidden">
                  <div className="p-3.5 bg-slate-900 text-white flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                      <BellRing className="h-4 w-4 text-amber-400" />
                      <div>
                        <h3 className="text-xs font-bold">Mes Rappels & Notifications</h3>
                        <p className="text-[11px] text-slate-400">Suivi EVA & prochains rendez-vous</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      {unreadClinicNotifs.length > 0 && (
                        <button
                          type="button"
                          onClick={() => handleMarkClinicNotifsRead(unreadClinicNotifs.map((n) => n.id))}
                          className="min-h-[36px] text-[11px] font-bold text-mint-300 hover:text-mint-200 px-2.5 rounded-lg bg-white/10"
                        >
                          Tout lire
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setIsNotifOpen(false)}
                        className="min-h-[36px] min-w-[36px] flex items-center justify-center text-slate-400 hover:text-white rounded-lg"
                        aria-label="Fermer"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  <div className="max-h-[65vh] overflow-y-auto divide-y divide-slate-100 p-2.5 space-y-2">
                    {!isStaffPreview && pushDiag.supported && (!pushServerSynced || browserNotifPermission !== 'granted') && (
                      <div className="p-3 rounded-xl bg-indigo-50 border border-indigo-100 flex items-center justify-between gap-2">
                        <div className="text-xs text-indigo-950 leading-snug">
                          <p className="font-bold">Alertes même app fermée</p>
                          <p className="text-[11px] text-indigo-700 mt-0.5">
                            {browserNotifPermission === 'denied'
                              ? 'Autorisez les notifications dans les réglages de votre navigateur.'
                              : 'Recevez vos rappels RDV et EVA sans ouvrir ReForme.'}
                          </p>
                        </div>
                        {browserNotifPermission !== 'denied' && (
                          <button
                            type="button"
                            disabled={pushActivating}
                            onClick={handleEnableBrowserNotifications}
                            className="min-h-[40px] px-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shrink-0"
                          >
                            {pushActivating ? 'Activation...' : 'Activer'}
                          </button>
                        )}
                      </div>
                    )}

                    {!hasLoggedEvaToday ? (
                      <div className="p-3 rounded-xl bg-rose-50/70 border border-rose-200 space-y-2.5">
                        <div className="flex items-start gap-2.5">
                          <div className="h-8 w-8 rounded-lg bg-rose-500 text-white flex items-center justify-center shrink-0">
                            <HeartPulse className="h-4 w-4" />
                          </div>
                          <div className="flex-1">
                            <p className="text-xs font-bold text-rose-950">Notez votre douleur (Échelle EVA)</p>
                            <p className="text-xs text-rose-800 mt-0.5 leading-relaxed">
                              {nextApptMeta && nextApptMeta.diffDays <= 1
                                ? "Votre séance approche : renseignez votre score EVA avant votre rendez-vous."
                                : "Prenez 10 secondes pour évaluer votre douleur aujourd'hui (1 à 10)."}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={scrollToEvaSection}
                          className="w-full min-h-[44px] rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold transition-colors"
                        >
                          Remplir mon score EVA →
                        </button>
                      </div>
                    ) : (
                      <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-200 flex items-center gap-2.5 text-xs text-emerald-800 font-medium">
                        <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                        <span>Score EVA du jour enregistré ({todayPainLog?.score}/10).</span>
                      </div>
                    )}

                    {nextAppointment && nextApptMeta && (
                      <div className="p-3 rounded-xl bg-blue-50/70 border border-blue-200 space-y-2.5">
                        <div className="flex items-start gap-2.5">
                          <div className="h-8 w-8 rounded-lg bg-blue-600 text-white flex items-center justify-center shrink-0">
                            <Calendar className="h-4 w-4" />
                          </div>
                          <div className="flex-1">
                            <p className="text-xs font-bold text-blue-950">
                              Prochain RDV · {nextApptMeta.badgeLabel}
                            </p>
                            <p className="text-xs text-blue-900 font-semibold mt-0.5 capitalize tabular-nums">
                              {nextApptMeta.fullDateLabel} à {nextApptMeta.timeLabel}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => downloadRdvCalendarIcs(nextAppointment, `${patient.prenom} ${patient.nom}`)}
                          className="w-full min-h-[44px] rounded-xl bg-white hover:bg-blue-50 border border-blue-200 text-blue-700 text-xs font-bold flex items-center justify-center gap-1.5"
                        >
                          <CalendarPlus className="h-4 w-4" />
                          Ajouter à mon calendrier (.ics)
                        </button>
                      </div>
                    )}

                    {clinicNotifications.length > 0 && (
                      <div className="space-y-2 pt-1">
                        <p className="text-[11px] font-bold text-slate-400 uppercase tracking-wider px-1">
                          Messages du cabinet ({clinicNotifications.length})
                        </p>
                        {clinicNotifications.slice(0, 8).map((notif) => {
                          const isUnread = !notif.readAt;
                          return (
                            <div
                              key={notif.id}
                              className={`p-3 rounded-xl border text-xs space-y-1.5 ${
                                isUnread
                                  ? 'bg-amber-50/80 border-amber-200'
                                  : 'bg-slate-50/70 border-slate-100 opacity-80'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <span className="font-bold text-slate-900">
                                  {notif.title}
                                </span>
                                <span className="text-[11px] text-slate-400 shrink-0 tabular-nums">
                                  {new Date(notif.createdAt).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })}
                                </span>
                              </div>
                              <p className="text-xs text-slate-700 leading-relaxed">{notif.message}</p>
                              <div className="flex items-center justify-between pt-1">
                                {notif.type === 'eva_encouragement' && !hasLoggedEvaToday ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      handleMarkClinicNotifsRead([notif.id]);
                                      scrollToEvaSection();
                                    }}
                                    className="min-h-[36px] text-xs font-bold text-rose-600 hover:underline"
                                  >
                                    Noter mon score EVA →
                                  </button>
                                ) : <span />}
                                {isUnread && (
                                  <button
                                    type="button"
                                    onClick={() => handleMarkClinicNotifsRead([notif.id])}
                                    className="min-h-[36px] px-2 text-xs font-semibold text-slate-600 hover:text-slate-900 flex items-center gap-1"
                                  >
                                    <Check className="h-3.5 w-3.5" /> Marquer lu
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setIsPasswordModalOpen(true)}
              className="hidden sm:flex min-h-[44px] min-w-[44px] items-center justify-center text-slate-500 hover:text-mint-700 hover:bg-mint-50 rounded-xl transition-colors cursor-pointer"
              title="Changer le mot de passe"
              aria-label="Changer le mot de passe"
            >
              <Key className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-500 hover:text-rose-600 hover:bg-rose-50 rounded-xl transition-colors cursor-pointer"
              title="Se déconnecter"
              aria-label="Se déconnecter"
            >
              <LogOut className="h-5 w-5" />
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Container */}
      <main className="max-w-lg lg:max-w-5xl mx-auto px-4 pt-4 space-y-5">
        {activeTab === 'accueil' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Primary Column (Next Appointment, Quick Action, Alerts, EVA Tracker) */}
            <div className="lg:col-span-7 space-y-4">
              {/* Background Push Activation Card */}
              {!isStaffPreview && pushDiag.supported && (!pushServerSynced || browserNotifPermission !== 'granted') && (
                <div className="bg-indigo-50/90 border border-indigo-200 rounded-2xl p-4 shadow-xs flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <div className="h-10 w-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0">
                      <BellRing className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-indigo-950">
                        Recevez vos notifications même l&apos;app fermée
                      </p>
                      <p className="text-xs text-indigo-800/85 mt-0.5 leading-relaxed">
                        {browserNotifPermission === 'denied'
                          ? 'Les notifications sont bloquées sur ce navigateur. Autorisez-les dans les paramètres du site pour recevoir vos rappels RDV et EVA.'
                          : 'Activez les alertes push pour recevoir vos rappels de séance (J-1 / 2h avant) et messages du cabinet sur votre téléphone même lorsque ReForme est fermé.'}
                      </p>
                      {pushFeedback && (
                        <p className="text-xs font-semibold text-rose-700 mt-1">{pushFeedback}</p>
                      )}
                    </div>
                  </div>
                  {browserNotifPermission !== 'denied' && (
                    <Button
                      type="button"
                      size="sm"
                      disabled={pushActivating}
                      onClick={handleEnableBrowserNotifications}
                      className="min-h-[42px] px-3.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl shrink-0"
                    >
                      {pushActivating ? 'Activation...' : 'Activer'}
                    </Button>
                  )}
                </div>
              )}

              {/* Next Appointment Hero Card */}
              {nextAppointment && nextApptMeta ? (
                <section
                  className={`rounded-2xl p-5 shadow-sm border transition-all ${
                    nextApptMeta.urgency === 'today'
                      ? 'bg-emerald-950 text-white border-emerald-900'
                      : nextApptMeta.urgency === 'tomorrow'
                      ? 'bg-slate-900 text-white border-slate-800'
                      : 'bg-white text-slate-900 border-slate-200/80'
                  }`}
                >
                  <div className="flex items-start gap-3.5">
                    <div
                      className={`h-11 w-11 rounded-xl flex items-center justify-center shrink-0 ${
                        nextApptMeta.urgency === 'today' || nextApptMeta.urgency === 'tomorrow'
                          ? 'bg-white/15 text-emerald-300'
                          : 'bg-emerald-50 text-emerald-700'
                      }`}
                    >
                      <Calendar className="h-5 w-5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p
                        className={`text-[11px] font-bold uppercase tracking-wider ${
                          nextApptMeta.urgency === 'today' || nextApptMeta.urgency === 'tomorrow'
                            ? 'text-emerald-300'
                            : 'text-emerald-700'
                        }`}
                      >
                        Prochaine séance · {nextApptMeta.badgeLabel}
                      </p>
                      <h2 className="text-lg font-extrabold mt-1 capitalize tabular-nums leading-snug">
                        {nextApptMeta.fullDateLabel} à {nextApptMeta.timeLabel}
                      </h2>
                      <p
                        className={`text-xs mt-1 ${
                          nextApptMeta.urgency === 'today' || nextApptMeta.urgency === 'tomorrow'
                            ? 'text-slate-300'
                            : 'text-slate-500'
                        }`}
                      >
                        {nextAppointment.notes_seance?.replace(/\[DEMANDE.*?\]/g, '') || 'Séance de kinésithérapie'}
                      </p>
                    </div>
                  </div>

                  <div
                    className={`mt-4 pt-3.5 border-t grid grid-cols-2 gap-2.5 ${
                      nextApptMeta.urgency === 'today' || nextApptMeta.urgency === 'tomorrow'
                        ? 'border-white/15'
                        : 'border-slate-100'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => downloadRdvCalendarIcs(nextAppointment, `${patient.prenom} ${patient.nom}`)}
                      className={`min-h-[44px] px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                        nextApptMeta.urgency === 'today' || nextApptMeta.urgency === 'tomorrow'
                          ? 'bg-white text-slate-900 hover:bg-slate-100'
                          : 'bg-blue-50 text-blue-700 hover:bg-blue-100 border border-blue-200/80'
                      }`}
                    >
                      <CalendarPlus className="h-4 w-4 shrink-0" />
                      <span>Ajouter agenda</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedApptToReschedule(nextAppointment);
                        setNewRescheduleDate('');
                        setNewRescheduleTime('');
                        setRescheduleMotif('');
                        setRescheduleModalOpen(true);
                      }}
                      className={`min-h-[44px] px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                        nextApptMeta.urgency === 'today' || nextApptMeta.urgency === 'tomorrow'
                          ? 'bg-white/10 text-white hover:bg-white/20 border border-white/15'
                          : 'bg-slate-50 text-slate-700 hover:bg-slate-100 border border-slate-200'
                      }`}
                    >
                      <Clock className="h-4 w-4 shrink-0" />
                      <span>Reporter</span>
                    </button>
                  </div>
                </section>
              ) : pendingRequests.length === 0 ? (
                <div className="bg-white border border-slate-200/80 rounded-2xl p-5 flex items-center gap-3.5 shadow-xs">
                  <div className="h-11 w-11 bg-slate-100 rounded-xl flex items-center justify-center shrink-0">
                    <Calendar className="h-5 w-5 text-slate-500" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-slate-900">Aucune séance programmée</p>
                    <p className="text-xs text-slate-500 mt-0.5">Planifiez votre prochain rendez-vous ci-dessous.</p>
                  </div>
                </div>
              ) : null}

              {/* Primary CTA */}
              <Button
                onClick={() => setIsApptModalOpen(true)}
                className="w-full h-12 bg-mint-600 hover:bg-mint-700 text-white rounded-2xl shadow-sm flex items-center justify-center gap-2 font-bold text-sm active:scale-[0.99]"
              >
                <Plus className="h-5 w-5" /> Demander un nouveau rendez-vous
              </Button>

              <PWAInstallButton variant="banner" />

              {/* Clinic Custom Notifications */}
              {unreadClinicNotifs.slice(0, 2).map((notif) => (
                <div
                  key={notif.id}
                  className={`rounded-2xl p-4 border shadow-xs flex items-start gap-3 ${
                    notif.type === 'eva_encouragement'
                      ? 'bg-rose-50/70 border-rose-200'
                      : 'bg-blue-50/70 border-blue-200'
                  }`}
                >
                  <div
                    className={`h-10 w-10 rounded-xl flex items-center justify-center shrink-0 text-white ${
                      notif.type === 'eva_encouragement' ? 'bg-rose-500' : 'bg-blue-600'
                    }`}
                  >
                    {notif.type === 'eva_encouragement' ? (
                      <HeartPulse className="h-5 w-5" />
                    ) : (
                      <BellRing className="h-5 w-5" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                          Message du cabinet · {notif.createdBy || 'ReForme Center'}
                        </p>
                        <h3 className="font-bold text-sm text-slate-900 mt-0.5">{notif.title}</h3>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleMarkClinicNotifsRead([notif.id])}
                        className="min-h-[36px] min-w-[36px] flex items-center justify-center text-slate-400 hover:text-slate-700 rounded-lg"
                        title="Marquer comme lu"
                        aria-label="Marquer comme lu"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                    <p className="text-xs text-slate-700 mt-1 leading-relaxed">{notif.message}</p>
                    <div className="flex flex-wrap items-center gap-2 mt-3">
                      {notif.type === 'eva_encouragement' && !hasLoggedEvaToday && (
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => {
                            handleMarkClinicNotifsRead([notif.id]);
                            scrollToEvaSection();
                          }}
                          className="min-h-[40px] px-3.5 text-xs bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-xl"
                        >
                          Remplir mon score EVA
                        </Button>
                      )}
                      {notif.type === 'rdv_reminder' && nextAppointment && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            handleMarkClinicNotifsRead([notif.id]);
                            downloadRdvCalendarIcs(nextAppointment, `${patient.prenom} ${patient.nom}`);
                          }}
                          className="min-h-[40px] px-3.5 text-xs bg-white border-blue-200 text-blue-700 hover:bg-blue-50 font-bold rounded-xl"
                        >
                          <CalendarPlus className="h-3.5 w-3.5 mr-1.5" />
                          Ajouter à mon calendrier
                        </Button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleMarkClinicNotifsRead([notif.id])}
                        className="min-h-[40px] text-xs font-semibold text-slate-600 hover:text-slate-900 px-2.5"
                      >
                        J'ai compris
                      </button>
                    </div>
                  </div>
                </div>
              ))}

              {/* Daily EVA Encouragement */}
              {!hasLoggedEvaToday && !evaDismissedToday && (
                <div className="bg-white border border-rose-200 rounded-2xl p-4 shadow-xs">
                  <div className="flex items-start gap-3">
                    <div className="h-10 w-10 rounded-xl bg-rose-500 text-white flex items-center justify-center shrink-0">
                      <Sparkles className="h-5 w-5" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="text-[11px] font-bold uppercase tracking-wider text-rose-600">
                            Suivi douleur EVA du jour
                          </p>
                          <h3 className="font-bold text-sm text-slate-900 mt-0.5">
                            Comment vous sentez-vous aujourd'hui ?
                          </h3>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setEvaDismissedToday(true);
                            try {
                              localStorage.setItem(`reforme_eva_banner_dismissed_${todayStr}`, '1');
                            } catch {}
                          }}
                          className="min-h-[36px] min-w-[36px] flex items-center justify-center text-slate-400 hover:text-slate-700 rounded-lg"
                          title="Masquer pour aujourd'hui"
                          aria-label="Masquer pour aujourd'hui"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                      <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                        {nextApptMeta && nextApptMeta.diffDays <= 1
                          ? `Votre prochaine séance a lieu ${nextApptMeta.diffDays === 0 ? "aujourd'hui" : 'demain'} : notez votre score EVA (1 à 10) pour préparer votre soin.`
                          : painLogs.length > 0
                          ? `${painLogs.length} évaluation${painLogs.length > 1 ? 's' : ''} déjà enregistrée${painLogs.length > 1 ? 's' : ''}. Prenez 10 secondes pour noter votre douleur du jour.`
                          : `Notez votre niveau de douleur (1 à 10) : votre score est partagé en direct avec votre kinésithérapeute.`}
                      </p>
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          size="sm"
                          onClick={scrollToEvaSection}
                          className="min-h-[44px] px-4 text-xs bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-xl"
                        >
                          <HeartPulse className="h-4 w-4 mr-1.5" />
                          Noter ma douleur
                        </Button>
                        {browserNotifPermission === 'default' && (
                          <button
                            type="button"
                            onClick={handleEnableBrowserNotifications}
                            className="min-h-[44px] text-xs font-semibold text-indigo-700 hover:underline px-2.5 flex items-center gap-1.5"
                          >
                            <Bell className="h-3.5 w-3.5" /> Activer les rappels
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Pending Requests */}
              {pendingRequests.map((req) => {
                const isReport = req.notes_seance?.includes('REPORT');
                return (
                  <div
                    key={req.id}
                    className={`rounded-2xl p-4 border shadow-xs flex items-start gap-3 ${
                      isReport ? 'bg-purple-50/70 border-purple-200' : 'bg-amber-50/70 border-amber-200'
                    }`}
                  >
                    <Clock className={`h-5 w-5 shrink-0 mt-0.5 ${isReport ? 'text-purple-600' : 'text-amber-600'}`} />
                    <div className="flex-1 min-w-0">
                      <p className={`font-bold text-xs uppercase tracking-wider ${isReport ? 'text-purple-900' : 'text-amber-900'}`}>
                        {isReport ? 'Demande de report' : 'Demande de RDV'} · En attente
                      </p>
                      <p className="text-xs text-slate-700 mt-1 font-medium tabular-nums">
                        {isReport
                          ? req.notes_seance?.replace(/\|\|Initial:.*?$/, '')
                          : `Créneau souhaité : ${parseClinicDate(req.date_heure).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })} à ${parseClinicDate(req.date_heure).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`}
                      </p>
                      <p className="text-[11px] text-slate-500 mt-1">
                        Le secrétariat valide votre créneau dans les plus brefs délais.
                      </p>
                    </div>
                  </div>
                );
              })}

              {/* Unpaid Alert (non-club patients) */}
              {!isClubPlayer && (unpaidPortalBillings.length > 0 || unpaidAppointments.length > 0) && (
                <div className="bg-orange-50/80 border border-orange-200 rounded-2xl p-4 flex items-start gap-3 shadow-xs">
                  <AlertCircle className="h-5 w-5 text-orange-600 shrink-0 mt-0.5" />
                  <div>
                    <h3 className="font-bold text-orange-900 text-sm">Règlement en attente</h3>
                    <p className="text-xs text-orange-800 mt-1 leading-relaxed tabular-nums">
                      Vous avez{' '}
                      <strong className="font-bold">
                        {unpaidPortalBillings.length || unpaidAppointments.length} séance
                        {(unpaidPortalBillings.length || unpaidAppointments.length) > 1 ? 's' : ''}
                      </strong>{' '}
                      en attente de règlement
                      {unpaidPortalTotal > 0 ? ` (${formatMoney(unpaidPortalTotal)} DH)` : ''}.
                    </p>
                  </div>
                </div>
              )}

              {/* Club Player Convention Banner */}
              {isClubPlayer && (
                <div className="bg-emerald-50/70 border border-emerald-200 rounded-2xl p-4 flex items-center gap-3.5 shadow-xs">
                  <div className="h-11 w-11 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
                    <Trophy className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[11px] font-bold text-emerald-700 uppercase tracking-wider">
                      Club Partenaire Conventionné
                    </p>
                    <h3 className="font-extrabold text-slate-900 text-sm truncate mt-0.5">{clubName}</h3>
                    <p className="text-xs text-slate-600 mt-0.5">
                      Prise en charge directe par convention du club.
                    </p>
                  </div>
                </div>
              )}

              {/* Other Upcoming Appointments */}
              {upcomingAppointments.length > 1 && (
                <div className="bg-white border border-slate-200/80 rounded-2xl p-4 shadow-xs space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
                      <Calendar className="h-4 w-4 text-blue-600" />
                      Autres RDV confirmés ({upcomingAppointments.length - 1})
                    </span>
                  </div>
                  <div className="divide-y divide-slate-100">
                    {upcomingAppointments.slice(1).map((appt) => (
                      <div key={appt.id} className="py-3 first:pt-1 last:pb-1 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-xs sm:text-sm font-bold text-slate-900 capitalize tabular-nums">
                            {parseClinicDate(appt.date_heure).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' })} · {parseClinicDate(appt.date_heure).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}
                          </p>
                          <p className="text-xs text-slate-500 mt-0.5 truncate">
                            {appt.notes_seance?.replace(/\[DEMANDE.*?\]/g, '') || 'Séance de kinésithérapie'}
                          </p>
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setSelectedApptToReschedule(appt);
                            setNewRescheduleDate('');
                            setNewRescheduleTime('');
                            setRescheduleMotif('');
                            setRescheduleModalOpen(true);
                          }}
                          className="min-h-[40px] px-3 text-xs font-semibold text-slate-700 border-slate-200 rounded-xl shrink-0"
                        >
                          Reporter
                        </Button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Daily EVA Pain Evaluation (Mobile-friendly 5x2 Grid >= 44px touch buttons) */}
              <section
                ref={evaSectionRef}
                className={`bg-white rounded-2xl shadow-xs border overflow-hidden transition-all duration-500 ${
                  evaHighlight ? 'border-rose-400 ring-4 ring-rose-500/20' : 'border-slate-200/80'
                }`}
              >
                <div className="p-4 border-b border-slate-100 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="h-10 w-10 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center shrink-0">
                      <HeartPulse className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                      <h2 className="text-sm font-bold text-slate-900">Douleur du jour (Échelle EVA)</h2>
                      <p className="text-xs text-slate-500">De 1 (très faible) à 10 (insupportable)</p>
                    </div>
                  </div>
                  {hasLoggedEvaToday && (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 shrink-0">
                      <CheckCircle className="h-4 w-4" /> Noté
                    </span>
                  )}
                </div>

                <div className="p-4 space-y-4">
                  <div className="space-y-2">
                    <div className="flex justify-between text-[11px] font-semibold text-slate-400 px-0.5">
                      <span>1 · Minimale</span>
                      <span>5 · Modérée</span>
                      <span>10 · Aiguë</span>
                    </div>
                    <div className="grid grid-cols-5 sm:grid-cols-10 gap-2">
                      {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((num) => {
                        const isSelected = painLevel === num;
                        const details = getPainDetails(num);
                        return (
                          <button
                            key={num}
                            type="button"
                            onClick={() => setPainLevel(num)}
                            className={`min-h-[44px] rounded-xl font-bold text-sm tabular-nums transition-all duration-150 flex items-center justify-center border cursor-pointer active:scale-95 ${
                              isSelected
                                ? details.btnActive + ' scale-[1.03] z-10'
                                : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-200'
                            }`}
                          >
                            {num}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {(() => {
                    const details = getPainDetails(painLevel);
                    return (
                      <div className={`p-3.5 rounded-xl border flex items-start gap-3 ${details.badgeBg}`}>
                        <span className="text-2xl shrink-0">{details.emoji}</span>
                        <div className="flex-1 min-w-0">
                          <p className="font-bold text-sm tabular-nums">
                            Score : {painLevel}/10 · {details.label}
                          </p>
                          <p className="text-xs mt-1 opacity-90 leading-relaxed">{details.desc}</p>
                        </div>
                      </div>
                    );
                  })()}

                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-slate-700 block">
                      Précision ou moment (facultatif)
                    </label>
                    <input
                      type="text"
                      value={painNote}
                      onChange={(e) => setPainNote(e.target.value)}
                      placeholder="Ex: au réveil, après la marche..."
                      className="w-full h-11 px-3.5 text-base sm:text-sm border border-slate-200 rounded-xl bg-slate-50 focus:bg-white focus:ring-2 focus:ring-mint-500/20 focus:border-mint-500 transition-colors"
                    />
                  </div>

                  {painSuccessMsg && (
                    <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-medium flex items-center gap-2">
                      <CheckCircle className="h-4 w-4 text-emerald-600 shrink-0" />
                      <span>{painSuccessMsg}</span>
                    </div>
                  )}

                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-1">
                    <Button
                      onClick={() => handleSavePain()}
                      disabled={painSaving}
                      className="flex-1 min-h-[46px] bg-mint-600 hover:bg-mint-700 text-white font-bold text-sm rounded-xl shadow-xs"
                    >
                      {painSaving
                        ? 'Enregistrement...'
                        : hasLoggedEvaToday
                        ? "Mettre à jour mon score du jour"
                        : 'Valider mon niveau de douleur'}
                    </Button>

                    {painLogs.length > 0 && (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setShowPainHistory(!showPainHistory)}
                        className="min-h-[44px] text-xs font-semibold text-slate-700 border-slate-200 px-4 rounded-xl hover:bg-slate-50"
                      >
                        {showPainHistory ? 'Masquer suivi' : `Suivi (${painLogs.length})`}
                      </Button>
                    )}
                  </div>

                  {showPainHistory && painLogs.length > 0 && (
                    <div className="pt-3 border-t border-slate-100 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-xs font-bold text-slate-700">
                          {painViewMode === 'chart' ? 'Évolution (30 jours)' : 'Historique des scores'}
                        </h3>
                        <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl">
                          <button
                            type="button"
                            onClick={() => setPainViewMode('chart')}
                            className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold transition-all ${
                              painViewMode === 'chart'
                                ? 'bg-white text-slate-900 shadow-xs'
                                : 'text-slate-500 hover:text-slate-800'
                            }`}
                          >
                            Graphique
                          </button>
                          <button
                            type="button"
                            onClick={() => setPainViewMode('list')}
                            className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold transition-all ${
                              painViewMode === 'list'
                                ? 'bg-white text-slate-900 shadow-xs'
                                : 'text-slate-500 hover:text-slate-800'
                            }`}
                          >
                            Liste
                          </button>
                        </div>
                      </div>

                      {painViewMode === 'chart' ? (
                        <PainEvolutionChart logs={painLogs} daysCount={30} />
                      ) : (
                        <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                          {painLogs.slice(0, 14).map((log) => {
                            const logDetails = getPainDetails(log.score);
                            return (
                              <div
                                key={log.id}
                                className="p-3 bg-slate-50 border border-slate-100 rounded-xl flex items-center justify-between gap-2 text-xs"
                              >
                                <div className="flex items-center gap-2.5 min-w-0">
                                  <span className={`h-8 w-8 rounded-lg flex items-center justify-center font-bold text-xs shrink-0 tabular-nums ${logDetails.btnActive}`}>
                                    {log.score}
                                  </span>
                                  <div className="min-w-0">
                                    <p className="font-semibold text-slate-900 truncate tabular-nums">
                                      {new Date(log.date).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' })}
                                      {log.note && <span className="font-normal text-slate-500 ml-1.5">· {log.note}</span>}
                                    </p>
                                    <p className="text-[11px] text-slate-500 tabular-nums">
                                      {new Date(log.date).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })} · {logDetails.label}
                                    </p>
                                  </div>
                                </div>
                                <span className="text-lg shrink-0">{logDetails.emoji}</span>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </section>
            </div>

            {/* Secondary Column (Exercises Preview, Sessions / Payments, Direct Contact, Reviews) */}
            <div className="lg:col-span-5 space-y-4">
              {exercises.length > 0 && (
                <section className="bg-slate-900 text-white rounded-2xl p-4 sm:p-5 shadow-sm space-y-3.5 border border-slate-800">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="h-10 w-10 bg-rose-600 rounded-xl flex items-center justify-center text-white shrink-0">
                        <Play className="h-5 w-5 fill-current" />
                      </div>
                      <div className="min-w-0">
                        <h3 className="font-bold text-sm text-white truncate">
                          Exercices vidéo ({exercises.length})
                        </h3>
                        <p className="text-xs text-slate-300 truncate">Prescrits par votre kiné</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveTab('exercices')}
                      className="min-h-[40px] px-3 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-bold text-emerald-300 shrink-0 transition-colors"
                    >
                      Voir tout
                    </button>
                  </div>

                  <div className="space-y-3">
                    {exercises.slice(0, 2).map((ex, idx) => (
                      <div key={ex.id || idx} className="bg-slate-950/80 rounded-xl overflow-hidden border border-slate-800">
                        <div className="aspect-video w-full bg-black relative">
                          {ex.url.startsWith('data:video') ? (
                            <video src={ex.url} controls className="w-full h-full object-cover" />
                          ) : (
                            <iframe
                              src={ex.url}
                              title={ex.title}
                              className="w-full h-full border-0"
                              referrerPolicy="strict-origin-when-cross-origin"
                              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                              allowFullScreen
                            />
                          )}
                        </div>
                        <div className="p-3.5 space-y-2">
                          <h4 className="font-bold text-sm text-white line-clamp-1">{ex.title}</h4>
                          {ex.instructions && (
                            <p className="text-xs text-amber-200 bg-amber-950/50 border border-amber-800/40 p-2.5 rounded-xl leading-relaxed">
                              <span className="font-semibold text-amber-100">Consigne :</span> {ex.instructions}
                            </p>
                          )}
                          <div className="flex items-center justify-between gap-2 pt-1">
                            <span className="text-[11px] text-slate-400 tabular-nums">
                              {new Date(ex.date).toLocaleDateString('fr-FR')}
                            </span>
                            {ex.originalUrl && (
                              <a
                                href={ex.originalUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="min-h-[38px] inline-flex items-center gap-1.5 text-xs bg-rose-600 hover:bg-rose-700 text-white px-3 rounded-lg font-semibold transition-colors"
                              >
                                <ExternalLink className="h-3.5 w-3.5" /> YouTube
                              </a>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Sessions / Payments Tracking */}
              {isClubPlayer ? (
                <section className="bg-white rounded-2xl shadow-xs border border-slate-200/80 overflow-hidden">
                  <div className="p-4 border-b border-slate-100 flex items-center justify-between gap-2">
                    <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                      <Activity className="h-4 w-4 text-mint-600" />
                      Historique des séances
                    </h2>
                    <span className="text-xs font-semibold text-emerald-700 flex items-center gap-1">
                      <ShieldCheck className="h-3.5 w-3.5" />
                      {clubName}
                    </span>
                  </div>
                  <div className="divide-y divide-slate-100">
                    {pastAppointments.length === 0 ? (
                      <div className="p-6 text-center text-xs text-slate-500">Aucune séance passée enregistrée.</div>
                    ) : (
                      pastAppointments.slice(0, 8).map((app) => (
                        <div key={app.id} className="p-4 flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <p className="text-xs sm:text-sm font-bold text-slate-900 capitalize tabular-nums">
                              {parseClinicDate(app.date_heure).toLocaleDateString('fr-FR', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' })} · {parseClinicDate(app.date_heure).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}
                            </p>
                            <p className="text-xs text-slate-500 mt-0.5 truncate">
                              {app.notes_seance?.replace(/\[DEMANDE.*?\]/g, '') || 'Séance de soins et rééducation'}
                            </p>
                          </div>
                          <span className="text-xs font-bold text-emerald-700 shrink-0 flex items-center gap-1">
                            <CheckCircle2 className="h-4 w-4" /> Réalisée
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </section>
              ) : (
                <section className="bg-white rounded-2xl shadow-xs border border-slate-200/80 overflow-hidden">
                  <div className="p-4 border-b border-slate-100 flex items-center gap-2">
                    <CreditCard className="h-4 w-4 text-primary-600" />
                    <h2 className="text-sm font-bold text-slate-900">Suivi des règlements</h2>
                  </div>
                  <div className="divide-y divide-slate-100">
                    {pastAppointments.length === 0 ? (
                      <div className="p-6 text-center text-xs text-slate-500">Aucun historique disponible.</div>
                    ) : (
                      pastAppointments.slice(0, 8).map((app) => {
                        const billing = billings.find((b) => b.appointment_id === app.id);
                        const isPaid = app.statut === 'Effectué' || (billing && isPaidBillingStatus(billing.statut));

                        return (
                          <div key={app.id} className="p-4 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <p className="text-xs sm:text-sm font-semibold text-slate-900 tabular-nums">
                                {parseClinicDate(app.date_heure).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: 'numeric' })} · {parseClinicDate(app.date_heure).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}
                              </p>
                              <p className="text-xs text-slate-500 mt-0.5 truncate">
                                {app.notes_seance?.replace(/\[DEMANDE.*?\]/g, '') || 'Séance de suivi'}
                              </p>
                            </div>
                            <div className="flex flex-col items-end gap-1.5 shrink-0">
                              <span
                                className={`text-xs font-bold tabular-nums flex items-center gap-1 ${
                                  isPaid ? 'text-emerald-700' : 'text-orange-700'
                                }`}
                              >
                                {isPaid ? <CheckCircle className="h-3.5 w-3.5" /> : <Clock className="h-3.5 w-3.5" />}
                                {isPaid ? 'Réglé' : 'En attente'}
                                {billing ? ` · ${formatMoney(billing.montant)} DH` : ''}
                              </span>
                              {isPaid && billing && (
                                <button
                                  type="button"
                                  onClick={() => downloadReceipt(billing, app)}
                                  className="min-h-[36px] px-2.5 rounded-lg text-xs font-semibold text-slate-700 hover:text-mint-700 bg-slate-50 hover:bg-mint-50 border border-slate-200 flex items-center gap-1"
                                >
                                  <Download className="h-3.5 w-3.5" /> Reçu
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </section>
              )}

              {/* Direct Cabinet Contact Card (No floating overlap with bottom nav) */}
              <section className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs space-y-3">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Contacter le cabinet</h3>
                  <p className="text-xs text-slate-500 mt-0.5">Une question sur votre séance ou votre suivi ?</p>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <a
                    href="https://wa.me/212678646401"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[46px] rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center justify-center gap-2 transition-colors active:scale-[0.98]"
                  >
                    <MessageCircle className="h-4 w-4" />
                    WhatsApp
                  </a>
                  <a
                    href="tel:+212678646401"
                    className="min-h-[46px] rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center justify-center gap-2 transition-colors active:scale-[0.98]"
                  >
                    <Phone className="h-4 w-4" />
                    Appeler
                  </a>
                </div>
              </section>

              <ReviewSection patientName={`${patient.prenom} ${patient.nom}`} />
            </div>
          </div>
        )}

        {/* Tab Vidéos & Exercices */}
        {activeTab === 'exercices' && (
          <div className="space-y-4">
            <div className="bg-slate-900 text-white rounded-2xl p-5 shadow-sm flex items-center gap-3.5">
              <div className="h-11 w-11 bg-rose-600 rounded-xl flex items-center justify-center text-white shrink-0">
                <Play className="h-5 w-5 fill-current" />
              </div>
              <div className="min-w-0">
                <h2 className="font-bold text-base text-white">Programme d'exercices à domicile</h2>
                <p className="text-xs text-slate-300 mt-0.5">
                  Vidéos personnalisées prescrites par votre kinésithérapeute
                </p>
              </div>
            </div>

            {exercises.length === 0 ? (
              <div className="bg-white rounded-2xl p-8 text-center border border-dashed border-slate-300 space-y-3 shadow-xs">
                <div className="h-12 w-12 bg-rose-50 text-rose-500 rounded-full flex items-center justify-center mx-auto">
                  <Play className="h-6 w-6" />
                </div>
                <h3 className="font-bold text-slate-900 text-base">Aucun exercice prescrit pour l'instant</h3>
                <p className="text-xs text-slate-500 max-w-sm mx-auto leading-relaxed">
                  Votre kinésithérapeute n'a pas encore assigné d'exercices vidéo à votre dossier. Dès qu'un exercice vous sera attribué, il apparaîtra ici.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {exercises.map((ex, idx) => (
                  <div key={ex.id || idx} className="bg-white rounded-2xl shadow-xs border border-slate-200/80 overflow-hidden flex flex-col">
                    <div className="aspect-video bg-black relative">
                      {ex.url.startsWith('data:video') ? (
                        <video src={ex.url} controls className="w-full h-full object-cover" />
                      ) : (
                        <iframe
                          src={ex.url}
                          title={ex.title}
                          className="w-full h-full border-0"
                          referrerPolicy="strict-origin-when-cross-origin"
                          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                          allowFullScreen
                        />
                      )}
                    </div>
                    <div className="p-4 space-y-3 flex-1 flex flex-col justify-between">
                      <div className="space-y-2">
                        <p className="text-[11px] font-bold uppercase tracking-wider text-rose-600 tabular-nums">
                          Exercice {idx + 1} · Ajouté le {new Date(ex.date).toLocaleDateString('fr-FR')}
                        </p>
                        <h4 className="font-bold text-slate-900 text-base">{ex.title}</h4>
                        {ex.instructions && (
                          <div className="bg-amber-50 border border-amber-200/80 rounded-xl p-3 text-xs text-slate-800 space-y-1">
                            <p className="font-bold text-amber-950">Consignes du kiné :</p>
                            <p className="text-slate-700 leading-relaxed">{ex.instructions}</p>
                          </div>
                        )}
                      </div>

                      <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
                        {ex.originalUrl ? (
                          <a
                            href={ex.originalUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="min-h-[44px] inline-flex items-center gap-1.5 text-xs font-bold text-rose-600 hover:text-rose-700 bg-rose-50 hover:bg-rose-100 px-3.5 rounded-xl transition-colors"
                          >
                            <ExternalLink className="h-4 w-4" /> Ouvrir sur YouTube
                          </a>
                        ) : <div />}

                        <span className="text-xs text-emerald-700 font-semibold flex items-center gap-1">
                          <CheckCircle2 className="h-4 w-4 text-emerald-600" /> Prescrit
                        </span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {exercises.length > 0 && (
              <div className="bg-blue-50 border border-blue-200/80 rounded-2xl p-4 text-xs text-blue-900 space-y-1">
                <p className="font-bold">Conseils pour votre rééducation</p>
                <p className="text-blue-800 leading-relaxed">
                  Effectuez ces mouvements lentement et en respirant calmement. En cas de douleur aiguë, stoppez l'exercice et signalez-le lors de votre prochaine séance.
                </p>
              </div>
            )}
          </div>
        )}

        {/* Tab Documents */}
        {activeTab === 'documents' && (
          <div className="max-w-2xl mx-auto space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Button
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[48px] bg-mint-600 hover:bg-mint-700 text-white rounded-2xl shadow-xs flex items-center justify-center gap-2 font-bold text-sm"
              >
                <Upload className="h-4 w-4" /> Importer un fichier
              </Button>
              <Button
                onClick={() => {
                  if (fileInputRef.current) {
                    fileInputRef.current.capture = 'environment';
                    fileInputRef.current.click();
                  }
                }}
                className="min-h-[48px] bg-slate-900 hover:bg-slate-800 text-white rounded-2xl shadow-xs flex items-center justify-center gap-2 font-bold text-sm"
              >
                <Camera className="h-4 w-4" /> Prendre une photo
              </Button>
            </div>

            <input
              type="file"
              accept="image/*,application/pdf"
              ref={fileInputRef}
              className="hidden"
              onChange={handleFileUpload}
            />

            {localDocs.length > 0 && (
              <div className="space-y-2.5">
                <h3 className="text-sm font-bold text-slate-900 px-1">
                  Mes documents envoyés ({localDocs.length})
                </h3>
                {localDocs.map((doc) => (
                  <div
                    key={doc.id}
                    className="bg-white p-3.5 rounded-2xl shadow-xs border border-slate-200/80 flex items-center gap-3"
                  >
                    <div className="h-12 w-12 bg-slate-50 rounded-xl flex items-center justify-center shrink-0 border border-slate-200/80 overflow-hidden">
                      {doc.type.startsWith('image/') ? (
                        <img src={doc.dataUrl} alt={doc.name} loading="lazy" decoding="async" className="h-full w-full object-cover" />
                      ) : (
                        <FileText className="h-5 w-5 text-slate-400" />
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold text-slate-900 truncate">{doc.name}</p>
                      <p className="text-xs text-slate-500 tabular-nums mt-0.5">
                        {new Date(doc.date).toLocaleDateString('fr-FR')} · {doc.type.startsWith('image/') ? 'Image' : 'Document'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteDoc(doc.id)}
                      className="min-h-[44px] min-w-[44px] flex items-center justify-center text-rose-500 hover:text-rose-700 hover:bg-rose-50 rounded-xl transition-colors"
                      aria-label="Supprimer le document"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {exercises.length > 0 && (
              <div className="bg-white border border-slate-200/80 p-4 rounded-2xl flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-bold text-slate-900 flex items-center gap-2">
                    <Play className="h-4 w-4 text-rose-600 fill-current shrink-0" />
                    Exercices prescrits ({exercises.length})
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Consultez vos vidéos dans l'onglet Exercices.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('exercices')}
                  className="min-h-[44px] px-3.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-xs font-bold text-rose-700 shrink-0 flex items-center gap-1"
                >
                  Ouvrir <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            )}

            <div className="bg-white border border-slate-200/80 rounded-2xl p-6 text-center shadow-xs">
              <div className="h-12 w-12 bg-mint-50 rounded-2xl flex items-center justify-center mx-auto mb-3">
                <FileText className="h-6 w-6 text-mint-600" />
              </div>
              <h3 className="text-base font-bold text-slate-900 mb-1.5">Ordonnances & Bilans</h3>
              <p className="text-xs text-slate-600 leading-relaxed max-w-sm mx-auto">
                Importez ou photographiez vos ordonnances, radios ou bilans médicaux pour les retrouver facilement en séance.
              </p>
            </div>
          </div>
        )}

        {/* Tab Profil */}
        {activeTab === 'profil' && (
          <div className="max-w-2xl mx-auto space-y-4">
            <Card className="border border-slate-200/80 shadow-xs rounded-2xl overflow-hidden bg-white">
              <CardContent className="p-0">
                <div className="p-5 sm:p-6 border-b border-slate-100 flex items-center gap-4">
                  <div className="h-14 w-14 bg-emerald-600 rounded-2xl flex items-center justify-center text-white text-lg font-bold shrink-0">
                    {patient.prenom.charAt(0)}{patient.nom.charAt(0)}
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-lg font-bold text-slate-900 truncate">{patient.prenom} {patient.nom}</h2>
                    <p className="text-xs sm:text-sm text-slate-500 truncate mt-0.5 tabular-nums">
                      {patient.telephone || patient.email}
                    </p>
                  </div>
                </div>

                <div className="p-5 sm:p-6 space-y-5">
                  <div className="space-y-2.5">
                    <h3 className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">Coordonnées</h3>
                    <p className="text-sm text-slate-800 flex items-center gap-2.5 tabular-nums">
                      <Phone className="h-4 w-4 text-slate-400 shrink-0" /> {patient.telephone || 'Non renseigné'}
                    </p>
                    <p className="text-sm text-slate-800 flex items-center gap-2.5">
                      <User className="h-4 w-4 text-slate-400 shrink-0" /> {patient.adresse || 'Adresse non renseignée'}
                    </p>
                  </div>

                  <hr className="border-slate-100" />

                  <div className="space-y-2.5">
                    <h3 className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">Dossier Médical</h3>
                    {isClubPlayer && (
                      <p className="text-sm text-slate-800 flex items-center gap-2">
                        <span className="font-medium text-slate-500">Club conventionné :</span>
                        <span className="font-bold text-emerald-700 inline-flex items-center gap-1">
                          <Trophy className="h-4 w-4" />
                          {clubName}
                        </span>
                      </p>
                    )}
                    <p className="text-sm text-slate-800">
                      <span className="font-medium text-slate-500">Pathologie :</span>{' '}
                      {(() => {
                        const summary = getActivePathologySummary(patient, appointments);
                        return summary.activePathologyName !== 'Non renseigné'
                          ? summary.activePathologyName
                          : patient.pathologie || 'Non renseignée';
                      })()}
                    </p>
                    <p className="text-sm text-slate-800">
                      <span className="font-medium text-slate-500">Antécédents :</span>{' '}
                      {mutuelleInfo.cleanAtcd || 'Aucun antécédent particulier'}
                    </p>
                  </div>
                </div>

                <div className="p-4 bg-slate-50 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <Button
                    onClick={() => setIsProfileModalOpen(true)}
                    variant="outline"
                    className="min-h-[46px] bg-white rounded-xl font-semibold text-sm"
                  >
                    <Settings className="h-4 w-4 mr-2" />
                    Modifier mes infos
                  </Button>
                  <Button
                    onClick={() => setIsPasswordModalOpen(true)}
                    variant="outline"
                    className="min-h-[46px] bg-white rounded-xl font-semibold text-sm"
                  >
                    <Key className="h-4 w-4 mr-2" />
                    Mot de passe
                  </Button>
                </div>
              </CardContent>
            </Card>

            {/* Quick Contact & Account Actions */}
            <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs space-y-3">
              <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider">Assistance Cabinet</h3>
              <div className="grid grid-cols-2 gap-2.5">
                <a
                  href="https://wa.me/212678646401"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[46px] rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center justify-center gap-2 transition-colors"
                >
                  <MessageCircle className="h-4 w-4" />
                  WhatsApp
                </a>
                <a
                  href="tel:+212678646401"
                  className="min-h-[46px] rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center justify-center gap-2 transition-colors"
                >
                  <Phone className="h-4 w-4" />
                  Appeler
                </a>
              </div>
              <Button
                type="button"
                variant="outline"
                onClick={handleLogout}
                className="w-full min-h-[46px] rounded-xl border-rose-200 text-rose-600 hover:bg-rose-50 font-semibold text-sm"
              >
                <LogOut className="h-4 w-4 mr-2" />
                Se déconnecter
              </Button>
            </div>
          </div>
        )}
      </main>

      {/* Mobile Thumb-Zone Bottom Navigation Bar (4 destinations, 64px + safe-area) */}
      <nav
        className="fixed bottom-0 inset-x-0 z-40 lg:hidden bg-white/95 backdrop-blur-md border-t border-slate-200/80 pb-safe"
        aria-label="Navigation mobile"
      >
        <div className="grid grid-cols-4 items-center h-16 max-w-lg mx-auto">
          <button
            type="button"
            onClick={() => setActiveTab('accueil')}
            className={`min-h-[48px] flex flex-col items-center justify-center gap-1 transition-colors cursor-pointer ${
              activeTab === 'accueil' ? 'text-emerald-600' : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <Home className={`h-5 w-5 ${activeTab === 'accueil' ? 'stroke-[2.4]' : ''}`} />
            <span className="text-[11px] font-semibold tracking-tight leading-none">Accueil</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('exercices')}
            className={`relative min-h-[48px] flex flex-col items-center justify-center gap-1 transition-colors cursor-pointer ${
              activeTab === 'exercices' ? 'text-emerald-600' : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <div className="relative">
              <Play className={`h-5 w-5 ${activeTab === 'exercices' ? 'fill-emerald-600 text-emerald-600' : ''}`} />
              {exercises.length > 0 && (
                <span className="absolute -top-1.5 -right-2.5 h-4 min-w-4 px-1 rounded-full bg-rose-600 text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                  {exercises.length}
                </span>
              )}
            </div>
            <span className="text-[11px] font-semibold tracking-tight leading-none">Exercices</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('documents')}
            className={`relative min-h-[48px] flex flex-col items-center justify-center gap-1 transition-colors cursor-pointer ${
              activeTab === 'documents' ? 'text-emerald-600' : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <div className="relative">
              <FileText className={`h-5 w-5 ${activeTab === 'documents' ? 'stroke-[2.4]' : ''}`} />
              {localDocs.length > 0 && (
                <span className="absolute -top-1.5 -right-2.5 h-4 min-w-4 px-1 rounded-full bg-slate-800 text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                  {localDocs.length}
                </span>
              )}
            </div>
            <span className="text-[11px] font-semibold tracking-tight leading-none">Documents</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('profil')}
            className={`min-h-[48px] flex flex-col items-center justify-center gap-1 transition-colors cursor-pointer ${
              activeTab === 'profil' ? 'text-emerald-600' : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <User className={`h-5 w-5 ${activeTab === 'profil' ? 'stroke-[2.4]' : ''}`} />
            <span className="text-[11px] font-semibold tracking-tight leading-none">Profil</span>
          </button>
        </div>
      </nav>

      {/* Modals */}

      {/* Appointment Request Modal */}
      <Modal isOpen={isApptModalOpen} onClose={() => setIsApptModalOpen(false)} title="Demander un rendez-vous">
        <form onSubmit={handleRequestAppointment} className="space-y-4">
          {apptMessage.text && (
            <div className={`p-3 rounded-xl text-sm ${apptMessage.type === 'success' ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-700'}`}>
              {apptMessage.text}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1">
              <label className="text-xs font-bold text-slate-700">Date souhaitée</label>
              <input
                type="date"
                required
                min={getMoroccoTodayStr()}
                value={apptDate}
                onChange={(e) => setApptDate(e.target.value)}
                className="w-full min-h-[44px] px-3 text-base sm:text-sm border border-slate-200 rounded-xl focus:ring-2 focus:ring-mint-500 focus:border-mint-500"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-bold text-slate-700">Heure souhaitée</label>
              <input
                type="time"
                required
                value={apptTime}
                onChange={(e) => setApptTime(e.target.value)}
                className="w-full min-h-[44px] px-3 text-base sm:text-sm border border-slate-200 rounded-xl focus:ring-2 focus:ring-mint-500 focus:border-mint-500"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-bold text-slate-700">Motif de la consultation (optionnel)</label>
            <textarea
              value={apptMotif}
              onChange={(e) => setApptMotif(e.target.value)}
              placeholder="Ex: Douleur au dos, suivi..."
              className="w-full p-3 text-base sm:text-sm border border-slate-200 rounded-xl focus:ring-2 focus:ring-mint-500 focus:border-mint-500 h-24 resize-none"
            />
          </div>

          <div className="pt-2 flex justify-end gap-2.5">
            <Button type="button" variant="outline" onClick={() => setIsApptModalOpen(false)} className="min-h-[44px] rounded-xl">
              Annuler
            </Button>
            <Button type="submit" disabled={apptLoading} className="min-h-[44px] bg-mint-600 hover:bg-mint-700 text-white rounded-xl font-bold">
              {apptLoading ? 'Envoi...' : 'Envoyer la demande'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Modal Demande de Changement / Report de RDV */}
      <Modal
        isOpen={rescheduleModalOpen}
        onClose={() => { setRescheduleModalOpen(false); setSelectedApptToReschedule(null); }}
        title="Demander un report de rendez-vous"
      >
        <form onSubmit={handleRequestReschedule} className="space-y-4">
          {rescheduleMessage.text && (
            <div className={`p-3 rounded-xl text-xs font-semibold ${
              rescheduleMessage.type === 'success' ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : 'bg-red-50 text-red-800 border border-red-200'
            }`}>
              {rescheduleMessage.text}
            </div>
          )}

          {selectedApptToReschedule && (
            <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 text-xs">
              <p className="text-slate-500 font-medium">Séance actuelle programmée le :</p>
              <p className="font-bold text-slate-800 text-sm mt-0.5 capitalize tabular-nums">
                {parseClinicDate(selectedApptToReschedule.date_heure).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} à {parseClinicDate(selectedApptToReschedule.date_heure).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1">
              <label className="text-xs font-bold text-slate-700">Nouvelle date souhaitée</label>
              <input
                type="date"
                required
                min={getMoroccoTodayStr()}
                value={newRescheduleDate}
                onChange={(e) => setNewRescheduleDate(e.target.value)}
                className="w-full min-h-[44px] px-3 text-base sm:text-sm border border-slate-200 rounded-xl focus:ring-2 focus:ring-mint-500 outline-none"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-bold text-slate-700">Nouvelle heure souhaitée</label>
              <input
                type="time"
                required
                value={newRescheduleTime}
                onChange={(e) => setNewRescheduleTime(e.target.value)}
                className="w-full min-h-[44px] px-3 text-base sm:text-sm border border-slate-200 rounded-xl focus:ring-2 focus:ring-mint-500 outline-none"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-bold text-slate-700">Précision ou motif (optionnel)</label>
            <textarea
              rows={2}
              value={rescheduleMotif}
              onChange={(e) => setRescheduleMotif(e.target.value)}
              placeholder="Ex: Empêchement professionnel..."
              className="w-full p-3 text-base sm:text-sm border border-slate-200 rounded-xl focus:ring-2 focus:ring-mint-500 outline-none resize-none"
            />
          </div>

          <div className="pt-2 flex justify-end gap-2.5">
            <Button
              type="button"
              variant="outline"
              onClick={() => { setRescheduleModalOpen(false); setSelectedApptToReschedule(null); }}
              className="min-h-[44px] rounded-xl text-xs"
            >
              Annuler
            </Button>
            <Button
              type="submit"
              disabled={rescheduleLoading}
              className="min-h-[44px] rounded-xl text-xs bg-purple-600 hover:bg-purple-700 text-white font-bold"
            >
              {rescheduleLoading ? 'Transmission...' : 'Envoyer au secrétariat'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Edit Profile Modal */}
      <Modal isOpen={isProfileModalOpen} onClose={() => setIsProfileModalOpen(false)} title="Modifier mon profil">
        <form onSubmit={handleUpdateProfile} className="space-y-4">
          {profileMessage.text && (
            <div className={`p-3 rounded-xl text-sm ${profileMessage.type === 'success' ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-700'}`}>
              {profileMessage.text}
            </div>
          )}

          <div className="space-y-3">
            <div>
              <label className="text-xs font-bold text-slate-700">Téléphone</label>
              <input
                type="tel"
                inputMode="tel"
                value={profileForm.telephone}
                onChange={(e) => setProfileForm({...profileForm, telephone: e.target.value})}
                className="w-full min-h-[44px] px-3 mt-1 text-base sm:text-sm border border-slate-200 rounded-xl"
              />
            </div>
            <div>
              <label className="text-xs font-bold text-slate-700">Adresse e-mail</label>
              <input
                type="email"
                inputMode="email"
                value={profileForm.email}
                onChange={(e) => setProfileForm({...profileForm, email: e.target.value})}
                className="w-full min-h-[44px] px-3 mt-1 text-base sm:text-sm border border-slate-200 rounded-xl"
              />
            </div>
            <div>
              <label className="text-xs font-bold text-slate-700">Adresse postale</label>
              <input
                type="text"
                value={profileForm.adresse}
                onChange={(e) => setProfileForm({...profileForm, adresse: e.target.value})}
                className="w-full min-h-[44px] px-3 mt-1 text-base sm:text-sm border border-slate-200 rounded-xl"
              />
            </div>
            <hr className="my-2 border-slate-100" />
            <div>
              <label className="text-xs font-bold text-slate-700">Ma Pathologie principale</label>
              <input
                type="text"
                value={profileForm.pathologie}
                onChange={(e) => setProfileForm({...profileForm, pathologie: e.target.value})}
                placeholder="Ex: Lombalgie chronique"
                className="w-full min-h-[44px] px-3 mt-1 text-base sm:text-sm border border-slate-200 rounded-xl"
              />
            </div>
            <div>
              <label className="text-xs font-bold text-slate-700">Antécédents & Remarques médicales</label>
              <textarea
                value={profileForm.atcd}
                onChange={(e) => setProfileForm({...profileForm, atcd: e.target.value})}
                placeholder="Allergies, opérations précédentes..."
                className="w-full p-3 mt-1 text-base sm:text-sm border border-slate-200 rounded-xl h-24 resize-none"
              />
            </div>
          </div>

          <div className="pt-2 flex justify-end gap-2.5">
            <Button type="button" variant="outline" onClick={() => setIsProfileModalOpen(false)} className="min-h-[44px] rounded-xl">
              Annuler
            </Button>
            <Button type="submit" disabled={profileLoading} className="min-h-[44px] rounded-xl bg-mint-600 hover:bg-mint-700 text-white font-bold">
              {profileLoading ? 'Enregistrement...' : 'Enregistrer'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Password Change Modal */}
      <Modal
        isOpen={isPasswordModalOpen}
        onClose={() => setIsPasswordModalOpen(false)}
        title={isStaffPreview ? `Mot de passe patient — ${patient?.prenom || ''} ${patient?.nom || ''}` : 'Changer mon mot de passe'}
      >
        <form onSubmit={handleChangePassword} className="space-y-4">
          {isStaffPreview && (
            <div className="p-3 rounded-xl text-xs bg-blue-50 text-blue-800 border border-blue-200">
              Mode Aperçu Cabinet : ce formulaire modifie uniquement le mot de passe du patient{' '}
              <strong>{patient?.prenom} {patient?.nom}</strong> (votre compte praticien/administrateur reste inchangé).
            </div>
          )}
          {passwordMessage.text && (
            <div className={`p-3 rounded-xl text-sm ${passwordMessage.type === 'success' ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-700'}`}>
              {passwordMessage.text}
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-slate-700">Nouveau mot de passe</label>
            <input
              type="password"
              required
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="w-full min-h-[44px] px-3 text-base sm:text-sm border border-slate-200 rounded-xl focus:ring-2 focus:ring-mint-500 focus:border-mint-500"
              minLength={6}
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-slate-700">Confirmer le mot de passe</label>
            <input
              type="password"
              required
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="w-full min-h-[44px] px-3 text-base sm:text-sm border border-slate-200 rounded-xl focus:ring-2 focus:ring-mint-500 focus:border-mint-500"
              minLength={6}
            />
          </div>

          <div className="pt-2 flex justify-end gap-2.5">
            <Button type="button" variant="outline" onClick={() => setIsPasswordModalOpen(false)} className="min-h-[44px] rounded-xl">
              Annuler
            </Button>
            <Button type="submit" disabled={passwordLoading} className="min-h-[44px] rounded-xl bg-mint-600 hover:bg-mint-700 text-white font-bold">
              {passwordLoading ? 'Mise à jour...' : 'Enregistrer'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
