# Security Summary

**Reviewed Files**: 26
**Issues Resolved**: 11

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Database & RLS | `supabase.sql` | 549–838 | Sensitive clinic tables (`patients`, `treatments`, `appointments`, `billings`, `therapists`, `profiles`) used permissive `USING (true)` policies for `public`/`anon`, while `expenses` and `seance_motifs` lacked full RLS coverage and role isolation. | High | Needs Follow-Up | Enabled RLS across all 8 tables, dropped permissive policies, and added `SECURITY DEFINER` helpers (`current_app_role`, `is_clinic_staff`, `is_own_patient_record`, `is_club_affiliated_patient`, `patient_sensitive_columns_unchanged`, `profiles_non_admin_safe_update`, `is_email_blocked_rpc`) enforcing strict isolation per role (`admin`, `therapeute`, `secretaire`, `patient`, `club`). **Action required**: run `supabase.sql` in the Supabase SQL Editor to apply policies on the live database. |
| Exposed Environment Variable | `vite.config.ts` | 14–16 | Server-side `GEMINI_API_KEY` was injected into the Vite frontend bundle via `define`. | High | Fixed | Removed `define['process.env.GEMINI_API_KEY']` from `vite.config.ts` and separated public `VITE_*` variables from server-only secrets in `.env.example` and `src/lib/supabaseClient.ts`. |
| Hardcoded Supabase Script | `check_team_members.js` | 1–40 | An obsolete root helper script contained hardcoded Supabase project credentials and bypassed client environment conventions. | Medium | Fixed | Deleted `check_team_members.js` cleanly from the repository. |
| Missing Server Input Validation & Role Checks | `server.ts` | 122–1354 | Push endpoints accepted loosely validated payloads (`req.body`) without rejecting blocked/club accounts on `/api/push/staff/notify` and `/api/push/sync-reminders` or enforcing rate limits and SSRF/HTTPS rules uniformly. | High | Fixed | Added `src/lib/validationSchemas.ts` Zod schemas across all `/api/push/*` routes, enforced `getAuthenticatedActorRole` blocking `club`/`blocked` accounts, rejected `Sec-Fetch-Site: cross-site` on `/api/push/rotate`, added sliding-window rate limiters and baseline security headers (`X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`). |
| Unverified Portal Preview Fallback | `src/pages/PatientPortal.tsx` | 365–418 | When an authenticated user had no matching patient email row, `PatientPortal` entered `isStaffPreview(true)` and queried arbitrary patient records without verifying clinic staff membership. | High | Fixed | Explicitly resolved and verified `admin`, `therapeute`, or `secretaire` status (non-blocked, non-club) via `resolveOrBindCollaboratorSession` and `isPrimaryAdminEmail` before allowing staff preview; non-staff users fail closed. |
| Unverified Club Preview Data Fetch | `src/pages/ClubPortal.tsx` | 457–484 | Non-club accounts fell through to loading all patient records before verifying whether the user was authorized clinic staff. | High | Fixed | Verified blocklist status and clinic staff role (`admin`, `therapeute`, `secretaire`) before loading `patients` and entering `isStaffPreview(true)`; unauthorized callers are signed out immediately. |
| Missing Fail-Closed Route Guard & OAuth Blocklist Check | `src/components/auth/ProtectedRoute.tsx`, `src/App.tsx` | 260, 61–96 | `ProtectedRoute` caught verification exceptions without resetting `authorized` to `false`, and OAuth `#access_token=` callbacks did not re-check blocked or revoked profiles before redirecting. | High | Fixed | Updated `ProtectedRoute` to reset authorization to `false` on error and redirect to `#login`; updated `App.tsx` to verify blocklist/revocation state during OAuth callbacks and validate recovery passwords with Zod. |
| Weak Randomness (`Math.random`) | `src/components/clubs/ClubAccessModal.tsx`, `src/lib/teamUtils.ts` | 34–45, 871–875 | Generated portal passwords and temporary staff recovery secrets using `Math.random()`. | Medium | Fixed | Replaced `Math.random()` with Web Crypto `crypto.getRandomValues()` and failed closed if CSPRNG is unavailable. |
| Client Privilege Check & Missing Form Validation | `src/pages/Settings.tsx`, `src/pages/LoginPage.tsx`, `src/pages/PatientDetail.tsx`, `src/pages/Finance.tsx`, `src/components/agenda/CalendarView.tsx`, `src/components/patients/*` | Various | Form handlers, CSV imports (unbounded row counts), and admin team role/permission/blocklist handlers lacked centralized Zod schema validation and explicit admin verification. | Medium | Fixed | Added `isCurrentUserAdmin()` checks on team/blocklist mutations in `Settings.tsx`, capped CSV imports to 500 validated rows, and applied Zod schemas from `src/lib/validationSchemas.ts` across login, patient, pathology, appointment, billing, expense, club, therapist, and collaborator forms. |
| Unsafe Video URL Schemes (`javascript:` / malformed `data:`) | `src/lib/exercisesService.ts`, `src/pages/PatientDetail.tsx` | 25–175, 561–595 | Exercise video inputs and stored records accepted arbitrary URL schemes that could execute scripts if opened. | Medium | Fixed | Enforced `isSafeExerciseVideoUrl` / `exerciseVideoSchema` (allowing only `http:`, `https:`, and base64 `data:video/*`) on both creation and parsing. |
| Spreadsheet Formula Injection & Upstream Dependency | `src/lib/documentTemplates.ts`, `src/pages/ClubPortal.tsx`, `src/pages/Finance.tsx`, `src/pages/PatientDetail.tsx`, `package.json` | Various | Exported Excel workbooks wrote raw patient names and session notes directly to cells without neutralizing leading formula characters (`=`, `+`, `-`, `@`). Upstream `xlsx` also has a known advisory with no upstream patch on npm. | Medium | Fixed | Added `sanitizeSpreadsheetCell` and `sanitizeSpreadsheetRow` across all Excel workbook exports so formula prefixes are safely escaped with a leading apostrophe while preserving numeric amounts. Note: upstream `xlsx` has no official npm fix available; cells are sanitized prior to export. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| API Keys & Secrets | `server.ts`, `vite.config.ts`, `.env.example`, `src/lib/supabaseClient.ts` | Server-only keys (`SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`, `VAPID_PRIVATE_KEY`) remain strictly in `process.env`; only public Supabase/VAPID values use `VITE_*`. |
| Push API Authentication & Authorization | `server.ts` | All `/api/push/*` endpoints (except public key retrieval and rate-limited subscription rotation) verify the Supabase JWT bearer token and check actor role + patient/staff ownership before returning data or sending Web Push messages. |
| Blocklist Lookup Without Anon PII Exposure | `supabase.sql`, `src/lib/teamUtils.ts` | `is_email_blocked_rpc` runs as `SECURITY DEFINER` and returns only a boolean, allowing login checks without granting anonymous read access to `profiles`. |
| Spreadsheet & URL Safety | `src/lib/validationSchemas.ts`, `src/lib/exercisesService.ts`, `src/lib/documentTemplates.ts` | Centralized Zod validation, relative redirect confinement (`sanitizeRelativeAppUrl`), HTTPS SSRF guards on push endpoints, safe video protocol validation, and spreadsheet cell escaping. |

