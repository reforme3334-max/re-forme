import React, { useState, useEffect } from 'react';
import { supabase, supabaseUrl, supabaseAnonKey, clearStoredAuthSession } from '../lib/supabaseClient';
import { LogOut, AlertCircle, Calendar, Clock, CheckCircle, CreditCard, Activity, User, Key, FileText, Settings, Phone, MessageCircle, Plus, Download, Camera, Upload, Trash2, Image as ImageIcon, Play, HeartPulse, ExternalLink, CheckCircle2, ChevronRight, Trophy, ShieldCheck, Bell, BellRing, Sparkles, CalendarPlus, X, Check } from 'lucide-react';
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
import { ensurePushSubscription, syncExistingPushSubscription } from '../lib/pwaServiceWorker';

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
    void syncExistingPushSubscription(patient.id);
  }, [patient?.id, isStaffPreview, browserNotifPermission]);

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
            const lightPhones = await fetchAllRows('patients', 'id, telephone');
            for (const row of lightPhones || []) {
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
        // Check if user is a patient with a standard email or staff previewing a patient's portal
        const res = await supabase.from('patients').select(safeCols).ilike('email', userEmail.trim());
        if (!res.error && res.data && res.data.length > 0) {
          patientDataList = res.data;
          setIsStaffPreview(false);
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
      
      const { data: appts } = await supabase
        .from('appointments')
        .select('*')
        .in('patient_id', samePersonIds)
        .order('date_heure', { ascending: true });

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

      const { data: bills } = await supabase
        .from('billings')
        .select('*')
        .in('patient_id', samePersonIds);

      if (bills) setBillings(sanitizeBillings(bills, loadedAppts));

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
    setPainSaving(true);
    setPainSuccessMsg('');
    try {
      const now = getMoroccoNow();
      const todayStr = getMoroccoTodayStr();
      const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      
      const newEntry: PainLogItem = {
        id: Date.now().toString(),
        score: painLevel,
        note: painNote.trim(),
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
    if (newPassword !== confirmPassword) {
      setPasswordMessage({ type: 'error', text: 'Les mots de passe ne correspondent pas.' });
      return;
    }
    if (newPassword.length < 6) {
      setPasswordMessage({ type: 'error', text: 'Le mot de passe doit contenir au moins 6 caractères.' });
      return;
    }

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
          newPassword
        );
        setPatient({ ...patient, has_access: true });
        setPasswordMessage({
          type: 'success',
          text: `Mot de passe du patient (${res.canonicalPhone}) mis à jour avec succès !`,
        });
      } else {
        const { error } = await supabase.auth.updateUser({ password: newPassword });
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
    if (!apptDate || !apptTime) {
      setApptMessage({ type: 'error', text: 'Veuillez sélectionner une date et une heure.' });
      return;
    }
    setApptLoading(true);
    try {
      // Create a pending appointment request with statut: 'En attente'
      const { error } = await supabase.from('appointments').insert({
        patient_id: patient.id,
        date_heure: toClinicIsoString(apptDate, apptTime),
        statut: 'En attente',
        duree: 30, // Default duration
        notes_seance: `[DEMANDE_RDV] Motif: ${apptMotif || 'Séance de kinésithérapie'}`
      });
      if (error) throw error;
      
      setApptMessage({ type: 'success', text: 'Demande envoyée ! Le secrétariat a été notifié et va valider votre créneau.' });
      setApptDate('');
      setApptTime('');
      setApptMotif('');
      fetchPatientData();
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
    if (!newRescheduleDate || !newRescheduleTime || !selectedApptToReschedule) {
      setRescheduleMessage({ type: 'error', text: 'Veuillez choisir la nouvelle date et heure souhaitées.' });
      return;
    }
    setRescheduleLoading(true);
    try {
      const origDateStr = selectedApptToReschedule.date_heure;
      const notesFormatted = buildAppointmentNoteWithMetadata({
        text: `[DEMANDE_REPORT] Date souhaitée: ${newRescheduleDate} à ${newRescheduleTime} | Motif: ${rescheduleMotif || 'Empêchement'} || Initial: ${origDateStr}`,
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

      setRescheduleMessage({ 
        type: 'success', 
        text: 'Votre demande de changement a été notifiée au secrétariat avec succès ! Vous recevrez une confirmation.' 
      });
      fetchPatientData();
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
    setProfileLoading(true);
    try {
      const existingMut = parsePatientMutuelle(patient);
      const cleanProfileAtcd = (profileForm.atcd || '').trim();
      const preservedAtcd = existingMut.hasExplicitTag
        ? serializeAtcdWithMutuelle(cleanProfileAtcd, existingMut.isMutualiste, existingMut.organisme, existingMut.club)
        : existingMut.hasClubTag && existingMut.club
          ? [cleanProfileAtcd, `[[CLUB:${existingMut.club}]]`].filter(Boolean).join(' ')
          : cleanProfileAtcd;
      const payloadToSave = {
        ...profileForm,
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
    exportPatientReceiptPDF(tpl, {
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
    try {
      const { permission } = await ensurePushSubscription(patient?.id);
      setBrowserNotifPermission(permission);
      if (permission === 'granted') {
        triggerBrowserNotificationIfAllowed(
          'ReForme Center — Alertes activées',
          'Vous recevrez désormais vos rappels de rendez-vous et de suivi EVA.',
          `welcome_${patient.id}_${todayStr}`
        );
      }
    } catch {}
  };

  // Trigger native browser notification (once per day) when permission is granted
  if (
    typeof window !== 'undefined' &&
    browserNotifPermission === 'granted' &&
    !isStaffPreview
  ) {
    if (nextApptMeta && nextApptMeta.diffDays <= 1) {
      triggerBrowserNotificationIfAllowed(
        `Rappel RDV — ${nextApptMeta.badgeLabel}`,
        `Séance au Centre ReForme le ${nextApptMeta.fullDateLabel} à ${nextApptMeta.timeLabel}.`,
        `rdv_${patient.id}_${nextAppointment.id}_${todayStr}`
      );
    }
    if (!hasLoggedEvaToday) {
      triggerBrowserNotificationIfAllowed(
        'Suivi douleur EVA du jour',
        'Prenez 10 secondes pour noter votre niveau de douleur (1 à 10) sur votre Espace Patient.',
        `eva_${patient.id}_${todayStr}`
      );
    }
    if (unreadClinicNotifs.length > 0) {
      const latestUnread = unreadClinicNotifs[0];
      triggerBrowserNotificationIfAllowed(
        latestUnread.title,
        latestUnread.message,
        `clinic_${latestUnread.id}`
      );
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 pb-20 font-sans">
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
              className="bg-mint-600 hover:bg-mint-700 text-white font-bold px-3 py-1 rounded-lg whitespace-nowrap transition-colors"
            >
              Tester la connexion patient
            </button>
            <button
              type="button"
              onClick={() => {
                window.location.hash = 'patient-detail';
              }}
              className="bg-white/10 hover:bg-white/20 text-white font-bold px-3 py-1 rounded-lg whitespace-nowrap transition-colors"
            >
              ← Retour à la fiche patient
            </button>
          </div>
        </div>
      )}
      {/* Header */}
      <div className="bg-white px-5 pt-4 pb-2 shadow-sm sticky top-0 z-20 flex flex-col border-b border-slate-100">
        <div className="flex justify-between items-center mb-4">
          <div>
            <h1 className="text-lg font-bold text-slate-900 tracking-tight">
              <span className="text-mint-500">Re</span>Forme Center
            </h1>
            <p className="text-sm text-slate-500 font-medium mt-0.5">Bonjour, {patient.prenom}</p>
          </div>
          <div className="flex items-center gap-1.5" ref={notifDropdownRef}>
            <PWAInstallButton variant="compact" />
            {/* Patient Notification Bell */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setIsNotifOpen((prev) => !prev)}
                className={`relative p-2 rounded-full transition-colors ${
                  isNotifOpen
                    ? 'bg-amber-100 text-amber-700'
                    : activeReminderCount > 0
                    ? 'bg-amber-50 text-amber-600 hover:bg-amber-100'
                    : 'bg-slate-50 text-slate-500 hover:bg-slate-100 hover:text-slate-800'
                }`}
                title="Mes notifications & rappels"
              >
                <Bell className={`h-4 w-4 ${unreadClinicNotifs.length > 0 ? 'animate-wiggle' : ''}`} />
                {activeReminderCount > 0 && (
                  <span className="absolute -top-1 -right-1 h-4 min-w-4 px-1 rounded-full bg-rose-500 text-white text-[10px] font-black flex items-center justify-center ring-2 ring-white">
                    {activeReminderCount}
                  </span>
                )}
              </button>

              {isNotifOpen && (
                <div className="absolute right-0 mt-2 w-[320px] sm:w-[370px] max-w-[calc(100vw-2rem)] bg-white rounded-2xl shadow-2xl border border-slate-200 z-50 overflow-hidden">
                  <div className="p-3.5 bg-slate-900 text-white flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <BellRing className="h-4 w-4 text-amber-400" />
                      <div>
                        <h3 className="text-xs font-bold">Mes Rappels & Notifications</h3>
                        <p className="text-[10px] text-slate-400">Suivi EVA & prochains rendez-vous</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {unreadClinicNotifs.length > 0 && (
                        <button
                          type="button"
                          onClick={() => handleMarkClinicNotifsRead(unreadClinicNotifs.map((n) => n.id))}
                          className="text-[10px] font-bold text-mint-300 hover:text-mint-200 px-2 py-1 rounded bg-white/10"
                        >
                          Tout lire
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setIsNotifOpen(false)}
                        className="p-1 text-slate-400 hover:text-white"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  <div className="max-h-[380px] overflow-y-auto divide-y divide-slate-100 p-2 space-y-2">
                    {/* Browser notification opt-in bar */}
                    {browserNotifPermission === 'default' && (
                      <div className="p-2.5 rounded-xl bg-indigo-50 border border-indigo-100 flex items-center justify-between gap-2">
                        <div className="text-[11px] text-indigo-900 leading-snug">
                          <p className="font-bold">Activer les alertes sur cet appareil</p>
                          <p className="text-[10px] text-indigo-700">Recevez un rappel automatique avant vos RDV.</p>
                        </div>
                        <button
                          type="button"
                          onClick={handleEnableBrowserNotifications}
                          className="px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[10px] font-bold shrink-0"
                        >
                          Activer
                        </button>
                      </div>
                    )}

                    {/* Auto EVA encouragement item */}
                    {!hasLoggedEvaToday ? (
                      <div className="p-3 rounded-xl bg-rose-50/70 border border-rose-200 space-y-2">
                        <div className="flex items-start gap-2.5">
                          <div className="h-7 w-7 rounded-lg bg-rose-500 text-white flex items-center justify-center shrink-0">
                            <HeartPulse className="h-4 w-4" />
                          </div>
                          <div className="flex-1">
                            <p className="text-xs font-bold text-rose-950">Notez votre douleur (Échelle EVA)</p>
                            <p className="text-[11px] text-rose-800 mt-0.5 leading-relaxed">
                              {nextApptMeta && nextApptMeta.diffDays <= 1
                                ? "Votre séance approche : renseignez votre score EVA avant votre rendez-vous."
                                : "Prenez 10 secondes pour évaluer votre douleur aujourd'hui (1 à 10)."}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={scrollToEvaSection}
                          className="w-full py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold transition-colors"
                        >
                          Remplir mon score EVA →
                        </button>
                      </div>
                    ) : (
                      <div className="p-2.5 rounded-xl bg-emerald-50/70 border border-emerald-200 flex items-center gap-2 text-xs text-emerald-800">
                        <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                        <span>Score EVA du jour enregistré ({todayPainLog?.score}/10). Bravo !</span>
                      </div>
                    )}

                    {/* Auto Next Appointment Reminder */}
                    {nextAppointment && nextApptMeta && (
                      <div className="p-3 rounded-xl bg-blue-50/70 border border-blue-200 space-y-2">
                        <div className="flex items-start gap-2.5">
                          <div className="h-7 w-7 rounded-lg bg-blue-600 text-white flex items-center justify-center shrink-0">
                            <Calendar className="h-4 w-4" />
                          </div>
                          <div className="flex-1">
                            <div className="flex items-center justify-between gap-1">
                              <p className="text-xs font-bold text-blue-950">Prochain rendez-vous</p>
                              <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-blue-600 text-white">
                                {nextApptMeta.badgeLabel}
                              </span>
                            </div>
                            <p className="text-[11px] text-blue-900 font-semibold mt-0.5 capitalize">
                              {nextApptMeta.fullDateLabel} à {nextApptMeta.timeLabel}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => downloadRdvCalendarIcs(nextAppointment, `${patient.prenom} ${patient.nom}`)}
                          className="w-full py-1.5 rounded-lg bg-white hover:bg-blue-50 border border-blue-200 text-blue-700 text-[11px] font-bold flex items-center justify-center gap-1.5"
                        >
                          <CalendarPlus className="h-3.5 w-3.5" />
                          Ajouter à mon calendrier (.ics)
                        </button>
                      </div>
                    )}

                    {/* Clinic-sent custom notifications */}
                    {clinicNotifications.length > 0 && (
                      <div className="space-y-1.5 pt-1">
                        <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider px-1">
                          Messages du cabinet ({clinicNotifications.length})
                        </p>
                        {clinicNotifications.slice(0, 8).map((notif) => {
                          const isUnread = !notif.readAt;
                          return (
                            <div
                              key={notif.id}
                              className={`p-2.5 rounded-xl border text-xs space-y-1.5 ${
                                isUnread
                                  ? 'bg-amber-50/80 border-amber-200'
                                  : 'bg-slate-50/70 border-slate-100 opacity-80'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <span className="font-bold text-slate-900 flex items-center gap-1.5">
                                  {isUnread && <span className="h-2 w-2 rounded-full bg-amber-500 shrink-0" />}
                                  {notif.title}
                                </span>
                                <span className="text-[10px] text-slate-400 shrink-0">
                                  {new Date(notif.createdAt).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })}
                                </span>
                              </div>
                              <p className="text-[11px] text-slate-700 leading-relaxed">{notif.message}</p>
                              <div className="flex items-center justify-between pt-0.5">
                                {notif.type === 'eva_encouragement' && !hasLoggedEvaToday ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      handleMarkClinicNotifsRead([notif.id]);
                                      scrollToEvaSection();
                                    }}
                                    className="text-[11px] font-bold text-rose-600 hover:underline"
                                  >
                                    Noter mon score EVA →
                                  </button>
                                ) : <span />}
                                {isUnread && (
                                  <button
                                    type="button"
                                    onClick={() => handleMarkClinicNotifsRead([notif.id])}
                                    className="text-[10px] font-semibold text-slate-500 hover:text-slate-800 flex items-center gap-1"
                                  >
                                    <Check className="h-3 w-3" /> Lu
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
              onClick={() => setIsPasswordModalOpen(true)} 
              className="p-2 text-slate-400 hover:text-mint-600 bg-slate-50 hover:bg-mint-50 rounded-full transition-colors"
              title="Changer le mot de passe"
            >
              <Key className="h-4 w-4" />
            </button>
            <button 
              onClick={handleLogout} 
              className="p-2 text-slate-400 hover:text-red-600 bg-slate-50 hover:bg-red-50 rounded-full transition-colors"
              title="Se déconnecter"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex space-x-3 overflow-x-auto no-scrollbar text-sm font-medium border-t border-slate-100 pt-2 px-1">
          <button 
            onClick={() => setActiveTab('accueil')}
            className={`pb-2 whitespace-nowrap flex items-center gap-1.5 ${activeTab === 'accueil' ? 'border-b-2 border-mint-500 text-mint-700 font-bold' : 'text-slate-500 hover:text-slate-800'}`}
          >
            Accueil
          </button>
          <button 
            onClick={() => setActiveTab('exercices')}
            className={`pb-2 whitespace-nowrap flex items-center gap-1.5 ${activeTab === 'exercices' ? 'border-b-2 border-red-500 text-red-600 font-bold' : 'text-slate-500 hover:text-slate-800'}`}
          >
            <Play className="h-3.5 w-3.5 text-red-500 fill-current" />
            Vidéos & Exercices
            {exercises.length > 0 && (
              <span className="ml-0.5 px-1.5 py-0.2 text-[10px] font-bold rounded-full bg-red-100 text-red-700">
                {exercises.length}
              </span>
            )}
          </button>
          <button 
            onClick={() => setActiveTab('documents')}
            className={`pb-2 whitespace-nowrap flex items-center gap-1.5 ${activeTab === 'documents' ? 'border-b-2 border-mint-500 text-mint-700 font-bold' : 'text-slate-500 hover:text-slate-800'}`}
          >
            Documents
          </button>
          <button 
            onClick={() => setActiveTab('profil')}
            className={`pb-2 whitespace-nowrap flex items-center gap-1.5 ${activeTab === 'profil' ? 'border-b-2 border-mint-500 text-mint-700 font-bold' : 'text-slate-500 hover:text-slate-800'}`}
          >
            Mon Profil
          </button>
        </div>
      </div>

      <div className="max-w-md mx-auto p-4 space-y-6 mt-2">
        
        {activeTab === 'accueil' && (
          <>
            {/* Section Exercices Recommandés placée tout en haut de l'Accueil pour visibilité immédiate */}
            {exercises.length > 0 && (
              <section className="bg-gradient-to-br from-slate-900 via-slate-800 to-slate-900 text-white rounded-2xl p-5 shadow-md space-y-3.5 border border-red-500/30">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <div className="h-9 w-9 bg-red-600 rounded-xl flex items-center justify-center text-white shadow-sm flex-shrink-0">
                      <Play className="h-5 w-5 fill-current" />
                    </div>
                    <div>
                      <h3 className="font-bold text-sm text-white flex items-center gap-2">
                        Programme d'exercices vidéo
                        <span className="px-1.5 py-0.5 text-[10px] bg-red-500/20 text-red-300 font-bold rounded border border-red-500/30">
                          {exercises.length} vidéo{exercises.length > 1 ? 's' : ''}
                        </span>
                      </h3>
                      <p className="text-xs text-slate-300">Prescrit par votre kinésithérapeute</p>
                    </div>
                  </div>
                  <button 
                    onClick={() => setActiveTab('exercices')}
                    className="text-xs font-semibold text-mint-400 hover:text-mint-300 underline underline-offset-2 flex items-center gap-0.5"
                  >
                    Voir tout ({exercises.length})
                  </button>
                </div>

                {/* Liste complète des exercices prescrits directement accessible sur l'Accueil */}
                <div className="space-y-3">
                  {exercises.map((ex, idx) => (
                    <div key={ex.id || idx} className="bg-slate-950/70 rounded-xl overflow-hidden border border-slate-700/60">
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
                          <div className="text-xs text-amber-200 bg-amber-950/50 border border-amber-800/40 p-2 rounded-lg">
                            <span className="font-semibold text-amber-100">Consigne :</span> {ex.instructions}
                          </div>
                        )}
                        <div className="flex items-center justify-between pt-1">
                          <span className="text-[11px] text-slate-400">
                            Ajouté le {new Date(ex.date).toLocaleDateString('fr-FR')}
                          </span>
                          {ex.originalUrl && (
                            <a 
                              href={ex.originalUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-xs bg-red-600 hover:bg-red-700 text-white px-2.5 py-1 rounded-lg font-semibold transition-colors"
                            >
                              <ExternalLink className="h-3 w-3" /> Ouvrir sur YouTube
                            </a>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Quick Actions */}
            <div className="flex gap-3">
              <Button onClick={() => setIsApptModalOpen(true)} className="flex-1 bg-mint-600 hover:bg-mint-700 text-white shadow-sm flex items-center justify-center gap-2 font-bold py-2.5">
                <Plus className="h-4 w-4" /> Demander un nouveau RDV
              </Button>
            </div>

            {/* Notifications & Demandes en attente */}
            <div className="space-y-3">
              <PWAInstallButton variant="banner" />

              {/* Notifications personnalisées envoyées par le cabinet */}
              {unreadClinicNotifs.slice(0, 2).map((notif) => (
                <div
                  key={notif.id}
                  className={`rounded-2xl p-4 border shadow-xs flex items-start gap-3 ${
                    notif.type === 'eva_encouragement'
                      ? 'bg-gradient-to-r from-rose-50 to-amber-50 border-rose-200'
                      : 'bg-gradient-to-r from-blue-50 to-indigo-50 border-blue-200'
                  }`}
                >
                  <div
                    className={`h-9 w-9 rounded-xl flex items-center justify-center flex-shrink-0 text-white shadow-xs ${
                      notif.type === 'eva_encouragement' ? 'bg-rose-500' : 'bg-blue-600'
                    }`}
                  >
                    {notif.type === 'eva_encouragement' ? (
                      <HeartPulse className="h-4 w-4" />
                    ) : (
                      <BellRing className="h-4 w-4" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="text-[10px] font-black uppercase tracking-wider text-slate-500">
                          Message du cabinet • {notif.createdBy || 'ReForme Center'}
                        </span>
                        <h3 className="font-bold text-sm text-slate-900 mt-0.5">{notif.title}</h3>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleMarkClinicNotifsRead([notif.id])}
                        className="p-1 text-slate-400 hover:text-slate-700 rounded-lg"
                        title="Marquer comme lu"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                    <p className="text-xs text-slate-700 mt-1 leading-relaxed">{notif.message}</p>
                    <div className="flex flex-wrap items-center gap-2 mt-2.5">
                      {notif.type === 'eva_encouragement' && !hasLoggedEvaToday && (
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => {
                            handleMarkClinicNotifsRead([notif.id]);
                            scrollToEvaSection();
                          }}
                          className="h-7 px-3 text-xs bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-lg"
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
                          className="h-7 px-3 text-xs bg-white border-blue-200 text-blue-700 hover:bg-blue-50 font-bold rounded-lg"
                        >
                          <CalendarPlus className="h-3.5 w-3.5 mr-1" />
                          Ajouter à mon calendrier
                        </Button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleMarkClinicNotifsRead([notif.id])}
                        className="text-[11px] font-semibold text-slate-500 hover:text-slate-800 px-2 py-1"
                      >
                        J'ai compris
                      </button>
                    </div>
                  </div>
                </div>
              ))}

              {/* Rappel d'encouragement quotidien pour le score EVA */}
              {!hasLoggedEvaToday && !evaDismissedToday && (
                <div className="bg-gradient-to-r from-rose-50 via-orange-50/70 to-amber-50 border border-rose-200/90 rounded-2xl p-4 shadow-xs">
                  <div className="flex items-start gap-3">
                    <div className="h-9 w-9 rounded-xl bg-rose-500 text-white flex items-center justify-center flex-shrink-0 shadow-xs">
                      <Sparkles className="h-4 w-4" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <span className="inline-block text-[10px] font-black uppercase tracking-wider text-rose-700 bg-rose-100 px-2 py-0.5 rounded-full">
                            Suivi douleur EVA du jour
                          </span>
                          <h3 className="font-bold text-sm text-slate-900 mt-1">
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
                          className="p-1 text-slate-400 hover:text-slate-700 rounded-lg"
                          title="Masquer pour aujourd'hui"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                      <p className="text-xs text-slate-700 mt-1 leading-relaxed">
                        {nextApptMeta && nextApptMeta.diffDays <= 1
                          ? `Votre prochaine séance a lieu ${nextApptMeta.diffDays === 0 ? "aujourd'hui" : 'demain'} : notez votre score EVA (1 à 10) pour aider votre kiné à préparer votre soin.`
                          : painLogs.length > 0
                          ? `Vous avez déjà ${painLogs.length} évaluation${painLogs.length > 1 ? 's' : ''} enregistrée${painLogs.length > 1 ? 's' : ''}. Prenez 10 secondes pour noter votre douleur du jour !`
                          : `Prenez 10 secondes pour noter votre niveau de douleur sur l'échelle EVA : votre score est synchronisé en direct avec votre kinésithérapeute.`}
                      </p>
                      <div className="mt-2.5 flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          size="sm"
                          onClick={scrollToEvaSection}
                          className="h-8 px-3.5 text-xs bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-xl shadow-xs"
                        >
                          <HeartPulse className="h-3.5 w-3.5 mr-1.5" />
                          Remplir mon score EVA maintenant
                        </Button>
                        {browserNotifPermission === 'default' && (
                          <button
                            type="button"
                            onClick={handleEnableBrowserNotifications}
                            className="text-[11px] font-semibold text-indigo-700 hover:underline px-2 py-1 flex items-center gap-1"
                          >
                            <Bell className="h-3 w-3" /> Activer les rappels
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Demandes en cours de traitement par le secrétariat */}
              {pendingRequests.map((req) => {
                const isReport = req.notes_seance?.includes('REPORT');
                return (
                  <div 
                    key={req.id} 
                    className={`rounded-2xl p-4 border shadow-xs flex items-start gap-3 ${
                      isReport ? 'bg-purple-50/90 border-purple-200' : 'bg-amber-50/90 border-amber-200'
                    }`}
                  >
                    <Clock className={`h-5 w-5 flex-shrink-0 mt-0.5 ${isReport ? 'text-purple-600' : 'text-amber-600'}`} />
                    <div className="flex-1">
                      <div className="flex items-center justify-between">
                        <h3 className={`font-bold text-xs uppercase tracking-wider ${isReport ? 'text-purple-900' : 'text-amber-900'}`}>
                          {isReport ? 'Demande de report en attente' : 'Demande de rendez-vous reçue'}
                        </h3>
                        <span className={`text-[10px] font-black px-2 py-0.5 rounded-full ${
                          isReport ? 'bg-purple-200 text-purple-800' : 'bg-amber-200 text-amber-800'
                        }`}>
                          En cours de validation
                        </span>
                      </div>
                      <p className="text-xs text-slate-700 mt-1 font-medium">
                        {isReport 
                          ? req.notes_seance?.replace(/\|\|Initial:.*?$/, '')
                          : `Créneau souhaité : ${parseClinicDate(req.date_heure).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })} à ${parseClinicDate(req.date_heure).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`
                        }
                      </p>
                      <p className="text-[11px] text-slate-500 mt-1 italic">
                        Le secrétariat du cabinet a été notifié et valide votre créneau dans les plus brefs délais.
                      </p>
                    </div>
                  </div>
                );
              })}

              {!isClubPlayer && (unpaidPortalBillings.length > 0 || unpaidAppointments.length > 0) && (
                <div className="bg-orange-50 border border-orange-200 rounded-2xl p-4 flex items-start gap-3 shadow-sm">
                  <AlertCircle className="h-6 w-6 text-orange-500 flex-shrink-0 mt-0.5" />
                  <div>
                    <h3 className="font-semibold text-orange-800 text-base">Action requise</h3>
                    <p className="text-sm text-orange-700 mt-1 leading-relaxed">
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

              {/* Bannière Joueur Conventionné */}
              {isClubPlayer && (
                <div className="bg-gradient-to-r from-emerald-50 via-teal-50 to-blue-50 border border-emerald-200/80 rounded-2xl p-4 flex items-center justify-between gap-3 shadow-xs">
                  <div className="flex items-center gap-3">
                    <div className="h-10 w-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center flex-shrink-0 font-bold shadow-xs">
                      <Trophy className="h-5 w-5" />
                    </div>
                    <div>
                      <span className="text-[10px] font-bold text-emerald-800 uppercase tracking-wider bg-emerald-100/90 px-2.5 py-0.5 rounded-full border border-emerald-200">
                        Club Partenaire Conventionné
                      </span>
                      <h3 className="font-black text-slate-900 text-sm mt-1">
                        {clubName}
                      </h3>
                      <p className="text-xs text-slate-600 mt-0.5">
                        Prise en charge directe par convention du club — Aucun règlement requis au cabinet.
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* Prochaine séance planifiée */}
              {nextAppointment && nextApptMeta ? (
                <div className={`rounded-2xl p-4 shadow-sm transition-all border ${
                  nextApptMeta.urgency === 'today'
                    ? 'bg-gradient-to-br from-emerald-50 via-white to-teal-50/40 border-emerald-300 ring-1 ring-emerald-200'
                    : nextApptMeta.urgency === 'tomorrow'
                    ? 'bg-gradient-to-br from-blue-50 via-white to-indigo-50/40 border-blue-300'
                    : 'bg-white border-slate-200 hover:border-slate-300'
                }`}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3">
                      <div className={`h-10 w-10 rounded-xl flex items-center justify-center flex-shrink-0 font-bold ${
                        nextApptMeta.urgency === 'today'
                          ? 'bg-emerald-600 text-white shadow-xs'
                          : 'bg-blue-50 text-blue-600'
                      }`}>
                        <Calendar className="h-5 w-5" />
                      </div>
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">
                            Prochaine séance confirmée
                          </span>
                          <span className={`text-[10px] font-black px-2 py-0.5 rounded-full ${
                            nextApptMeta.urgency === 'today'
                              ? 'bg-emerald-600 text-white'
                              : nextApptMeta.urgency === 'tomorrow'
                              ? 'bg-blue-600 text-white'
                              : 'bg-blue-100 text-blue-800'
                          }`}>
                            {nextApptMeta.badgeLabel}
                          </span>
                        </div>
                        <p className="text-sm font-black text-slate-900 mt-1 capitalize">
                          {nextApptMeta.fullDateLabel} à {nextApptMeta.timeLabel}
                        </p>
                        <p className="text-xs text-slate-500 mt-0.5">
                          {nextAppointment.notes_seance?.replace(/\[DEMANDE.*?\]/g, '') || 'Séance de kinésithérapie'}
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* Actions : Ajouter au calendrier & Demander un report */}
                  <div className="mt-3 pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => downloadRdvCalendarIcs(nextAppointment, `${patient.prenom} ${patient.nom}`)}
                      className="text-xs font-bold text-blue-700 border-blue-200 hover:bg-blue-50 h-8 rounded-xl flex items-center gap-1.5"
                    >
                      <CalendarPlus className="h-3.5 w-3.5" />
                      Ajouter à l'agenda
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setSelectedApptToReschedule(nextAppointment);
                        setNewRescheduleDate('');
                        setNewRescheduleTime('');
                        setRescheduleMotif('');
                        setRescheduleModalOpen(true);
                      }}
                      className="text-xs font-bold text-slate-700 hover:text-purple-700 hover:bg-purple-50 hover:border-purple-200 h-8 rounded-xl flex items-center gap-1.5"
                    >
                      <Clock className="h-3.5 w-3.5 text-purple-600" />
                      Demander un report
                    </Button>
                  </div>
                </div>
              ) : pendingRequests.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-2xl p-5 text-center shadow-sm">
                  <div className="h-10 w-10 bg-slate-50 rounded-full flex items-center justify-center mx-auto mb-2">
                    <Calendar className="h-5 w-5 text-slate-400" />
                  </div>
                  <p className="text-sm font-medium text-slate-600">Aucune séance prévue prochainement.</p>
                </div>
              ) : null}

              {/* Autres rendez-vous à venir */}
              {upcomingAppointments.length > 1 && (
                <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
                      <Calendar className="h-3.5 w-3.5 text-blue-600" />
                      Autres rendez-vous programmés ({upcomingAppointments.length - 1})
                    </span>
                    <span className="text-[10px] font-semibold text-blue-700 bg-blue-50 px-2 py-0.5 rounded-full border border-blue-100">
                      Confirmés
                    </span>
                  </div>
                  <div className="divide-y divide-slate-100">
                    {upcomingAppointments.slice(1).map((appt) => (
                      <div key={appt.id} className="py-2.5 first:pt-1 last:pb-1 flex items-center justify-between gap-3 text-xs">
                        <div className="flex items-start gap-2.5">
                          <div className="h-2 w-2 rounded-full bg-blue-500 mt-1.5 flex-shrink-0" />
                          <div>
                            <p className="font-bold text-slate-900 capitalize">
                              {parseClinicDate(appt.date_heure).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })} à {parseClinicDate(appt.date_heure).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}
                            </p>
                            <p className="text-[11px] text-slate-500 mt-0.5">
                              {appt.notes_seance?.replace(/\[DEMANDE.*?\]/g, '') || 'Séance de kinésithérapie'}
                            </p>
                          </div>
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setSelectedApptToReschedule(appt);
                            setNewRescheduleDate('');
                            setNewRescheduleTime('');
                            setRescheduleMotif('');
                            setRescheduleModalOpen(true);
                          }}
                          className="text-[11px] font-semibold text-slate-600 hover:text-purple-700 hover:bg-purple-50 h-7 px-2 rounded-lg"
                        >
                          Changer
                        </Button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Suivi Quotidien de la Douleur (Échelle EVA 1 à 10) */}
            <section
              ref={evaSectionRef}
              className={`bg-white rounded-2xl shadow-sm border overflow-hidden transition-all duration-500 ${
                evaHighlight
                  ? 'border-rose-400 ring-4 ring-rose-500/20'
                  : 'border-slate-100'
              }`}
            >
              <div className="p-4 border-b border-slate-50 flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="h-8 w-8 rounded-xl bg-rose-50 text-rose-500 flex items-center justify-center font-bold">
                    <HeartPulse className="h-4 w-4" />
                  </div>
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">Mon niveau de douleur aujourd'hui</h2>
                    <p className="text-[11px] text-slate-500">Échelle EVA de 1 (très faible) à 10 (insupportable)</p>
                  </div>
                </div>
                {hasLoggedEvaToday && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-full border border-emerald-100">
                    <CheckCircle className="h-3 w-3" /> Noté
                  </span>
                )}
              </div>

              <div className="p-4 space-y-4">
                {/* 10-point Scale Buttons */}
                <div className="space-y-1.5">
                  <div className="flex justify-between text-[11px] font-semibold text-slate-400 px-0.5">
                    <span>1 (Minimale)</span>
                    <span>5 (Modérée)</span>
                    <span>10 (Insupportable)</span>
                  </div>
                  <div className="grid grid-cols-10 gap-1 sm:gap-1.5">
                    {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((num) => {
                      const isSelected = painLevel === num;
                      const details = getPainDetails(num);
                      return (
                        <button
                          key={num}
                          type="button"
                          onClick={() => setPainLevel(num)}
                          className={`h-10 rounded-xl font-bold text-sm transition-all duration-150 flex flex-col items-center justify-center border ${
                            isSelected
                              ? details.btnActive + ' scale-105 z-10'
                              : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-200/80 hover:border-slate-300'
                          }`}
                        >
                          <span>{num}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Score Meaning & Feedback Display */}
                {(() => {
                  const details = getPainDetails(painLevel);
                  return (
                    <div className={`p-3 rounded-xl border flex items-start gap-3 transition-all ${details.badgeBg}`}>
                      <span className="text-2xl flex-shrink-0">{details.emoji}</span>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-sm">Score : {painLevel} / 10</span>
                          <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-white/70 border border-current">
                            {details.label}
                          </span>
                        </div>
                        <p className="text-xs mt-1 opacity-90 leading-relaxed">
                          {details.desc}
                        </p>
                      </div>
                    </div>
                  );
                })()}

                {/* Note/Context Input */}
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-slate-600 flex items-center justify-between">
                    <span>Précision / Moment (facultatif)</span>
                    <span className="text-[10px] text-slate-400">Ex: au réveil, genou droit...</span>
                  </label>
                  <input
                    type="text"
                    value={painNote}
                    onChange={(e) => setPainNote(e.target.value)}
                    placeholder="Ex: Douleur au bas du dos après la marche..."
                    className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl bg-slate-50/50 focus:bg-white focus:ring-2 focus:ring-mint-500 focus:border-mint-500 transition-colors"
                  />
                </div>

                {/* Success Message */}
                {painSuccessMsg && (
                  <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-medium flex items-center gap-2 animate-in fade-in">
                    <CheckCircle className="h-4 w-4 text-emerald-600 flex-shrink-0" />
                    <span>{painSuccessMsg}</span>
                  </div>
                )}

                {/* Action Buttons */}
                <div className="flex items-center gap-2 pt-1">
                  <Button
                    onClick={() => handleSavePain()}
                    disabled={painSaving}
                    className="flex-1 bg-mint-600 hover:bg-mint-700 text-white font-medium text-xs py-2 h-9 rounded-xl shadow-sm"
                  >
                    {painSaving ? 'Enregistrement...' : hasLoggedEvaToday ? "Mettre à jour l'évaluation du jour" : "Valider mon niveau de douleur"}
                  </Button>

                  {painLogs.length > 0 && (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setShowPainHistory(!showPainHistory)}
                      className="text-xs text-slate-600 border-slate-200 h-9 px-3 rounded-xl hover:bg-slate-50"
                    >
                      {showPainHistory ? 'Masquer le suivi' : `Graphique & Suivi (${painLogs.length})`}
                    </Button>
                  )}
                </div>

                {/* 30-Day Evolution Chart & Pain History */}
                {showPainHistory && painLogs.length > 0 && (
                  <div className="pt-3 border-t border-slate-100 space-y-3 animate-in fade-in duration-200">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-bold text-slate-700">
                        {painViewMode === 'chart' ? "Courbe d'évolution (30 jours)" : "Historique des évaluations"}
                      </h3>
                      <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-lg text-[11px]">
                        <button
                          type="button"
                          onClick={() => setPainViewMode('chart')}
                          className={`px-2 py-0.5 rounded-md font-medium transition-all ${
                            painViewMode === 'chart'
                              ? 'bg-white text-slate-900 shadow-xs font-bold'
                              : 'text-slate-500 hover:text-slate-800'
                          }`}
                        >
                          Graphique
                        </button>
                        <button
                          type="button"
                          onClick={() => setPainViewMode('list')}
                          className={`px-2 py-0.5 rounded-md font-medium transition-all ${
                            painViewMode === 'list'
                              ? 'bg-white text-slate-900 shadow-xs font-bold'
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
                      <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                        {painLogs.slice(0, 14).map((log) => {
                          const logDetails = getPainDetails(log.score);
                          return (
                            <div
                              key={log.id}
                              className="p-2.5 bg-slate-50/70 border border-slate-100 rounded-xl flex items-center justify-between text-xs"
                            >
                              <div className="flex items-center gap-2.5">
                                <span className={`h-6 w-6 rounded-lg flex items-center justify-center font-bold text-xs ${logDetails.btnActive}`}>
                                  {log.score}
                                </span>
                                <div>
                                  <p className="font-semibold text-slate-800">
                                    {new Date(log.date).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' })}
                                    {log.note && <span className="font-normal text-slate-500 ml-1.5">— {log.note}</span>}
                                  </p>
                                  <p className="text-[10px] text-slate-400">
                                    {new Date(log.date).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })} • {logDetails.label}
                                  </p>
                                </div>
                              </div>
                              <span className="text-base">{logDetails.emoji}</span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </section>


            {/* Suivi des Séances / Règlements */}
            {isClubPlayer ? (
              <section>
                <div className="flex items-center justify-between mb-3 px-1">
                  <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                    <Activity className="h-5 w-5 text-mint-600" />
                    Historique de mes séances
                  </h2>
                  <span className="text-xs font-semibold text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-full border border-emerald-100 flex items-center gap-1">
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                    Convention {clubName}
                  </span>
                </div>
                <div className="bg-white rounded-2xl shadow-sm border border-slate-100 overflow-hidden divide-y divide-slate-50">
                  {pastAppointments.length === 0 ? (
                    <div className="p-6 text-center text-sm text-slate-500">Aucune séance passée enregistrée.</div>
                  ) : (
                    pastAppointments.map(app => (
                      <div key={app.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between hover:bg-slate-50 transition-colors gap-3">
                        <div>
                          <p className="text-sm font-bold text-slate-900 capitalize">
                            {parseClinicDate(app.date_heure).toLocaleDateString('fr-FR', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' })} à {parseClinicDate(app.date_heure).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}
                          </p>
                          <p className="text-xs text-slate-600 mt-1 flex items-center gap-1.5 font-medium">
                            <Activity className="h-3.5 w-3.5 text-mint-500 flex-shrink-0" />
                            {app.notes_seance?.replace(/\[DEMANDE.*?\]/g, '') || 'Séance de soins et rééducation'}
                          </p>
                        </div>
                        <div className="flex items-center">
                          <div className="flex items-center gap-1.5 text-emerald-700 bg-emerald-50 px-3 py-1.5 rounded-full text-xs font-bold border border-emerald-100">
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                            Séance réalisée
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </section>
            ) : (
              <section>
                <h2 className="text-lg font-bold text-slate-900 mb-3 flex items-center gap-2 px-1">
                  <CreditCard className="h-5 w-5 text-primary-500" />
                  Suivi des Règlements
                </h2>
                <div className="bg-white rounded-2xl shadow-sm border border-slate-100 overflow-hidden divide-y divide-slate-50">
                  {pastAppointments.length === 0 ? (
                    <div className="p-6 text-center text-sm text-slate-500">Aucun historique disponible.</div>
                  ) : (
                    pastAppointments.map(app => {
                      const billing = billings.find(b => b.appointment_id === app.id);
                      const isPaid = app.statut === 'Effectué' || (billing && isPaidBillingStatus(billing.statut));
                      
                      return (
                        <div key={app.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between hover:bg-slate-50 transition-colors gap-3">
                          <div>
                            <p className="text-sm font-semibold text-slate-900">
                              {parseClinicDate(app.date_heure).toLocaleDateString('fr-FR', { day: '2-digit', month: 'long', year: 'numeric' })} à {parseClinicDate(app.date_heure).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}
                            </p>
                            <p className="text-xs text-slate-500 mt-1 flex items-center gap-1">
                              <Activity className="h-3 w-3" /> {app.notes_seance?.replace(/\[DEMANDE.*?\]/g, '') || 'Séance de suivi'}
                            </p>
                          </div>
                          <div className="flex items-center justify-between sm:flex-col sm:items-end gap-2">
                            {isPaid ? (
                              <div className="flex items-center gap-1.5 text-mint-700 bg-mint-50 px-3 py-1.5 rounded-full text-xs font-bold border border-mint-100">
                                <CheckCircle className="h-3.5 w-3.5" /> Réglé{billing ? ` (${formatMoney(billing.montant)} DH)` : ''}
                              </div>
                            ) : (
                              <div className="flex items-center gap-1.5 text-orange-700 bg-orange-50 px-3 py-1.5 rounded-full text-xs font-bold border border-orange-100">
                                <Clock className="h-3.5 w-3.5" /> En attente{billing ? ` (${formatMoney(billing.montant)} DH)` : ''}
                              </div>
                            )}
                            {isPaid && billing && (
                              <button 
                                onClick={() => downloadReceipt(billing, app)}
                                className="text-xs font-medium text-slate-500 hover:text-mint-600 flex items-center gap-1 bg-white border border-slate-200 px-2 py-1 rounded shadow-sm"
                              >
                                <Download className="h-3 w-3" /> Reçu ({formatMoney(billing.montant)} DH)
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

            {/* Section Avis */}
            <div className="pt-2">
              <ReviewSection patientName={`${patient.prenom} ${patient.nom}`} />
            </div>
          </>
        )}

        {/* Tab Vidéos & Exercices */}
        {activeTab === 'exercices' && (
          <div className="space-y-4">
            <div className="bg-gradient-to-r from-slate-900 to-slate-800 text-white rounded-2xl p-5 shadow-sm space-y-2">
              <div className="flex items-center gap-2.5">
                <div className="h-9 w-9 bg-red-600 rounded-xl flex items-center justify-center text-white shadow-sm flex-shrink-0">
                  <Play className="h-5 w-5 fill-current" />
                </div>
                <div>
                  <h3 className="font-bold text-base text-white">Programme d'exercices à domicile</h3>
                  <p className="text-xs text-slate-300">Exercices personnalisés prescrits par votre kinésithérapeute</p>
                </div>
              </div>
              <p className="text-xs text-slate-300 leading-relaxed pt-1">
                Visionnez les vidéos d'exercices recommandées pour accompagner vos séances et favoriser votre récupération.
              </p>
            </div>

            {exercises.length === 0 ? (
              <div className="bg-white rounded-2xl p-8 text-center border border-dashed border-slate-300 space-y-3 shadow-sm">
                <div className="h-12 w-12 bg-red-50 text-red-500 rounded-full flex items-center justify-center mx-auto">
                  <Play className="h-6 w-6" />
                </div>
                <h4 className="font-bold text-slate-800 text-base">Aucun exercice prescrit pour l'instant</h4>
                <p className="text-xs text-slate-500 max-w-sm mx-auto leading-relaxed">
                  Votre kinésithérapeute n'a pas encore assigné d'exercices vidéo à votre dossier. Dès qu'un exercice vous sera attribué en séance, il apparaîtra automatiquement ici.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                {exercises.map((ex, idx) => (
                  <div key={ex.id || idx} className="bg-white rounded-2xl shadow-sm border border-slate-200/80 overflow-hidden">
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
                    <div className="p-4 space-y-3">
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-bold text-red-600 bg-red-50 px-2 py-0.5 rounded-md uppercase tracking-wider">
                            Exercice {idx + 1}
                          </span>
                          <span className="text-xs text-slate-400">
                            Ajouté le {new Date(ex.date).toLocaleDateString('fr-FR')}
                          </span>
                        </div>
                        <h4 className="font-bold text-slate-900 text-base mt-1.5">{ex.title}</h4>
                      </div>

                      {ex.instructions && (
                        <div className="bg-amber-50/90 border border-amber-200/80 rounded-xl p-3 text-xs text-slate-800 space-y-1">
                          <p className="font-bold text-amber-900 flex items-center gap-1.5">
                            📌 Consignes du kiné :
                          </p>
                          <p className="text-slate-700 leading-relaxed pl-5">
                            {ex.instructions}
                          </p>
                        </div>
                      )}

                      <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2">
                        {ex.originalUrl ? (
                          <a 
                            href={ex.originalUrl} 
                            target="_blank" 
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-600 hover:text-red-700 bg-red-50 hover:bg-red-100 px-3 py-1.5 rounded-lg transition-colors"
                          >
                            <ExternalLink className="h-3.5 w-3.5" /> Ouvrir sur YouTube
                          </a>
                        ) : <div />}

                        <span className="text-[11px] text-emerald-700 font-semibold flex items-center gap-1">
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" /> Prescrit pour votre traitement
                        </span>
                      </div>
                    </div>
                  </div>
                ))}

                <div className="bg-blue-50 border border-blue-200/80 rounded-2xl p-4 text-xs text-blue-900 space-y-1">
                  <p className="font-bold flex items-center gap-1.5">
                    💡 Conseils pour votre rééducation :
                  </p>
                  <p className="text-blue-800 leading-relaxed">
                    Effectuez ces mouvements lentement et en respirant calmement. En cas de douleur aiguë ou anormale, stoppez l'exercice et signalez-le à votre kinésithérapeute lors de votre prochaine séance.
                  </p>
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === 'documents' && (
          <div className="space-y-4">
            
            <div className="flex gap-3">
              <Button onClick={() => fileInputRef.current?.click()} className="flex-1 bg-mint-600 hover:bg-mint-700 text-white shadow-sm flex items-center justify-center gap-2">
                <Upload className="h-4 w-4" /> Importer un document
              </Button>
              <Button onClick={() => {
                  if (fileInputRef.current) {
                    fileInputRef.current.capture = "environment";
                    fileInputRef.current.click();
                  }
                }} 
                className="bg-slate-800 hover:bg-slate-900 text-white shadow-sm flex items-center justify-center gap-2"
              >
                <Camera className="h-4 w-4" />
              </Button>
            </div>
            
            <input 
              type="file" 
              accept="image/*,application/pdf"
              ref={fileInputRef} 
              className="hidden" 
              onChange={handleFileUpload}
            />

            {localDocs.length > 0 ? (
              <div className="space-y-3">
                <h3 className="text-sm font-bold text-slate-900 mb-2 px-1">Mes documents envoyés</h3>
                {localDocs.map(doc => (
                  <div key={doc.id} className="bg-white p-3 rounded-xl shadow-sm border border-slate-100 flex items-center gap-3">
                    <div className="h-12 w-12 bg-slate-50 rounded-lg flex items-center justify-center flex-shrink-0 border border-slate-100 overflow-hidden">
                      {doc.type.startsWith('image/') ? (
                        <img src={doc.dataUrl} alt={doc.name} className="h-full w-full object-cover" />
                      ) : (
                        <FileText className="h-5 w-5 text-slate-400" />
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold text-slate-900 truncate">{doc.name}</p>
                      <p className="text-xs text-slate-500">
                        {new Date(doc.date).toLocaleDateString('fr-FR')} • {doc.type.startsWith('image/') ? 'Image' : 'Document'}
                      </p>
                    </div>
                    <button 
                      onClick={() => handleDeleteDoc(doc.id)}
                      className="p-2 text-red-400 hover:text-red-600 hover:bg-red-50 rounded-full transition-colors"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
            ) : null}

            
            {exercises.length > 0 && (
              <div className="space-y-3 mt-6 bg-slate-50 border border-slate-200 p-4 rounded-2xl">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                    <Play className="h-4 w-4 text-red-600 fill-current" /> Vidéos & Exercices prescrits ({exercises.length})
                  </h3>
                  <button 
                    onClick={() => setActiveTab('exercices')}
                    className="text-xs font-bold text-red-600 hover:text-red-700 underline"
                  >
                    Voir dans l'espace Exercices →
                  </button>
                </div>
                <p className="text-xs text-slate-500">
                  Votre kiné vous a prescrit {exercises.length} exercice{exercises.length > 1 ? 's' : ''} en vidéo.
                </p>
              </div>
            )}
<div className="bg-white border border-slate-200 rounded-2xl p-6 text-center shadow-sm mt-4">
              <div className="h-12 w-12 bg-mint-50 rounded-full flex items-center justify-center mx-auto mb-3">
                <FileText className="h-6 w-6 text-mint-500" />
              </div>
              <h3 className="text-lg font-bold text-slate-900 mb-2">Prescriptions & Bilans</h3>
              <p className="text-sm text-slate-600 leading-relaxed mb-4">
                Prenez en photo vos ordonnances ou examens médicaux pour les partager avec votre thérapeute.
              </p>
            </div>
          </div>
        )}

        {activeTab === 'profil' && (
          <div className="space-y-4">
            <Card className="border-0 shadow-sm rounded-2xl overflow-hidden">
              <CardContent className="p-0">
                <div className="p-6 border-b border-slate-50 flex items-center gap-4 bg-white">
                  <div className="h-16 w-16 bg-gradient-to-br from-mint-400 to-mint-600 rounded-full flex items-center justify-center text-white text-xl font-bold shadow-inner">
                    {patient.prenom.charAt(0)}{patient.nom.charAt(0)}
                  </div>
                  <div>
                    <h2 className="text-xl font-bold text-slate-900">{patient.prenom} {patient.nom}</h2>
                    <p className="text-sm text-slate-500">{patient.email}</p>
                  </div>
                </div>
                
                <div className="p-6 bg-white space-y-4">
                  <div>
                    <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-2">Coordonnées</h3>
                    <p className="text-sm text-slate-800 flex items-center gap-2 mb-1">
                      <Phone className="h-4 w-4 text-slate-400" /> {patient.telephone || 'Non renseigné'}
                    </p>
                    <p className="text-sm text-slate-800 flex items-center gap-2">
                      <User className="h-4 w-4 text-slate-400" /> {patient.adresse || 'Adresse non renseignée'}
                    </p>
                  </div>
                  <hr className="border-slate-50" />
                  <div>
                    <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-2">Dossier Médical</h3>
                    {isClubPlayer && (
                      <p className="text-sm text-slate-800 mb-1 flex items-center gap-2">
                        <span className="font-medium text-slate-600">Club conventionné :</span>
                        <span className="font-bold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200 text-xs inline-flex items-center gap-1">
                          <Trophy className="h-3 w-3 text-emerald-600" />
                          {clubName}
                        </span>
                      </p>
                    )}
                    <p className="text-sm text-slate-800 mb-1">
                      <span className="font-medium text-slate-600">Pathologie :</span>{' '}
                      {(() => {
                        const summary = getActivePathologySummary(patient, appointments);
                        return summary.activePathologyName !== 'Non renseigné'
                          ? summary.activePathologyName
                          : patient.pathologie || 'Non renseignée';
                      })()}
                    </p>
                    <p className="text-sm text-slate-800">
                      <span className="font-medium text-slate-600">Antécédents :</span> {mutuelleInfo.cleanAtcd || 'Aucun antécédent particulier'}
                    </p>
                  </div>
                </div>
                <div className="p-4 bg-slate-50 border-t border-slate-100 flex gap-2">
                  <Button onClick={() => setIsProfileModalOpen(true)} variant="outline" className="flex-1 bg-white">
                    <Settings className="h-4 w-4 mr-2" />
                    Modifier mes infos
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>
        )}

      </div>

      {/* Floating Contact Buttons (visible on all tabs) */}
      <div className="fixed bottom-6 right-6 flex flex-col gap-3 z-30">
        <a 
          href={`https://wa.me/212678646401`} 
          target="_blank" 
          rel="noopener noreferrer"
          className="h-12 w-12 bg-green-500 hover:bg-green-600 text-white rounded-full flex items-center justify-center shadow-lg transition-transform hover:scale-110"
          title="Nous contacter sur WhatsApp"
        >
          <MessageCircle className="h-6 w-6" />
        </a>
        <a 
          href="tel:+212678646401"
          className="h-12 w-12 bg-slate-800 hover:bg-slate-900 text-white rounded-full flex items-center justify-center shadow-lg transition-transform hover:scale-110"
          title="Appeler le centre"
        >
          <Phone className="h-5 w-5" />
        </a>
      </div>

      {/* Modals */}
      
      {/* Appointment Request Modal */}
      <Modal isOpen={isApptModalOpen} onClose={() => setIsApptModalOpen(false)} title="Demander un rendez-vous">
        <form onSubmit={handleRequestAppointment} className="space-y-4">
          {apptMessage.text && (
            <div className={`p-3 rounded-lg text-sm ${apptMessage.type === 'success' ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700'}`}>
              {apptMessage.text}
            </div>
          )}
          
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1">
              <label className="text-sm font-medium text-slate-700">Date souhaitée</label>
              <input
                type="date"
                required
                min={getMoroccoTodayStr()}
                value={apptDate}
                onChange={(e) => setApptDate(e.target.value)}
                className="w-full p-2 border border-slate-200 rounded-lg focus:ring-2 focus:ring-mint-500 focus:border-mint-500"
              />
            </div>
            <div className="space-y-1">
              <label className="text-sm font-medium text-slate-700">Heure souhaitée</label>
              <input
                type="time"
                required
                value={apptTime}
                onChange={(e) => setApptTime(e.target.value)}
                className="w-full p-2 border border-slate-200 rounded-lg focus:ring-2 focus:ring-mint-500 focus:border-mint-500"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-sm font-medium text-slate-700">Motif de la consultation (optionnel)</label>
            <textarea
              value={apptMotif}
              onChange={(e) => setApptMotif(e.target.value)}
              placeholder="Ex: Douleur au dos, suivi..."
              className="w-full p-2 border border-slate-200 rounded-lg focus:ring-2 focus:ring-mint-500 focus:border-mint-500 h-24 resize-none"
            />
          </div>

          <div className="pt-4 flex justify-end gap-3">
            <Button type="button" variant="outline" onClick={() => setIsApptModalOpen(false)}>Annuler</Button>
            <Button type="submit" disabled={apptLoading} className="bg-mint-600 hover:bg-mint-700 text-white">
              {apptLoading ? 'Envoi...' : 'Envoyer la demande'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Modal Demande de Changement / Report de RDV */}
      <Modal 
        isOpen={rescheduleModalOpen} 
        onClose={() => { setRescheduleModalOpen(false); setSelectedApptToReschedule(null); }} 
        title="Demande de report / changement de rendez-vous"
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
              <p className="font-bold text-slate-800 text-sm mt-0.5 capitalize">
                {parseClinicDate(selectedApptToReschedule.date_heure).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} à {parseClinicDate(selectedApptToReschedule.date_heure).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}
              </p>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-bold text-slate-700">Nouvelle date souhaitée</label>
              <input
                type="date"
                required
                min={getMoroccoTodayStr()}
                value={newRescheduleDate}
                onChange={(e) => setNewRescheduleDate(e.target.value)}
                className="w-full p-2.5 text-xs border border-slate-200 rounded-xl focus:ring-2 focus:ring-mint-500 outline-none"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-bold text-slate-700">Nouvelle heure souhaitée</label>
              <input
                type="time"
                required
                value={newRescheduleTime}
                onChange={(e) => setNewRescheduleTime(e.target.value)}
                className="w-full p-2.5 text-xs border border-slate-200 rounded-xl focus:ring-2 focus:ring-mint-500 outline-none"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-bold text-slate-700">Précision ou motif du report (optionnel)</label>
            <textarea
              rows={2}
              value={rescheduleMotif}
              onChange={(e) => setRescheduleMotif(e.target.value)}
              placeholder="Ex: Empêchement professionnel, imprévu familial..."
              className="w-full p-2.5 text-xs border border-slate-200 rounded-xl focus:ring-2 focus:ring-mint-500 outline-none resize-none"
            />
          </div>

          <div className="pt-2 flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => { setRescheduleModalOpen(false); setSelectedApptToReschedule(null); }}
              className="h-9 text-xs"
            >
              Annuler
            </Button>
            <Button
              type="submit"
              disabled={rescheduleLoading}
              className="h-9 text-xs bg-purple-600 hover:bg-purple-700 text-white font-bold"
            >
              {rescheduleLoading ? 'Transmission...' : 'Envoyer la demande au secrétariat'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Edit Profile Modal */}
      <Modal isOpen={isProfileModalOpen} onClose={() => setIsProfileModalOpen(false)} title="Modifier mon profil">
        <form onSubmit={handleUpdateProfile} className="space-y-4">
          {profileMessage.text && (
            <div className={`p-3 rounded-lg text-sm ${profileMessage.type === 'success' ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700'}`}>
              {profileMessage.text}
            </div>
          )}
          
          <div className="space-y-3">
            <div>
              <label className="text-sm font-medium text-slate-700">Téléphone</label>
              <input
                type="tel"
                value={profileForm.telephone}
                onChange={(e) => setProfileForm({...profileForm, telephone: e.target.value})}
                className="w-full p-2 mt-1 border border-slate-200 rounded-lg"
              />
            </div>
            <div>
              <label className="text-sm font-medium text-slate-700">Adresse e-mail</label>
              <input
                type="email"
                value={profileForm.email}
                onChange={(e) => setProfileForm({...profileForm, email: e.target.value})}
                className="w-full p-2 mt-1 border border-slate-200 rounded-lg"
              />
            </div>
            <div>
              <label className="text-sm font-medium text-slate-700">Adresse postale</label>
              <input
                type="text"
                value={profileForm.adresse}
                onChange={(e) => setProfileForm({...profileForm, adresse: e.target.value})}
                className="w-full p-2 mt-1 border border-slate-200 rounded-lg"
              />
            </div>
            <hr className="my-2 border-slate-100" />
            <div>
              <label className="text-sm font-medium text-slate-700">Ma Pathologie principale</label>
              <input
                type="text"
                value={profileForm.pathologie}
                onChange={(e) => setProfileForm({...profileForm, pathologie: e.target.value})}
                placeholder="Ex: Lombalgie chronique"
                className="w-full p-2 mt-1 border border-slate-200 rounded-lg"
              />
            </div>
            <div>
              <label className="text-sm font-medium text-slate-700">Antécédents & Remarques médicales</label>
              <textarea
                value={profileForm.atcd}
                onChange={(e) => setProfileForm({...profileForm, atcd: e.target.value})}
                placeholder="Allergies, opérations précédentes..."
                className="w-full p-2 mt-1 border border-slate-200 rounded-lg h-24 resize-none"
              />
            </div>
          </div>

          <div className="pt-4 flex justify-end gap-3">
            <Button type="button" variant="outline" onClick={() => setIsProfileModalOpen(false)}>Annuler</Button>
            <Button type="submit" disabled={profileLoading} className="bg-mint-600 hover:bg-mint-700 text-white">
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
            <div className="p-3 rounded-lg text-xs bg-blue-50 text-blue-800 border border-blue-200">
              Mode Aperçu Cabinet : ce formulaire modifie uniquement le mot de passe du patient{' '}
              <strong>{patient?.prenom} {patient?.nom}</strong> (votre compte praticien/administrateur reste inchangé).
            </div>
          )}
          {passwordMessage.text && (
            <div className={`p-3 rounded-lg text-sm ${passwordMessage.type === 'success' ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700'}`}>
              {passwordMessage.text}
            </div>
          )}
          
          <div className="space-y-2">
            <label className="text-sm font-medium text-slate-700">Nouveau mot de passe</label>
            <input
              type="password"
              required
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="w-full p-2 border border-slate-200 rounded-lg focus:ring-2 focus:ring-mint-500 focus:border-mint-500"
              minLength={6}
            />
          </div>
          
          <div className="space-y-2">
            <label className="text-sm font-medium text-slate-700">Confirmer le mot de passe</label>
            <input
              type="password"
              required
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="w-full p-2 border border-slate-200 rounded-lg focus:ring-2 focus:ring-mint-500 focus:border-mint-500"
              minLength={6}
            />
          </div>
          
          <div className="pt-4 flex justify-end gap-3">
            <Button type="button" variant="outline" onClick={() => setIsPasswordModalOpen(false)}>Annuler</Button>
            <Button type="submit" disabled={passwordLoading} className="bg-mint-600 hover:bg-mint-700 text-white">
              {passwordLoading ? 'Mise à jour...' : 'Enregistrer'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
