import { z } from 'zod';

export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function formatZodError(error: z.ZodError, fallback = 'Données invalides.'): string {
  const first = error.issues?.[0];
  return first?.message || fallback;
}

export function isPrivateOrLoopbackHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (
    h === 'localhost' ||
    h === '0.0.0.0' ||
    h === '::1' ||
    h === '[::1]' ||
    h.endsWith('.local') ||
    h.endsWith('.internal')
  ) {
    return true;
  }
  if (/^127\./.test(h) || /^10\./.test(h) || /^169\.254\./.test(h) || /^192\.168\./.test(h)) {
    return true;
  }
  const m172 = h.match(/^172\.(\d{1,3})\./);
  if (m172) {
    const oct = Number(m172[1]);
    if (oct >= 16 && oct <= 31) return true;
  }
  return false;
}

export function sanitizeRelativeAppUrl(rawUrl: unknown, fallback = '/#espace-patient'): string {
  if (typeof rawUrl !== 'string') return fallback;
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return fallback;
  }
  return trimmed.slice(0, 256);
}

/**
 * Neutralizes spreadsheet formula injection (=, +, -, @, tab, CR) on text cells
 * exported to CSV or Excel (.xlsx), while keeping legitimate numeric values intact.
 */
export function sanitizeSpreadsheetCell(value: unknown): string | number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0;
  }
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (!str) return '';
  const trimmed = str.trimStart();
  if (/^[=+\-@\t\r]/.test(trimmed)) {
    return `'${str}`;
  }
  return str;
}

export function sanitizeSpreadsheetRow<T extends Record<string, unknown>>(row: T): T {
  const clean: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(row)) {
    clean[key] = sanitizeSpreadsheetCell(val);
  }
  return clean as T;
}

export function isSafeHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function isSafeExerciseVideoUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('data:video/')) {
    return /^data:video\/[a-z0-9.+-]+;base64,/i.test(trimmed);
  }
  return isSafeHttpUrl(trimmed);
}

// ============================================================================
// PUSH API ZOD SCHEMAS (used by server.ts)
// ============================================================================

export const uuidSchema = z.string().trim().regex(UUID_REGEX, 'Identifiant UUID invalide.');

export const pushEndpointUrlSchema = z
  .string()
  .trim()
  .min(10, 'Endpoint push invalide.')
  .max(2048, 'Endpoint push trop long.')
  .refine((val) => {
    try {
      const parsed = new URL(val);
      return parsed.protocol === 'https:' && !isPrivateOrLoopbackHostname(parsed.hostname);
    } catch {
      return false;
    }
  }, 'Endpoint push HTTPS public requis.');

export const pushSubscriptionSchema = z.object({
  endpoint: pushEndpointUrlSchema,
  keys: z.object({
    p256dh: z.string().trim().min(1, 'Clé p256dh manquante.').max(512),
    auth: z.string().trim().min(1, 'Clé auth manquante.').max(512),
  }),
});

export const pushSubscribeBodySchema = z.object({
  patientId: uuidSchema,
  subscription: pushSubscriptionSchema,
});

export const pushUnsubscribeBodySchema = z.object({
  patientId: uuidSchema,
  endpoint: pushEndpointUrlSchema,
});

export const pushRotateBodySchema = z.object({
  oldEndpoint: pushEndpointUrlSchema,
  subscription: pushSubscriptionSchema,
});

export const pushSendBodySchema = z.object({
  patientId: uuidSchema,
  title: z.string().trim().min(1, 'Le titre est obligatoire.').max(140),
  body: z.string().trim().min(1, 'Le message est obligatoire.').max(500),
  url: z.string().trim().max(256).optional(),
  tag: z.string().trim().max(80).optional(),
});

export const pushStaffSubscribeBodySchema = z.object({
  subscription: pushSubscriptionSchema,
});

export const pushStaffUnsubscribeBodySchema = z.object({
  endpoint: pushEndpointUrlSchema,
});

export const pushStaffNotifyBodySchema = z.object({
  alertType: z
    .enum(['rdv_request', 'reschedule_request', 'eva_alert', 'general', 'test'])
    .optional()
    .default('rdv_request'),
  title: z.string().trim().min(1).max(140).optional(),
  body: z.string().trim().min(1).max(500).optional(),
  url: z.string().trim().max(256).optional(),
  tag: z.string().trim().max(80).optional(),
});

export const pushSyncAppointmentItemSchema = z.object({
  id: z.string().trim().min(1).max(64),
  date_heure: z
    .string()
    .trim()
    .min(4)
    .max(40)
    .refine((val) => !isNaN(new Date(val).getTime()), 'Date de séance invalide.'),
  statut: z.string().trim().min(1).max(32).optional().default('Programmé'),
  motif: z.string().trim().max(100).optional(),
});

