import type { Session } from '@supabase/supabase-js';
import { supabase } from './supabaseClient';
import {
  isEmailBlocked,
  isPrimaryAdminEmail,
  parseCollaboratorProfile,
  resolveOrBindCollaboratorSession,
} from './teamUtils';
import {
  extractPhoneFromPatientAuthEmail,
  isPatientSyntheticEmail,
  parsePatientProfileAuthMeta,
  stripInvisibleChars,
} from './patientAuthUtils';
import {
  isClubProfile,
  isClubSyntheticEmail,
  isRevokedClubProfile,
  parseClubProfileMeta,
} from './clubPortalUtils';
import { cachedFetch, setCachedAuthSnapshot } from './queryCache';
import { preloadPrimaryRouteForRole } from './routePreloader';

export type ResolvedDestinationResult =
  | {
      status: 'ok';
      targetHash: string;
      label: string;
      roleLabel: string;
    }
  | {
      status: 'blocked';
      reason: string;
    }
  | {
      status: 'unauthorized';
    }
  | {
      status: 'transient_error';
    };

/**
 * Resolves the authenticated user's target route, populates the synchronous
 * auth snapshot cache, and preloads the primary chunk so session resumption
 * (page reload, PWA reopen, or "Session active") transitions instantaneously.
 */
