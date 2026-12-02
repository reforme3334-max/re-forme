import { useState, useEffect, useMemo } from 'react';
import { Users, Wallet, Activity, AlertCircle, Send, Calendar, Lock, Mail, AlertTriangle, Phone, Clock, Bell, ArrowRight, Check, HeartPulse, BarChart3, CalendarDays, TrendingUp, TrendingDown, MessageCircle, Sparkles } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card';
import { LineChart, Line, PieChart, Pie, Cell, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from 'recharts';
import { supabase } from '../lib/supabaseClient';
import { Button } from '../components/ui/button';
import { MultiMonthPicker } from '../components/ui/MultiMonthPicker';
import { ExactDaysRangePicker } from '../components/ui/ExactDaysRangePicker';
import { useAppointmentNotifications } from '../contexts/AppointmentNotificationsContext';
import { PatientNameLink } from '../components/patients/PatientNameLink';
import { openPatientDossier } from '../lib/patientNavigation';
import { 
  CustomDayRange,
  getBillDate, 
  getDateRange, 
  getPreviousDateRange, 
  isDateInRange, 
  calcTrend,
  roundMoney,
  sumMoney,
  formatMoney,
  sanitizeBillings,
  isPaidBillingStatus,
  isUnpaidBillingStatus,
} from '../lib/financeUtils';
import { getMoroccoNow, getMoroccoTodayStr, parseClinicDate } from '../lib/timeUtils';
import {
  parseAppointmentNoteMetadata,
  getActivePathologySummary,
} from '../lib/pathologyUtils';
import {
  parsePainLogsFromPatient,
  extractPainDayKey,
} from '../lib/exercisesService';
import {
  sendPatientNotification,
  buildEvaWhatsAppUrl,
  buildRdvWhatsAppUrl,
} from '../lib/patientNotificationsService';
import { PushTestUtilityCard } from '../components/pwa/PushTestUtilityCard';
import {
  syncPatientsBatchBackgroundReminders,
  BackgroundReminderSyncItem,
} from '../lib/pwaServiceWorker';
import { shouldRunFocusRefetch, markRefreshedNow } from '../lib/queryCache';
import {
  fetchClinicPatientsSWR,
  fetchClinicBillingsSWR,
  fetchClinicAppointmentsSWR,
  fetchClinicTreatmentsSWR,
  fetchClinicTherapistsSWR,
  getCachedClinicDataset,
  hasCachedClinicBundle,
  invalidateClinicDatasets,
} from '../lib/clinicDataCache';

const mapAppointmentsMetadata = (rawAppointments: any[]) =>
  (rawAppointments || []).map((app: any) => {
    const meta = parseAppointmentNoteMetadata(app.notes_seance);
    return {
      ...app,
      therapist_id: meta.therapistId || app.therapist_id,
      pathology_id: meta.pathologyId,
      notes_seance: meta.cleanText,
    };
  });

// Components
const StatCard = ({ title, value, icon: Icon, description, colorClass = "text-indigo-600", bgClass = "bg-indigo-50", trend, trendType = "positive" }: any) => {
  const isUp = trend !== undefined && trend > 0;
  const isDown = trend !== undefined && trend < 0;
  
  let isGood = isUp;
  if (trendType === "negative") isGood = isDown; // for things like unpaid bills where down is good
  
  const trendColor = isGood 
    ? 'bg-emerald-100 text-emerald-700' 
    : (trend === 0 ? 'bg-slate-100 text-slate-600' : 'bg-rose-100 text-rose-700');

  return (
    <Card className="border-0 shadow-sm">
      <CardHeader className="flex flex-row items-center justify-between pb-2">
        <CardTitle className="text-sm font-medium text-slate-500">{title}</CardTitle>
        <div className={`h-8 w-8 rounded-full flex items-center justify-center ${bgClass}`}>
          <Icon className={`h-4 w-4 ${colorClass}`} />
        </div>
      </CardHeader>
      <CardContent>
        <div className="text-2xl font-bold text-slate-900">{value}</div>
        {(description || trend !== undefined) && (
          <div className="flex items-center gap-2 mt-1 min-h-[20px]">
            {trend !== undefined && (
              <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${trendColor}`}>
                {isUp ? '+' : ''}{typeof trend === 'number' ? trend.toFixed(1) : trend}%
              </span>
            )}
            <span className="text-xs text-slate-500 truncate">
              {description}
            </span>
          </div>
        )}
      </CardContent>
    </Card>
  );
};

export function Dashboard({ onSelectPatient }: { onSelectPatient?: (id: string) => void }) {
  const { requests, pendingCount, approveRequest } = useAppointmentNotifications();
  const [loading, setLoading] = useState(() => !hasCachedClinicBundle(['patients', 'billings', 'appointments', 'treatments']));
  const [filter, setFilter] = useState('month');
  const [customDate, setCustomDate] = useState(() => getMoroccoTodayStr());
  const [customDayRange, setCustomDayRange] = useState<CustomDayRange>(() => {
    const end = getMoroccoNow();
    const start = new Date(end.getFullYear(), end.getMonth(), end.getDate() - 6);
    const fmt = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return { startDate: fmt(start), endDate: fmt(end) };
  });
  const [dayRangePickerTrigger, setDayRangePickerTrigger] = useState(0);
  const [selectedMonths, setSelectedMonths] = useState<string[]>(() => {
    const now = getMoroccoNow();
    return [`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`];
  });
  const [monthPickerTrigger, setMonthPickerTrigger] = useState(0);
  const [rawData, setRawData] = useState(() => {
    const cachedPatients = getCachedClinicDataset<any[]>('patients') || [];
    const cachedBillings = getCachedClinicDataset<any[]>('billings') || [];
    const cachedAppointments = getCachedClinicDataset<any[]>('appointments');
    const cachedTreatments = getCachedClinicDataset<any[]>('treatments') || [];
    const cachedTherapists = getCachedClinicDataset<any[]>('therapists') || [];
    return {
      billings: cachedBillings,
      patients: cachedPatients,
      appointments: cachedAppointments ? mapAppointmentsMetadata(cachedAppointments) : [],
      treatments: cachedTreatments,
      therapists: cachedTherapists,
    };
  });

  useEffect(() => {
    fetchData(false);

    const handleFocus = () => {
      if (shouldRunFocusRefetch('dashboard:focus', 45_000)) {
        fetchData(true);
      }
    };
    const handlePainEvent = () => {
      invalidateClinicDatasets('patients');
      fetchData(true);
    };
    const handlePathologyEvent = () => {
      invalidateClinicDatasets('patients', 'treatments', 'appointments');
      fetchData(true);
    };
    window.addEventListener('focus', handleFocus);
    window.addEventListener('reforme_pain_updated', handlePainEvent);
    window.addEventListener('reforme_pathology_updated', handlePathologyEvent);
    return () => {
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('reforme_pain_updated', handlePainEvent);
      window.removeEventListener('reforme_pathology_updated', handlePathologyEvent);
    };
  }, []);

  const scheduleBackgroundPushSync = (patients: any[], appointments: any[]) => {
    if (!shouldRunFocusRefetch('dashboard:push_sync', 300_000)) return;
    const run = () => {
      try {
        const nowMs = Date.now();
        const horizonMs = nowMs + 14 * 24 * 60 * 60 * 1000;
        const todayStr = getMoroccoTodayStr();
        const apptsByPatient = new Map<string, any[]>();
        for (const app of appointments || []) {
          if (!app?.patient_id || app.statut === 'Annulé' || app.statut === 'Effectué') continue;
          const tMs = new Date(app.date_heure).getTime();
          if (isNaN(tMs) || tMs < nowMs - 2 * 60 * 60 * 1000 || tMs > horizonMs) continue;
          const list = apptsByPatient.get(app.patient_id) || [];
          list.push(app);
          apptsByPatient.set(app.patient_id, list);
        }

        const itemsToSync: BackgroundReminderSyncItem[] = [];
        for (const pat of patients || []) {
          const upcomingForPat = apptsByPatient.get(pat.id) || [];
          const hasPushMeta =
            typeof pat.notes_antecedents === 'string' &&
            pat.notes_antecedents.includes('pushSubscriptions');
          if (upcomingForPat.length === 0 && !hasPushMeta) continue;

          const logs = parsePainLogsFromPatient(pat, pat.id);
          const evaToday = logs.some((l) => extractPainDayKey(l.date) === todayStr);
          itemsToSync.push({
            patientId: pat.id,
            patientName: `${pat.prenom || ''} ${pat.nom || ''}`.trim() || 'Patient',
            evaLoggedDate: evaToday ? todayStr : undefined,
            appointments: upcomingForPat.map((a: any) => ({
              id: a.id,
              date_heure: a.date_heure,
              statut: a.statut,
              motif: a.notes_seance,
            })),
          });
          if (itemsToSync.length >= 150) break;
        }
        if (itemsToSync.length > 0) {
          void syncPatientsBatchBackgroundReminders(itemsToSync);
        }
      } catch {
        // Non-blocking sync
      }
    };

    if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
      (window as any).requestIdleCallback(run, { timeout: 2500 });
    } else {
      setTimeout(run, 900);
    }
  };

  const fetchData = async (forceRefresh = false) => {
    markRefreshedNow('dashboard:focus');
    const hasWarmCache = hasCachedClinicBundle(['patients', 'billings', 'appointments', 'treatments']);
    if (!hasWarmCache && !forceRefresh) {
      setLoading(true);
    }

    try {
      const [patRes, billRes, appRes, treatRes, therRes] = await Promise.all([
        fetchClinicPatientsSWR({
          forceRefresh,
          onRevalidate: (fresh) =>
            setRawData((prev) => ({ ...prev, patients: fresh || [] })),
        }),
        fetchClinicBillingsSWR({
          forceRefresh,
          onRevalidate: (fresh) =>
            setRawData((prev) => ({ ...prev, billings: fresh || [] })),
        }),
        fetchClinicAppointmentsSWR({
          forceRefresh,
          onRevalidate: (fresh) =>
            setRawData((prev) => ({ ...prev, appointments: mapAppointmentsMetadata(fresh || []) })),
        }),
        fetchClinicTreatmentsSWR({
          forceRefresh,
          onRevalidate: (fresh) =>
            setRawData((prev) => ({ ...prev, treatments: fresh || [] })),
        }),
        fetchClinicTherapistsSWR({
          forceRefresh,
          onRevalidate: (fresh) =>
            setRawData((prev) => ({ ...prev, therapists: fresh || [] })),
        }),
      ]);

      const patients = patRes.data || [];
      const billings = billRes.data || [];
      const rawAppts = appRes.data || [];
      const treatments = treatRes.data || [];
      const therapists = therRes.data || [];

      const allFromCache =
        patRes.fromCache &&
        billRes.fromCache &&
        appRes.fromCache &&
        treatRes.fromCache &&
        therRes.fromCache;

      const mappedAppts = mapAppointmentsMetadata(rawAppts);

      setRawData((prev) => {
        if (
          allFromCache &&
          prev.patients === patients &&
          prev.billings === billings &&
          prev.treatments === treatments &&
          prev.therapists === therapists &&
          prev.appointments.length === rawAppts.length
        ) {
          return prev;
        }
        return {
          patients,
          billings,
          appointments: mappedAppts,
          treatments,
          therapists,
        };
      });

      scheduleBackgroundPushSync(patients, mappedAppts);
    } catch (err) {
      console.error('Unexpected error in fetchData:', err);
    } finally {
      setLoading(false);
    }
  };

  const indexedData = useMemo(() => {
    const patients = rawData.patients || [];
    const rawAppointments = rawData.appointments || [];
    const treatments = rawData.treatments || [];
    const therapists = rawData.therapists || [];

    const patientsMap = new Map<string, any>();
    const parsedPatients: Array<{ patient: any; createdTime: number; createdYm: string }> = [];
    for (const p of patients) {
      if (p?.id) patientsMap.set(p.id, p);
      const d = parseClinicDate(p.created_at || new Date());
      const t = d.getTime();
      const ym = Number.isFinite(t)
        ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
        : '';
      parsedPatients.push({ patient: p, createdTime: t, createdYm: ym });
    }

    const appointmentsByIdMap = new Map<string, any>();
    const appointmentsByPatientId = new Map<string, any[]>();
    const parsedAppointments: Array<{
      appt: any;
      date: Date;
      time: number;
      ym: string;
    }> = [];

    for (const a of rawAppointments) {
      if (a?.id) appointmentsByIdMap.set(a.id, a);
      if (a?.patient_id) {
        let arr = appointmentsByPatientId.get(a.patient_id);
        if (!arr) {
          arr = [];
          appointmentsByPatientId.set(a.patient_id, arr);
        }
        arr.push(a);
      }
      const d = parseClinicDate(a.date_heure);
      const t = d.getTime();
      const ym = Number.isFinite(t)
        ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
        : '';
      parsedAppointments.push({ appt: a, date: d, time: t, ym });
    }

    const treatmentsByPatientId = new Map<string, any[]>();
    for (const tr of treatments) {
      if (!tr?.patient_id) continue;
      let arr = treatmentsByPatientId.get(tr.patient_id);
      if (!arr) {
        arr = [];
        treatmentsByPatientId.set(tr.patient_id, arr);
      }
      arr.push(tr);
    }

    const cleanBillings = sanitizeBillings(rawData.billings || [], rawAppointments);
    const paidBillings: Array<{ bill: any; billDate: Date; time: number; ym: string }> = [];
    const unpaidBillings: any[] = [];

    for (const b of cleanBillings) {
      if (isPaidBillingStatus(b.statut)) {
        const billDate = getBillDate(b, appointmentsByIdMap);
        const time = billDate.getTime();
        const ym = Number.isFinite(time)
          ? `${billDate.getFullYear()}-${String(billDate.getMonth() + 1).padStart(2, '0')}`
          : '';
        paidBillings.push({ bill: b, billDate, time, ym });
      } else if (isUnpaidBillingStatus(b.statut)) {
        unpaidBillings.push(b);
      }
    }

    const activePathologyByPatientId = new Map<string, ReturnType<typeof getActivePathologySummary>>();
    for (const p of patients) {
      const pAppts = appointmentsByPatientId.get(p.id) || [];
      const pTreats = treatmentsByPatientId.get(p.id) || [];
      activePathologyByPatientId.set(p.id, getActivePathologySummary(p, pAppts, pTreats));
    }

    return {
      patients,
      therapists,
      patientsMap,
      appointmentsByIdMap,
      appointmentsByPatientId,
      treatmentsByPatientId,
      parsedPatients,
      parsedAppointments,
      paidBillings,
      unpaidBillings,
      activePathologyByPatientId,
    };
  }, [rawData]);

  // Filter-independent metrics (computed once when clinic datasets update, NOT when changing date filters)
  const baseMetrics = useMemo(() => {
    const now = getMoroccoNow();
    const {
      patients,
      patientsMap,
      appointmentsByPatientId,
      paidBillings,
      unpaidBillings,
      activePathologyByPatientId,
    } = indexedData;

    // Impayés global
    const impayesTotal = sumMoney(unpaidBillings, (b) => b.montant);

    // Patients sans accès
    const patientsSansAcces = patients.filter((p) => !p.has_access);

    // LineChart: 6 derniers mois de chiffre d'affaires (single O(B) pass)
    const monthBuckets = new Map<string, number>();
    for (const { bill, ym } of paidBillings) {
      if (!ym) continue;
      monthBuckets.set(ym, roundMoney((monthBuckets.get(ym) || 0) + roundMoney(bill.montant)));
    }

    const last6Months: { month: number; year: number; name: string; DH: number }[] = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      last6Months.push({
        month: d.getMonth(),
        year: d.getFullYear(),
        name: d.toLocaleDateString('fr-FR', { month: 'short' }),
        DH: monthBuckets.get(ym) || 0,
      });
    }

    // Top 5 Impayés
    const unpaidMap = new Map<
      string,
      { id: string; name: string; amount: number; sessions: number; email?: string; telephone?: string }
    >();
    for (const b of unpaidBillings) {
      const p = (b.patients as any) || patientsMap.get(b.patient_id);
      if (p) {
        const pName = `${p.prenom} ${p.nom}`;
        const current = unpaidMap.get(p.id) || {
          id: p.id,
          name: pName,
          amount: 0,
          sessions: 0,
          email: p.email,
          telephone: p.telephone,
        };
        current.amount = roundMoney(current.amount + roundMoney(b.montant));
        current.sessions += 1;
        unpaidMap.set(p.id, current);
      }
    }
    const topUnpaidList = Array.from(unpaidMap.values())
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 5);

    // Attendance Alerts (O(P + A))
    const attendanceAlerts: any[] = [];
    const nowLocalMs = Date.now();

    for (const p of patients) {
      const pAppts = appointmentsByPatientId.get(p.id) || [];
      const pathoSummary = activePathologyByPatientId.get(p.id);
      if (!pathoSummary) continue;

      const completedAppts = pathoSummary.activePerformedAppointments;
      const completedCount = pathoSummary.activePerformedCount;

      let hasUpcoming = false;
      for (const a of pAppts) {
        if (a.statut === 'Annulé') continue;
        if (parseClinicDate(a.date_heure).getTime() >= nowLocalMs) {
          hasUpcoming = true;
          break;
        }
      }

      let lastApptTime: number | null = null;
      if (completedAppts.length > 0) {
        for (const ca of completedAppts) {
          const ts = parseClinicDate(ca.date_heure).getTime();
          if (lastApptTime === null || ts > lastApptTime) lastApptTime = ts;
        }
      } else if (pathoSummary.activeAppointments.length > 0) {
        for (const aa of pathoSummary.activeAppointments) {
          if (aa.statut === 'Annulé') continue;
          const ts = parseClinicDate(aa.date_heure).getTime();
          if (ts < nowLocalMs && (lastApptTime === null || ts > lastApptTime)) {
            lastApptTime = ts;
          }
        }
      }

      const lastApptDate = lastApptTime !== null ? new Date(lastApptTime) : null;
      const prescribedSessions = pathoSummary.activePrescribedCount;

      if (prescribedSessions > 0 && completedCount < prescribedSessions && !hasUpcoming) {
        attendanceAlerts.push({
          patientId: p.id,
          nom: p.nom,
          prenom: p.prenom,
          type: 'uncompleted',
          title: 'Séances incomplètes',
          badgeColor: 'bg-amber-100 text-amber-800 border-amber-200',
          message: `${completedCount}/${prescribedSessions} séance(s) effectuée(s) (aucun RDV prévu)`,
          email: p.email,
          telephone: p.telephone,
          lastSessionDate: lastApptDate,
          completedCount,
          prescribedSessions,
        });
      } else if (lastApptDate && !hasUpcoming) {
        const diffMs = nowLocalMs - lastApptDate.getTime();
        const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
        if (diffDays >= 14) {
          attendanceAlerts.push({
            patientId: p.id,
            nom: p.nom,
            prenom: p.prenom,
            type: 'discontinued',
            title: 'Arrêt de soins (Inactif)',
            badgeColor: 'bg-rose-100 text-rose-800 border-rose-200',
            message: `Inactif depuis ${diffDays} jours (dernière séance le ${lastApptDate.toLocaleDateString('fr-FR')})`,
            email: p.email,
            telephone: p.telephone,
            lastSessionDate: lastApptDate,
            completedCount,
            prescribedSessions,
            inactiveDays: diffDays,
          });
        }
      }
    }

    attendanceAlerts.sort((a, b) => {
      if (a.type === 'discontinued' && b.type !== 'discontinued') return -1;
      if (a.type !== 'discontinued' && b.type === 'discontinued') return 1;
      return (b.inactiveDays || 0) - (a.inactiveDays || 0);
    });

    return {
      impayesTotal,
      last6Months,
      topUnpaidList,
      patientsSansAccesCount: patientsSansAcces.length,
      patientsSansAccesList: patientsSansAcces.slice(0, 10),
      attendanceAlerts,
    };
  }, [indexedData]);

  // Period-dependent KPIs and charts (O(P + A + B) using pre-parsed timestamps)
  const periodMetrics = useMemo(() => {
    const nowMs = getMoroccoNow().getTime();
    const dateRange = getDateRange(filter, customDate, selectedMonths, customDayRange);
    const prevDateRange = getPreviousDateRange(filter, customDate, selectedMonths, customDayRange);
    const filterLabel = dateRange.label;

    const matchFast = (
      time: number,
      ym: string,
      range: ReturnType<typeof getDateRange>
    ): boolean => {
      if (range.monthKeys !== undefined) {
        return range.monthKeys.size > 0 && range.monthKeys.has(ym);
      }
      if (!range.startDate || !range.endDate) return true;
      return time >= range.startDate.getTime() && time <= range.endDate.getTime();
    };

    const {
      therapists,
      patientsMap,
      parsedPatients,
      parsedAppointments,
      paidBillings,
      activePathologyByPatientId,
    } = indexedData;

    const hasPrev = Boolean(prevDateRange.startDate && prevDateRange.endDate);

    // 1. CA
    let caCents = 0;
    let prevCaCents = 0;
    for (const item of paidBillings) {
      const cents = Math.round((roundMoney(item.bill.montant) + Number.EPSILON) * 100);
      if (matchFast(item.time, item.ym, dateRange)) {
        caCents += cents;
      }
      if (hasPrev && matchFast(item.time, item.ym, prevDateRange)) {
        prevCaCents += cents;
      }
    }
    const ca = caCents / 100;
    const prevCa = hasPrev ? prevCaCents / 100 : undefined;
    const caTrend = calcTrend(ca, prevCa);

    // 2. Nouveaux patients
    let nouveauxPatients = 0;
    let prevNouveauxPatients = 0;
    for (const item of parsedPatients) {
      if (matchFast(item.createdTime, item.createdYm, dateRange)) {
        nouveauxPatients += 1;
      }
      if (hasPrev && matchFast(item.createdTime, item.createdYm, prevDateRange)) {
        prevNouveauxPatients += 1;
      }
    }
    const patientsTrend = calcTrend(
      nouveauxPatients,
      hasPrev ? prevNouveauxPatients : undefined
    );

    // 3. Séances, présence, équipe, motifs & patients concernés
    let presentAppts = 0;
    let pastAppts = 0;
    let booked = 0;
    let prevPresentAppts = 0;
    let prevPastAppts = 0;
    let prevBooked = 0;

    const teamMap = new Map<string, number>();
    if (therapists.length > 0) {
      for (const t of therapists) {
        teamMap.set(`${t.prenom} ${t.nom}`, 0);
      }
    } else {
      teamMap.set('Mr HADDAOUI Younes', 0);
    }

    const therapistsMap = new Map<string, string>(
      therapists.map((t: any) => [t.id, `${t.prenom} ${t.nom}`])
    );
    const actsMap = new Map<string, number>();
    const patientIdsWithAppointments = new Set<string>();

    for (const { appt, time, ym } of parsedAppointments) {
      const inCurrent = matchFast(time, ym, dateRange);
      const inPrev = hasPrev && matchFast(time, ym, prevDateRange);

      if (appt.statut !== 'Annulé') {
        if (inCurrent) {
          booked += 1;
          if (appt.statut === 'Effectué') presentAppts += 1;
          if (time < nowMs) pastAppts += 1;
        }
        if (inPrev) {
          prevBooked += 1;
          if (appt.statut === 'Effectué') prevPresentAppts += 1;
          if (time < nowMs) prevPastAppts += 1;
        }
      }

      if (inCurrent) {
        let therapistName = 'Mr HADDAOUI Younes';
        if (appt.therapist_id) {
          therapistName =
            therapistsMap.get(appt.therapist_id) ||
            `Thérapeute ${String(appt.therapist_id).substring(0, 4)}`;
        }
        teamMap.set(therapistName, (teamMap.get(therapistName) || 0) + 1);

        const rawAct =
          parseAppointmentNoteMetadata(
            String(appt.treatments?.motif || appt.notes_seance || appt.motif || 'Général')
          ).cleanText || 'Général';
        const parts = rawAct
          .split(/\s*(?:\+|\/|&)\s*/)
          .map((p) => p.trim())
          .filter(Boolean);
        const actsToCount = parts.length > 0 ? parts : ['Général'];
        for (const act of actsToCount) {
          actsMap.set(act, (actsMap.get(act) || 0) + 1);
        }

        if (appt.patient_id) {
          patientIdsWithAppointments.add(appt.patient_id);
        }
      }
    }

    const occupation = pastAppts > 0 ? Math.round((presentAppts / pastAppts) * 100) : 100;
    const prevOccupation =
      prevPastAppts > 0 ? Math.round((prevPresentAppts / prevPastAppts) * 100) : 100;
    const seancesTrend = calcTrend(booked, hasPrev ? prevBooked : undefined);
    const occupationTrend = hasPrev ? occupation - prevOccupation : undefined;

    const teamChartData = Array.from(teamMap, ([name, seances]) => ({ name, seances }));
    const actsChartData = Array.from(actsMap, ([name, value]) => ({ name, value }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 8);
    if (actsChartData.length === 0) actsChartData.push({ name: 'Aucun soin', value: 1 });

    // PieChart: Pathologies (O(|activePatients|))
    const pathologyMap = new Map<string, number>();
    for (const pid of patientIdsWithAppointments) {
      const p = patientsMap.get(pid);
      if (!p) continue;
      const pathoSummary = activePathologyByPatientId.get(pid);
      const rawPatho =
        pathoSummary && pathoSummary.activePathologyName !== 'Non renseigné'
          ? pathoSummary.activePathologyName
          : p.pathologie;
      let patho = rawPatho ? String(rawPatho).trim() : 'Non renseignée';
      patho = patho.charAt(0).toUpperCase() + patho.slice(1);
      pathologyMap.set(patho, (pathologyMap.get(patho) || 0) + 1);
    }

    const pathologyChartData = Array.from(pathologyMap, ([name, value]) => ({ name, value }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 8);
    if (pathologyChartData.length === 0) {
      pathologyChartData.push({ name: 'Aucune donnée', value: 1 });
    }

    return {
      ca,
      caTrend,
      nouveauxPatients,
      patientsTrend,
      occupation,
      occupationTrend,
      booked,
      seancesTrend,
      filterLabel,
      teamChartData,
      actsChartData,
      pathologyChartData,
    };
  }, [indexedData, filter, customDate, selectedMonths, customDayRange]);

  const dashboardData = useMemo(
    () => ({
      ...baseMetrics,
      ...periodMetrics,
    }),
    [baseMetrics, periodMetrics]
  );

  const recentPainPatients = useMemo(() => {
    return (rawData.patients || [])
      .map((p) => {
        let score: number | null = null;
        let dateStr = '';
        let noteStr = '';
        const fus = p.follow_up_status;
        if (fus && String(fus).startsWith('PAIN:')) {
          const parts = String(fus).replace('PAIN:', '').split('|');
          score = parseInt(parts[0], 10);
          dateStr = parts[1] || '';
          noteStr = parts[2] || '';
        } else if (p.notes_antecedents) {
          try {
            const parsed = typeof p.notes_antecedents === 'string' ? JSON.parse(p.notes_antecedents) : p.notes_antecedents;
            if (parsed && Array.isArray(parsed.painLogs) && parsed.painLogs.length > 0) {
              score = Number(parsed.painLogs[0].score);
              dateStr = parsed.painLogs[0].date?.split('T')[0] || '';
              noteStr = parsed.painLogs[0].note || '';
            }
          } catch {}
        }
        if (score === null || isNaN(score)) return null;
        return {
          id: p.id,
          nom: p.nom,
          prenom: p.prenom,
          telephone: p.telephone,
          pathologie: p.pathologie,
          score,
          dateStr,
          noteStr,
          lastDate: p.last_follow_up_date || dateStr
        };
      })
      .filter(Boolean)
      .sort((a: any, b: any) => new Date(b.lastDate || b.dateStr).getTime() - new Date(a.lastDate || a.dateStr).getTime())
      .slice(0, 8);
  }, [rawData.patients]);

  const [pieToggle, setPieToggle] = useState<'motifs' | 'pathologies'>('motifs');
  const [sessionStatsGranularity, setSessionStatsGranularity] = useState<'day' | 'week'>('day');
  const [sessionStatsDayRange, setSessionStatsDayRange] = useState<14 | 30>(14);
  const [sessionStatsTherapist, setSessionStatsTherapist] = useState<string>('all');
  const [dashboardNotice, setDashboardNotice] = useState<string>('');
  const [reminderTab, setReminderTab] = useState<'rdv' | 'eva'>('rdv');
  const [sentReminderIds, setSentReminderIds] = useState<Record<string, boolean>>({});
  const [batchSendingType, setBatchSendingType] = useState<'rdv' | 'eva' | null>(null);

  const patientReminderData = useMemo(() => {
    const now = getMoroccoNow();
    const nowMs = now.getTime();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const todayStartMs = todayStart.getTime();
    const { patients, patientsMap, appointmentsByPatientId, parsedAppointments } = indexedData;

    // 1. Prochains RDV (Aujourd'hui & Demain)
    const upcomingRdvReminders: any[] = [];
    for (const { appt: a, date: d, time } of parsedAppointments) {
      if (
        !a.patient_id ||
        a.statut === 'Annulé' ||
        a.statut === 'En attente' ||
        a.statut === 'Effectué' ||
        a.statut === 'Impayé'
      ) {
        continue;
      }
      if (a.notes_seance && String(a.notes_seance).includes('[DEMANDE')) continue;
      if (isNaN(time) || time <= nowMs) continue;
      const dayStartMs = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
      const diffDays = Math.round((dayStartMs - todayStartMs) / 86_400_000);
      if (diffDays < 0 || diffDays > 1) continue;

      const pat = patientsMap.get(a.patient_id);
      if (!pat) continue;
      upcomingRdvReminders.push({
        appointmentId: a.id,
        patientId: pat.id,
        nom: pat.nom,
        prenom: pat.prenom,
        telephone: pat.telephone,
        date_heure: a.date_heure,
        motif: a.notes_seance || 'Séance de suivi',
        isToday: diffDays === 0,
        timeLabel: d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }),
        dateLabel: d.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' }),
        _ts: time,
      });
    }
    upcomingRdvReminders.sort((a, b) => a._ts - b._ts);

    // 2. Patients actifs à encourager pour le score EVA (O(P + A) via appointmentsByPatientId)
    const threeDaysAgo = new Date(todayStart);
    threeDaysAgo.setDate(threeDaysAgo.getDate() - 3);
    const threeDaysAgoMs = threeDaysAgo.getTime();
    const fourteenDaysAgo = new Date(todayStart);
    fourteenDaysAgo.setDate(fourteenDaysAgo.getDate() - 14);
    const fourteenDaysAgoMs = fourteenDaysAgo.getTime();
    const sevenDaysAhead = new Date(todayStart);
    sevenDaysAhead.setDate(sevenDaysAhead.getDate() + 7);
    const sevenDaysAheadMs = sevenDaysAhead.getTime();

    const evaEncouragementTargets: any[] = [];
    for (const pat of patients) {
      const pAppts = appointmentsByPatientId.get(pat.id);
      if (!pAppts || pAppts.length === 0) continue;

      let hasImminentOrRecentCare = false;
      let nextApptDate: string | null = null;
      let nextApptTs = Infinity;

      for (const a of pAppts) {
        if (a.statut === 'Annulé') continue;
        const ts = parseClinicDate(a.date_heure).getTime();
        if (ts >= fourteenDaysAgoMs && ts <= sevenDaysAheadMs) {
          hasImminentOrRecentCare = true;
        }
        if (a.statut !== 'En attente' && ts > nowMs && ts < nextApptTs) {
          nextApptTs = ts;
          nextApptDate = a.date_heure;
        }
      }
      if (!hasImminentOrRecentCare) continue;

      const logs = parsePainLogsFromPatient(pat, pat.id);
      const latestLog = logs[0] || null;
      const latestDayKey = latestLog ? extractPainDayKey(latestLog.date) : '';
      const latestDateTs = latestDayKey ? parseClinicDate(latestDayKey).getTime() : NaN;
      if (!isNaN(latestDateTs) && latestDateTs >= threeDaysAgoMs) continue;

      evaEncouragementTargets.push({
        patientId: pat.id,
        nom: pat.nom,
        prenom: pat.prenom,
        telephone: pat.telephone,
        pathologie: pat.pathologie,
        lastEvaDate: latestDayKey,
        lastEvaScore: latestLog?.score ?? null,
        nextApptDate,
        _nextTs: nextApptDate ? nextApptTs : Infinity,
      });
    }

    evaEncouragementTargets.sort((a, b) => a._nextTs - b._nextTs);

    return {
      upcomingRdvReminders,
      evaEncouragementTargets,
    };
  }, [indexedData]);

  const quickSessionStats = useMemo(() => {
    const clinicNow = getMoroccoNow();
    const todayStart = new Date(
      clinicNow.getFullYear(),
      clinicNow.getMonth(),
      clinicNow.getDate(),
      0,
      0,
      0,
      0
    );

    const toDayKey = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
        d.getDate()
      ).padStart(2, '0')}`;

    const getMondayOfWeek = (d: Date) => {
      const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
      const day = copy.getDay();
      const diff = day === 0 ? -6 : 1 - day;
      copy.setDate(copy.getDate() + diff);
      return copy;
    };

    const isPerformed = (statut?: string) =>
      statut === 'Effectué' || statut === 'Impayé';

    const scopedAppts = (rawData.appointments || []).filter((a) => {
      if (a.statut === 'Annulé') return false;
      if (sessionStatsTherapist !== 'all' && a.therapist_id !== sessionStatsTherapist) {
        return false;
      }
      return true;
    });

    const dayBuckets = new Map<
      string,
      { performed: number; paid: number; unpaid: number; planned: number }
    >();
    const weekBuckets = new Map<
      string,
      { performed: number; paid: number; unpaid: number; planned: number }
    >();

    for (const appt of scopedAppts) {
      if (!appt.date_heure) continue;
      const d = parseClinicDate(appt.date_heure);
      if (isNaN(d.getTime())) continue;

      const dKey = toDayKey(d);
      const wKey = toDayKey(getMondayOfWeek(d));

      const dayEntry = dayBuckets.get(dKey) || {
        performed: 0,
        paid: 0,
        unpaid: 0,
        planned: 0,
      };
      const weekEntry = weekBuckets.get(wKey) || {
        performed: 0,
        paid: 0,
        unpaid: 0,
        planned: 0,
      };

      if (isPerformed(appt.statut)) {
        dayEntry.performed += 1;
        weekEntry.performed += 1;
        if (appt.statut === 'Effectué') {
          dayEntry.paid += 1;
          weekEntry.paid += 1;
        } else {
          dayEntry.unpaid += 1;
          weekEntry.unpaid += 1;
        }
      } else if (appt.statut !== 'En attente') {
        dayEntry.planned += 1;
        weekEntry.planned += 1;
      }

      dayBuckets.set(dKey, dayEntry);
      weekBuckets.set(wKey, weekEntry);
    }

    const todayKey = toDayKey(todayStart);
    const yesterdayDate = new Date(todayStart);
    yesterdayDate.setDate(yesterdayDate.getDate() - 1);
    const yesterdayKey = toDayKey(yesterdayDate);

    const todayBucket = dayBuckets.get(todayKey) || {
      performed: 0,
      paid: 0,
      unpaid: 0,
      planned: 0,
    };
    const yesterdayBucket = dayBuckets.get(yesterdayKey) || {
      performed: 0,
      paid: 0,
      unpaid: 0,
      planned: 0,
    };

    const thisWeekStart = getMondayOfWeek(todayStart);
    const thisWeekKey = toDayKey(thisWeekStart);
    const lastWeekStart = new Date(thisWeekStart);
    lastWeekStart.setDate(lastWeekStart.getDate() - 7);
    const lastWeekKey = toDayKey(lastWeekStart);

    const thisWeekBucket = weekBuckets.get(thisWeekKey) || {
      performed: 0,
      paid: 0,
      unpaid: 0,
      planned: 0,
    };
    const lastWeekBucket = weekBuckets.get(lastWeekKey) || {
      performed: 0,
      paid: 0,
      unpaid: 0,
      planned: 0,
    };

    // Build daily series (last 14 or 30 days)
    const dailySeries = [];
    for (let i = sessionStatsDayRange - 1; i >= 0; i--) {
      const d = new Date(todayStart);
      d.setDate(d.getDate() - i);
      const key = toDayKey(d);
      const bucket = dayBuckets.get(key) || {
        performed: 0,
        paid: 0,
        unpaid: 0,
        planned: 0,
      };
      const isToday = key === todayKey;
      const isSunday = d.getDay() === 0;
      const label =
        sessionStatsDayRange === 14
          ? d.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric' })
          : d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
      const fullLabel = d.toLocaleDateString('fr-FR', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
      });

      dailySeries.push({
        key,
        label,
        fullLabel,
        effectuees: bucket.performed,
        reglees: bucket.paid,
        impayees: bucket.unpaid,
        prevues: bucket.planned,
        isCurrent: isToday,
        isSunday,
      });
    }

    // Build weekly series (last 10 weeks)
    const weeklySeries = [];
    for (let w = 9; w >= 0; w--) {
      const wStart = new Date(thisWeekStart);
      wStart.setDate(wStart.getDate() - w * 7);
      const wEnd = new Date(wStart);
      wEnd.setDate(wEnd.getDate() + 6);
      const key = toDayKey(wStart);
      const bucket = weekBuckets.get(key) || {
        performed: 0,
        paid: 0,
        unpaid: 0,
        planned: 0,
      };
      const isCurrentWeek = key === thisWeekKey;
      weeklySeries.push({
        key,
        label: isCurrentWeek
          ? 'Cette sem.'
          : `Sem. ${wStart.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' })}`,
        fullLabel: `Du ${wStart.toLocaleDateString('fr-FR', {
          day: 'numeric',
          month: 'short',
        })} au ${wEnd.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })}`,
        effectuees: bucket.performed,
        reglees: bucket.paid,
        impayees: bucket.unpaid,
        prevues: bucket.planned,
        isCurrent: isCurrentWeek,
        isSunday: false,
      });
    }

    const workingDaysInRange = dailySeries.filter((d) => !d.isSunday);
    const totalDailyRange = dailySeries.reduce((s, d) => s + d.effectuees, 0);
    const avgPerWorkingDay =
      workingDaysInRange.length > 0
        ? Math.round((totalDailyRange / workingDaysInRange.length) * 10) / 10
        : 0;

    const totalWeeklyRange = weeklySeries.reduce((s, w) => s + w.effectuees, 0);
    const activeWeeksCount = weeklySeries.filter((w) => w.effectuees > 0).length || 1;
    const avgPerWeek = Math.round((totalWeeklyRange / activeWeeksCount) * 10) / 10;

    const bestDay = dailySeries.reduce(
      (best, cur) => (cur.effectuees > best.effectuees ? cur : best),
      dailySeries[0] || { label: '-', fullLabel: '-', effectuees: 0 }
    );
    const bestWeek = weeklySeries.reduce(
      (best, cur) => (cur.effectuees > best.effectuees ? cur : best),
      weeklySeries[0] || { label: '-', fullLabel: '-', effectuees: 0 }
    );

    const dayDelta = todayBucket.performed - yesterdayBucket.performed;
    const weekDelta = thisWeekBucket.performed - lastWeekBucket.performed;
    const weekTrendPct =
      lastWeekBucket.performed > 0
        ? Math.round(((thisWeekBucket.performed - lastWeekBucket.performed) / lastWeekBucket.performed) * 100)
        : null;

    return {
      todayPerformed: todayBucket.performed,
      todayPlanned: todayBucket.planned,
      yesterdayPerformed: yesterdayBucket.performed,
      dayDelta,
      thisWeekPerformed: thisWeekBucket.performed,
      thisWeekPlanned: thisWeekBucket.planned,
      lastWeekPerformed: lastWeekBucket.performed,
      weekDelta,
      weekTrendPct,
      avgPerWorkingDay,
      avgPerWeek,
      totalDailyRange,
      totalWeeklyRange,
      bestDay,
      bestWeek,
      dailySeries,
      weeklySeries,
    };
  }, [rawData.appointments, sessionStatsDayRange, sessionStatsTherapist]);

  const showDashboardNotice = (msg: string) => {
    setDashboardNotice(msg);
    setTimeout(() => {
      setDashboardNotice((prev) => (prev === msg ? '' : prev));
    }, 5000);
  };

  const handleRelance = (patient: any) => {
    if (patient.email) {
      window.location.href = `mailto:${patient.email}?subject=Relance de paiement - Re Forme Center&body=Bonjour ${patient.name},%0D%0A%0D%0ANous vous contactons concernant un solde en attente de ${formatMoney(patient.amount)} DH pour vos ${patient.sessions} dernières séances.%0D%0A%0D%0AMerci de régulariser votre situation.%0D%0A%0D%0ACordialement,%0D%0AL'équipe Re Forme Center`;
    } else {
      showDashboardNotice(`Aucun email renseigné pour ${patient.name}. Veuillez le contacter par téléphone${patient.telephone ? ` au ${patient.telephone}` : ''}.`);
    }
  };

  const handleFollowUpAttendance = (alertItem: any) => {
    if (alertItem.email) {
      const subject = encodeURIComponent("Suivi de votre traitement - Cabinet Re Forme");
      const text = `Bonjour ${alertItem.prenom} ${alertItem.nom},\n\nNous faisons le suivi de votre dossier thérapeutique chez Cabinet Re Forme.\n\n${alertItem.type === 'uncompleted' ? `Nous constatons que vous avez réalisé ${alertItem.completedCount} séances sur les ${alertItem.prescribedSessions} prescrites pour votre traitement en cours, et qu'aucun nouveau rendez-vous n'est planifié.` : `Votre dernière séance remonte au ${alertItem.lastSessionDate ? new Date(alertItem.lastSessionDate).toLocaleDateString('fr-FR') : 'quelques semaines'} et aucun rendez-vous de suivi n'est programmé.`}\n\nPour assurer la continuité des soins et l'efficacité de votre rétablissement, nous vous invitons à planifier vos prochaines séances.\n\nVous pouvez le faire directement en ligne sur votre Espace Patient ou en contactant notre secrétariat.\n\nBien cordialement,\nL'équipe Cabinet Re Forme`;
      window.location.href = `mailto:${alertItem.email}?subject=${subject}&body=${encodeURIComponent(text)}`;
    } else {
      showDashboardNotice(`Aucun email enregistré pour ${alertItem.prenom} ${alertItem.nom}. Veuillez contacter directement le patient par téléphone au ${alertItem.telephone || 'Non renseigné'}.`);
    }
  };

  // Palette Pro: Bleu, Émeraude, Indigo
  const PIE_COLORS = ['#3b82f6', '#10b981', '#6366f1', '#8b5cf6', '#0ea5e9'];

  if (loading) {
    return (
      <div className="p-8 flex justify-center items-center min-h-[60vh]">
        <Activity className="h-8 w-8 text-indigo-500 animate-pulse" />
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-7xl mx-auto font-sans">
      {/* Header & Filters */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Dashboard Principal</h1>
          <p className="text-slate-500 mt-1">Vue d'ensemble des performances du cabinet.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {filter === 'exact' && (
            <input
              type="date"
              value={customDate}
              onChange={(e) => setCustomDate(e.target.value)}
              className="p-1.5 text-sm border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none shadow-sm"
            />
          )}
          <div className="flex items-center gap-2 bg-white p-1.5 rounded-xl border border-slate-200 shadow-sm">
            <Calendar className="h-4 w-4 text-slate-400 ml-2" />
            <select
              value={filter}
              onChange={(e) => {
                const next = e.target.value;
                setFilter(next);
                if (next === 'months') {
                  setMonthPickerTrigger((c) => c + 1);
                } else if (next === 'range') {
                  setDayRangePickerTrigger((c) => c + 1);
                }
              }}
              className="bg-transparent border-none text-sm font-medium text-slate-700 focus:ring-0 cursor-pointer py-1 pr-8 pl-2 outline-none"
            >
              <option value="all">Tout le temps</option>
              <option value="exact">Date exacte</option>
              <option value="range">Durée exacte (plusieurs jours)</option>
              <option value="today">Aujourd'hui</option>
              <option value="7days">7 derniers jours</option>
              <option value="week">Cette semaine</option>
              <option value="month">Ce mois</option>
              <option value="months">Plusieurs mois</option>
              <option value="year">Cette année</option>
            </select>
          </div>
          {filter === 'range' && (
            <ExactDaysRangePicker
              value={customDayRange}
              onChange={setCustomDayRange}
              openTrigger={dayRangePickerTrigger}
            />
          )}
          {filter === 'months' && (
            <MultiMonthPicker
              selectedMonths={selectedMonths}
              onChange={setSelectedMonths}
              openTrigger={monthPickerTrigger}
            />
          )}
        </div>
      </div>

      {dashboardNotice && (
        <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-sm flex items-center gap-2.5">
          <AlertCircle className="h-4 w-4 flex-shrink-0 text-amber-600" />
          <span>{dashboardNotice}</span>
        </div>
      )}

      {/* Alerte Demandes de RDV & Reports en attente */}
      {pendingCount > 0 && (
        <div className="bg-gradient-to-r from-amber-500/10 via-purple-500/10 to-amber-500/10 border-2 border-amber-300 rounded-2xl p-4 md:p-5 shadow-sm">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="h-10 w-10 rounded-xl bg-amber-500 text-white flex items-center justify-center font-bold flex-shrink-0 shadow-md">
                <Bell className="h-5 w-5 animate-wiggle" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="font-black text-slate-900 text-base">
                    {pendingCount} demande{pendingCount > 1 ? 's' : ''} de rendez-vous ou de reports en attente
                  </h3>
                  <span className="bg-amber-500 text-white text-[11px] font-black px-2 py-0.5 rounded-full">
                    Action requise
                  </span>
                </div>
                <p className="text-xs text-slate-600 mt-1">
                  Des patients ont formulé une demande de rendez-vous ou de report d'horaire depuis leur espace.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2.5 self-end md:self-auto">
              <a
                href="#agenda"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-slate-900 text-white hover:bg-slate-800 transition-colors shadow-sm"
              >
                Ouvrir l'Agenda <ArrowRight className="h-3.5 w-3.5" />
              </a>
            </div>
          </div>

          {/* Quick preview list of up to 2 items */}
          <div className="mt-3.5 grid grid-cols-1 md:grid-cols-2 gap-2.5 pt-3 border-t border-amber-200/60">
            {requests.slice(0, 2).map((req) => (
              <div
                key={req.id}
                className="bg-white/90 backdrop-blur-xs p-3 rounded-xl border border-amber-200/80 flex items-center justify-between gap-3 text-xs"
              >
                <div>
                  <div className="flex items-center gap-1.5 font-bold text-slate-900">
                    <span className={`w-2 h-2 rounded-full ${req.type === 'changement_rdv' ? 'bg-purple-500' : 'bg-amber-500'}`} />
                    <PatientNameLink
                      patientId={req.patient_id}
                      name={req.patient_name}
                      fromRoute="dashboard"
                      className="font-bold text-slate-900"
                    />
                    <span className="text-[10px] text-slate-400 font-normal">({req.patient_phone || 'Sans tel'})</span>
                  </div>
                  <p className="text-[11px] text-slate-600 mt-0.5">
                    {req.type === 'changement_rdv' ? (
                      <span className="text-purple-700 font-medium">
                        Report souhaité : {req.requested_date ? new Date(req.requested_date).toLocaleDateString('fr-FR') : ''} {req.requested_time}
                      </span>
                    ) : (
                      <span className="text-amber-700 font-medium">
                        RDV souhaité : {new Date(req.date_heure).toLocaleDateString('fr-FR')} à {new Date(req.date_heure).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}
                      </span>
                    )}
                  </p>
                </div>

                <Button
                  size="sm"
                  onClick={() => approveRequest(req)}
                  className="h-7 px-3 text-xs bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
                >
                  <Check className="h-3 w-3 mr-1" /> Valider
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 1. Composants de Statistiques (Top Bar) */}
      <div className="grid gap-4 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
        <StatCard 
          title={`Chiffre d'Affaires (${dashboardData.filterLabel})`}
          value={`${formatMoney(dashboardData.ca)} DH`} 
          icon={Wallet} 
          description="Total encaissé"
          trend={dashboardData.caTrend}
          colorClass="text-indigo-600"
          bgClass="bg-indigo-50"
        />
        <StatCard 
          title={`Séances (${dashboardData.filterLabel})`} 
          value={dashboardData.booked} 
          icon={Activity} 
          description="Séances effectuées ou prévues"
          trend={dashboardData.seancesTrend}
          colorClass="text-cyan-600"
          bgClass="bg-cyan-50"
        />
        <StatCard 
          title="Nouveaux Patients" 
          value={dashboardData.nouveauxPatients} 
          icon={Users} 
          description={dashboardData.filterLabel}
          trend={dashboardData.patientsTrend}
          colorClass="text-blue-600"
          bgClass="bg-blue-50"
        />
        <StatCard 
          title="Taux de Présence" 
          value={`${dashboardData.occupation}%`} 
          icon={Calendar} 
          description="Séances honorées vs passées"
          trend={dashboardData.occupationTrend}
          colorClass="text-emerald-600"
          bgClass="bg-emerald-50"
        />
        <StatCard 
          title="Impayés (Total global)" 
          value={`${formatMoney(dashboardData.impayesTotal)} DH`} 
          icon={AlertCircle} 
          description="En attente de paiement"
          trendType="negative"
          colorClass="text-rose-600"
          bgClass="bg-rose-50"
        />
        <StatCard 
          title="Patients sans accès" 
          value={dashboardData.patientsSansAccesCount} 
          icon={Lock} 
          description="Portail non généré"
          trendType="negative"
          colorClass="text-amber-600"
          bgClass="bg-amber-50"
        />
      </div>

      {/* 1.5. Module Statistiques Rapides : Séances effectuées par Jour & par Semaine */}
      <Card className="border-0 shadow-sm overflow-hidden">
        <CardHeader className="pb-3 border-b border-slate-100 bg-slate-50/40">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div>
              <CardTitle className="text-base font-bold text-slate-900 flex items-center gap-2">
                <div className="h-8 w-8 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center">
                  <BarChart3 className="h-4 w-4" />
                </div>
                Statistiques Rapides — Séances effectuées (Jour &amp; Semaine)
              </CardTitle>
              <p className="text-xs text-slate-500 mt-1">
                Pilotage en temps réel du rythme des séances réalisées au cabinet
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {rawData.therapists.length > 0 && (
                <select
                  value={sessionStatsTherapist}
                  onChange={(e) => setSessionStatsTherapist(e.target.value)}
                  className="text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  <option value="all">Tous les praticiens</option>
                  {rawData.therapists.map((t: any) => (
                    <option key={t.id} value={t.id}>
                      {t.prenom} {t.nom}
                    </option>
                  ))}
                </select>
              )}

              {sessionStatsGranularity === 'day' && (
                <div className="flex bg-slate-100 p-0.5 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setSessionStatsDayRange(14)}
                    className={`px-2.5 py-1 text-[11px] font-bold rounded-md transition-all cursor-pointer ${
                      sessionStatsDayRange === 14
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    14 j
                  </button>
                  <button
                    type="button"
                    onClick={() => setSessionStatsDayRange(30)}
                    className={`px-2.5 py-1 text-[11px] font-bold rounded-md transition-all cursor-pointer ${
                      sessionStatsDayRange === 30
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    30 j
                  </button>
                </div>
              )}

              <div className="flex bg-slate-100 p-1 rounded-lg">
                <button
                  type="button"
                  onClick={() => setSessionStatsGranularity('day')}
                  className={`px-3 py-1 text-xs font-bold rounded-md transition-all cursor-pointer ${
                    sessionStatsGranularity === 'day'
                      ? 'bg-white text-indigo-600 shadow-xs'
                      : 'text-slate-500 hover:text-slate-700'
                  }`}
                >
                  Par Jour
                </button>
                <button
                  type="button"
                  onClick={() => setSessionStatsGranularity('week')}
                  className={`px-3 py-1 text-xs font-bold rounded-md transition-all cursor-pointer ${
                    sessionStatsGranularity === 'week'
                      ? 'bg-white text-indigo-600 shadow-xs'
                      : 'text-slate-500 hover:text-slate-700'
                  }`}
                >
                  Par Semaine
                </button>
              </div>
            </div>
          </div>
        </CardHeader>

        <CardContent className="pt-5 space-y-5">
          {/* Quick KPI strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
            <div className="p-3.5 rounded-xl bg-indigo-50/70 border border-indigo-100 space-y-1">
              <div className="flex items-center justify-between text-[11px] font-bold text-indigo-800 uppercase tracking-wider">
                <span>Aujourd&apos;hui</span>
                <CalendarDays className="h-3.5 w-3.5 text-indigo-500" />
              </div>
              <div className="flex items-baseline gap-2">
                <span className="text-2xl font-black text-slate-900">
                  {quickSessionStats.todayPerformed}
                </span>
                <span className="text-xs font-medium text-slate-600">
                  effectuée{quickSessionStats.todayPerformed > 1 ? 's' : ''}
                </span>
              </div>
              <div className="flex items-center justify-between text-[11px] text-slate-500 pt-0.5">
                <span>Hier : {quickSessionStats.yesterdayPerformed}</span>
                {quickSessionStats.todayPlanned > 0 ? (
                  <span className="font-semibold text-indigo-700">
                    +{quickSessionStats.todayPlanned} prévue{quickSessionStats.todayPlanned > 1 ? 's' : ''}
                  </span>
                ) : (
                  <span
                    className={`inline-flex items-center gap-0.5 font-bold ${
                      quickSessionStats.dayDelta > 0
                        ? 'text-emerald-600'
                        : quickSessionStats.dayDelta < 0
                        ? 'text-rose-600'
                        : 'text-slate-500'
                    }`}
                  >
                    {quickSessionStats.dayDelta > 0 ? '+' : ''}
                    {quickSessionStats.dayDelta} vs hier
                  </span>
                )}
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-emerald-50/70 border border-emerald-100 space-y-1">
              <div className="flex items-center justify-between text-[11px] font-bold text-emerald-800 uppercase tracking-wider">
                <span>Cette semaine</span>
                {quickSessionStats.weekDelta >= 0 ? (
                  <TrendingUp className="h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <TrendingDown className="h-3.5 w-3.5 text-rose-500" />
                )}
              </div>
              <div className="flex items-baseline gap-2">
                <span className="text-2xl font-black text-slate-900">
                  {quickSessionStats.thisWeekPerformed}
                </span>
                <span className="text-xs font-medium text-slate-600">
                  effectuée{quickSessionStats.thisWeekPerformed > 1 ? 's' : ''}
                </span>
              </div>
              <div className="flex items-center justify-between text-[11px] text-slate-500 pt-0.5">
                <span>Sem. préc. : {quickSessionStats.lastWeekPerformed}</span>
                <span
                  className={`font-bold ${
                    quickSessionStats.weekDelta > 0
                      ? 'text-emerald-700'
                      : quickSessionStats.weekDelta < 0
                      ? 'text-rose-600'
                      : 'text-slate-500'
                  }`}
                >
                  {quickSessionStats.weekDelta > 0 ? '+' : ''}
                  {quickSessionStats.weekDelta}
                  {quickSessionStats.weekTrendPct !== null
                    ? ` (${quickSessionStats.weekTrendPct > 0 ? '+' : ''}${quickSessionStats.weekTrendPct}%)`
                    : ''}
                </span>
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80 space-y-1">
              <div className="flex items-center justify-between text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                <span>
                  {sessionStatsGranularity === 'day'
                    ? 'Moyenne / jour ouvré'
                    : 'Moyenne / semaine'}
                </span>
                <Activity className="h-3.5 w-3.5 text-cyan-600" />
              </div>
              <div className="flex items-baseline gap-2">
                <span className="text-2xl font-black text-slate-900">
                  {sessionStatsGranularity === 'day'
                    ? quickSessionStats.avgPerWorkingDay
                    : quickSessionStats.avgPerWeek}
                </span>
                <span className="text-xs font-medium text-slate-500">
                  séances / {sessionStatsGranularity === 'day' ? 'jour' : 'sem.'}
                </span>
              </div>
              <div className="text-[11px] text-slate-500 pt-0.5">
                Total période :{' '}
                <strong className="text-slate-700">
                  {sessionStatsGranularity === 'day'
                    ? quickSessionStats.totalDailyRange
                    : quickSessionStats.totalWeeklyRange}{' '}
                  séances
                </strong>
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-amber-50/60 border border-amber-100 space-y-1">
              <div className="flex items-center justify-between text-[11px] font-bold text-amber-800 uppercase tracking-wider">
                <span>
                  {sessionStatsGranularity === 'day'
                    ? `Pic (${sessionStatsDayRange}j)`
                    : 'Meilleure semaine'}
                </span>
                <BarChart3 className="h-3.5 w-3.5 text-amber-600" />
              </div>
              <div className="flex items-baseline gap-2">
                <span className="text-2xl font-black text-slate-900">
                  {sessionStatsGranularity === 'day'
                    ? quickSessionStats.bestDay.effectuees
                    : quickSessionStats.bestWeek.effectuees}
                </span>
                <span className="text-xs font-medium text-slate-600">séances</span>
              </div>
              <div className="text-[11px] text-slate-600 truncate pt-0.5 capitalize">
                {sessionStatsGranularity === 'day'
                  ? quickSessionStats.bestDay.fullLabel
                  : quickSessionStats.bestWeek.fullLabel}
              </div>
            </div>
          </div>

          {/* Daily or Weekly BarChart */}
          <div className="h-[240px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={
                  sessionStatsGranularity === 'day'
                    ? quickSessionStats.dailySeries
                    : quickSessionStats.weeklySeries
                }
                margin={{ top: 8, right: 12, left: -12, bottom: 4 }}
              >
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                <XAxis
                  dataKey="label"
                  stroke="#94a3b8"
                  fontSize={11}
                  tickLine={false}
                  axisLine={false}
                  interval={sessionStatsGranularity === 'day' && sessionStatsDayRange === 30 ? 2 : 0}
                />
                <YAxis
                  stroke="#94a3b8"
                  fontSize={11}
                  tickLine={false}
                  axisLine={false}
                  allowDecimals={false}
                />
                <Tooltip
                  cursor={{ fill: '#f8fafc' }}
                  content={({ active, payload }) => {
                    if (!active || !payload || !payload.length) return null;
                    const item = payload[0].payload;
                    return (
                      <div className="bg-white rounded-xl border border-slate-200 shadow-lg p-3 text-xs space-y-1">
                        <p className="font-bold text-slate-900 capitalize">{item.fullLabel}</p>
                        <p className="font-black text-indigo-600 text-sm">
                          {item.effectuees} séance{item.effectuees > 1 ? 's' : ''} effectuée
                          {item.effectuees > 1 ? 's' : ''}
                        </p>
                        <div className="text-[11px] text-slate-500 space-y-0.5 pt-1 border-t border-slate-100">
                          <div>• Réglées : {item.reglees}</div>
                          {item.impayees > 0 && (
                            <div className="text-rose-600">• À encaisser (Impayé) : {item.impayees}</div>
                          )}
                          {item.prevues > 0 && (
                            <div className="text-cyan-700">• Prévues / confirmées : {item.prevues}</div>
                          )}
                        </div>
                      </div>
                    );
                  }}
                />
                <Bar dataKey="effectuees" radius={[6, 6, 0, 0]} maxBarSize={36}>
                  {(sessionStatsGranularity === 'day'
                    ? quickSessionStats.dailySeries
                    : quickSessionStats.weeklySeries
                  ).map((entry) => (
                    <Cell
                      key={entry.key}
                      fill={
                        entry.isCurrent
                          ? '#10b981'
                          : entry.effectuees > 0
                          ? '#6366f1'
                          : '#e2e8f0'
                      }
                    />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 pt-1 border-t border-slate-100">
            <div className="flex items-center gap-4">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-xs bg-emerald-500 inline-block" />
                {sessionStatsGranularity === 'day' ? "Aujourd'hui" : 'Semaine en cours'}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-xs bg-indigo-500 inline-block" />
                Séances effectuées (réglées + en attente)
              </span>
            </div>
            <span>
              {quickSessionStats.thisWeekPlanned > 0
                ? `${quickSessionStats.thisWeekPlanned} séance(s) encore prévue(s) cette semaine`
                : 'Aucune autre séance planifiée cette semaine'}
            </span>
          </div>
        </CardContent>
      </Card>

      {/* 2. Graphiques Interactifs */}
      <div className="grid gap-4 grid-cols-1 lg:grid-cols-3">
        {/* LineChart (Évolution) */}
        <Card className="lg:col-span-2 border-0 shadow-sm">
          <CardHeader>
            <CardTitle className="text-base font-semibold text-slate-800">Évolution des Revenus (6 derniers mois)</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="h-[300px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={dashboardData.last6Months}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                  <XAxis dataKey="name" stroke="#94a3b8" fontSize={12} tickLine={false} axisLine={false} />
                  <YAxis stroke="#94a3b8" fontSize={12} tickLine={false} axisLine={false} tickFormatter={(value) => `${formatMoney(value)} DH`} />
                  <Tooltip 
                    contentStyle={{borderRadius: '8px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)'}} 
                    formatter={(value: number) => [`${formatMoney(value)} DH`, 'Revenus']}
                  />
                  <Line type="monotone" dataKey="DH" stroke="#6366f1" strokeWidth={3} dot={{r: 4, fill: '#6366f1', strokeWidth: 2, stroke: '#fff'}} activeDot={{r: 6}} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>

        {/* PieChart (Répartition) */}
        <Card className="border-0 shadow-sm">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-base font-semibold text-slate-800">Répartition des Soins</CardTitle>
            <div className="flex bg-slate-100 p-1 rounded-lg">
              <button 
                onClick={() => setPieToggle('motifs')}
                className={`px-2 py-1 text-[10px] font-bold uppercase rounded-md transition-all ${pieToggle === 'motifs' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
              >
                Motifs
              </button>
              <button 
                onClick={() => setPieToggle('pathologies')}
                className={`px-2 py-1 text-[10px] font-bold uppercase rounded-md transition-all ${pieToggle === 'pathologies' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
              >
                Pathologies
              </button>
            </div>
          </CardHeader>
          <CardContent>
            <div className="h-[300px] w-full flex flex-col items-center justify-center">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={pieToggle === 'motifs' ? dashboardData.actsChartData : dashboardData.pathologyChartData}
                    cx="50%"
                    cy="50%"
                    innerRadius={60}
                    outerRadius={80}
                    paddingAngle={5}
                    dataKey="value"
                    label={({ name, percent }) => `${(percent * 100).toFixed(0)}%`}
                  >
                    {(pieToggle === 'motifs' ? dashboardData.actsChartData : dashboardData.pathologyChartData).map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={PIE_COLORS[index % PIE_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip 
                    contentStyle={{borderRadius: '8px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)'}} 
                    formatter={(value: number) => [`${value} ${pieToggle === 'motifs' ? 'séances' : 'patients'}`, 'Total']}
                  />
                  <Legend verticalAlign="bottom" height={36} iconType="circle" wrapperStyle={{ fontSize: '11px' }} />
                </PieChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* 3. Liste de Vigilance & BarChart */}
      <div className="grid gap-4 grid-cols-1 lg:grid-cols-2">
        {/* BarChart (Équipe) */}
        <Card className="border-0 shadow-sm">
          <CardHeader>
            <CardTitle className="text-base font-semibold text-slate-800">Charge de Travail de l'Équipe</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="h-[250px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={dashboardData.teamChartData} layout="vertical" margin={{ top: 5, right: 30, left: 20, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#f1f5f9" />
                  <XAxis type="number" stroke="#94a3b8" fontSize={12} tickLine={false} axisLine={false} />
                  <YAxis dataKey="name" type="category" stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} width={130} />
                  <Tooltip 
                    cursor={{fill: '#f8fafc'}} 
                    contentStyle={{borderRadius: '8px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)'}} 
                    formatter={(value: number) => [`${value} séances`, 'Activité']}
                  />
                  <Bar dataKey="seances" fill="#3b82f6" radius={[0, 4, 4, 0]} maxBarSize={40} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>

        {/* Liste de Vigilance (Top 5 Impayés) */}
        <Card className="border-0 shadow-sm border-t-4 border-t-rose-500">
          <CardHeader className="pb-2">
            <CardTitle className="text-base font-semibold flex items-center gap-2 text-slate-800">
              <AlertCircle className="h-5 w-5 text-rose-500" />
              Liste de Vigilance : Top 5 Impayés
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto mt-2">
              <table className="w-full text-sm text-left">
                <thead className="text-xs text-slate-500 uppercase bg-slate-50 rounded-t-lg">
                  <tr>
                    <th className="px-4 py-3 font-medium rounded-tl-lg">Patient</th>
                    <th className="px-4 py-3 font-medium text-center">Séances dues</th>
                    <th className="px-4 py-3 font-medium text-right">Montant</th>
                    <th className="px-4 py-3 font-medium text-center rounded-tr-lg">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {dashboardData.topUnpaidList.length > 0 ? dashboardData.topUnpaidList.map((p, i) => (
                    <tr key={p.id || i} className="border-b border-slate-50 hover:bg-slate-50/50 transition-colors last:border-0">
                      <td className="px-4 py-3 font-medium text-slate-900">
                        <PatientNameLink
                          patientId={p.id}
                          name={p.name}
                          fromRoute="dashboard"
                          className="font-semibold text-slate-900"
                        />
                      </td>
                      <td className="px-4 py-3 text-center text-slate-600">
                        <span className="bg-slate-100 px-2 py-1 rounded-md text-xs font-medium">{p.sessions}</span>
                      </td>
                      <td className="px-4 py-3 text-right font-bold text-rose-600">{formatMoney(p.amount)} DH</td>
                      <td className="px-4 py-3 text-center">
                        <Button 
                          size="sm" 
                          variant="outline" 
                          className="h-8 text-xs text-indigo-600 border-indigo-200 hover:bg-indigo-50 hover:text-indigo-700" 
                          onClick={() => handleRelance(p)}
                        >
                          <Send className="h-3 w-3 mr-1.5" /> Relancer
                        </Button>
                      </td>
                    </tr>
                  )) : (
                    <tr>
                      <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                        Aucun impayé à signaler. Excellent !
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* 3.5. Suivi de l'Assiduité & Alertes d'activité */}
      <div className="grid gap-4 grid-cols-1">
        <Card className="border-0 shadow-sm border-t-4 border-t-amber-500">
          <CardHeader className="pb-2">
            <CardTitle className="text-base font-semibold flex items-center justify-between text-slate-800">
              <span className="flex items-center gap-2">
                <AlertTriangle className="h-5 w-5 text-amber-500" />
                Alertes d'Assiduité : Patients inactifs ou séances incomplètes
              </span>
              <span className="bg-amber-50 text-amber-800 border border-amber-200 rounded-full px-2.5 py-0.5 text-xs font-bold">
                {dashboardData.attendanceAlerts.length} alertes actives
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="text-xs text-slate-500 uppercase bg-slate-50 rounded-t-lg">
                  <tr>
                    <th className="px-4 py-3 font-medium rounded-tl-lg">Patient</th>
                    <th className="px-4 py-3 font-medium">Type d'alerte</th>
                    <th className="px-4 py-3 font-medium">Détails du suivi</th>
                    <th className="px-4 py-3 font-medium text-center rounded-tr-lg">Actions de relance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {dashboardData.attendanceAlerts.length > 0 ? (
                    dashboardData.attendanceAlerts.slice(0, 5).map((alertItem: any, index: number) => (
                      <tr key={alertItem.patientId || index} className="hover:bg-slate-50/50 transition-colors">
                        <td className="px-4 py-3 font-semibold text-slate-900">
                          <PatientNameLink
                            patientId={alertItem.patientId}
                            name={`${alertItem.prenom} ${alertItem.nom}`}
                            fromRoute="dashboard"
                            className="font-semibold text-slate-900"
                          />
                        </td>
                        <td className="px-4 py-3">
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-bold border ${alertItem.badgeColor}`}>
                            {alertItem.type === 'discontinued' ? <Clock className="h-3 w-3" /> : <AlertCircle className="h-3 w-3" />}
                            {alertItem.title}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-slate-600 text-xs">
                          {alertItem.message}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center justify-center gap-2">
                            <Button 
                              size="sm" 
                              variant="outline" 
                              className="h-8 text-xs text-indigo-600 border-indigo-200 hover:bg-indigo-50 hover:text-indigo-700" 
                              onClick={() => handleFollowUpAttendance(alertItem)}
                            >
                              <Send className="h-3 w-3 mr-1.5" /> Recommander RDV
                            </Button>
                            {alertItem.telephone && (
                              <Button 
                                size="sm" 
                                variant="ghost" 
                                className="h-8 text-xs text-slate-600 hover:bg-slate-50" 
                                onClick={() => window.location.href = `tel:${alertItem.telephone}`}
                                title={`Appeler le ${alertItem.telephone}`}
                              >
                                <Phone className="h-3 w-3" />
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-8 text-xs text-slate-600 hover:bg-slate-50"
                              onClick={() =>
                                onSelectPatient
                                  ? onSelectPatient(alertItem.patientId)
                                  : openPatientDossier(alertItem.patientId, 'dashboard')
                              }
                            >
                              Fiche
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={4} className="px-4 py-8 text-center text-slate-500 italic text-sm">
                        Aucun arrêt de traitement ou séance incomplète à signaler. Tous vos patients poursuivent assidûment leurs séances ! 🎉
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {dashboardData.attendanceAlerts.length > 5 && (
              <div className="mt-4 text-center">
                <p className="text-xs text-slate-400 italic">Et {dashboardData.attendanceAlerts.length - 5} autres alertes d'assiduité actives...</p>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* 4. Pathologies Fréquentes */}
      <div className="mt-4">
        <Card className="border-0 shadow-sm">
          <CardHeader>
            <CardTitle className="text-base font-semibold text-slate-800 flex items-center gap-2">
              <Activity className="h-5 w-5 text-indigo-500" />
              Pathologies les plus fréquentes ({dashboardData.filterLabel})
            </CardTitle>
          </CardHeader>
          <CardContent>
            {dashboardData.pathologyChartData.filter(p => p.name !== 'Aucune donnée').length > 0 ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {dashboardData.pathologyChartData.filter(p => p.name !== 'Aucune donnée').map((p, i) => (
                  <div key={i} className="p-4 rounded-xl bg-slate-50 border border-slate-100 flex flex-col gap-1 hover:bg-slate-100 transition-colors">
                    <span className="text-[10px] font-bold text-indigo-600 uppercase tracking-widest truncate" title={p.name}>{p.name}</span>
                    <div className="flex items-baseline gap-1">
                      <span className="text-2xl font-bold text-slate-900">{p.value}</span>
                      <span className="text-xs text-slate-500 font-medium">patients</span>
                    </div>
                    <div className="w-full bg-slate-200 h-1 rounded-full mt-2 overflow-hidden">
                      <div 
                        className="h-full bg-indigo-500 rounded-full" 
                        style={{ width: `${(p.value / Math.max(...dashboardData.pathologyChartData.map(x => x.value))) * 100}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="py-8 text-center text-slate-500 text-sm">
                Aucune donnée de pathologie pour cette période.
              </div>
            )}
          </CardContent>
        </Card>
      </div>
      
      {/* 5. Patients sans accès */}
      <div className="mt-4">
        <Card className="border-0 shadow-sm border-t-4 border-t-amber-500">
          <CardHeader className="pb-2">
            <CardTitle className="text-base font-semibold flex items-center gap-2 text-slate-800">
              <Lock className="h-5 w-5 text-amber-500" />
              Patients sans accès Portail
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto mt-2">
              <div className="bg-amber-50 text-amber-800 p-3 rounded-lg text-xs mb-4 border border-amber-100 italic">
                <strong>Note :</strong> Cette liste affiche les patients n'ayant pas encore d'accès au portail généré. 
                Une fois l'accès généré dans la fiche patient, ils disparaîtront de cette liste de vigilance.
              </div>
              <table className="w-full text-sm text-left">
                <thead className="text-xs text-slate-500 uppercase bg-slate-50 rounded-t-lg">
                  <tr>
                    <th className="px-4 py-3 font-medium rounded-tl-lg">Patient</th>
                    <th className="px-4 py-3 font-medium">Contact</th>
                    <th className="px-4 py-3 font-medium text-center rounded-tr-lg">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {dashboardData.patientsSansAccesList.length > 0 ? dashboardData.patientsSansAccesList.map((p, i) => (
                    <tr key={p.id || i} className="border-b border-slate-50 hover:bg-slate-50/50 transition-colors last:border-0">
                      <td className="px-4 py-3 font-medium text-slate-900">
                        <PatientNameLink
                          patientId={p.id}
                          name={`${p.nom} ${p.prenom}`}
                          fromRoute="dashboard"
                          className="font-semibold text-slate-900"
                        />
                      </td>
                      <td className="px-4 py-3 text-slate-600">
                        <div className="text-xs">
                          {p.email ? <div className="flex items-center gap-1"><Mail className="h-3 w-3" /> {p.email}</div> : null}
                          {(p.telephone || p.tel) ? <div className="flex items-center gap-1"><Phone className="h-3 w-3" /> {p.telephone || p.tel}</div> : null}
                          {!p.email && !(p.telephone || p.tel) ? <span className="text-rose-500 font-bold">Aucun contact !</span> : null}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-center">
                        <Button 
                          size="sm" 
                          variant="ghost" 
                          className="h-8 text-xs text-indigo-600 hover:bg-indigo-50" 
                          onClick={() =>
                            onSelectPatient
                              ? onSelectPatient(p.id)
                              : openPatientDossier(p.id, 'dashboard')
                          }
                        >
                          Gérer l'accès
                        </Button>
                      </td>
                    </tr>
                  )) : (
                    <tr>
                      <td colSpan={3} className="px-4 py-8 text-center text-slate-500">
                        Tous les patients ont un accès configuré. Magnifique !
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
              {dashboardData.patientsSansAccesCount > 10 && (
                <div className="mt-4 text-center">
                  <p className="text-xs text-slate-400 italic">Et {dashboardData.patientsSansAccesCount - 10} autres patients...</p>
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* 5.5. Rappels Patients : Prochains RDV & Encouragement Score EVA */}
      <div className="mt-4">
        <Card className="border-0 shadow-sm border-t-4 border-t-blue-500">
          <CardHeader className="pb-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <CardTitle className="text-base font-semibold flex items-center gap-2 text-slate-800">
                  <Bell className="h-5 w-5 text-blue-600" />
                  Notifications &amp; Rappels Patients (RDV &amp; Score EVA)
                </CardTitle>
                <p className="text-xs text-slate-500 mt-0.5">
                  Envoyez en un clic un rappel sur le Portail Patient ou via WhatsApp.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex bg-slate-100 p-1 rounded-xl text-xs">
                  <button
                    type="button"
                    onClick={() => setReminderTab('rdv')}
                    className={`px-3 py-1.5 rounded-lg font-bold transition-all flex items-center gap-1.5 ${
                      reminderTab === 'rdv'
                        ? 'bg-white text-blue-700 shadow-xs'
                        : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    <Calendar className="h-3.5 w-3.5" />
                    Prochains RDV ({patientReminderData.upcomingRdvReminders.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setReminderTab('eva')}
                    className={`px-3 py-1.5 rounded-lg font-bold transition-all flex items-center gap-1.5 ${
                      reminderTab === 'eva'
                        ? 'bg-white text-rose-700 shadow-xs'
                        : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    <HeartPulse className="h-3.5 w-3.5" />
                    Score EVA ({patientReminderData.evaEncouragementTargets.length})
                  </button>
                </div>

                {reminderTab === 'rdv' && patientReminderData.upcomingRdvReminders.length > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    disabled={batchSendingType === 'rdv'}
                    onClick={async () => {
                      setBatchSendingType('rdv');
                      let okCount = 0;
                      const updates: Record<string, boolean> = {};
                      for (const item of patientReminderData.upcomingRdvReminders) {
                        const key = `rdv_${item.appointmentId}`;
                        if (sentReminderIds[key]) continue;
                        const res = await sendPatientNotification({
                          patientId: item.patientId,
                          patientTelephone: item.telephone,
                          type: 'rdv_reminder',
                          title: `Rappel RDV : ${item.isToday ? "Aujourd'hui" : 'Demain'} à ${item.timeLabel}`,
                          message: `Votre prochaine séance au Centre ReForme est confirmée pour ${item.isToday ? "aujourd'hui" : 'demain'} (${item.dateLabel}) à ${item.timeLabel}. Pensez à remplir votre score EVA avant la séance !`,
                          createdBy: 'Secrétariat ReForme',
                          appointmentId: item.appointmentId,
                          appointmentDate: item.date_heure,
                        });
                        if (res.success) {
                          okCount++;
                          updates[key] = true;
                        }
                      }
                      setSentReminderIds((prev) => ({ ...prev, ...updates }));
                      setBatchSendingType(null);
                      showDashboardNotice(
                        okCount > 0
                          ? `${okCount} rappel(s) de rendez-vous envoyé(s) sur les portails patients.`
                          : 'Tous les rappels de RDV avaient déjà été envoyés.'
                      );
                    }}
                    className="h-8 px-3 text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white gap-1.5"
                  >
                    <Send className="h-3.5 w-3.5" />
                    {batchSendingType === 'rdv' ? 'Envoi...' : 'Notifier tous (Portail)'}
                  </Button>
                )}

                {reminderTab === 'eva' && patientReminderData.evaEncouragementTargets.length > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    disabled={batchSendingType === 'eva'}
                    onClick={async () => {
                      setBatchSendingType('eva');
                      let okCount = 0;
                      const updates: Record<string, boolean> = {};
                      for (const item of patientReminderData.evaEncouragementTargets.slice(0, 12)) {
                        const key = `eva_${item.patientId}`;
                        if (sentReminderIds[key]) continue;
                        const res = await sendPatientNotification({
                          patientId: item.patientId,
                          patientTelephone: item.telephone,
                          type: 'eva_encouragement',
                          title: 'Évaluez votre douleur du jour (Échelle EVA)',
                          message: `Bonjour ${item.prenom}, pensez à noter votre score de douleur (1 à 10) sur votre Espace Patient afin d'aider votre kinésithérapeute à suivre votre progression.`,
                          createdBy: 'Cabinet ReForme',
                        });
                        if (res.success) {
                          okCount++;
                          updates[key] = true;
                        }
                      }
                      setSentReminderIds((prev) => ({ ...prev, ...updates }));
                      setBatchSendingType(null);
                      showDashboardNotice(
                        okCount > 0
                          ? `${okCount} encouragement(s) EVA envoyé(s) sur les portails patients.`
                          : 'Tous les patients affichés ont déjà été encouragés.'
                      );
                    }}
                    className="h-8 px-3 text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white gap-1.5"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {batchSendingType === 'eva' ? 'Envoi...' : 'Encourager tous (Portail)'}
                  </Button>
                )}
              </div>
            </div>
          </CardHeader>
          <CardContent>
            {reminderTab === 'rdv' ? (
              patientReminderData.upcomingRdvReminders.length > 0 ? (
                <div className="divide-y divide-slate-100 border border-slate-100 rounded-xl overflow-hidden">
                  {patientReminderData.upcomingRdvReminders.slice(0, 8).map((item: any) => {
                    const sentKey = `rdv_${item.appointmentId}`;
                    const isSent = Boolean(sentReminderIds[sentKey]);
                    const waUrl = buildRdvWhatsAppUrl(item, item.date_heure, item.motif);
                    return (
                      <div key={item.appointmentId} className="p-3 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50/70">
                        <div className="flex items-center gap-3 min-w-0">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase shrink-0 ${
                              item.isToday
                                ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                                : 'bg-blue-100 text-blue-800 border border-blue-200'
                            }`}
                          >
                            {item.isToday ? "Aujourd'hui" : 'Demain'} {item.timeLabel}
                          </span>
                          <div className="min-w-0">
                            <PatientNameLink
                              patientId={item.patientId}
                              name={`${item.prenom} ${item.nom}`}
                              fromRoute="dashboard"
                              className="text-sm font-bold text-slate-900"
                            />
                            <p className="text-[11px] text-slate-500 truncate">{item.motif}</p>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={isSent}
                            onClick={async () => {
                              const res = await sendPatientNotification({
                                patientId: item.patientId,
                                patientTelephone: item.telephone,
                                type: 'rdv_reminder',
                                title: `Rappel RDV : ${item.isToday ? "Aujourd'hui" : 'Demain'} à ${item.timeLabel}`,
                                message: `Votre prochaine séance au Centre ReForme est confirmée pour ${item.isToday ? "aujourd'hui" : 'demain'} (${item.dateLabel}) à ${item.timeLabel}. Pensez à remplir votre score EVA avant la séance !`,
                                createdBy: 'Secrétariat ReForme',
                                appointmentId: item.appointmentId,
                                appointmentDate: item.date_heure,
                              });
                              if (res.success) {
                                setSentReminderIds((prev) => ({ ...prev, [sentKey]: true }));
                              }
                            }}
                            className={`h-7 px-2.5 text-xs font-bold gap-1 ${
                              isSent
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : 'text-blue-700 border-blue-200 hover:bg-blue-50'
                            }`}
                          >
                            {isSent ? <Check className="h-3 w-3" /> : <Send className="h-3 w-3" />}
                            {isSent ? 'Notifié' : 'Portail'}
                          </Button>
                          {waUrl && (
                            <a
                              href={waUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white transition-colors"
                            >
                              <MessageCircle className="h-3 w-3" />
                              WhatsApp
                            </a>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="py-6 text-center text-xs text-slate-500 bg-slate-50 rounded-xl border border-dashed border-slate-200">
                  Aucun rendez-vous programmé aujourd'hui ou demain.
                </div>
              )
            ) : patientReminderData.evaEncouragementTargets.length > 0 ? (
              <div className="divide-y divide-slate-100 border border-slate-100 rounded-xl overflow-hidden">
                {patientReminderData.evaEncouragementTargets.slice(0, 8).map((item: any) => {
                  const sentKey = `eva_${item.patientId}`;
                  const isSent = Boolean(sentReminderIds[sentKey]);
                  const waUrl = buildEvaWhatsAppUrl(item);
                  return (
                    <div key={item.patientId} className="p-3 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50/70">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <PatientNameLink
                            patientId={item.patientId}
                            name={`${item.prenom} ${item.nom}`}
                            fromRoute="dashboard"
                            className="text-sm font-bold text-slate-900"
                          />
                          {item.nextApptDate && (
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200">
                              Prochain RDV : {parseClinicDate(item.nextApptDate).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          {item.lastEvaDate
                            ? `Dernier score EVA (${item.lastEvaScore}/10) le ${new Date(item.lastEvaDate).toLocaleDateString('fr-FR')}`
                            : 'Aucune évaluation EVA enregistrée récemment'}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={isSent}
                          onClick={async () => {
                            const res = await sendPatientNotification({
                              patientId: item.patientId,
                              patientTelephone: item.telephone,
                              type: 'eva_encouragement',
                              title: 'Évaluez votre douleur du jour (Échelle EVA)',
                              message: `Bonjour ${item.prenom}, pensez à noter votre score de douleur (1 à 10) sur votre Espace Patient afin d'aider votre kinésithérapeute à suivre votre progression.`,
                              createdBy: 'Cabinet ReForme',
                            });
                            if (res.success) {
                              setSentReminderIds((prev) => ({ ...prev, [sentKey]: true }));
                            }
                          }}
                          className={`h-7 px-2.5 text-xs font-bold gap-1 ${
                            isSent
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : 'text-rose-700 border-rose-200 hover:bg-rose-50'
                          }`}
                        >
                          {isSent ? <Check className="h-3 w-3" /> : <HeartPulse className="h-3 w-3" />}
                          {isSent ? 'Encouragé' : 'Portail'}
                        </Button>
                        {waUrl && (
                          <a
                            href={waUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white transition-colors"
                          >
                            <MessageCircle className="h-3 w-3" />
                            WhatsApp
                          </a>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="py-6 text-center text-xs text-slate-500 bg-slate-50 rounded-xl border border-dashed border-slate-200">
                Tous vos patients en suivi actif ont renseigné un score EVA récent !
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* 5.6. Utilitaire de test Push PWA */}
      <PushTestUtilityCard patients={rawData.patients} onRefreshData={fetchData} />

      {/* 6. Suivi des Évaluations de Douleur (EVA) reçues */}
      {recentPainPatients.length > 0 && (
        <div className="mt-4">
          <Card className="border-0 shadow-sm border-t-4 border-t-rose-500">
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between">
                <CardTitle className="text-base font-semibold flex items-center gap-2 text-slate-800">
                  <HeartPulse className="h-5 w-5 text-rose-500" />
                  Dernières Évaluations Douleur EVA reçues
                </CardTitle>
                <span className="text-[11px] font-bold text-slate-400">
                  Synchronisé en direct
                </span>
              </div>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mt-2">
                {recentPainPatients.map((p: any) => {
                  const todayStr = getMoroccoTodayStr();
                  const isToday = p.dateStr === todayStr;
                  const isYesterday = (() => {
                    const y = new Date();
                    y.setDate(y.getDate() - 1);
                    return p.dateStr === y.toISOString().split('T')[0];
                  })();
                  const timeLabel = isToday ? "Aujourd'hui" : isYesterday ? "Hier" : p.dateStr ? new Date(p.dateStr).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }) : '';
                  const colorCls = p.score <= 2
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : p.score <= 4
                    ? 'bg-lime-50 text-lime-700 border-lime-200'
                    : p.score <= 6
                    ? 'bg-amber-50 text-amber-700 border-amber-200'
                    : p.score <= 8
                    ? 'bg-orange-50 text-orange-700 border-orange-200'
                    : 'bg-rose-50 text-rose-700 border-rose-200';

                  return (
                    <div
                      key={p.id}
                      onClick={() => onSelectPatient ? onSelectPatient(p.id) : openPatientDossier(p.id, 'dashboard')}
                      className="p-3 rounded-xl bg-slate-50 hover:bg-slate-100/80 border border-slate-100 transition-all cursor-pointer flex flex-col justify-between gap-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-sm font-bold text-slate-900 truncate">
                            {p.prenom} {p.nom}
                          </p>
                          <p className="text-[11px] text-slate-500 truncate">
                            {p.pathologie || p.telephone || 'Dossier patient'}
                          </p>
                        </div>
                        <span className={`px-2 py-0.5 rounded-full text-xs font-black border shrink-0 ${colorCls}`}>
                          EVA {p.score}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-[11px] pt-1 border-t border-slate-200/60">
                        <span className="font-semibold text-slate-500">{timeLabel}</span>
                        {p.noteStr ? (
                          <span className="text-slate-600 truncate max-w-[130px] italic" title={p.noteStr}>
                            « {p.noteStr} »
                          </span>
                        ) : (
                          <span className="text-slate-400">Voir dossier →</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