export const pushSyncItemSchema = z.object({
  patientId: uuidSchema,
  patientName: z.string().trim().min(1).max(80).optional().default('Patient'),
  evaLoggedDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  appointments: z.array(pushSyncAppointmentItemSchema).max(20).optional().default([]),
});

export const pushSyncRemindersBodySchema = z.union([
  z.object({
    items: z.array(pushSyncItemSchema).min(1).max(150),
  }),
  pushSyncItemSchema,
]);

// ============================================================================
// FRONTEND FORM & INPUT VALIDATION SCHEMAS
// ============================================================================

export const loginFormSchema = z.object({
  identifier: z
    .string()
    .trim()
    .min(2, 'Veuillez saisir votre email, téléphone ou code club.')
    .max(180, 'Identifiant trop long.'),
  password: z
    .string()
    .min(1, 'Veuillez saisir votre mot de passe.')
    .max(128, 'Mot de passe trop long.'),
});

export const passwordChangeSchema = z
  .object({
    password: z
      .string()
      .trim()
      .min(6, 'Le mot de passe doit contenir au moins 6 caractères.')
      .max(128, 'Le mot de passe est trop long (128 caractères max).'),
    confirmPassword: z.string().trim().optional(),
  })
  .refine(
    (data) => data.confirmPassword === undefined || data.password === data.confirmPassword,
    { message: 'Les deux mots de passe ne correspondent pas.', path: ['confirmPassword'] }
  );

export const patientBasicSchema = z.object({
  nom: z.string().trim().min(1, 'Le nom est obligatoire.').max(100, 'Nom trop long.'),
  prenom: z.string().trim().min(1, 'Le prénom est obligatoire.').max(100, 'Prénom trop long.'),
  telephone: z
    .string()
    .trim()
    .max(30, 'Numéro de téléphone trop long.')
    .refine(
      (val) => !val || /^[+\d\s().-]{6,30}$/.test(val),
      'Format de numéro de téléphone invalide.'
    )
    .optional()
    .or(z.literal('')),
  email: z
    .string()
    .trim()
    .max(255)
    .refine(
      (val) => !val || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val),
      'Adresse email invalide.'
    )
    .optional()
    .or(z.literal('')),
  date_naissance: z
    .string()
    .trim()
    .refine((val) => !val || /^\d{4}-\d{2}-\d{2}$/.test(val), 'Date de naissance invalide.')
    .optional()
    .or(z.literal('')),
  cin: z.string().trim().max(40, 'CIN trop long.').optional().or(z.literal('')),
  adresse: z.string().trim().max(300, 'Adresse trop longue.').optional().or(z.literal('')),
  pathologie: z.string().trim().max(255, 'Pathologie trop longue.').optional().or(z.literal('')),
  atcd: z.string().trim().max(2000, 'Antécédents trop longs.').optional().or(z.literal('')),
  nombre_seances: z
    .number()
    .int()
    .min(0, 'Le nombre de séances doit être positif.')
    .max(500, 'Nombre de séances excessif.')
    .nullable()
    .optional(),
});

export const patientSelfProfileSchema = z.object({
  telephone: z
    .string()
    .trim()
    .max(30)
    .refine(
      (val) => !val || /^[+\d\s().-]{6,30}$/.test(val),
      'Format de téléphone invalide.'
    ),
  email: z
    .string()
    .trim()
    .max(255)
    .refine((val) => !val || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val), 'Email invalide.'),
  adresse: z.string().trim().max(300, 'Adresse trop longue.'),
  pathologie: z.string().trim().max(255, 'Motif trop long.'),
  atcd: z.string().trim().max(1500, 'Notes antécédents trop longues.'),
});

export const painLogInputSchema = z.object({
  score: z.number().int().min(0, 'Score EVA entre 0 et 10.').max(10, 'Score EVA entre 0 et 10.'),
  note: z.string().trim().max(500, 'Note trop longue (500 caractères max).').optional().default(''),
  date: z
    .string()
    .trim()
    .refine((val) => !val || /^\d{4}-\d{2}-\d{2}/.test(val), 'Date invalide.')
    .optional(),
});

