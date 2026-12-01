import React, { useState, useEffect, Suspense, lazy } from 'react';
import { ProtectedRoute } from './components/auth/ProtectedRoute';
import { getCachedAuthSnapshot } from './lib/queryCache';
import {
  loadLayout,
  loadDashboard,
  loadAgenda,
  loadPatients,
  loadPatientDetail,
  loadPatientPortal,
  loadClubPortal,
  loadLoginPage,
  loadSettings,
  loadFinance,
  scheduleRoleBasedPreload,
} from './lib/routePreloader';

const Layout = lazy(() => loadLayout().then((m) => ({ default: m.Layout })));
const Dashboard = lazy(() => loadDashboard().then((m) => ({ default: m.Dashboard })));
const Agenda = lazy(() => loadAgenda().then((m) => ({ default: m.Agenda })));
const Patients = lazy(() => loadPatients().then((m) => ({ default: m.Patients })));
const PatientDetail = lazy(() => loadPatientDetail().then((m) => ({ default: m.PatientDetail })));
const PatientPortal = lazy(() => loadPatientPortal().then((m) => ({ default: m.PatientPortal })));
const ClubPortal = lazy(() => loadClubPortal().then((m) => ({ default: m.ClubPortal })));
const LoginPage = lazy(() => loadLoginPage().then((m) => ({ default: m.LoginPage })));
const Settings = lazy(() => loadSettings().then((m) => ({ default: m.Settings })));
const Finance = lazy(() => loadFinance().then((m) => ({ default: m.Finance })));
import { AppointmentNotificationsProvider } from './contexts/AppointmentNotificationsContext';
import {
  supabase,
  clearStoredAuthSession,
  getStaySignedInPreference,
  hasStoredAuthSession,
} from './lib/supabaseClient';
import {
  resolveOrBindCollaboratorSession,
  isPrimaryAdminEmail,
} from './lib/teamUtils';
import { isPatientSyntheticEmail } from './lib/patientAuthUtils';
import { isClubSyntheticEmail } from './lib/clubPortalUtils';
import { resolveAuthenticatedDestination } from './lib/sessionRouting';
import { SELECT_PATIENT_EVENT, SelectPatientEventDetail } from './lib/patientNavigation';
import { passwordChangeSchema, formatZodError } from './lib/validationSchemas';
import { Lock, Eye, EyeOff, CheckCircle, AlertCircle, Activity } from 'lucide-react';
import { Card, CardContent } from './components/ui/card';
import { Button } from './components/ui/button';
import { OfflineIndicator } from './components/pwa/OfflineIndicator';

function shouldAutoResumeOnHash(rawHash: string): boolean {
  if (typeof window === 'undefined') return false;
  if (rawHash.includes('type=recovery') || rawHash.startsWith('access_token=')) {
    return false;
  }
  if (!hasStoredAuthSession()) return false;
  return rawHash === '' || (rawHash === 'login' && getStaySignedInPreference());
}

