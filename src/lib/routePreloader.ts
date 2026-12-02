export type PreloadableRoute =
  | 'layout'
  | 'dashboard'
  | 'agenda'
  | 'patients'
  | 'patient-detail'
  | 'finance'
  | 'settings'
  | 'espace-patient'
  | 'espace-club'
  | 'login';

export const loadLayout = () => import('../components/layout/Layout');
export const loadDashboard = () => import('../pages/Dashboard');
export const loadAgenda = () => import('../pages/Agenda');
export const loadPatients = () => import('../pages/Patients');
export const loadPatientDetail = () => import('../pages/PatientDetail');
export const loadPatientPortal = () => import('../pages/PatientPortal');
export const loadClubPortal = () => import('../pages/ClubPortal');
export const loadLoginPage = () => import('../pages/LoginPage');
export const loadSettings = () => import('../pages/Settings');
export const loadFinance = () => import('../pages/Finance');

const STAFF_PAGE_ROUTES = new Set<PreloadableRoute>([
  'dashboard',
  'agenda',
  'patients',
  'patient-detail',
  'finance',
  'settings',
]);

const preloadedRoutes = new Set<string>();
let scheduledIdleForKey: string | null = null;
const activeTimers: Array<ReturnType<typeof setTimeout>> = [];
let idleCallbackId: number | null = null;

function cancelScheduledPreloads(): void {
  while (activeTimers.length > 0) {
    const t = activeTimers.pop();
    if (t !== undefined) clearTimeout(t);
  }
  if (
    idleCallbackId !== null &&
    typeof window !== 'undefined' &&
    'cancelIdleCallback' in window
  ) {
    (window as any).cancelIdleCallback(idleCallbackId);
    idleCallbackId = null;
  }
}

export function resetPreloadSchedule(): void {
  scheduledIdleForKey = null;
  cancelScheduledPreloads();
}