export const appointmentFormSchema = z.object({
  patientId: z.string().trim().min(1, 'Veuillez sélectionner un patient.'),
  date: z.preprocess(
    (val) => {
      if (val instanceof Date) {
        if (isNaN(val.getTime())) return '';
        const y = val.getFullYear();
        const m = String(val.getMonth() + 1).padStart(2, '0');
        const d = String(val.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
      }
      return typeof val === 'string' ? val.trim() : '';
    },
    z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Veuillez sélectionner une date valide.')
  ),
  time: z.string().trim().regex(/^\d{2}:\d{2}(:\d{2})?$/, 'Heure invalide.'),
  motif: z.string().trim().max(250, 'Motif trop long.').optional().default('Séance de suivi'),
});

export const appointmentRequestSchema = z.object({
  date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Veuillez sélectionner une date valide.'),
  time: z.string().trim().regex(/^\d{2}:\d{2}$/, 'Veuillez sélectionner un horaire valide.'),
  motif: z.string().trim().max(250, 'Motif trop long (250 caractères max).').optional().default(''),
});

export const billingAmountSchema = z.object({
  montant: z
    .number()
    .min(0, 'Le montant ne peut pas être négatif.')
    .max(1000000, 'Montant invalide.'),
  type_paiement: z.enum(['Patient', 'Mutuelle', 'Tiers-payant', 'Hors nomenclature']),
  statut: z.enum(['Payé', 'En attente', 'Rejeté']).optional(),
  reference: z.string().trim().max(80, 'Référence trop longue.').optional(),
});

export const expenseFormSchema = z.object({
  amount: z
    .number()
    .positive('Le montant de la dépense doit être supérieur à 0.')
    .max(10000000, 'Montant excessif.'),
  category: z.string().trim().min(1, 'Catégorie obligatoire.').max(80),
  description: z.string().trim().max(400, 'Description trop longue.').optional().default(''),
  date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date invalide.'),
});

export const partnerClubSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Le nom du club sportif est obligatoire.')
    .max(100, 'Nom du club trop long.')
    .refine((v) => !/[[\]|]/.test(v), 'Caractères [, ] ou | non autorisés dans le nom du club.'),
  sport: z.string().trim().min(1).max(60),
  tarifConvention: z.number().min(0).max(50000).nullable().optional(),
  note: z.string().trim().max(400).optional().default(''),
});

export const clubAccessSchema = z.object({
  loginId: z
    .string()
    .trim()
    .min(3, "L'identifiant club doit contenir au moins 3 caractères.")
    .max(120, 'Identifiant club trop long.')
    .regex(/^[a-zA-Z0-9._@-]+$/, 'Caractères autorisés : lettres, chiffres, ., _, -, @'),
  password: z
    .string()
    .trim()
    .min(6, 'Le mot de passe doit contenir au moins 6 caractères.')
    .max(128, 'Mot de passe trop long.'),
});

export const therapistSchema = z.object({
  nom: z.string().trim().min(1, 'Le nom est obligatoire.').max(100),
  prenom: z.string().trim().min(1, 'Le prénom est obligatoire.').max(100),
  specialite: z.string().trim().max(100).optional().default(''),
  email: z
    .string()
    .trim()
    .max(255)
    .refine((v) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'Email du praticien invalide.')
    .optional()
    .default(''),
  tel: z
    .string()
    .trim()
    .max(30)
    .refine((v) => !v || /^[+\d\s().-]{6,30}$/.test(v), 'Téléphone du praticien invalide.')
    .optional()
    .default(''),
});

export const collaboratorSchema = z.object({
  email: z.string().trim().email('Veuillez saisir une adresse email valide.').max(255),
  name: z.string().trim().max(120).optional().default(''),
  phone: z
    .string()
    .trim()
    .max(30)
    .refine((v) => !v || /^[+\d\s().-]{6,30}$/.test(v), 'Numéro de téléphone invalide.')
    .optional()
    .default(''),
  role: z.enum(['admin', 'therapeute', 'secretaire']),
  password: z
    .string()
    .trim()
    .min(6, 'Le mot de passe doit contenir au moins 6 caractères.')
    .max(128)
    .optional(),
});

export const exerciseVideoSchema = z.object({
  title: z.string().trim().min(1, "Le titre de l'exercice est obligatoire.").max(140),
  url: z
    .string()
    .trim()
    .min(8, 'URL vidéo invalide.')
    .max(2048, 'URL vidéo trop longue.')
    .refine((v) => isSafeHttpUrl(v), 'Veuillez saisir une URL HTTP ou HTTPS valide (YouTube / Google Drive).'),
  instructions: z.string().trim().max(800, 'Consignes trop longues.').optional().default(''),
});

export const pathologyFormSchema = z.object({
  motif: z.string().trim().min(1, 'Veuillez indiquer la pathologie.').max(200),
  nombre_seances_prescrites: z.number().int().min(1).max(500),
  date_debut: z
    .string()
    .trim()
    .refine((v) => !v || /^\d{4}-\d{2}-\d{2}$/.test(v), 'Date de début invalide.'),
  medecin_prescripteur: z.string().trim().max(120).optional().default(''),
  statut: z.enum(['En cours', 'Terminé']).optional().default('En cours'),
});