## PoC Verification

### Unauthenticated & Cross-Role Push Notification Abuse
#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Role & Input Validation on Push API |
| Impact | High |
| Affected File | `server.ts:1220`, `server.ts:1295`, `server.ts:950` |
| Test Scenario | Unauthenticated `POST /api/push/send`, unauthenticated `POST /api/push/sync-reminders`, or `POST /api/push/rotate` targeting an internal metadata IP (`http://169.254.169.254/latest/meta-data/`). |

#### How It Was Fixed
Added Zod schemas from `src/lib/validationSchemas.ts` across every `/api/push/*` route, enforced Supabase JWT authentication + `getAuthenticatedActorRole` checks (blocking `club` and `blocked` profiles), and enforced `https://` + private/loopback IP rejection on push subscription endpoints.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `POST /api/push/send` or `POST /api/push/sync-reminders` arrives without a valid Bearer token | `verifySupabaseAuth(req)` returns `null` (`server.ts:1013` / `server.ts:1288`) |
| 2 | Valid JWT belongs to a `club` or `blocked` profile on `/api/push/staff/notify` | `getAuthenticatedActorRole` returns `'club'`/`'blocked'` and exits with `403` (`server.ts:1219-1223`) |
| 3 | `POST /api/push/rotate` submits `http://169.254.169.254/...` or `http://localhost:3000/...` | `pushRotateBodySchema` (`pushEndpointUrlSchema` + `isPrivateOrLoopbackHostname`) rejects with HTTP `400` (`server.ts:958-962`) |

#### Conclusion
**Fix Verified** - Live local `curl` tests returned `401` on unauthenticated `/api/push/send`, `/api/push/staff/notify`, and `/api/push/sync-reminders`, and `400 {"error":"Endpoint push HTTPS public requis."}` on private/HTTP endpoints in `/api/push/rotate`.