export function normalizePreloadRoute(routeOrHref: string): PreloadableRoute | null {
  const clean = routeOrHref.replace(/^#/, '').split('?')[0].trim();
  switch (clean) {
    case 'layout':
    case 'dashboard':
    case 'agenda':
    case 'patients':
    case 'patient-detail':
    case 'finance':
    case 'settings':
    case 'espace-patient':
    case 'espace-club':
    case 'login':
      return clean;
    default:
      return null;
  }
}

export function preloadRouteChunk(routeOrHref: string): void {
  const route = normalizePreloadRoute(routeOrHref);
  if (!route) return;

  // When preloading any staff view, co-load Layout so navigation doesn't waterfall
  if (STAFF_PAGE_ROUTES.has(route) && !preloadedRoutes.has('layout')) {
    preloadedRoutes.add('layout');
    void loadLayout().catch(() => preloadedRoutes.delete('layout'));
  }

  if (preloadedRoutes.has(route)) return;
  preloadedRoutes.add(route);

  switch (route) {
    case 'layout':
      void loadLayout().catch(() => preloadedRoutes.delete(route));
      break;
    case 'dashboard':
      void loadDashboard().catch(() => preloadedRoutes.delete(route));
      break;
    case 'agenda':
      void loadAgenda().catch(() => preloadedRoutes.delete(route));
      break;
    case 'patients':
      void loadPatients().catch(() => preloadedRoutes.delete(route));
      break;
    case 'patient-detail':
      void loadPatientDetail().catch(() => preloadedRoutes.delete(route));
      break;
    case 'finance':
      void loadFinance().catch(() => preloadedRoutes.delete(route));
      break;
    case 'settings':
      void loadSettings().catch(() => preloadedRoutes.delete(route));
      break;
    case 'espace-patient':
      void loadPatientPortal().catch(() => preloadedRoutes.delete(route));
      break;
    case 'espace-club':
      void loadClubPortal().catch(() => preloadedRoutes.delete(route));
      break;
    case 'login':
      void loadLoginPage().catch(() => preloadedRoutes.delete(route));
      break;
  }
}

/**
 * Returns ONLY the chunk routes the user's role & permissions are authorized to open.
 * Unauthenticated / unknown roles return [] so no extra chunks are downloaded on the login screen.
 */
export function getAuthorizedRoutesForRole(
  role: string | null | undefined,
  permissions: string[] = []
): PreloadableRoute[] {
  const normalizedRole = (role || '').trim().toLowerCase();
  const permSet = new Set(
    (permissions || []).filter((p) => typeof p === 'string' && !p.startsWith('__'))
  );

  if (!normalizedRole) {
    return [];
  }

  if (normalizedRole === 'patient') {
    return ['espace-patient'];
  }

  if (normalizedRole === 'club') {
    return ['espace-club'];
  }

  if (normalizedRole === 'admin') {
    return [
      'layout',
      'dashboard',
      'agenda',
      'patients',
      'patient-detail',
      'finance',
      'settings',
    ];
  }

  if (normalizedRole === 'therapeute' || normalizedRole === 'secretaire') {
    const allowed: PreloadableRoute[] = ['layout'];
    if (permSet.has('agenda')) {
      allowed.push('agenda');
    }
    if (permSet.has('patients')) {
      allowed.push('patients');
    }
    if (
      permSet.has('patients') ||
      permSet.has('agenda') ||
      permSet.has('finance_recettes') ||
      permSet.has('finance_stats')
    ) {
      allowed.push('patient-detail');
    }
    if (
      permSet.has('finance_stats') ||
      permSet.has('finance_recettes') ||
      permSet.has('finance_depenses_view') ||
      permSet.has('finance_depenses_edit')
    ) {
      allowed.push('finance');
    }
    if (permSet.has('settings')) {
      allowed.push('settings');
    }
    return allowed;
  }

  return [];
}

/**
 * Called right at login success (when role & permissions are known):
 * immediately preloads ONLY the landing route (plus Layout for staff) so transition is instant,
 * without fetching unused chunks during login.
 */
export function preloadPrimaryRouteForRole(
  role: string | null | undefined,
  permissions: string[] = [],
  targetRoute?: string
): void {
  const authorized = getAuthorizedRoutesForRole(role, permissions);
  if (authorized.length === 0) return;

  const normalizedTarget = targetRoute ? normalizePreloadRoute(targetRoute) : null;
  const primary =
    normalizedTarget && authorized.includes(normalizedTarget)
      ? normalizedTarget
      : authorized.find((r) => r !== 'layout') || authorized[0];

  if (primary) {
    preloadRouteChunk(primary);
  }
}

/**
 * Schedules background preloading ONLY for chunks authorized by the authenticated user's
 * role and permissions, after the active route is mounted and browser is idle.
 */
export function scheduleRoleBasedPreload(
  role: string | null | undefined,
  permissions: string[] = [],
  activeRoute?: string
): void {
  if (typeof window === 'undefined') return;

  const authorized = getAuthorizedRoutesForRole(role, permissions);
  if (authorized.length === 0) return;

  const normalizedActive = activeRoute ? normalizePreloadRoute(activeRoute) : null;
  const secondaryRoutes = authorized.filter(
    (r) => r !== normalizedActive && !preloadedRoutes.has(r)
  );
  const isStaffUser = authorized.some((r) => STAFF_PAGE_ROUTES.has(r));

  if (secondaryRoutes.length === 0 && !isStaffUser) return;

  const scheduleKey = `${role || ''}:${[...permissions].sort().join(',')}`;
  if (scheduledIdleForKey === scheduleKey) return;

  cancelScheduledPreloads();
  scheduledIdleForKey = scheduleKey;

  const run = () => {
    secondaryRoutes.forEach((route, idx) => {
      const timer = setTimeout(() => {
        preloadRouteChunk(route);
      }, idx * 140);
      activeTimers.push(timer);
    });

    if (isStaffUser) {
      const dataTimer = setTimeout(() => {
        void import('./clinicDataCache')
          .then(({ prefetchClinicCoreDatasets }) => prefetchClinicCoreDatasets(authorized))
          .catch(() => {});
      }, secondaryRoutes.length * 140 + 120);
      activeTimers.push(dataTimer);
    }
  };

  if ('requestIdleCallback' in window) {
    idleCallbackId = (window as any).requestIdleCallback(run, { timeout: 1800 });
  } else {
    const timer = setTimeout(run, 700);
    activeTimers.push(timer);
  }
}
