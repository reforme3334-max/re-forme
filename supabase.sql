-- Script d'initialisation et de sécurisation RLS Supabase pour Re Forme Center
-- À exécuter dans Supabase SQL Editor pour appliquer la séparation stricte par rôle.

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ============================================================================
-- 1. SCHÉMA DE TABLES (Idempotent)
-- ============================================================================

CREATE TABLE IF NOT EXISTS patients (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    nom VARCHAR(100) NOT NULL,
    prenom VARCHAR(100) NOT NULL,
    date_naissance DATE,
    tel VARCHAR(20),
    telephone VARCHAR(30),
    email VARCHAR(255),
    cin VARCHAR(50),
    adresse TEXT,
    pathologie VARCHAR(255),
    nombre_seances INTEGER DEFAULT 0,
    forfait_seances INTEGER DEFAULT 0,
    atcd TEXT,
    has_access BOOLEAN DEFAULT FALSE,
    last_follow_up_date TIMESTAMP WITH TIME ZONE,
    follow_up_status TEXT,
    notes_antecedents TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc'::text, NOW())
);

ALTER TABLE patients ADD COLUMN IF NOT EXISTS telephone VARCHAR(30);
ALTER TABLE patients ADD COLUMN IF NOT EXISTS cin VARCHAR(50);
ALTER TABLE patients ADD COLUMN IF NOT EXISTS adresse TEXT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS pathologie VARCHAR(255);
ALTER TABLE patients ADD COLUMN IF NOT EXISTS nombre_seances INTEGER DEFAULT 0;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS forfait_seances INTEGER DEFAULT 0;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS atcd TEXT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS has_access BOOLEAN DEFAULT FALSE;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS last_follow_up_date TIMESTAMP WITH TIME ZONE;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS follow_up_status TEXT;

CREATE TABLE IF NOT EXISTS treatments (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    patient_id UUID REFERENCES patients(id) ON DELETE CASCADE,
    motif VARCHAR(255) NOT NULL,
    nombre_seances_prescrites INTEGER NOT NULL DEFAULT 0,
    date_debut DATE,
    medecin_prescripteur VARCHAR(150),
    statut VARCHAR(30) DEFAULT 'En cours',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc'::text, NOW())
);

ALTER TABLE treatments ADD COLUMN IF NOT EXISTS medecin_prescripteur VARCHAR(150);
ALTER TABLE treatments ADD COLUMN IF NOT EXISTS statut VARCHAR(30) DEFAULT 'En cours';

CREATE TABLE IF NOT EXISTS therapists (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    nom VARCHAR(100) NOT NULL,
    prenom VARCHAR(100) NOT NULL,
    specialite VARCHAR(100),
    email VARCHAR(255),
    tel VARCHAR(20),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc'::text, NOW())
);

CREATE TABLE IF NOT EXISTS profiles (
    id UUID PRIMARY KEY REFERENCES auth.users ON DELETE CASCADE,
    role VARCHAR(20) DEFAULT 'therapeute',
    permissions TEXT[] DEFAULT '{}',
    email VARCHAR(255),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc'::text, NOW())
);

ALTER TABLE profiles ADD COLUMN IF NOT EXISTS email VARCHAR(255);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'appointment_status') THEN
    CREATE TYPE appointment_status AS ENUM ('Confirmé', 'Programmé', 'Planifié', 'Effectué', 'Annulé', 'Impayé', 'En attente');
  END IF;
END $$;

DO $$
BEGIN
  ALTER TYPE appointment_status ADD VALUE IF NOT EXISTS 'Programmé';
  ALTER TYPE appointment_status ADD VALUE IF NOT EXISTS 'Planifié';
  ALTER TYPE appointment_status ADD VALUE IF NOT EXISTS 'En attente';
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;

CREATE TABLE IF NOT EXISTS appointments (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    patient_id UUID REFERENCES patients(id) ON DELETE CASCADE,
    treatment_id UUID REFERENCES treatments(id) ON DELETE SET NULL,
    therapist_id UUID REFERENCES therapists(id) ON DELETE SET NULL,
    date_heure TIMESTAMP WITH TIME ZONE NOT NULL,
    duree INTEGER NOT NULL DEFAULT 30,
    statut appointment_status DEFAULT 'Confirmé',
    notes_seance TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc'::text, NOW())
);

ALTER TABLE appointments ADD COLUMN IF NOT EXISTS treatment_id UUID REFERENCES treatments(id) ON DELETE SET NULL;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS therapist_id UUID REFERENCES therapists(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'payment_status') THEN
    CREATE TYPE payment_status AS ENUM ('En attente', 'Payé', 'Rejeté');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'payment_type') THEN
    CREATE TYPE payment_type AS ENUM ('Tiers-payant', 'Hors nomenclature', 'Mutuelle', 'Patient');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS billings (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    patient_id UUID REFERENCES patients(id) ON DELETE CASCADE,
    appointment_id UUID REFERENCES appointments(id) ON DELETE SET NULL,
    montant DECIMAL(10, 2) NOT NULL,
    type_paiement payment_type NOT NULL,
    statut payment_status DEFAULT 'En attente',
    date_facturation TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc'::text, NOW())
);

CREATE TABLE IF NOT EXISTS expenses (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    amount DECIMAL(10, 2) NOT NULL,
    category VARCHAR(100) NOT NULL,
    description TEXT,
    date DATE NOT NULL DEFAULT CURRENT_DATE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc'::text, NOW())
);

ALTER TABLE expenses ADD COLUMN IF NOT EXISTS created_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc'::text, NOW());

CREATE TABLE IF NOT EXISTS seance_motifs (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    nom VARCHAR(120) UNIQUE NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc'::text, NOW())
);

CREATE INDEX IF NOT EXISTS idx_appointments_date ON appointments(date_heure);
CREATE INDEX IF NOT EXISTS idx_appointments_patient ON appointments(patient_id);
CREATE INDEX IF NOT EXISTS idx_treatments_patient ON treatments(patient_id);
CREATE INDEX IF NOT EXISTS idx_billings_patient ON billings(patient_id);
CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(date);

-- ============================================================================
-- 2. FONCTIONS HELPER DE CONTRÔLE D'ACCÈS (SECURITY DEFINER)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.jsonb_to_text_array(raw_jsonb JSONB)
RETURNS TEXT[]
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN raw_jsonb IS NOT NULL AND jsonb_typeof(raw_jsonb) = 'array' THEN
      COALESCE(
        ARRAY(SELECT jsonb_array_elements_text(raw_jsonb)),
        '{}'::text[]
      )
    ELSE '{}'::text[]
  END;
$$;

CREATE OR REPLACE FUNCTION public.is_primary_admin_email(email_text TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT LOWER(TRIM(COALESCE(email_text, ''))) IN ('admin@reforme.com', 'reforme3334@gmail.com');
$$;

CREATE OR REPLACE FUNCTION public.is_profile_blocked(check_email TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  clean_email TEXT := LOWER(TRIM(COALESCE(check_email, '')));
  target_uid UUID := auth.uid();
BEGIN
  IF clean_email <> '' AND public.is_primary_admin_email(clean_email) THEN
    RETURN FALSE;
  END IF;

  IF target_uid IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = target_uid
      AND EXISTS (
        SELECT 1 FROM unnest(public.jsonb_to_text_array(to_jsonb(p.permissions))) perm
        WHERE perm LIKE '__blocked%'
      )
  ) THEN
    RETURN TRUE;
  END IF;

  IF clean_email <> '' AND EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE LOWER(COALESCE(p.role::text, '')) = 'admin'
      AND EXISTS (
        SELECT 1 FROM unnest(public.jsonb_to_text_array(to_jsonb(p.permissions))) perm
        WHERE LOWER(perm) = '__blocked_email:' || clean_email
      )
  ) THEN
    RETURN TRUE;
  END IF;

  RETURN FALSE;