export async function resolveAuthenticatedDestination(
  session: Session
): Promise<ResolvedDestinationResult> {
  const sessEmail = stripInvisibleChars(session.user.email || '').toLowerCase();

  if (isPatientSyntheticEmail(sessEmail)) {
    const phone = extractPhoneFromPatientAuthEmail(sessEmail);
    setCachedAuthSnapshot({
      userId: session.user.id,
      email: sessEmail,
      role: 'patient',
      permissions: [],
      isClub: false,
      isPatient: true,
      blocked: false,
      verifiedAt: Date.now(),
    });
    preloadPrimaryRouteForRole('patient', [], 'espace-patient');
    return {
      status: 'ok',
      targetHash: 'espace-patient',
      label: phone || sessEmail,
      roleLabel: 'Espace Patient',
    };
  }

  if (sessEmail && !isClubSyntheticEmail(sessEmail) && !isPrimaryAdminEmail(sessEmail)) {
    try {
      const blocked = await cachedFetch(
        `auth_guard:blocked:${sessEmail}`,
        () => isEmailBlocked(supabase, sessEmail),
        { ttlMs: 45_000, tags: ['auth_guard', 'team_profiles'] }
      );
      if (blocked) {
        return {
          status: 'blocked',
          reason: "Accès bloqué : ce compte a été désactivé par l'administrateur du cabinet.",
        };
      }
    } catch {
      // Non-blocking fallback to profile lookup
    }
  }

  const profile = await cachedFetch(
    `auth_guard:profile:${session.user.id}:${sessEmail}`,
    () =>
      resolveOrBindCollaboratorSession(supabase, {
        id: session.user.id,
        email: sessEmail,
      }),
    { ttlMs: 45_000, tags: ['auth_guard', 'team_profiles'] }
  );

  if (profile?.__blocked) {
    return {
      status: 'blocked',
      reason: "Accès bloqué : votre compte a été désactivé par l'administrateur du cabinet.",
    };
  }

  if (isRevokedClubProfile(profile)) {
    return {
      status: 'blocked',
      reason: "L'accès au portail de ce club a été désactivé par l'administration du cabinet.",
    };
  }

  if (isClubSyntheticEmail(sessEmail) || isClubProfile(profile)) {
    const clubMeta = parseClubProfileMeta(profile);
    setCachedAuthSnapshot({
      userId: session.user.id,
      email: sessEmail,
      role: 'club',
      permissions: [],
      isClub: true,
      isPatient: false,
      blocked: false,
      verifiedAt: Date.now(),
    });
    preloadPrimaryRouteForRole('club', [], 'espace-club');
    if (clubMeta?.clubName) {
      try {
        sessionStorage.setItem('reforme_portal_club_name', clubMeta.clubName);
      } catch {}
    }
    return {
      status: 'ok',
      targetHash: 'espace-club',
      label: clubMeta?.clubName || clubMeta?.loginId || sessEmail,
      roleLabel: 'Espace Club',
    };
  }

  if (profile?.__transientError) {
    if (isPrimaryAdminEmail(sessEmail)) {
      setCachedAuthSnapshot({
        userId: session.user.id,
        email: sessEmail,
        role: 'admin',
        permissions: [],
        isClub: false,
        isPatient: false,
        blocked: false,
        verifiedAt: Date.now(),
      });
      preloadPrimaryRouteForRole('admin', [], 'dashboard');
      return {
        status: 'ok',
        targetHash: 'dashboard',
        label: 'Administrateur',
        roleLabel: 'Administrateur',
      };
    }
    return { status: 'transient_error' };
  }

  if (!profile) {
    if (isPrimaryAdminEmail(sessEmail)) {
      setCachedAuthSnapshot({
        userId: session.user.id,
        email: sessEmail,
        role: 'admin',
        permissions: [],
        isClub: false,
        isPatient: false,
        blocked: false,
        verifiedAt: Date.now(),
      });
      preloadPrimaryRouteForRole('admin', [], 'dashboard');
      return {
        status: 'ok',
        targetHash: 'dashboard',
        label: 'Administrateur',
        roleLabel: 'Administrateur',
      };
    }
    return { status: 'unauthorized' };
  }

  const parsed = parseCollaboratorProfile(profile, [], session.user);
  const effRole = isPrimaryAdminEmail(sessEmail) ? 'admin' : parsed.role;

  if (effRole === 'patient') {
    const patientMeta = parsePatientProfileAuthMeta(profile);
    setCachedAuthSnapshot({
      userId: session.user.id,
      email: sessEmail,
      role: 'patient',
      permissions: [],
      isClub: false,
      isPatient: true,
      blocked: false,
      verifiedAt: Date.now(),
    });
    preloadPrimaryRouteForRole('patient', [], 'espace-patient');
    try {
      if (patientMeta?.patientId) {
        sessionStorage.setItem('reforme_portal_patient_id', patientMeta.patientId);
      }
      if (patientMeta?.phone) {
        sessionStorage.setItem('reforme_portal_patient_phone', patientMeta.phone);
      }
    } catch {}
    return {
      status: 'ok',
      targetHash: 'espace-patient',
      label: parsed.name || patientMeta?.phone || sessEmail,
      roleLabel: 'Espace Patient',
    };
  }

  const perms = parsed.permissions || [];
  if ((effRole === 'therapeute' || effRole === 'secretaire') && perms.length === 0) {
    return {
      status: 'blocked',
      reason: "Aucune permission d'accès n'est activée sur votre compte.",
    };
  }

  const targetHash =
    effRole === 'admin'
      ? 'dashboard'
      : perms.includes('agenda')
      ? 'agenda'
      : perms.includes('patients')
      ? 'patients'
      : perms.some((p) => p.startsWith('finance_'))
      ? 'finance'
      : perms.includes('settings')
      ? 'settings'
      : 'agenda';

  setCachedAuthSnapshot({
    userId: session.user.id,
    email: sessEmail,
    role: effRole,
    permissions: perms,
    isClub: false,
    isPatient: false,
    blocked: false,
    verifiedAt: Date.now(),
  });
  preloadPrimaryRouteForRole(effRole, perms, targetHash);

  const roleLabel =
    effRole === 'admin'
      ? 'Administrateur'
      : effRole === 'secretaire'
      ? 'Secrétaire'
      : 'Thérapeute';

  return {
    status: 'ok',
    targetHash,
    label: parsed.name || parsed.email || sessEmail,
    roleLabel,
  };
}
