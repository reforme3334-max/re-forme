import React, { useState, useEffect } from 'react';
import {
  supabase,
  supabaseUrl,
  supabaseAnonKey,
  clearStoredAuthSession,
  getStaySignedInPreference,
  setStaySignedInPreference,
  hasStoredAuthSession,
} from '../lib/supabaseClient';
import { Lock, Mail, Phone, AlertCircle, CheckCircle, Eye, EyeOff, ArrowRight, LogOut, MessageCircle, Check } from 'lucide-react';
import { Card, CardContent } from '../components/ui/card';
import { Button } from '../components/ui/button';
import { PWAInstallButton } from '../components/pwa/PWAInstallButton';
import {
  OWNER_RECOVERY_EMAIL,
  ensureStaffAuthAccountForRecovery,
  isEmailBlocked,
  isPrimaryAdminEmail,
  parseCollaboratorProfile,
  resolveOrBindCollaboratorSession,
  resolveStaffLoginCandidates,
} from '../lib/teamUtils';
import {
  extractPhoneFromPatientAuthEmail,
  isPatientSyntheticEmail,
  normalizePatientPhone,
  parsePatientProfileAuthMeta,
  resolvePatientLoginCandidates,
  stripInvisibleChars,
} from '../lib/patientAuthUtils';
import {
  isClubSyntheticEmail,
  isClubProfile,
  isRevokedClubProfile,
  parseClubProfileMeta,
  resolveClubLoginCandidates,
} from '../lib/clubPortalUtils';
import { resolveAuthenticatedDestination } from '../lib/sessionRouting';
import { loginFormSchema, formatZodError } from '../lib/validationSchemas';
import {
  clearQueryCache,
  setCachedValue,
  setCachedAuthSnapshot,
} from '../lib/queryCache';
import {
  preloadPrimaryRouteForRole,
  preloadRouteChunk,
  resetPreloadSchedule,
} from '../lib/routePreloader';