END;
$$;

CREATE OR REPLACE FUNCTION public.current_app_role()
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  u_id UUID := auth.uid();
  u_email TEXT := LOWER(TRIM(COALESCE(auth.jwt() ->> 'email', '')));
  u_role TEXT;
  u_perms TEXT[];
  perm TEXT;
BEGIN
  IF u_id IS NULL THEN
    RETURN 'anon';
  END IF;

  IF public.is_primary_admin_email(u_email) THEN
    RETURN 'admin';
  END IF;

  IF u_email LIKE '%@patient.reforme.center' THEN
    RETURN 'patient';
  END IF;

  IF public.is_profile_blocked(u_email) THEN
    RETURN 'blocked';
  END IF;

  SELECT p.role::text, public.jsonb_to_text_array(to_jsonb(p.permissions))
    INTO u_role, u_perms
  FROM public.profiles p
  WHERE p.id = u_id
  LIMIT 1;

  IF FOUND THEN
    IF u_perms IS NOT NULL THEN
      FOREACH perm IN ARRAY u_perms LOOP
        IF perm LIKE '__club_revoked:%' THEN
          RETURN 'blocked';
        END IF;
        IF perm LIKE '__club_id:%' OR perm LIKE '__club_portal:%' THEN
          RETURN 'club';
        END IF;
      END LOOP;
    END IF;
    IF LOWER(COALESCE(u_role, '')) IN ('admin', 'therapeute', 'secretaire', 'patient', 'club') THEN
      RETURN LOWER(u_role);
    END IF;
  END IF;

  IF u_email LIKE '%@club.reforme.center' THEN
    RETURN 'club';
  END IF;

  RETURN 'unauthorized';
END;
$$;

CREATE OR REPLACE FUNCTION public.is_clinic_staff()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.current_app_role() IN ('admin', 'therapeute', 'secretaire');
$$;

CREATE OR REPLACE FUNCTION public.is_clinic_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.current_app_role() = 'admin';
$$;

CREATE OR REPLACE FUNCTION public.is_admin_or_secretaire()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.current_app_role() IN ('admin', 'secretaire');
$$;