export default function App() {
  const [currentRoute, setCurrentRoute] = useState(() => {
    if (typeof window === 'undefined') return 'login';
    const raw = window.location.hash.replace(/^#/, '');
    return raw || 'login';
  });
  const [resolvingSession, setResolvingSession] = useState(() => {
    if (typeof window === 'undefined') return false;
    const raw = window.location.hash.replace(/^#/, '');
    return shouldAutoResumeOnHash(raw);
  });
  const [isRecoveryMode, setIsRecoveryMode] = useState(() =>
    typeof window !== 'undefined' && window.location.hash.includes('type=recovery')
  );
  const [recoveryPassword, setRecoveryPassword] = useState('');
  const [recoveryConfirm, setRecoveryConfirm] = useState('');
  const [showRecoveryPassword, setShowRecoveryPassword] = useState(false);
  const [recoveryLoading, setRecoveryLoading] = useState(false);
  const [recoveryError, setRecoveryError] = useState('');
  const [recoverySuccess, setRecoverySuccess] = useState('');

  const [selectedPatientId, setSelectedPatientId] = useState<string | null>(() => {
    try {
      return localStorage.getItem('reforme_preview_patient_id');
    } catch {
      return null;
    }
  });

  const [returnRoute, setReturnRoute] = useState<string>(() => {
    try {
      return sessionStorage.getItem('reforme_patient_return_route') || 'patients';
    } catch {
      return 'patients';
    }
  });

  useEffect(() => {
    if (currentRoute === 'login') return;
    const snap = getCachedAuthSnapshot();
    if (!snap || snap.blocked || !snap.role) return;
    const effectiveRole = isPrimaryAdminEmail(snap.email) ? 'admin' : snap.role;
    scheduleRoleBasedPreload(effectiveRole, snap.permissions, currentRoute);
  }, [currentRoute]);

  useEffect(() => {
    let cancelled = false;

    const resumeSessionIntoWorkspace = async () => {
      if (!cancelled) setResolvingSession(true);
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (cancelled) return;

        if (!session?.user) {
          clearStoredAuthSession();
          setCurrentRoute('login');
          if (window.location.hash !== '#login') {
            window.location.hash = 'login';
          }
          return;
        }

        const resolved = await resolveAuthenticatedDestination(session);
        if (cancelled) return;

        if (resolved.status === 'ok') {
          setCurrentRoute(resolved.targetHash);
          window.location.hash = resolved.targetHash;
          return;
        }

        if (resolved.status === 'blocked' || resolved.status === 'unauthorized') {
          if (resolved.status === 'blocked') {
            try {
              sessionStorage.setItem('reforme_auth_blocked_msg', resolved.reason);
            } catch {}
          }
          clearStoredAuthSession();
          await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
          setCurrentRoute('login');
          window.location.hash = 'login';
          return;
        }

        // Transient network issue: keep stored session intact and fallback to login view
        setCurrentRoute('login');
      } catch {
        if (!cancelled) setCurrentRoute('login');
      } finally {
        if (!cancelled) setResolvingSession(false);
      }
    };

    const handleHashChange = () => {
      const rawHash = window.location.hash.replace(/^#/, '');
      if (rawHash.includes('type=recovery')) {
        setIsRecoveryMode(true);
        setResolvingSession(false);
        return;
      }

      // Handle OAuth / magic-link callback hashes or persisted session resumption cleanly
      if (rawHash.startsWith('access_token=') || shouldAutoResumeOnHash(rawHash)) {
        void resumeSessionIntoWorkspace();
        return;
      }

      const hash = rawHash || 'login';
      setResolvingSession(false);
      setCurrentRoute(hash);
      if (hash === 'patient-detail') {
        try {
          const savedId = localStorage.getItem('reforme_preview_patient_id');
          if (savedId) setSelectedPatientId(savedId);
          const savedReturn = sessionStorage.getItem('reforme_patient_return_route');
          if (savedReturn) setReturnRoute(savedReturn);
        } catch {}
      }
    };

    const handleSelectPatientEvent = (e: Event) => {
      const customEvt = e as CustomEvent<SelectPatientEventDetail>;
      if (customEvt.detail?.patientId) {
        setSelectedPatientId(customEvt.detail.patientId);
        if (customEvt.detail.fromRoute) {
          setReturnRoute(customEvt.detail.fromRoute);
        }
      }
    };

    const { data: authSub } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') {
        setIsRecoveryMode(true);
        setResolvingSession(false);
      }
    });

    window.addEventListener('hashchange', handleHashChange);
    window.addEventListener(SELECT_PATIENT_EVENT, handleSelectPatientEvent);
    handleHashChange();

    return () => {
      cancelled = true;
      window.removeEventListener('hashchange', handleHashChange);
      window.removeEventListener(SELECT_PATIENT_EVENT, handleSelectPatientEvent);
      authSub.subscription.unsubscribe();
    };
  }, []);

  const handleSaveRecoveryPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setRecoveryError('');
    setRecoverySuccess('');

    const parsedPwd = passwordChangeSchema.safeParse({
      password: recoveryPassword,
      confirmPassword: recoveryConfirm,
    });
    if (!parsedPwd.success) {
      setRecoveryError(formatZodError(parsedPwd.error));
      return;
    }
    const trimmed = parsedPwd.data.password;

    setRecoveryLoading(true);
    try {
      const { data, error } = await supabase.auth.updateUser({ password: trimmed });
      if (error) throw error;

      const updatedUser = data.user;
      let targetHash = 'dashboard';

      if (updatedUser) {
        const userEmail = (updatedUser.email || '').toLowerCase();
        if (isClubSyntheticEmail(userEmail)) {
          targetHash = 'espace-club';
        } else if (isPatientSyntheticEmail(userEmail)) {
          targetHash = 'espace-patient';
        } else {
          const prof = await resolveOrBindCollaboratorSession(supabase, {
            id: updatedUser.id,
            email: userEmail,
          });
          targetHash =
            prof?.role === 'admin' || isPrimaryAdminEmail(userEmail) ? 'dashboard' : 'agenda';
        }
      }

      setRecoverySuccess('Votre mot de passe a été mis à jour avec succès ! Redirection...');
      setTimeout(() => {
        setIsRecoveryMode(false);
        setRecoveryPassword('');
        setRecoveryConfirm('');
        setRecoverySuccess('');
        window.location.hash = targetHash;
      }, 1200);
    } catch (err: any) {
      setRecoveryError(err.message || 'Impossible de mettre à jour le mot de passe.');
    } finally {
      setRecoveryLoading(false);
    }
  };

  const handleSelectPatient = (id: string, fromRoute?: string) => {
    if (!id) return;
    const origin = fromRoute || (currentRoute && currentRoute !== 'patient-detail' ? currentRoute : 'patients');
    setReturnRoute(origin);
    setSelectedPatientId(id);
    try {
      sessionStorage.setItem('reforme_patient_return_route', origin);
      localStorage.setItem('reforme_preview_patient_id', id);
    } catch {}
    window.location.hash = 'patient-detail';
  };

  if (isRecoveryMode) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col justify-center items-center p-4 font-sans">
        <div className="w-full max-w-md">
          <div className="text-center mb-8">
            <div className="inline-flex items-center justify-center bg-white rounded-2xl px-5 py-3 mb-4 shadow-sm border border-slate-200/80">
              <img
                src="/reforme-logo.png"
                alt="ReForme Center"
                decoding="async"
                fetchPriority="high"
                className="h-12 w-auto object-contain"
              />
            </div>
            <h1 className="text-3xl font-bold text-slate-900 tracking-tight">
              <span className="text-mint-500">Re</span>Forme Center
            </h1>
            <p className="text-slate-500 mt-2 font-medium">Définissez votre nouveau mot de passe</p>
          </div>

          <Card className="shadow-xl border-0 rounded-2xl overflow-hidden">
            <CardContent className="p-8">
              <form onSubmit={handleSaveRecoveryPassword} className="space-y-5">
                {recoveryError && (
                  <div className="bg-red-50 border border-red-100 text-red-600 p-4 rounded-xl flex items-start gap-3 text-sm">
                    <AlertCircle className="h-5 w-5 flex-shrink-0 mt-0.5" />
                    <p className="font-medium">{recoveryError}</p>
                  </div>
                )}

                {recoverySuccess && (
                  <div className="bg-emerald-50 border border-emerald-200 text-emerald-700 p-4 rounded-xl flex items-start gap-3 text-sm">
                    <CheckCircle className="h-5 w-5 flex-shrink-0 mt-0.5" />
                    <p className="font-medium">{recoverySuccess}</p>
                  </div>
                )}

                <div className="space-y-1.5">
                  <label className="text-sm font-semibold text-slate-700">Nouveau mot de passe</label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                      <Lock className="h-5 w-5 text-slate-400" />
                    </div>
                    <input
                      type={showRecoveryPassword ? 'text' : 'password'}
                      required
                      minLength={6}
                      value={recoveryPassword}
                      onChange={(e) => setRecoveryPassword(e.target.value)}
                      className="block w-full pl-10 pr-10 py-2.5 border border-slate-200 rounded-xl text-sm focus:ring-2 focus:ring-mint-500/20 focus:border-mint-500 bg-slate-50 focus:bg-white"
                      placeholder="Minimum 6 caractères"
                    />
                    <button
                      type="button"
                      onClick={() => setShowRecoveryPassword((v) => !v)}
                      className="absolute inset-y-0 right-0 pr-3 flex items-center text-slate-400 hover:text-slate-600"
                    >
                      {showRecoveryPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-sm font-semibold text-slate-700">Confirmer le mot de passe</label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                      <Lock className="h-5 w-5 text-slate-400" />
                    </div>
                    <input
                      type={showRecoveryPassword ? 'text' : 'password'}
                      required
                      minLength={6}
                      value={recoveryConfirm}
                      onChange={(e) => setRecoveryConfirm(e.target.value)}
                      className="block w-full pl-10 pr-3 py-2.5 border border-slate-200 rounded-xl text-sm focus:ring-2 focus:ring-mint-500/20 focus:border-mint-500 bg-slate-50 focus:bg-white"
                      placeholder="Répétez le mot de passe"
                    />
                  </div>
                </div>

                <Button
                  type="submit"
                  disabled={recoveryLoading}
                  className="w-full h-12 text-base font-semibold bg-mint-600 hover:bg-mint-700 text-white rounded-xl shadow-sm"
                >
                  {recoveryLoading ? 'Enregistrement...' : 'Valider le nouveau mot de passe'}
                </Button>

                <button
                  type="button"
                  onClick={() => {
                    setIsRecoveryMode(false);
                    window.location.hash = 'login';
                  }}
                  className="w-full text-center text-xs font-medium text-slate-500 hover:text-slate-700"
                >
                  Retour à la connexion
                </button>
              </form>
            </CardContent>
          </Card>
        </div>
        <OfflineIndicator />
      </div>
    );
  }

  const renderContent = () => {
    if (currentRoute === 'patient-detail' && selectedPatientId) {
      return (
        <ProtectedRoute allowedPermissions={['patients', 'agenda', 'finance_recettes', 'finance_stats']}>
          <PatientDetail patientId={selectedPatientId} returnRoute={returnRoute} />
        </ProtectedRoute>
      );
    }

    switch (currentRoute) {
      case 'dashboard':
        return (
          <ProtectedRoute allowedRoles={['admin']}>
            <Dashboard onSelectPatient={(id) => handleSelectPatient(id, 'dashboard')} />
          </ProtectedRoute>
        );
      case 'agenda':
        return (
          <ProtectedRoute allowedPermissions={['agenda']}>
            <Agenda onSelectPatient={(id) => handleSelectPatient(id, 'agenda')} />
          </ProtectedRoute>
        );
      case 'patients':
        return (
          <ProtectedRoute allowedPermissions={['patients']}>
            <Patients onSelectPatient={(id) => handleSelectPatient(id, 'patients')} />
          </ProtectedRoute>
        );
      case 'settings':
        return (
          <ProtectedRoute allowedPermissions={['settings']}>
            <Settings />
          </ProtectedRoute>
        );
      case 'finance':
        return (
          <ProtectedRoute allowedPermissions={['finance_stats', 'finance_recettes', 'finance_depenses_view', 'finance_depenses_edit']}>
            <Finance />
          </ProtectedRoute>
        );
      default:
        return (
          <ProtectedRoute allowedPermissions={['agenda']}>
            <Agenda onSelectPatient={(id) => handleSelectPatient(id, 'agenda')} />
          </ProtectedRoute>
        );
    }
  };

  const pageFallback = (
    <div className="min-h-[60vh] flex flex-col items-center justify-center p-8">
      <Activity className="h-8 w-8 text-mint-500 animate-pulse mb-3" />
      <p className="text-sm text-slate-500 font-medium">Chargement...</p>
    </div>
  );

  if (resolvingSession) {
    return (
      <>
        <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-8">
          <Activity className="h-9 w-9 text-mint-500 animate-pulse mb-3" />
          <p className="text-sm text-slate-600 font-semibold">Reconnexion à votre espace...</p>
        </div>
        <OfflineIndicator />
      </>
    );
  }

  if (currentRoute === 'login') {
    return (
      <Suspense fallback={pageFallback}>
        <LoginPage />
        <OfflineIndicator />
      </Suspense>
    );
  }

  return (
    <>
      <Suspense fallback={pageFallback}>
        {currentRoute === 'espace-patient' ? (
          <ProtectedRoute allowedRoles={['patient', 'admin', 'therapeute', 'secretaire']}>
            <PatientPortal />
          </ProtectedRoute>
        ) : currentRoute === 'espace-club' ? (
          <ProtectedRoute allowedRoles={['club', 'admin', 'therapeute', 'secretaire']}>
            <ClubPortal />
          </ProtectedRoute>
        ) : (
          <AppointmentNotificationsProvider>
            <Layout>
              {renderContent()}
            </Layout>
          </AppointmentNotificationsProvider>
        )}
      </Suspense>
      <OfflineIndicator />
    </>
  );
}