### Unauthorized Staff Preview Escalation in Portals
#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Role Verification Before Staff Preview Fallback |
| Impact | High |
| Affected File | `src/pages/PatientPortal.tsx:365-390`, `src/pages/ClubPortal.tsx:457-484` |
| Test Scenario | An authenticated non-staff account (e.g., patient, blocked collaborator, or revoked club account) navigates directly to `#espace-patient` or `#espace-club` without an associated record. |

#### How It Was Fixed
Both portals now explicitly invoke `resolveOrBindCollaboratorSession` and verify `!profile.__blocked`, non-club status, and clinic staff role (`admin`, `therapeute`, `secretaire`) before loading clinic patient data or activating `isStaffPreview(true)`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | User session enters `PatientPortal` (`PatientPortal.tsx:365`) or `ClubPortal` (`ClubPortal.tsx:457`) | Account type checked first |
| 2 | Non-patient / non-club path executes `resolveOrBindCollaboratorSession` (`PatientPortal.tsx:368`, `ClubPortal.tsx:469`) | Role and blocklist verified |
| 3 | Account lacks `admin`/`therapeute`/`secretaire` or is blocked | Portal rejects access / invokes `handleSignOut` before querying clinic rows (**Handled Safely**) |

#### Conclusion
**Fix Verified** - Staff preview mode can only be entered by verified, non-blocked clinic staff accounts.

### Spreadsheet Formula Injection & Malicious Video URLs
#### Summary
| Field | Value |
|---|---|
| Issue Type | Formula Injection in Exports & Unsafe URL Protocols |
| Impact | Medium |
| Affected File | `src/lib/validationSchemas.ts:46-84`, `src/lib/exercisesService.ts:25-175`, `src/lib/documentTemplates.ts:1489` |
| Test Scenario | Saving a patient name like `=CMD|'/C calc'!A0` and exporting `.xlsx` invoices, or submitting `javascript:alert(1)` as an exercise video link. |

#### How It Was Fixed
Excel exports pass rows through `sanitizeSpreadsheetRow` / `sanitizeSpreadsheetCell` (prepending `'` to strings starting with `=`, `+`, `-`, `@`, tab, or CR), and exercise URLs are validated with `exerciseVideoSchema` and `isSafeExerciseVideoUrl`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Patient name `=CMD|...` enters `exportPatientInvoiceExcel` or `ClubPortal`/`Finance`/`PatientDetail` Excel export | Cell reaches `sanitizeSpreadsheetCell` (`src/lib/validationSchemas.ts:46`) |
| 2 | Leading `=` matches `/^[=+\-@\t\r]/` (`src/lib/validationSchemas.ts:54`) | Value becomes `'=CMD|...` so Excel treats it as plain text |
| 3 | `javascript:alert(1)` enters `handleAddVideo` or `parseExercisesFromPatient` | `exerciseVideoSchema` and `isSafeExerciseVideoUrl` reject non-`http(s):` / non-`data:video/*` schemes (**Handled Safely**) |

#### Conclusion
**Fix Verified** - Formula payloads export strictly as inert strings and `javascript:` URIs are rejected at input and read time.

### Row Level Security & Privilege Escalation Prevention
#### Summary
| Field | Value |
|---|---|
| Issue Type | Permissive Database Access & Role Tampering |
| Impact | High |
| Affected File | `supabase.sql:549-838` |
| Test Scenario | Anonymous `SELECT * FROM patients`, or an authenticated patient attempting `UPDATE profiles SET role = 'admin'` or `UPDATE patients SET nombre_seances = 999`. |

#### How It Was Fixed
`supabase.sql` enables RLS on all 8 tables, removes public `USING (true)` policies, restricts `patients`/`treatments`/`appointments`/`billings` strictly to clinic staff, the owning patient, or read-only affiliated clubs, and enforces column immutability checks (`patient_sensitive_columns_unchanged`, `profiles_non_admin_safe_update`).

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Anonymous request queries `patients` | Policy requires `TO authenticated` + `is_clinic_staff()` / `is_own_patient_record()` / `is_club_affiliated_patient()` (`supabase.sql:570-576`) |
| 2 | Patient sends `UPDATE patients SET nombre_seances = 999` | `WITH CHECK` runs `patient_sensitive_columns_unchanged(...)` (`supabase.sql:594`) and rejects mismatch |
| 3 | Collaborator sends `UPDATE profiles SET role = 'admin'` | `profiles_non_admin_safe_update(...)` (`supabase.sql:499`) rejects role changes (**Handled Safely**) |

#### Conclusion
**Fix Ready (SQL Deployment Needed)** - All RLS policies and `SECURITY DEFINER` guards are defined in `supabase.sql`; execute `supabase.sql` in the Supabase SQL Editor to enforce them on the live database.