CREATE OR REPLACE FUNCTION public.has_staff_permission(perm_name TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  u_role TEXT := public.current_app_role();
  prof_perms TEXT[];
BEGIN
  IF u_role = 'admin' THEN
    RETURN TRUE;
  END IF;
  IF u_role NOT IN ('therapeute', 'secretaire') THEN
    RETURN FALSE;
  END IF;
  SELECT public.jsonb_to_text_array(to_jsonb(p.permissions)) INTO prof_perms FROM public.profiles p WHERE p.id = auth.uid() LIMIT 1;
  RETURN perm_name = ANY(COALESCE(prof_perms, '{}'::text[]));
END;
$$;

CREATE OR REPLACE FUNCTION public.current_patient_id()
RETURNS UUID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  prof_perms TEXT[];
  perm TEXT;
  raw_id TEXT;
BEGIN
  SELECT public.jsonb_to_text_array(to_jsonb(p.permissions)) INTO prof_perms FROM public.profiles p WHERE p.id = auth.uid() LIMIT 1;
  IF prof_perms IS NOT NULL THEN
    FOREACH perm IN ARRAY prof_perms LOOP
      IF perm LIKE '__patient_id:%' THEN
        raw_id := TRIM(SUBSTRING(perm FROM LENGTH('__patient_id:') + 1));
        IF raw_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
          RETURN raw_id::UUID;
        END IF;
      END IF;
    END LOOP;
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.current_patient_phone_tail()
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  u_email TEXT := LOWER(TRIM(COALESCE(auth.jwt() ->> 'email', '')));
  local_part TEXT;
  digits TEXT;
BEGIN
  IF u_email LIKE '%@patient.reforme.center' THEN
    local_part := REGEXP_REPLACE(SPLIT_PART(u_email, '@', 1), '\.v[a-z0-9]+$', '', 'i');
    digits := REGEXP_REPLACE(local_part, '\D', '', 'g');
    IF LENGTH(digits) >= 8 THEN
      RETURN RIGHT(digits, 8);
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.current_club_name()
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  prof_perms TEXT[];
  perm TEXT;
  club_id_val TEXT;
  admin_perm TEXT;
  parts TEXT[];
BEGIN
  SELECT public.jsonb_to_text_array(to_jsonb(p.permissions)) INTO prof_perms FROM public.profiles p WHERE p.id = auth.uid() LIMIT 1;
  IF prof_perms IS NOT NULL THEN
    FOREACH perm IN ARRAY prof_perms LOOP
      IF perm LIKE '__club_name:%' THEN
        RETURN TRIM(SUBSTRING(perm FROM LENGTH('__club_name:') + 1));
      END IF;
      IF perm LIKE '__club_id:%' THEN
        club_id_val := LOWER(TRIM(SUBSTRING(perm FROM LENGTH('__club_id:') + 1)));
      END IF;
    END LOOP;
  END IF;

  IF club_id_val IS NOT NULL THEN
    FOR admin_perm IN
      SELECT ap
      FROM public.profiles p, unnest(public.jsonb_to_text_array(to_jsonb(p.permissions))) ap
      WHERE LOWER(COALESCE(p.role::text, '')) = 'admin'
        AND ap LIKE '__club_conv:%'
    LOOP
      BEGIN
        IF LEFT(TRIM(SUBSTRING(admin_perm FROM LENGTH('__club_conv:') + 1)), 1) = '{' THEN
          CONTINUE;
        END IF;
        parts := string_to_array(SUBSTRING(admin_perm FROM LENGTH('__club_conv:') + 1), '|');
        IF array_length(parts, 1) >= 6 AND LOWER(TRIM(parts[6])) = club_id_val THEN
          RETURN TRIM(parts[1]);
        END IF;
      EXCEPTION WHEN OTHERS THEN
        NULL;
      END;
    END LOOP;
  END IF;

  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.is_own_patient_record(pat_id UUID, pat_email TEXT, pat_tel TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  bound_id UUID := public.current_patient_id();
  my_tail TEXT := public.current_patient_phone_tail();
  pat_tail TEXT := RIGHT(REGEXP_REPLACE(COALESCE(pat_tel, ''), '\D', '', 'g'), 8);
  u_email TEXT := LOWER(TRIM(COALESCE(auth.jwt() ->> 'email', '')));
BEGIN
  IF public.current_app_role() <> 'patient' THEN
    RETURN FALSE;
  END IF;
  IF bound_id IS NOT NULL AND pat_id = bound_id THEN
    RETURN TRUE;
  END IF;
  IF my_tail IS NOT NULL AND LENGTH(my_tail) = 8 AND my_tail !~ '^0+$' AND pat_tail = my_tail THEN
    RETURN TRUE;
  END IF;
  IF u_email <> '' AND u_email NOT LIKE '%@patient.reforme.center' AND LOWER(TRIM(COALESCE(pat_email, ''))) = u_email THEN
    RETURN TRUE;
  END IF;
  RETURN FALSE;
END;
$$;

CREATE OR REPLACE FUNCTION public.is_club_affiliated_patient(pat_atcd TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_name TEXT := public.current_club_name();
BEGIN
  IF public.current_app_role() <> 'club' OR c_name IS NULL OR TRIM(c_name) = '' THEN
    RETURN FALSE;
  END IF;
  RETURN POSITION('[[club:' || LOWER(TRIM(c_name)) || ']]' IN LOWER(COALESCE(pat_atcd, ''))) > 0;
END;
$$;

CREATE OR REPLACE FUNCTION public.patient_sensitive_columns_unchanged(
  pat_id UUID,
  new_nombre_seances INTEGER,
  new_forfait INTEGER,
  new_has_access BOOLEAN
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  orig RECORD;
BEGIN
  SELECT nombre_seances, forfait_seances, has_access INTO orig FROM public.patients WHERE id = pat_id LIMIT 1;
  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;
  RETURN orig.nombre_seances IS NOT DISTINCT FROM new_nombre_seances
     AND orig.forfait_seances IS NOT DISTINCT FROM new_forfait
     AND orig.has_access IS NOT DISTINCT FROM new_has_access;
END;
$$;

DROP POLICY IF EXISTS "profiles_update_policy" ON profiles;
DROP FUNCTION IF EXISTS public.profiles_non_admin_safe_update(UUID, TEXT, TEXT[]);

CREATE OR REPLACE FUNCTION public.profiles_non_admin_safe_update(
  target_id UUID,
  new_role TEXT,
  new_permissions JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  orig_role TEXT;
  orig_perms TEXT[];
  incoming_perms TEXT[] := public.jsonb_to_text_array(new_permissions);
  perm TEXT;
BEGIN
  IF target_id <> auth.uid() THEN
    RETURN FALSE;
  END IF;
  SELECT p.role::text, public.jsonb_to_text_array(to_jsonb(p.permissions))
    INTO orig_role, orig_perms
  FROM public.profiles p
  WHERE p.id = target_id
  LIMIT 1;
  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;
  -- Non-admins cannot escalate or alter their role
  IF COALESCE(new_role, '') IS DISTINCT FROM COALESCE(orig_role, '') THEN
    RETURN FALSE;
  END IF;
  -- Non-admins cannot inject admin registry tags or blocklist bypasses
  FOREACH perm IN ARRAY incoming_perms LOOP
    IF perm LIKE '__pending_collab:%'
       OR perm LIKE '__blocked_email:%'
       OR perm LIKE '__blocked%'
       OR perm LIKE '__club_conv:%'
       OR perm LIKE '__club_revoked:%'
       OR perm LIKE '__doc_templates:%'
       OR perm LIKE '__inv_refs:%'
    THEN
      IF NOT (perm = ANY(orig_perms)) THEN
        RETURN FALSE;
      END IF;
    END IF;
  END LOOP;
  RETURN TRUE;
END;
$$;

-- ============================================================================
-- 3. RPC SÉCURISÉS PRÉ-CONNEXION (Aucun PII exposé aux utilisateurs anonymes)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.is_email_blocked_rpc(p_email TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN public.is_primary_admin_email(p_email) THEN FALSE
    ELSE EXISTS (
      SELECT 1 FROM public.profiles p, unnest(public.jsonb_to_text_array(to_jsonb(p.permissions))) perm
      WHERE LOWER(COALESCE(p.role::text, '')) = 'admin'
        AND LOWER(perm) = '__blocked_email:' || LOWER(TRIM(COALESCE(p_email, '')))
    )
  END;
$$;

REVOKE ALL ON FUNCTION public.is_email_blocked_rpc(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_email_blocked_rpc(TEXT) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.slugify_club_identifier_sql(raw_input TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT COALESCE(
    NULLIF(
      LEFT(
        TRIM(BOTH '._-' FROM
          REGEXP_REPLACE(
            REGEXP_REPLACE(
              REPLACE(
                TRANSLATE(LOWER(TRIM(COALESCE(raw_input, ''))), 'àáâãäåçèéêëìíîïñòóôõöùúûüýÿ', 'aaaaaaceeeeiiiinooooouuuuyy'),
                '@',
                '-at-'
              ),
              '[^a-z0-9._-]+',
              '-',
              'g'
            ),
            '-{2,}',
            '-',
            'g'
          )
        ),
        36
      ),
      ''
    ),
    'club'
  );
$$;

CREATE OR REPLACE FUNCTION public.resolve_staff_login_emails_rpc(p_identifier TEXT)
RETURNS TEXT[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  raw_clean TEXT := LOWER(TRIM(COALESCE(p_identifier, '')));
  clean_email TEXT := CASE WHEN raw_clean = 'admin' THEN 'admin@reforme.com' ELSE raw_clean END;
  target_emails TEXT[];
  candidates TEXT[] := '{}'::text[];
  prof RECORD;
  perm TEXT;
  meta_email TEXT;
  meta_auth_email TEXT;
  pending_json JSONB;
  p_email TEXT;
  p_auth_email TEXT;
  t_email TEXT;
BEGIN
  IF clean_email = '' THEN
    RETURN candidates;
  END IF;

  IF public.is_primary_admin_email(clean_email) THEN
    target_emails := ARRAY(SELECT DISTINCT unnest(ARRAY[clean_email, 'admin@reforme.com', 'reforme3334@gmail.com']));
  ELSE
    target_emails := ARRAY[clean_email];
  END IF;

  FOR prof IN
    SELECT p.created_at, public.jsonb_to_text_array(to_jsonb(p.permissions)) AS perms
    FROM public.profiles p
    WHERE LOWER(COALESCE(p.role::text, '')) <> 'patient'
    ORDER BY p.created_at DESC NULLS LAST
  LOOP
    meta_email := '';
    meta_auth_email := '';

    FOREACH perm IN ARRAY prof.perms LOOP
      IF perm LIKE '__meta_email:%' THEN
        meta_email := LOWER(TRIM(SUBSTRING(perm FROM LENGTH('__meta_email:') + 1)));
      ELSIF perm LIKE '__meta_auth_email:%' THEN
        meta_auth_email := LOWER(TRIM(SUBSTRING(perm FROM LENGTH('__meta_auth_email:') + 1)));
      ELSIF perm LIKE '__pending_collab:%' THEN
        BEGIN
          pending_json := SUBSTRING(perm FROM LENGTH('__pending_collab:') + 1)::JSONB;
          p_email := LOWER(TRIM(COALESCE(pending_json ->> 'email', '')));
          p_auth_email := LOWER(TRIM(COALESCE(pending_json ->> 'authEmail', '')));
          IF p_email = ANY(target_emails) AND p_auth_email LIKE '%@%' AND NOT (p_auth_email = ANY(candidates)) THEN
            candidates := array_append(candidates, p_auth_email);
          END IF;
        EXCEPTION WHEN OTHERS THEN
          NULL;
        END;
      END IF;
    END LOOP;

    IF meta_email <> '' AND meta_email = ANY(target_emails) AND meta_auth_email LIKE '%@%' AND NOT (meta_auth_email = ANY(candidates)) THEN
      candidates := array_append(candidates, meta_auth_email);
    END IF;
  END LOOP;

  FOREACH t_email IN ARRAY target_emails LOOP
    IF t_email LIKE '%@%' AND NOT (t_email = ANY(candidates)) THEN
      candidates := array_append(candidates, t_email);
    END IF;
  END LOOP;

  RETURN candidates;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_staff_login_emails_rpc(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_staff_login_emails_rpc(TEXT) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.resolve_club_login_rpc(p_identifier TEXT)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  raw_trimmed TEXT := TRIM(COALESCE(p_identifier, ''));
  norm_input TEXT := LOWER(REGEXP_REPLACE(raw_trimmed, '\s+', '', 'g'));
  input_slug TEXT := public.slugify_club_identifier_sql(norm_input);
  candidates TEXT[] := '{}'::text[];
  matched_club_name TEXT := '';
  matched_login_id TEXT := '';
  matched_auth_email TEXT := '';
  revoked BOOLEAN := FALSE;
  admin_rec RECORD;
  club_rec RECORD;
  perm TEXT;
  club_json JSONB;
  c_name TEXT;
  c_login TEXT;
  c_auth TEXT;
  c_default_id TEXT;
  c_has_access TEXT;
  is_portal BOOLEAN;
  is_rev BOOLEAN;
  m_name TEXT;
  m_login TEXT;
  m_auth TEXT;
  synth_email TEXT;
BEGIN
  IF norm_input = '' THEN
    RETURN jsonb_build_object('candidate_emails', '[]'::jsonb, 'matched_club_name', '', 'revoked', FALSE);
  END IF;

  -- 1. Inspect Partner Club registry inside admin profiles
  FOR admin_rec IN
    SELECT public.jsonb_to_text_array(to_jsonb(p.permissions)) AS perms
    FROM public.profiles p
    WHERE LOWER(COALESCE(p.role::text, '')) = 'admin'
    ORDER BY p.created_at ASC NULLS LAST
  LOOP
    FOREACH perm IN ARRAY admin_rec.perms LOOP
      IF perm LIKE '__club_conv:%' THEN
        BEGIN
          club_json := SUBSTRING(perm FROM LENGTH('__club_conv:') + 1)::JSONB;
          c_name := TRIM(COALESCE(club_json ->> 'name', ''));
          c_login := LOWER(REGEXP_REPLACE(TRIM(COALESCE(club_json ->> 'loginId', '')), '\s+', '', 'g'));
          c_auth := LOWER(REGEXP_REPLACE(TRIM(COALESCE(club_json ->> 'authEmail', '')), '\s+', '', 'g'));
          c_has_access := club_json ->> 'hasAccess';
          c_default_id := 'club.' || COALESCE(
            NULLIF(
              LEFT(
                TRIM(BOTH '-' FROM
                  REGEXP_REPLACE(
                    REGEXP_REPLACE(
                      TRANSLATE(LOWER(c_name), 'àáâãäåçèéêëìíîïñòóôõöùúûüýÿ', 'aaaaaaceeeeiiiinooooouuuuyy'),
                      '\([^)]*\)',
                      '',
                      'g'
                    ),
                    '[^a-z0-9]+',
                    '-',
                    'g'
                  )
                ),
                22
              ),
              ''
            ),
            'equipe'
          );

          IF (c_login <> '' AND c_login = norm_input)
             OR (c_auth <> '' AND c_auth = norm_input)
             OR (c_has_access IS NOT NULL AND (LOWER(c_name) = LOWER(raw_trimmed) OR c_default_id = norm_input))
          THEN
            matched_club_name := c_name;
            matched_login_id := c_login;
            matched_auth_email := c_auth;
            IF LOWER(COALESCE(c_has_access, '')) = 'false' THEN
              revoked := TRUE;
            END IF;
            EXIT;
          END IF;
        EXCEPTION WHEN OTHERS THEN
          NULL;
        END;
      END IF;
    END LOOP;
    EXIT WHEN matched_club_name <> '';
  END LOOP;

  IF revoked THEN
    RETURN jsonb_build_object('candidate_emails', '[]'::jsonb, 'matched_club_name', matched_club_name, 'revoked', TRUE);
  END IF;

  IF matched_club_name <> '' THEN
    IF matched_auth_email LIKE '%@%' AND NOT (matched_auth_email = ANY(candidates)) THEN
      candidates := array_append(candidates, matched_auth_email);
    END IF;
    IF matched_login_id <> '' THEN
      synth_email := public.slugify_club_identifier_sql(matched_login_id) || '@club.reforme.center';
      IF NOT (synth_email = ANY(candidates)) THEN
        candidates := array_append(candidates, synth_email);
      END IF;
    END IF;
    synth_email := public.slugify_club_identifier_sql(matched_club_name) || '@club.reforme.center';
    IF NOT (synth_email = ANY(candidates)) THEN
      candidates := array_append(candidates, synth_email);
    END IF;
  END IF;

  -- 2. Inspect club rows in public.profiles (newest first)
  FOR club_rec IN
    SELECT p.created_at, public.jsonb_to_text_array(to_jsonb(p.permissions)) AS perms
    FROM public.profiles p
    WHERE LOWER(COALESCE(p.role::text, '')) IN ('patient', 'club')
    ORDER BY p.created_at DESC NULLS LAST
  LOOP
    is_portal := '__club_portal:1' = ANY(club_rec.perms);
    is_rev := '__club_revoked:1' = ANY(club_rec.perms);
    IF NOT is_portal AND NOT is_rev THEN
      CONTINUE;
    END IF;

    m_name := '';
    m_login := '';
    m_auth := '';
    FOREACH perm IN ARRAY club_rec.perms LOOP
      IF perm LIKE '__club_name:%' THEN
        m_name := TRIM(SUBSTRING(perm FROM LENGTH('__club_name:') + 1));
      ELSIF perm LIKE '__club_login:%' THEN
        m_login := LOWER(TRIM(SUBSTRING(perm FROM LENGTH('__club_login:') + 1)));
      ELSIF perm LIKE '__club_auth_email:%' THEN
        m_auth := LOWER(TRIM(SUBSTRING(perm FROM LENGTH('__club_auth_email:') + 1)));
      END IF;
    END LOOP;

    IF (m_login <> '' AND m_login = norm_input)
       OR (m_auth <> '' AND m_auth = norm_input)
       OR (matched_club_name <> '' AND LOWER(m_name) = LOWER(matched_club_name))
       OR (norm_input LIKE '%@club.reforme.center' AND public.slugify_club_identifier_sql(m_login) = input_slug)
    THEN
      IF is_rev AND NOT is_portal AND array_length(candidates, 1) IS NULL THEN
        revoked := TRUE;
        IF matched_club_name = '' THEN matched_club_name := m_name; END IF;
      ELSIF is_portal THEN
        revoked := FALSE;
        IF matched_club_name = '' THEN matched_club_name := m_name; END IF;
        IF m_auth LIKE '%@%' AND NOT (m_auth = ANY(candidates)) THEN
          candidates := array_append(candidates, m_auth);
        END IF;
        IF m_login <> '' THEN
          synth_email := public.slugify_club_identifier_sql(m_login) || '@club.reforme.center';
          IF NOT (synth_email = ANY(candidates)) THEN
            candidates := array_append(candidates, synth_email);
          END IF;
        END IF;
      END IF;
    END IF;
  END LOOP;

  IF norm_input LIKE '%@club.reforme.center' AND NOT revoked AND NOT (norm_input = ANY(candidates)) THEN
    candidates := array_append(candidates, norm_input);
  END IF;

  RETURN jsonb_build_object(
    'candidate_emails', CASE WHEN revoked THEN '[]'::jsonb ELSE to_jsonb(candidates) END,
    'matched_club_name', matched_club_name,
    'revoked', revoked
  );
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_club_login_rpc(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_club_login_rpc(TEXT) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.normalize_patient_phone_sql(raw_phone TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  digits TEXT := REGEXP_REPLACE(COALESCE(raw_phone, ''), '\D', '', 'g');
BEGIN
  IF digits = '' THEN
    RETURN '';
  END IF;
  IF digits LIKE '002120%' AND LENGTH(digits) = 15 THEN
    RETURN SUBSTRING(digits FROM 6);
  END IF;
  IF digits LIKE '00212%' AND LENGTH(digits) = 14 THEN
    RETURN '0' || SUBSTRING(digits FROM 6);
  END IF;
  IF digits LIKE '2120%' AND LENGTH(digits) = 13 THEN
    RETURN SUBSTRING(digits FROM 4);
  END IF;
  IF digits LIKE '212%' AND LENGTH(digits) = 12 THEN
    RETURN '0' || SUBSTRING(digits FROM 4);
  END IF;
  IF digits LIKE '00330%' AND LENGTH(digits) = 14 AND SUBSTRING(digits FROM 6 FOR 1) ~ '^[67]$' THEN
    RETURN SUBSTRING(digits FROM 5);
  END IF;
  IF digits LIKE '0033%' AND LENGTH(digits) = 13 AND SUBSTRING(digits FROM 5 FOR 1) ~ '^[67]$' THEN
    RETURN '0' || SUBSTRING(digits FROM 5);
  END IF;
  IF digits LIKE '330%' AND LENGTH(digits) = 12 AND SUBSTRING(digits FROM 4 FOR 1) ~ '^[67]$' THEN
    RETURN SUBSTRING(digits FROM 3);
  END IF;
  IF digits LIKE '33%' AND LENGTH(digits) = 11 AND SUBSTRING(digits FROM 3 FOR 1) ~ '^[67]$' THEN
    RETURN '0' || SUBSTRING(digits FROM 3);
  END IF;
  IF LENGTH(digits) = 9 AND LEFT(digits, 1) ~ '^[5678]$' THEN
    RETURN '0' || digits;
  END IF;
  RETURN digits;
END;
$$;

CREATE OR REPLACE FUNCTION public.resolve_patient_login_emails_rpc(p_identifier TEXT)
RETURNS TEXT[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  stripped TEXT := TRIM(COALESCE(p_identifier, ''));
  raw_no_spaces TEXT := REGEXP_REPLACE(stripped, '\s+', '', 'g');
  raw_digits TEXT := REGEXP_REPLACE(stripped, '\D', '', 'g');
  canonical_phone TEXT := public.normalize_patient_phone_sql(stripped);
  tail_8 TEXT;
  valid_tail BOOLEAN;
  lower_input TEXT := LOWER(REGEXP_REPLACE(stripped, '\s+', ' ', 'g'));
  compact_alnum TEXT := REGEXP_REPLACE(LOWER(stripped), '[^a-z0-9]', '', 'g');
  matched_ids UUID[] := '{}'::uuid[];
  candidates TEXT[] := '{}'::text[];
  pat RECORD;
  prof RECORD;
  perm TEXT;
  p_cin TEXT;
  full_a TEXT;
  full_b TEXT;
  p_norm TEXT;
  meta_pat_id TEXT;
  meta_phone TEXT;
  meta_auth TEXT;
  m_norm TEXT;
  exact_stored TEXT;
  without_zero TEXT;
BEGIN
  IF stripped = '' THEN
    RETURN candidates;
  END IF;

  IF stripped ~ '[a-zA-Z]' AND POSITION('@' IN stripped) = 0 THEN
    FOR pat IN SELECT id, nom, prenom, cin, telephone FROM public.patients LOOP
      p_cin := REGEXP_REPLACE(LOWER(TRIM(COALESCE(pat.cin, ''))), '[^a-z0-9]', '', 'g');
      full_a := LOWER(REGEXP_REPLACE(TRIM(COALESCE(pat.prenom, '') || ' ' || COALESCE(pat.nom, '')), '\s+', ' ', 'g'));
      full_b := LOWER(REGEXP_REPLACE(TRIM(COALESCE(pat.nom, '') || ' ' || COALESCE(pat.prenom, '')), '\s+', ' ', 'g'));
      IF (p_cin <> '' AND compact_alnum <> '' AND p_cin = compact_alnum)
         OR (LENGTH(lower_input) >= 4 AND (lower_input = full_a OR lower_input = full_b))
      THEN
        matched_ids := array_append(matched_ids, pat.id);
        IF canonical_phone = '' AND COALESCE(pat.telephone, '') <> '' THEN
          canonical_phone := public.normalize_patient_phone_sql(pat.telephone);
        END IF;
      END IF;
    END LOOP;
  END IF;

  tail_8 := RIGHT(canonical_phone, 8);
  valid_tail := LENGTH(tail_8) = 8 AND tail_8 !~ '^0+$';

  IF canonical_phone <> '' OR valid_tail THEN
    FOR pat IN SELECT id, telephone FROM public.patients LOOP
      p_norm := public.normalize_patient_phone_sql(pat.telephone);
      IF p_norm <> '' AND ((canonical_phone <> '' AND p_norm = canonical_phone) OR (valid_tail AND RIGHT(p_norm, 8) = tail_8)) THEN
        IF NOT (pat.id = ANY(matched_ids)) THEN
          matched_ids := array_append(matched_ids, pat.id);
        END IF;
      END IF;
    END LOOP;
  END IF;

  -- Check versioned/explicit patient auth aliases in public.profiles (newest first)
  FOR prof IN
    SELECT p.created_at, public.jsonb_to_text_array(to_jsonb(p.permissions)) AS perms
    FROM public.profiles p
    WHERE LOWER(COALESCE(p.role::text, '')) = 'patient'
    ORDER BY p.created_at DESC NULLS LAST
  LOOP
    meta_pat_id := '';
    meta_phone := '';
    meta_auth := '';
    FOREACH perm IN ARRAY prof.perms LOOP
      IF perm LIKE '__patient_id:%' THEN
        meta_pat_id := TRIM(SUBSTRING(perm FROM LENGTH('__patient_id:') + 1));
      ELSIF perm LIKE '__patient_phone:%' THEN
        meta_phone := TRIM(SUBSTRING(perm FROM LENGTH('__patient_phone:') + 1));
      ELSIF perm LIKE '__patient_email:%' THEN
        meta_auth := LOWER(TRIM(SUBSTRING(perm FROM LENGTH('__patient_email:') + 1)));
      END IF;
    END LOOP;

    IF meta_auth LIKE '%@%' THEN
      m_norm := public.normalize_patient_phone_sql(meta_phone);
      IF (meta_pat_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' AND meta_pat_id::uuid = ANY(matched_ids))
         OR (canonical_phone <> '' AND m_norm = canonical_phone)
         OR (valid_tail AND RIGHT(m_norm, 8) = tail_8)
      THEN
        IF NOT (meta_auth = ANY(candidates)) THEN
          candidates := array_append(candidates, meta_auth);
        END IF;
      END IF;
    END IF;
  END LOOP;

  IF canonical_phone <> '' THEN
    meta_auth := LOWER(canonical_phone || '@patient.reforme.center');
    IF NOT (meta_auth = ANY(candidates)) THEN
      candidates := array_append(candidates, meta_auth);
    END IF;
  END IF;

  FOR pat IN
    SELECT telephone, email, has_access
    FROM public.patients
    WHERE id = ANY(matched_ids)
    ORDER BY COALESCE(has_access, FALSE) DESC
  LOOP
    exact_stored := REGEXP_REPLACE(TRIM(COALESCE(pat.telephone, '')), '\s+', '', 'g');
    IF exact_stored <> '' THEN
      meta_auth := LOWER(exact_stored || '@patient.reforme.center');
      IF NOT (meta_auth = ANY(candidates)) THEN
        candidates := array_append(candidates, meta_auth);
      END IF;
    END IF;
    p_norm := public.normalize_patient_phone_sql(pat.telephone);
    IF p_norm <> '' THEN
      meta_auth := LOWER(p_norm || '@patient.reforme.center');
      IF NOT (meta_auth = ANY(candidates)) THEN
        candidates := array_append(candidates, meta_auth);
      END IF;
    END IF;
    IF COALESCE(pat.email, '') LIKE '%@%' THEN
      meta_auth := LOWER(TRIM(pat.email));
      IF NOT (meta_auth = ANY(candidates)) THEN
        candidates := array_append(candidates, meta_auth);
      END IF;
    END IF;
  END LOOP;

  IF canonical_phone ~ '^0[5678]\d{8}$' THEN
    without_zero := SUBSTRING(canonical_phone FROM 2);
    FOREACH meta_auth IN ARRAY ARRAY[
      '+212' || without_zero || '@patient.reforme.center',
      '212' || without_zero || '@patient.reforme.center',
      '00212' || without_zero || '@patient.reforme.center',
      '+33' || without_zero || '@patient.reforme.center',
      '33' || without_zero || '@patient.reforme.center',
      '0033' || without_zero || '@patient.reforme.center',
      without_zero || '@patient.reforme.center'
    ] LOOP
      IF NOT (meta_auth = ANY(candidates)) THEN
        candidates := array_append(candidates, meta_auth);
      END IF;
    END LOOP;
  END IF;

  IF raw_digits <> '' THEN
    meta_auth := LOWER(raw_digits || '@patient.reforme.center');
    IF NOT (meta_auth = ANY(candidates)) THEN
      candidates := array_append(candidates, meta_auth);
    END IF;
  END IF;

  IF raw_no_spaces <> '' AND POSITION('@' IN raw_no_spaces) = 0 THEN
    meta_auth := LOWER(raw_no_spaces || '@patient.reforme.center');
    IF NOT (meta_auth = ANY(candidates)) THEN
      candidates := array_append(candidates, meta_auth);
    END IF;
  END IF;

  RETURN candidates;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_patient_login_emails_rpc(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_patient_login_emails_rpc(TEXT) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.bind_authenticated_staff_profile_rpc()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  u_id UUID := auth.uid();
  u_email TEXT := LOWER(TRIM(COALESCE(auth.jwt() ->> 'email', '')));
  existing_prof public.profiles%ROWTYPE;
  admin_rec RECORD;
  perm TEXT;
  pending_json JSONB;
  p_email TEXT;
  p_role TEXT;
  p_name TEXT;
  p_phone TEXT;
  p_perms TEXT[];
  th_rec RECORD;
  final_perms TEXT[];
  final_role TEXT;
  perm_is_jsonb BOOLEAN;
BEGIN
  IF u_id IS NULL OR u_email = '' OR u_email LIKE '%@patient.reforme.center' OR u_email LIKE '%@club.reforme.center' THEN
    RETURN NULL;
  END IF;

  IF public.is_profile_blocked(u_email) THEN
    DELETE FROM public.profiles WHERE id = u_id AND LOWER(COALESCE(role::text, '')) <> 'admin';
    RETURN jsonb_build_object('__blocked', TRUE);
  END IF;

  SELECT * INTO existing_prof FROM public.profiles WHERE id = u_id LIMIT 1;

  IF FOUND AND LOWER(COALESCE(existing_prof.role::text, '')) <> 'patient' THEN
    RETURN to_jsonb(existing_prof);
  END IF;

  SELECT (data_type = 'jsonb') INTO perm_is_jsonb
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'permissions'
  LIMIT 1;

  -- Primary Admin self-bind
  IF public.is_primary_admin_email(u_email) THEN
    final_role := 'admin';
    final_perms := ARRAY['agenda', 'patients', 'finance_stats', 'finance_recettes', 'finance_depenses_view', 'finance_depenses_edit', 'settings', '__meta_configured:1', '__meta_email:' || u_email];
    IF u_email = 'reforme3334@gmail.com' THEN
      final_perms := array_append(final_perms, '__meta_name:Younes Haddaoui');
    END IF;
  ELSE
    -- Pre-authorized pending collaborator bind
    FOR admin_rec IN
      SELECT public.jsonb_to_text_array(to_jsonb(p.permissions)) AS perms
      FROM public.profiles p
      WHERE LOWER(COALESCE(p.role::text, '')) = 'admin'
    LOOP
      FOREACH perm IN ARRAY admin_rec.perms LOOP
        IF perm LIKE '__pending_collab:%' THEN
          BEGIN
            pending_json := SUBSTRING(perm FROM LENGTH('__pending_collab:') + 1)::JSONB;
            p_email := LOWER(TRIM(COALESCE(pending_json ->> 'email', '')));
            IF p_email = u_email THEN
              p_role := LOWER(TRIM(COALESCE(pending_json ->> 'role', 'secretaire')));
              IF p_role NOT IN ('admin', 'therapeute', 'secretaire') THEN
                p_role := 'secretaire';
              END IF;
              p_name := TRIM(COALESCE(pending_json ->> 'name', ''));
              p_phone := TRIM(COALESCE(pending_json ->> 'phone', ''));
              p_perms := public.jsonb_to_text_array(pending_json -> 'permissions');
              final_role := p_role;
              final_perms := COALESCE(p_perms, ARRAY['agenda', 'patients']);
              IF NOT ('__meta_configured:1' = ANY(final_perms)) THEN
                final_perms := array_append(final_perms, '__meta_configured:1');
              END IF;
              IF p_name <> '' THEN
                final_perms := array_append(final_perms, '__meta_name:' || p_name);
              END IF;
              final_perms := array_append(final_perms, '__meta_email:' || u_email);
              IF p_phone <> '' AND POSITION('@' IN p_phone) = 0 THEN
                final_perms := array_append(final_perms, '__meta_phone:' || p_phone);
              END IF;
              EXIT;
            END IF;
          EXCEPTION WHEN OTHERS THEN
            NULL;
          END;
        END IF;
      END LOOP;
      EXIT WHEN final_role IS NOT NULL;
    END LOOP;

    -- Practitioner fallback bind
    IF final_role IS NULL THEN
      SELECT nom, prenom, tel INTO th_rec FROM public.therapists WHERE LOWER(TRIM(COALESCE(email, ''))) = u_email LIMIT 1;
      IF FOUND THEN
        final_role := 'therapeute';
        final_perms := ARRAY['agenda', 'patients', '__meta_configured:1', '__meta_email:' || u_email];
        IF TRIM(COALESCE(th_rec.prenom, '') || ' ' || COALESCE(th_rec.nom, '')) <> '' THEN
          final_perms := array_append(final_perms, '__meta_name:' || TRIM(COALESCE(th_rec.prenom, '') || ' ' || COALESCE(th_rec.nom, '')));
        END IF;
        IF TRIM(COALESCE(th_rec.tel, '')) <> '' THEN
          final_perms := array_append(final_perms, '__meta_phone:' || TRIM(th_rec.tel));
        END IF;
      END IF;
    END IF;
  END IF;

  IF final_role IS NULL THEN
    RETURN CASE WHEN existing_prof.id IS NOT NULL THEN to_jsonb(existing_prof) ELSE NULL END;
  END IF;

  IF COALESCE(perm_is_jsonb, FALSE) THEN
    EXECUTE 'INSERT INTO public.profiles (id, role, permissions) VALUES ($1, $2, to_jsonb($3::text[]))
             ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, permissions = EXCLUDED.permissions'
    USING u_id, final_role, final_perms;
  ELSE
    EXECUTE 'INSERT INTO public.profiles (id, role, permissions) VALUES ($1, $2, $3::text[])
             ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, permissions = EXCLUDED.permissions'
    USING u_id, final_role, final_perms;
  END IF;

  SELECT * INTO existing_prof FROM public.profiles WHERE id = u_id LIMIT 1;
  RETURN to_jsonb(existing_prof);
END;
$$;

REVOKE ALL ON FUNCTION public.bind_authenticated_staff_profile_rpc() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.bind_authenticated_staff_profile_rpc() TO authenticated;

-- ============================================================================
-- 4. ACTIVATION RLS & POLITIQUES STRICTES PAR RÔLE
-- ============================================================================

ALTER TABLE patients ENABLE ROW LEVEL SECURITY;
ALTER TABLE treatments ENABLE ROW LEVEL SECURITY;
ALTER TABLE therapists ENABLE ROW LEVEL SECURITY;
ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE appointments ENABLE ROW LEVEL SECURITY;
ALTER TABLE billings ENABLE ROW LEVEL SECURITY;
ALTER TABLE expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE seance_motifs ENABLE ROW LEVEL SECURITY;

-- Nettoyage des anciennes politiques permissives
DROP POLICY IF EXISTS "Allow public full access to patients" ON patients;
DROP POLICY IF EXISTS "Allow public full access to treatments" ON treatments;
DROP POLICY IF EXISTS "Allow public full access to therapists" ON therapists;
DROP POLICY IF EXISTS "Allow public full access to profiles" ON profiles;
DROP POLICY IF EXISTS "Allow public full access to appointments" ON appointments;
DROP POLICY IF EXISTS "Allow public full access to billings" ON billings;
DROP POLICY IF EXISTS "Allow public full access to expenses" ON expenses;
DROP POLICY IF EXISTS "Allow public full access to seance_motifs" ON seance_motifs;

-- PATIENTS
DROP POLICY IF EXISTS "patients_select_policy" ON patients;
CREATE POLICY "patients_select_policy" ON patients
  FOR SELECT TO authenticated
  USING (
    public.is_clinic_staff()
    OR public.is_own_patient_record(id, email, telephone)
    OR public.is_club_affiliated_patient(atcd)
  );

DROP POLICY IF EXISTS "patients_insert_policy" ON patients;
CREATE POLICY "patients_insert_policy" ON patients
  FOR INSERT TO authenticated
  WITH CHECK (public.is_clinic_staff());

DROP POLICY IF EXISTS "patients_update_policy" ON patients;
CREATE POLICY "patients_update_policy" ON patients
  FOR UPDATE TO authenticated
  USING (
    public.is_clinic_staff()
    OR public.is_own_patient_record(id, email, telephone)
  )
  WITH CHECK (
    public.is_clinic_staff()
    OR (
      public.is_own_patient_record(id, email, telephone)
      AND public.patient_sensitive_columns_unchanged(id, nombre_seances, forfait_seances, has_access)
    )
  );

DROP POLICY IF EXISTS "patients_delete_policy" ON patients;
CREATE POLICY "patients_delete_policy" ON patients
  FOR DELETE TO authenticated
  USING (public.is_admin_or_secretaire());

-- TREATMENTS
DROP POLICY IF EXISTS "treatments_select_policy" ON treatments;
CREATE POLICY "treatments_select_policy" ON treatments
  FOR SELECT TO authenticated
  USING (
    public.is_clinic_staff()
    OR EXISTS (
      SELECT 1 FROM public.patients pat
      WHERE pat.id = treatments.patient_id
        AND (
          public.is_own_patient_record(pat.id, pat.email, pat.telephone)
          OR public.is_club_affiliated_patient(pat.atcd)
        )
    )
  );

DROP POLICY IF EXISTS "treatments_insert_policy" ON treatments;
CREATE POLICY "treatments_insert_policy" ON treatments
  FOR INSERT TO authenticated
  WITH CHECK (public.is_clinic_staff());

DROP POLICY IF EXISTS "treatments_update_policy" ON treatments;
CREATE POLICY "treatments_update_policy" ON treatments
  FOR UPDATE TO authenticated
  USING (public.is_clinic_staff())
  WITH CHECK (public.is_clinic_staff());

DROP POLICY IF EXISTS "treatments_delete_policy" ON treatments;
CREATE POLICY "treatments_delete_policy" ON treatments
  FOR DELETE TO authenticated
  USING (public.is_admin_or_secretaire());

-- APPOINTMENTS
DROP POLICY IF EXISTS "appointments_select_policy" ON appointments;
CREATE POLICY "appointments_select_policy" ON appointments
  FOR SELECT TO authenticated
  USING (
    public.is_clinic_staff()
    OR EXISTS (
      SELECT 1 FROM public.patients pat
      WHERE pat.id = appointments.patient_id
        AND (
          public.is_own_patient_record(pat.id, pat.email, pat.telephone)
          OR public.is_club_affiliated_patient(pat.atcd)
        )
    )
  );

DROP POLICY IF EXISTS "appointments_insert_policy" ON appointments;
CREATE POLICY "appointments_insert_policy" ON appointments
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_clinic_staff()
    OR (
      public.current_app_role() = 'patient'
      AND statut::text = 'En attente'
      AND EXISTS (
        SELECT 1 FROM public.patients pat
        WHERE pat.id = appointments.patient_id
          AND public.is_own_patient_record(pat.id, pat.email, pat.telephone)
      )
    )
  );

DROP POLICY IF EXISTS "appointments_update_policy" ON appointments;
CREATE POLICY "appointments_update_policy" ON appointments
  FOR UPDATE TO authenticated
  USING (
    public.is_clinic_staff()
    OR (
      public.current_app_role() = 'patient'
      AND EXISTS (
        SELECT 1 FROM public.patients pat
        WHERE pat.id = appointments.patient_id
          AND public.is_own_patient_record(pat.id, pat.email, pat.telephone)
      )
    )
  )
  WITH CHECK (
    public.is_clinic_staff()
    OR (
      public.current_app_role() = 'patient'
      AND statut::text = 'En attente'
      AND EXISTS (
        SELECT 1 FROM public.patients pat
        WHERE pat.id = appointments.patient_id
          AND public.is_own_patient_record(pat.id, pat.email, pat.telephone)
      )
    )
  );

DROP POLICY IF EXISTS "appointments_delete_policy" ON appointments;
CREATE POLICY "appointments_delete_policy" ON appointments
  FOR DELETE TO authenticated
  USING (public.is_clinic_staff());

-- BILLINGS
DROP POLICY IF EXISTS "billings_select_policy" ON billings;
CREATE POLICY "billings_select_policy" ON billings
  FOR SELECT TO authenticated
  USING (
    public.is_clinic_staff()
    OR EXISTS (
      SELECT 1 FROM public.patients pat
      WHERE pat.id = billings.patient_id
        AND (
          public.is_own_patient_record(pat.id, pat.email, pat.telephone)
          OR public.is_club_affiliated_patient(pat.atcd)
        )
    )
  );

DROP POLICY IF EXISTS "billings_insert_policy" ON billings;
CREATE POLICY "billings_insert_policy" ON billings
  FOR INSERT TO authenticated
  WITH CHECK (public.is_clinic_staff());

DROP POLICY IF EXISTS "billings_update_policy" ON billings;
CREATE POLICY "billings_update_policy" ON billings
  FOR UPDATE TO authenticated
  USING (
    public.is_clinic_admin()
    OR (
      public.is_clinic_staff()
      AND statut::text <> 'Payé'
    )
  )
  WITH CHECK (
    public.is_clinic_admin()
    OR public.is_clinic_staff()
  );

DROP POLICY IF EXISTS "billings_delete_policy" ON billings;
CREATE POLICY "billings_delete_policy" ON billings
  FOR DELETE TO authenticated
  USING (public.is_clinic_admin());

-- EXPENSES (Strictement Admin & Secrétariat autorisé)
DROP POLICY IF EXISTS "expenses_select_policy" ON expenses;
CREATE POLICY "expenses_select_policy" ON expenses
  FOR SELECT TO authenticated
  USING (
    public.is_clinic_admin()
    OR public.has_staff_permission('finance_depenses_view')
    OR public.has_staff_permission('finance_depenses_edit')
    OR public.has_staff_permission('finance_stats')
  );

DROP POLICY IF EXISTS "expenses_insert_policy" ON expenses;
CREATE POLICY "expenses_insert_policy" ON expenses
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_clinic_admin()
    OR public.has_staff_permission('finance_depenses_edit')
  );

DROP POLICY IF EXISTS "expenses_update_policy" ON expenses;
CREATE POLICY "expenses_update_policy" ON expenses
  FOR UPDATE TO authenticated
  USING (
    public.is_clinic_admin()
    OR public.has_staff_permission('finance_depenses_edit')
  )
  WITH CHECK (
    public.is_clinic_admin()
    OR public.has_staff_permission('finance_depenses_edit')
  );

DROP POLICY IF EXISTS "expenses_delete_policy" ON expenses;
CREATE POLICY "expenses_delete_policy" ON expenses
  FOR DELETE TO authenticated
  USING (public.is_clinic_admin());

-- THERAPISTS & SEANCE_MOTIFS
DROP POLICY IF EXISTS "therapists_select_policy" ON therapists;
CREATE POLICY "therapists_select_policy" ON therapists
  FOR SELECT TO authenticated
  USING (public.current_app_role() IN ('admin', 'therapeute', 'secretaire', 'club', 'patient'));

DROP POLICY IF EXISTS "therapists_write_policy" ON therapists;
CREATE POLICY "therapists_write_policy" ON therapists
  FOR ALL TO authenticated
  USING (public.is_clinic_admin() OR public.has_staff_permission('settings'))
  WITH CHECK (public.is_clinic_admin() OR public.has_staff_permission('settings'));

DROP POLICY IF EXISTS "motifs_select_policy" ON seance_motifs;
CREATE POLICY "motifs_select_policy" ON seance_motifs
  FOR SELECT TO authenticated
  USING (public.current_app_role() IN ('admin', 'therapeute', 'secretaire', 'club'));

DROP POLICY IF EXISTS "motifs_insert_policy" ON seance_motifs;
CREATE POLICY "motifs_insert_policy" ON seance_motifs
  FOR INSERT TO authenticated
  WITH CHECK (public.is_clinic_staff());

DROP POLICY IF EXISTS "motifs_admin_policy" ON seance_motifs;
CREATE POLICY "motifs_admin_policy" ON seance_motifs
  FOR DELETE TO authenticated
  USING (public.is_clinic_admin());

-- PROFILES (Anti-escalade de privilèges)
DROP POLICY IF EXISTS "profiles_select_policy" ON profiles;
CREATE POLICY "profiles_select_policy" ON profiles
  FOR SELECT TO authenticated
  USING (
    id = auth.uid()
    OR public.is_clinic_staff()
  );

DROP POLICY IF EXISTS "profiles_insert_policy" ON profiles;
CREATE POLICY "profiles_insert_policy" ON profiles
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_clinic_admin()
    OR (
      id = auth.uid()
      AND COALESCE(role::text, 'patient') IN ('patient', 'club')
    )
  );

DROP POLICY IF EXISTS "profiles_update_policy" ON profiles;
CREATE POLICY "profiles_update_policy" ON profiles
  FOR UPDATE TO authenticated
  USING (
    public.is_clinic_admin()
    OR id = auth.uid()
  )
  WITH CHECK (
    public.is_clinic_admin()
    OR public.profiles_non_admin_safe_update(id, role::text, to_jsonb(permissions))
  );

DROP POLICY IF EXISTS "profiles_delete_policy" ON profiles;
CREATE POLICY "profiles_delete_policy" ON profiles
  FOR DELETE TO authenticated
  USING (public.is_clinic_admin());

-- ============================================================================
-- 5. INDEX DE PERFORMANCE SQL (Recherches, jointures, tris et filtres RLS)
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_patients_created_at ON public.patients (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_patients_nom_prenom ON public.patients (nom, prenom);
CREATE INDEX IF NOT EXISTS idx_patients_lower_email ON public.patients (LOWER(email));
CREATE INDEX IF NOT EXISTS idx_patients_telephone ON public.patients (telephone);

CREATE INDEX IF NOT EXISTS idx_appointments_patient_date ON public.appointments (patient_id, date_heure DESC);
CREATE INDEX IF NOT EXISTS idx_appointments_statut_date ON public.appointments (statut, date_heure DESC);
CREATE INDEX IF NOT EXISTS idx_appointments_created_at ON public.appointments (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_appointments_therapist ON public.appointments (therapist_id);

CREATE INDEX IF NOT EXISTS idx_billings_appointment_id ON public.billings (appointment_id);
CREATE INDEX IF NOT EXISTS idx_billings_date_facturation ON public.billings (date_facturation DESC);
CREATE INDEX IF NOT EXISTS idx_billings_statut ON public.billings (statut);
CREATE INDEX IF NOT EXISTS idx_billings_patient_statut ON public.billings (patient_id, statut);

CREATE INDEX IF NOT EXISTS idx_treatments_patient_statut ON public.treatments (patient_id, statut, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_expenses_date_desc ON public.expenses (date DESC);
CREATE INDEX IF NOT EXISTS idx_therapists_nom_prenom ON public.therapists (nom, prenom);
CREATE INDEX IF NOT EXISTS idx_therapists_lower_email ON public.therapists (LOWER(email));
CREATE INDEX IF NOT EXISTS idx_profiles_role_created ON public.profiles (role, created_at DESC);

