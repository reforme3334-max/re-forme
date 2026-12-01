import React, { useEffect, useRef, useState } from 'react';
import { supabase, clearStoredAuthSession } from '../../lib/supabaseClient';
import { Activity } from 'lucide-react';
import {
  isEmailBlocked,
  isPrimaryAdminEmail,
  parseCollaboratorProfile,
  resolveOrBindCollaboratorSession,
} from '../../lib/teamUtils';
import { isPatientSyntheticEmail } from '../../lib/patientAuthUtils';
import {
  isClubSyntheticEmail,
  isClubProfile,
  isRevokedClubProfile,
} from '../../lib/clubPortalUtils';
import {
  cachedFetch,
  clearQueryCache,
  revalidateCacheTag,
  shouldRunFocusRefetch,
} from '../../lib/queryCache';

interface ProtectedRouteProps {
  children: React.ReactNode;
  allowedRoles?: string[];
  allowedPermissions?: string[];
}

export function ProtectedRoute({ children, allowedRoles, allowedPermissions }: ProtectedRouteProps) {
  const [loading, setLoading] = useState(true);
  const [authorized, setAuthorized] = useState(false);
  const authorizedRef = useRef(false);

  const rolesKey = (allowedRoles || []).join(',');
  const permsKey = (allowedPermissions || []).join(',');

  const updateAuthorized = (val: boolean) => {
    authorizedRef.current = val;
    setAuthorized(val);
  };

  useEffect(() => {
    const mountState = { current: true };
    checkAuth(false, mountState);

    const handleWindowFocus = () => {
      if (mountState.current && shouldRunFocusRefetch('auth_guard:focus', 30_000)) {
        checkAuth(true, mountState);
      }
    };

    const handleTeamUpdated = () => {
      revalidateCacheTag('auth_guard');
      if (mountState.current) checkAuth(true, mountState, true);
    };

    const { data: authListener } = supabase.auth.onAuthStateChange((event, session) => {
      if (!mountState.current) return;
      if (window.location.hash.includes('type=recovery') || event === 'PASSWORD_RECOVERY') {
        return;
      }
      if (event === 'SIGNED_OUT') {
        clearQueryCache();
        updateAuthorized(false);
        window.location.hash = 'login';
      } else if (event === 'SIGNED_IN' && session) {
        revalidateCacheTag('auth_guard');
        // Defer out of GoTrue's synchronous subscriber notification loop
        setTimeout(() => {
          if (mountState.current) checkAuth(true, mountState, true);
        }, 0);
      }
    });

    window.addEventListener('focus', handleWindowFocus);
    window.addEventListener('reforme-team-updated', handleTeamUpdated);

    return () => {
      mountState.current = false;
      authListener.subscription.unsubscribe();
      window.removeEventListener('focus', handleWindowFocus);
      window.removeEventListener('reforme-team-updated', handleTeamUpdated);
    };
  }, [rolesKey, permsKey]);

  const kickOutSession = async (reason?: string) => {
    clearQueryCache();
    updateAuthorized(false);
    if (reason) {
      try {
        sessionStorage.setItem('reforme_auth_blocked_msg', reason);
      } catch {}
    }
    clearStoredAuthSession();
    await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
    window.location.hash = 'login';
  };

  const checkAuth = async (
    silent = false,
    mountState: { current: boolean } = { current: true },
    forceRefresh = false
  ) => {
    if (window.location.hash.includes('type=recovery')) {
      if (!silent && mountState.current) setLoading(false);
      return;
    }

    if (!silent && !authorizedRef.current && mountState.current) {
      setLoading(true);
    }

    try {
      const {
        data: { session },
        error: sessionError,
      } = await supabase.auth.getSession();

      if (!mountState.current) return;

      if (sessionError || !session) {
        if (sessionError) {
          clearStoredAuthSession();
          await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
        }
        updateAuthorized(false);
        window.location.hash = 'login';
        return;
      }

      const sessionEmail = (session.user.email || '').trim().toLowerCase();
      const isPatientEmail = isPatientSyntheticEmail(sessionEmail);
      const isClubEmail = isClubSyntheticEmail(sessionEmail);

      // 1. Immediate blocklist enforcement (cached 45s per email, never blocking primary admin accounts)
      if (
        sessionEmail &&
        !isPatientEmail &&
        !isClubEmail &&
        !isPrimaryAdminEmail(sessionEmail)
      ) {
        const blocked = await cachedFetch(
          `auth_guard:blocked:${sessionEmail}`,
          () => isEmailBlocked(supabase, sessionEmail),
          { ttlMs: 45_000, tags: ['auth_guard', 'team_profiles'], forceRefresh }
        );
        if (blocked) {
          await kickOutSession("Accès bloqué : votre compte a été désactivé par l'administrateur du cabinet.");
          return;
        }
      }

      const checkRoles = allowedRoles && allowedRoles.length > 0;
      const checkPerms = allowedPermissions && allowedPermissions.length > 0;

      if (checkRoles || checkPerms) {
        const profile = await cachedFetch(
          `auth_guard:profile:${session.user.id}:${sessionEmail}`,
          () =>
            resolveOrBindCollaboratorSession(supabase, {
              id: session.user.id,
              email: sessionEmail,
            }),
          { ttlMs: 45_000, tags: ['auth_guard', 'team_profiles'], forceRefresh }
        );

        if (profile?.__blocked) {
          await kickOutSession("Accès bloqué : votre compte a été désactivé par l'administrateur du cabinet.");
          return;
        }

        if (isRevokedClubProfile(profile)) {
          await kickOutSession(
            "L'accès au portail de ce club a été désactivé par l'administration du cabinet."
          );
          return;
        }

        const isClubAccount = isClubEmail || isClubProfile(profile);

        // Do not keep transient errors cached across retries
        if (profile?.__transientError) {
          revalidateCacheTag('auth_guard');
          if (authorizedRef.current || isPrimaryAdminEmail(sessionEmail)) {
            updateAuthorized(true);
            return;
          }
          if (isClubAccount && checkRoles && allowedRoles?.includes('club')) {
            updateAuthorized(true);
            return;
          }
          if (isPatientEmail && checkRoles && allowedRoles?.includes('patient')) {
            updateAuthorized(true);
            return;
          }
        }

        // Patient or Club accounts without a staff `profiles` row
        if (!profile || profile.__transientError) {
          if (isClubAccount) {
            if (checkRoles && allowedRoles?.includes('club')) {
              updateAuthorized(true);
            } else {
              updateAuthorized(false);
              window.location.hash = 'espace-club';
            }
            return;
          }
          if (isPatientEmail) {
            if (checkRoles && allowedRoles?.includes('patient')) {
              updateAuthorized(true);
            } else {
              updateAuthorized(false);
              window.location.hash = 'espace-patient';
            }
            return;
          }
          await kickOutSession("Accès révoqué : votre profil collaborateur n'est plus autorisé.");
          return;
        }

        const effectiveRole = isPrimaryAdminEmail(sessionEmail)
          ? 'admin'
          : isClubAccount
          ? 'club'
          : profile.role;

        // If a Partner Club account navigated to any non-club page, redirect strictly to `#espace-club`
        if (effectiveRole === 'club') {
          if (checkRoles && allowedRoles?.includes('club')) {
            updateAuthorized(true);
          } else {
            updateAuthorized(false);
            window.location.hash = 'espace-club';
          }
          return;
        }

        // If a patient account navigated to a staff-only page, redirect them back to their portal without signing out
        if ((effectiveRole === 'patient' || isPatientEmail) && !(checkRoles && allowedRoles?.includes('patient'))) {
          updateAuthorized(false);
          window.location.hash = 'espace-patient';
          return;
        }

        let roleOk = true;
        let permOk = true;

        if (checkRoles) {
          roleOk = allowedRoles!.includes(effectiveRole);
        }

        const parsed = parseCollaboratorProfile({ ...profile, role: effectiveRole }, [], session.user);

        if (checkPerms) {
          if (effectiveRole === 'admin') {
            permOk = true;
          } else {
            permOk = allowedPermissions!.some((p) => parsed.permissions.includes(p));
          }
        }

        if (roleOk && permOk) {
          updateAuthorized(true);
        } else if (effectiveRole === 'admin') {
          updateAuthorized(false);
          window.location.hash = 'dashboard';
        } else if (effectiveRole === 'therapeute' || effectiveRole === 'secretaire') {
          const perms = parsed.permissions;
          if (perms.length === 0) {
            await kickOutSession("Aucune permission d'accès n'est activée sur votre compte.");
            return;
          }
          updateAuthorized(false);
          if (perms.includes('agenda')) {
            window.location.hash = 'agenda';
          } else if (perms.includes('patients')) {
            window.location.hash = 'patients';
          } else if (perms.some((p) => p.startsWith('finance_'))) {
            window.location.hash = 'finance';
          } else if (perms.includes('settings')) {
            window.location.hash = 'settings';
          } else {
            await kickOutSession();
          }
        } else {
          await kickOutSession();
        }
      } else {
        updateAuthorized(true);
      }
    } catch (error) {
      console.warn('Avertissement lors de la vérification des droits:', error);
      if (mountState.current) {
        updateAuthorized(false);
        if (!silent) {
          window.location.hash = 'login';
        }
      }
    } finally {
      if (!silent && mountState.current) {
        setLoading(false);
      }
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col justify-center items-center">
        <Activity className="h-10 w-10 text-mint-500 animate-pulse mb-4" />
        <p className="text-slate-500 font-medium">Vérification des accès...</p>
      </div>
    );
  }

  return authorized ? <>{children}</> : null;
}