export function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [staySignedIn, setStaySignedIn] = useState(() => getStaySignedInPreference());
  const [loginKeyboardMode, setLoginKeyboardMode] = useState<'all' | 'phone'>('all');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [resetLoading, setResetLoading] = useState(false);
  const [error, setError] = useState('');
  const [infoMessage, setInfoMessage] = useState('');
  const [existingSessionBanner, setExistingSessionBanner] = useState<{
    label: string;
    roleLabel: string;
    targetHash: string;
  } | null>(null);

  useEffect(() => {
    try {
      const blockedNotice = sessionStorage.getItem('reforme_auth_blocked_msg');
      if (blockedNotice) {
        setError(blockedNotice);
        sessionStorage.removeItem('reforme_auth_blocked_msg');
      }
    } catch {}

    // Check if user already has a valid active session so they can resume automatically or in 1 click
    let cancelled = false;
    (async () => {
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (cancelled || !session?.user) return;

        const resolved = await resolveAuthenticatedDestination(session);
        if (cancelled) return;

        if (resolved.status === 'ok') {
          if (getStaySignedInPreference()) {
            window.location.hash = resolved.targetHash;
            return;
          }
          setExistingSessionBanner({
            label: resolved.label,
            roleLabel: resolved.roleLabel,
            targetHash: resolved.targetHash,
          });
        } else if (resolved.status === 'blocked') {
          clearQueryCache();
          resetPreloadSchedule();
          clearStoredAuthSession();
          await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
          if (!cancelled) setError(resolved.reason);
        }
      } catch {}
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const handleDisconnectActiveBanner = async () => {
    clearQueryCache();
    resetPreloadSchedule();
    clearStoredAuthSession();
    await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
    setExistingSessionBanner(null);
  };

  const handleForgotPassword = async () => {
    setError('');
    setInfoMessage('');
    const rawClean = stripInvisibleChars(email).toLowerCase();

    if (!rawClean) {
      setError("Veuillez d'abord saisir votre email ou numéro de téléphone dans le champ ci-dessus.");
      return;
    }

    // Patient phone number or Club code entered -> explain instant reset by cabinet administration
    if (!rawClean.includes('@') && rawClean !== 'admin') {
      setInfoMessage(
        "Pour un accès Patient (téléphone) ou Administration Club (identifiant équipe), contactez l'administration du cabinet Re Forme Center : un nouveau mot de passe peut vous être attribué immédiatement."
      );
      return;
    }

    const isInternalAdminAlias = rawClean === 'admin' || rawClean === 'admin@reforme.com';
    const targetEmail = isInternalAdminAlias ? OWNER_RECOVERY_EMAIL : rawClean;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
      setError('Veuillez saisir une adresse email valide pour la réinitialisation.');
      return;
    }

    setResetLoading(true);
    try {
      const blocked = await isEmailBlocked(supabase, targetEmail);
      if (blocked) {
        throw new Error("Accès bloqué : ce compte a été désactivé par l'administrateur du cabinet.");
      }

      // Ensure known admin/practitioner email exists in Supabase Auth so recovery email actually dispatches
      await ensureStaffAuthAccountForRecovery(supabase, supabaseUrl, supabaseAnonKey, targetEmail).catch(
        () => {}
      );

      const { error: resetErr } = await supabase.auth.resetPasswordForEmail(targetEmail, {
        redirectTo: window.location.origin,
      });
      if (resetErr) {
        if (resetErr.message?.toLowerCase().includes('rate limit')) {
          throw new Error(
            "Limite temporaire d'envoi d'emails atteinte. Veuillez patienter quelques minutes ou vérifier votre boîte de réception (et vos Spams)."
          );
        }
        throw resetErr;
      }

      if (isInternalAdminAlias) {
        setInfoMessage(
          `L'identifiant interne admin@reforme.com ne possède pas de boîte mail : un lien de réinitialisation Administrateur a été envoyé à votre adresse principale ${OWNER_RECOVERY_EMAIL} (vérifiez également vos Spams).`
        );
      } else {
        setInfoMessage(
          `Un lien de réinitialisation du mot de passe a été envoyé à ${targetEmail} (vérifiez également vos Spams).`
        );
      }
    } catch (err: any) {
      setError(err.message || "Impossible d'envoyer l'email de réinitialisation.");
    } finally {
      setResetLoading(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    setInfoMessage('');

    try {
      const rawIdentifier = stripInvisibleChars(email);
      const parsedLogin = loginFormSchema.safeParse({
        identifier: rawIdentifier,
        password,
      });
      if (!parsedLogin.success) {
        throw new Error(formatZodError(parsedLogin.error));
      }

      const isAdminShorthand = rawIdentifier.toLowerCase() === 'admin';
      const isEmailInput = isAdminShorthand || rawIdentifier.includes('@');
      const displayEmailForCheck = isEmailInput
        ? isAdminShorthand
          ? 'admin@reforme.com'
          : rawIdentifier.toLowerCase()
        : '';
      const isPrimaryAdmin = Boolean(displayEmailForCheck && isPrimaryAdminEmail(displayEmailForCheck));

      let candidateEmails: string[] = [];
      let isPatientAccount = false;
      let isClubCandidate = false;
      let matchedClubNameFromLookup = '';

      const isPatientSyntax = Boolean(isEmailInput && isPatientSyntheticEmail(displayEmailForCheck));
      const isClubDirect = Boolean(isEmailInput && isClubSyntheticEmail(displayEmailForCheck));

      // Run pre-login RPC lookups in parallel instead of sequentially (~3x faster pre-login check)
      const shouldCheckClub = !isAdminShorthand && !isPrimaryAdmin && !isPatientSyntax;
      const shouldCheckBlocked = Boolean(
        isEmailInput && !isPatientSyntax && !isClubDirect && !isPrimaryAdmin
      );

      const extractedPatPhone = isPatientSyntax
        ? extractPhoneFromPatientAuthEmail(displayEmailForCheck)
        : '';

      const [clubRes, blockedRes, secondaryCandidates] = await Promise.all([
        shouldCheckClub
          ? resolveClubLoginCandidates(supabase, rawIdentifier)
          : Promise.resolve({ revoked: false, candidateEmails: [] as string[], matchedClubName: '' }),
        shouldCheckBlocked
          ? isEmailBlocked(supabase, displayEmailForCheck)
          : Promise.resolve(false),
        isEmailInput
          ? isPatientSyntax
            ? extractedPatPhone
              ? resolvePatientLoginCandidates(supabase, extractedPatPhone)
              : Promise.resolve([displayEmailForCheck])
            : !isClubDirect
            ? resolveStaffLoginCandidates(supabase, displayEmailForCheck)
            : Promise.resolve([displayEmailForCheck])
          : resolvePatientLoginCandidates(supabase, rawIdentifier),
      ]);

      if (clubRes.revoked) {
        clearStoredAuthSession();
        await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
        throw new Error(
          "L'accès au portail de ce club a été désactivé par l'administration du cabinet."
        );
      }

      if (clubRes.candidateEmails.length > 0) {
        isClubCandidate = true;
        matchedClubNameFromLookup = clubRes.matchedClubName;
        candidateEmails.push(...clubRes.candidateEmails);
      }

      if (blockedRes && !isClubCandidate) {
        clearStoredAuthSession();
        await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
        throw new Error("Accès bloqué : ce compte a été désactivé par l'administrateur du cabinet.");
      }

      if (isEmailInput) {
        isPatientAccount = isPatientSyntax;
        if (isPatientSyntax) {
          for (const c of secondaryCandidates) {
            if (!candidateEmails.includes(c)) candidateEmails.push(c);
          }
          if (!candidateEmails.includes(displayEmailForCheck)) {
            candidateEmails.unshift(displayEmailForCheck);
          }
        } else if (!isClubDirect) {
          for (const c of secondaryCandidates) {
            if (!candidateEmails.includes(c)) candidateEmails.push(c);
          }
        } else if (!candidateEmails.includes(displayEmailForCheck)) {
          candidateEmails.push(displayEmailForCheck);
        }
      } else if (!isClubCandidate) {
        isPatientAccount = true;
        candidateEmails = secondaryCandidates;
        if (candidateEmails.length === 0) {
          const fallbackDigits = normalizePatientPhone(rawIdentifier) || rawIdentifier.replace(/\s+/g, '');
          candidateEmails = [`${fallbackDigits}@patient.reforme.center`];
        }
      }

      // Persist the user's "Rester connecté(e)" preference before initiating sign-in
      setStaySignedInPreference(staySignedIn);

      // Clear any stale/expired session & client cache before initiating fresh sign-in
      clearQueryCache();
      const hadStoredSession = hasStoredAuthSession();
      clearStoredAuthSession();
      if (hadStoredSession) {
        await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
      }

      const passwordVariants = [password];
      const trimmedPassword = stripInvisibleChars(password);
      if (trimmedPassword && trimmedPassword !== password) {
        passwordVariants.push(trimmedPassword);
      }

      let authenticatedUser: any = null;
      let matchedLoginEmail = candidateEmails[0] || displayEmailForCheck;
      let lastAuthError: any = null;

      outerLoop: for (const candidate of candidateEmails) {
        for (const pwd of passwordVariants) {
          const { data: authData, error: authError } = await supabase.auth.signInWithPassword({
            email: candidate,
            password: pwd,
          });

          if (!authError && authData?.user) {
            authenticatedUser = authData.user;
            matchedLoginEmail = candidate;
            break outerLoop;
          }

          lastAuthError = authError;
          if (authError && authError.message?.includes('Email not confirmed')) {
            break outerLoop;
          }
        }
      }

      if (!authenticatedUser) {
        if (lastAuthError?.message?.includes('Email not confirmed')) {
          throw new Error(
            "Veuillez confirmer votre adresse email avant de vous connecter."
          );
        }
        if (lastAuthError?.message?.includes('Invalid login credentials')) {
          throw new Error(
            isPatientAccount
              ? 'Numéro de téléphone ou mot de passe incorrect. Vérifiez votre saisie ou demandez la réinitialisation de votre code au cabinet.'
              : "Identifiants incorrects. Vérifiez l'adresse email et le mot de passe (ou cliquez sur « Mot de passe oublié ? »)."
          );
        }
        throw lastAuthError || new Error('Identifiants incorrects.');
      }

      const effectiveAuthEmail = (authenticatedUser.email || matchedLoginEmail || '').toLowerCase();
      const effectiveIsClub = isClubSyntheticEmail(effectiveAuthEmail);
      const effectiveIsPatient =
        !effectiveIsClub &&
        (isPatientSyntheticEmail(effectiveAuthEmail) ||
          (isPatientAccount && !effectiveAuthEmail.endsWith('@staff.reforme.center')));

      // 2. Récupération ou rattachement automatique du profil collaborateur/admin/club
      const profile = await resolveOrBindCollaboratorSession(supabase, {
        id: authenticatedUser.id,
        email: effectiveIsClub ? effectiveAuthEmail : displayEmailForCheck || effectiveAuthEmail,
      });

      if (profile?.__blocked || isRevokedClubProfile(profile)) {
        clearStoredAuthSession();
        await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
        throw new Error("Accès bloqué : ce compte a été désactivé par l'administrateur du cabinet.");
      }

      const confirmedClubAccount = effectiveIsClub || isClubProfile(profile);

      if (
        (!profile || profile.__transientError) &&
        !effectiveIsPatient &&
        !confirmedClubAccount &&
        !isPrimaryAdminEmail(displayEmailForCheck || effectiveAuthEmail)
      ) {
        clearStoredAuthSession();
        await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
        throw new Error("Accès révoqué ou profil introuvable. Contactez l'administrateur du cabinet.");
      }

      // 3. Pré-remplir le cache & snapshot auth pour transition instantanée (0ms)
      const role = isPrimaryAdminEmail(displayEmailForCheck || effectiveAuthEmail)
        ? 'admin'
        : confirmedClubAccount
        ? 'club'
        : profile?.role && !profile.__transientError
        ? profile.role
        : effectiveIsPatient
        ? 'patient'
        : '';

      if (profile && !profile.__transientError) {
        setCachedValue(
          `auth_guard:profile:${authenticatedUser.id}:${effectiveAuthEmail}`,
          profile,
          45_000,
          ['auth_guard', 'team_profiles']
        );
      }

      if (role === 'club') {
        setCachedAuthSnapshot({
          userId: authenticatedUser.id,
          email: effectiveAuthEmail,
          role: 'club',
          permissions: [],
          isClub: true,
          isPatient: false,
          blocked: false,
          verifiedAt: Date.now(),
        });
        preloadPrimaryRouteForRole('club', [], 'espace-club');
        try {
          sessionStorage.removeItem('reforme_portal_patient_phone');
          sessionStorage.removeItem('reforme_portal_patient_id');
          const clubMeta = parseClubProfileMeta(profile);
          const resolvedName = clubMeta?.clubName || matchedClubNameFromLookup || '';
          if (resolvedName) {
            sessionStorage.setItem('reforme_portal_club_name', resolvedName);
          }
        } catch {}
        window.location.hash = 'espace-club';
      } else if (role === 'admin') {
        const parsedAdmin = parseCollaboratorProfile({ ...profile, role: 'admin' }, [], authenticatedUser);
        setCachedAuthSnapshot({
          userId: authenticatedUser.id,
          email: effectiveAuthEmail,
          role: 'admin',
          permissions: parsedAdmin.permissions || [],
          isClub: false,
          isPatient: false,
          blocked: false,
          verifiedAt: Date.now(),
        });
        preloadPrimaryRouteForRole('admin', parsedAdmin.permissions || [], 'dashboard');
        try {
          sessionStorage.removeItem('reforme_portal_patient_phone');
          sessionStorage.removeItem('reforme_portal_patient_id');
        } catch {}
        window.location.hash = 'dashboard';
      } else if (role === 'therapeute' || role === 'secretaire') {
        try {
          sessionStorage.removeItem('reforme_portal_patient_phone');
          sessionStorage.removeItem('reforme_portal_patient_id');
        } catch {}
        const perms: string[] = Array.isArray(profile?.permissions) ? profile.permissions : [];
        const hasConfigured = perms.includes('__meta_configured:1');
        const cleanPerms = perms.filter((p) => typeof p === 'string' && !p.startsWith('__'));
        const effectivePerms =
          !hasConfigured && cleanPerms.length === 0 ? ['agenda', 'patients'] : cleanPerms;

        if (effectivePerms.length === 0) {
          clearStoredAuthSession();
          await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
          throw new Error(
            "Aucune permission d'accès n'est activée sur votre compte. Contactez l'administrateur."
          );
        }

        const parsedStaff = parseCollaboratorProfile({ ...profile, role }, [], authenticatedUser);
        const resolvedStaffPerms = parsedStaff.permissions || effectivePerms;
        setCachedAuthSnapshot({
          userId: authenticatedUser.id,
          email: effectiveAuthEmail,
          role,
          permissions: resolvedStaffPerms,
          isClub: false,
          isPatient: false,
          blocked: false,
          verifiedAt: Date.now(),
        });

        let targetRoute = 'agenda';
        if (effectivePerms.includes('agenda')) {
          targetRoute = 'agenda';
        } else if (effectivePerms.includes('patients')) {
          targetRoute = 'patients';
        } else if (effectivePerms.some((p) => p.startsWith('finance_'))) {
          targetRoute = 'finance';
        } else if (effectivePerms.includes('settings')) {
          targetRoute = 'settings';
        }
        preloadPrimaryRouteForRole(role, resolvedStaffPerms, targetRoute);
        window.location.hash = targetRoute;
      } else if (role === 'patient') {
        setCachedAuthSnapshot({
          userId: authenticatedUser.id,
          email: effectiveAuthEmail,
          role: 'patient',
          permissions: [],
          isClub: false,
          isPatient: true,
          blocked: false,
          verifiedAt: Date.now(),
        });
        preloadPrimaryRouteForRole('patient', [], 'espace-patient');
        try {
          const patientMeta = parsePatientProfileAuthMeta(profile);
          if (patientMeta?.patientId) {
            sessionStorage.setItem('reforme_portal_patient_id', patientMeta.patientId);
          }
          const patientPhone =
            patientMeta?.phone ||
            extractPhoneFromPatientAuthEmail(effectiveAuthEmail) ||
            normalizePatientPhone(rawIdentifier);
          if (patientPhone) {
            sessionStorage.setItem('reforme_portal_patient_phone', patientPhone);
          }
        } catch {}
        window.location.hash = 'espace-patient';
      } else {
        clearStoredAuthSession();
        await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
        throw new Error('Rôle non reconnu.');
      }
    } catch (err: any) {
      setError(err.message || 'Une erreur est survenue lors de la connexion.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center items-center px-4 py-6 pt-safe pb-safe font-sans">
      <div className="w-full max-w-md space-y-5">
        <div className="text-center">
          <div className="inline-flex items-center justify-center bg-white rounded-2xl px-5 py-3 mb-3.5 shadow-sm border border-slate-200/80">
            <img
              src="/reforme-logo.png"
              alt="ReForme Center"
              decoding="async"
              fetchPriority="high"
              className="h-11 sm:h-12 w-auto object-contain"
            />
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">
            <span className="text-mint-600">Re</span>Forme Center
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-1.5 font-medium">
            Espace Patient · Portail Club · Équipe Cabinet
          </p>
        </div>

        {existingSessionBanner && (
          <div className="bg-white border border-emerald-200 rounded-2xl p-4 shadow-sm space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">
                  Session active · {existingSessionBanner.roleLabel}
                </p>
                <p className="text-sm font-bold text-slate-900 truncate mt-0.5 tabular-nums">
                  {existingSessionBanner.label}
                </p>
              </div>
              <button
                type="button"
                onClick={handleDisconnectActiveBanner}
                title="Fermer cette session"
                aria-label="Fermer cette session"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
            <Button
              type="button"
              onMouseEnter={() => preloadRouteChunk(existingSessionBanner.targetHash)}
              onTouchStart={() => preloadRouteChunk(existingSessionBanner.targetHash)}
              onClick={() => {
                preloadRouteChunk(existingSessionBanner.targetHash);
                window.location.hash = existingSessionBanner.targetHash;
              }}
              className="w-full h-11 text-sm font-bold bg-slate-900 hover:bg-slate-800 text-white rounded-xl gap-2 active:scale-[0.99]"
            >
              Continuer vers mon espace
              <ArrowRight className="h-4 w-4" />
            </Button>
          </div>
        )}

        <Card className="shadow-sm border border-slate-200/80 rounded-3xl overflow-hidden bg-white">
          <CardContent className="p-5 sm:p-8">
            <form onSubmit={handleLogin} className="space-y-5">
              {/* Mobile keyboard mode switcher */}
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-100">
                <button
                  type="button"
                  onClick={() => setLoginKeyboardMode('all')}
                  className={`min-h-[40px] px-3 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                    loginKeyboardMode === 'all'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Email ou Code Club
                </button>
                <button
                  type="button"
                  onClick={() => setLoginKeyboardMode('phone')}
                  className={`min-h-[40px] px-3 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                    loginKeyboardMode === 'phone'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Téléphone Patient
                </button>
              </div>

              {error && (
                <div className="bg-red-50 border border-red-200 text-red-700 p-3.5 rounded-2xl flex items-start gap-2.5 text-sm">
                  <AlertCircle className="h-5 w-5 flex-shrink-0 mt-0.5" />
                  <p className="font-medium leading-relaxed text-xs sm:text-sm">{error}</p>
                </div>
              )}

              {infoMessage && (
                <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 p-3.5 rounded-2xl flex items-start gap-2.5 text-sm">
                  <CheckCircle className="h-5 w-5 flex-shrink-0 mt-0.5" />
                  <p className="font-medium leading-relaxed text-xs sm:text-sm">{infoMessage}</p>
                </div>
              )}

              <div className="space-y-4">
                <div className="space-y-1.5">
                  <label className="text-xs sm:text-sm font-semibold text-slate-700 block">
                    {loginKeyboardMode === 'phone'
                      ? 'Numéro de téléphone patient'
                      : 'Email, Téléphone ou Identifiant Club'}
                  </label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none">
                      {loginKeyboardMode === 'phone' ? (
                        <Phone className="h-5 w-5 text-slate-400" />
                      ) : (
                        <Mail className="h-5 w-5 text-slate-400" />
                      )}
                    </div>
                    <input
                      type={loginKeyboardMode === 'phone' ? 'tel' : 'text'}
                      inputMode={loginKeyboardMode === 'phone' ? 'tel' : 'text'}
                      autoComplete="username"
                      required
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="block w-full h-12 pl-11 pr-3 border border-slate-200 rounded-xl text-base sm:text-sm focus:ring-2 focus:ring-mint-500/20 focus:border-mint-500 transition-all bg-slate-50 focus:bg-white tabular-nums"
                      placeholder={
                        loginKeyboardMode === 'phone'
                          ? '06XXXXXXXX'
                          : 'Email, 06XXXXXXXX ou code club'
                      }
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-xs sm:text-sm font-semibold text-slate-700">Mot de passe</label>
                    <button
                      type="button"
                      disabled={resetLoading}
                      onClick={handleForgotPassword}
                      className="min-h-[36px] px-1 text-xs font-semibold text-mint-700 hover:text-mint-800 disabled:opacity-50"
                    >
                      {resetLoading ? 'Envoi...' : 'Mot de passe oublié ?'}
                    </button>
                  </div>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none">
                      <Lock className="h-5 w-5 text-slate-400" />
                    </div>
                    <input
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="block w-full h-12 pl-11 pr-12 border border-slate-200 rounded-xl text-base sm:text-sm focus:ring-2 focus:ring-mint-500/20 focus:border-mint-500 transition-all bg-slate-50 focus:bg-white"
                      placeholder="••••••••"
                    />
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={() => setShowPassword((prev) => !prev)}
                      className="absolute inset-y-0 right-0 w-12 flex items-center justify-center text-slate-400 hover:text-slate-700 transition-colors"
                      title={showPassword ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
                      aria-label={showPassword ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
                    >
                      {showPassword ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
                    </button>
                  </div>
                </div>
              </div>

              <label className="flex items-start gap-3 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3.5 py-2.5 cursor-pointer select-none hover:bg-slate-100/70 transition-colors">
                <span className="relative flex items-center justify-center mt-0.5">
                  <input
                    type="checkbox"
                    checked={staySignedIn}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setStaySignedIn(next);
                      setStaySignedInPreference(next);
                    }}
                    className="sr-only"
                  />
                  <span
                    className={`h-5 w-5 rounded-md border flex items-center justify-center transition-colors ${
                      staySignedIn
                        ? 'bg-mint-600 border-mint-600 text-white'
                        : 'bg-white border-slate-300 text-transparent'
                    }`}
                  >
                    <Check className="h-3.5 w-3.5 stroke-[3]" />
                  </span>
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-xs sm:text-sm font-semibold text-slate-800">
                    Rester connecté(e)
                  </span>
                  <span className="block text-[11px] text-slate-500 leading-snug">
                    {staySignedIn
                      ? 'Votre session reste active même après fermeture du navigateur.'
                      : 'Session temporaire : déconnexion automatique à la fermeture.'}
                  </span>
                </span>
              </label>

              <Button
                type="submit"
                className="w-full h-12 text-base font-bold bg-mint-600 hover:bg-mint-700 text-white rounded-xl shadow-sm transition-all active:scale-[0.99]"
                disabled={loading}
              >
                {loading ? 'Connexion en cours...' : 'Se connecter'}
              </Button>
            </form>
          </CardContent>
        </Card>

        <PWAInstallButton variant="banner" />

        <div className="flex items-center justify-center gap-3 pt-1">
          <a
            href="tel:+212678646401"
            className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 rounded-xl text-xs font-semibold text-slate-600 hover:text-slate-900 bg-white border border-slate-200 shadow-2xs transition-colors"
          >
            <Phone className="h-3.5 w-3.5 text-slate-500" />
            Appeler le cabinet
          </a>
          <a
            href="https://wa.me/212678646401"
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 rounded-xl text-xs font-semibold text-emerald-700 hover:text-emerald-800 bg-emerald-50 border border-emerald-200 transition-colors"
          >
            <MessageCircle className="h-3.5 w-3.5 text-emerald-600" />
            Aide WhatsApp
          </a>
        </div>

        <p className="text-center text-xs text-slate-400 pt-1">
          © {new Date().getFullYear()} Re Forme Center · Tous droits réservés.
        </p>
      </div>
    </div>
  );
}
