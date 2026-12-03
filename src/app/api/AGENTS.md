# Next.js API Route Handlers (`src/app/api/`)

Backend API surface running on Next.js 16 App Router (`nodejs` runtime for AI, DB, crypto, and file-parsing routes). Covers **13 top-level route groups** and **44 `route.ts` handlers**.

## Auth & Security Gates

1. **Web dashboard routes** (`candidates/`, `outside-jobs/`, `resumes/`, `rtr/`, `submissions/`, `tasks/`):
   - Wrap handlers with `protectedRoute` (`src/lib/http/protected-route.ts`), which enforces `requireSameOrigin` on mutations, resolves the active profile via `requireProfile()`, formats Zod errors (`400`), and emits `Server-Timing`.
   - Enforce candidate/document ownership (`src/lib/resumes/repository.ts` `candidateAccess` / `ownDocument` or `src/lib/auth/candidate-ownership.ts`) before reading or mutating candidate records.
2. **Extension routes** (`extension/*`, `applications/submission-events`, `webhooks/application-submitted`):
   - Authenticate via `extensionRoute` + `extensionProfile` (`src/lib/capture/server.ts`) or `extensionResumeActor` (`src/lib/extension-answers/candidate-context.ts`). Exceptions: `extension/quick-pair` (cookie session + `requireSameOrigin` + IP rate limit).
   - Handle `OPTIONS` preflight with `cors(request, ...)` (`src/lib/capture/server.ts` or `src/lib/http/cors.ts`).
   - Apply rate limiting (`checkRateLimit` in `src/lib/shared/rate-limit.ts`) on AI/mutating extension endpoints (`autofill/plan`, `autofill/choose`, `generate-answer`, `quick-pair`).
3. **Email capture routes** (`email-confirmations/`, `email-connections/`):
   - Authenticate browser requests via `requireCaptureStaff()` and mutations via `requireSameOrigin` (`src/lib/email-confirmations/server.ts`); `email-confirmations/sync` authenticates cron/worker callers via `equalSecret` against `Bearer ${EMAIL_SYNC_SECRET}` (`>= 32` chars).
4. **Canonical `v1` routes** (`v1/auth/*`, `v1/me/*`):
   - `v1/auth/extension/connect` uses `requireProfile()` + `checkRateLimit`.
   - `v1/auth/me` and `v1/me/autofill-profile` use `resolveV1UserId(..., { bearerOnly: true })` + `profileAccess`.
   - All other `v1/me/*` routes delegate to `src/lib/v1/me/*` using `resolveV1UserId` (`src/lib/v1/auth.ts`), supporting `Authorization: Bearer <token>` (hashed against `extension_credentials` or Supabase JWT) and session cookies.
5. **Background worker webhook** (`webhooks/process-task`):
   - Authenticate with constant-time `timingSafeEqual` against `WEBHOOK_SECRET` / `SUPABASE_WEBHOOK_SECRET` and claim tasks atomically by lease token.

---

## Folder & Route Inventory

### `applications/` — Canonical Submission Capture
- `applications/submission-events/route.ts` (`OPTIONS`, `POST`, `nodejs`): Canonical extension submission endpoint; re-exports `extension/auto-submit/route.ts` (`job_submissions` + `outside_jobs` atomic writes & idempotency).

### `candidates/` — Candidate Records & Documents
- `candidates/route.ts` (`GET`, `POST`): Lists or creates candidate records (`protectedRoute`, `candidateInput`/`candidatePayload`, `checkRateLimit`).
- `candidates/[id]/route.ts` (`GET`, `PATCH`): Reads or updates a single owned candidate record (`candidateAccess`).
- `candidates/[id]/documents/route.ts` (`GET`): Lists `candidate_documents` attached to a candidate (`candidateAccess`).

### `email-confirmations/` — Application Receipt Email Inbox & Sync
- `email-confirmations/route.ts` (`GET`): Paginated `email_receipts` queue plus candidate/application lookup (`requireCaptureStaff`).
- `email-confirmations/[id]/review/route.ts` (`POST`): Confirms or dismisses a receipt via `confirmReceipt` (`requireSameOrigin`).
- `email-confirmations/import/route.ts` (`POST`, `nodejs`): Imports raw MIME email receipts via `importEmailReceipt` (`requireSameOrigin`).
- `email-confirmations/sync/route.ts` (`POST`, `nodejs`, `maxDuration=300`): Scheduled batch sync across eligible `email_connections` (`Bearer EMAIL_SYNC_SECRET`).

### `email-connections/` — Gmail OAuth & Mailbox Connections
- `email-connections/route.ts` (`GET`): Lists configured `email_connections` and `gmailConfiguration()` status (`requireCaptureStaff`).
- `email-connections/[id]/route.ts` (`PATCH`, `DELETE`): Updates or disconnects a mailbox connection (`requireSameOrigin`, `decryptToken`).
- `email-connections/[id]/sync/route.ts` (`POST`, `nodejs`, `maxDuration=300`): Triggers immediate `syncEmailConnection` for one connection (`requireSameOrigin`).
- `email-connections/gmail/connect/route.ts` (`POST`): Starts Gmail OAuth consent with encrypted PKCE/state cookies (`requireSameOrigin`).
- `email-connections/gmail/callback/route.ts` (`GET`): Exchanges Gmail OAuth code and stores encrypted tokens on the configured app origin.

### `extension/` — Browser Extension APIs
- **AI Planning, Answering & Settings (`extension/ai/`, `extension/autofill/`, `extension/generate-answer/`)**:
  - `extension/ai/settings/route.ts` (`OPTIONS`, `GET`, `PUT`, `nodejs`): Reads/updates 4-mode AI config (`server`, `portal_byok`, `extension_byok`, `local`) via `src/lib/ai/extension-settings-service.ts`.
  - `extension/ai/test-connection/route.ts` (`POST`, `nodejs`): Probes configured AI provider (`testAiConnection`).
  - `extension/autofill/plan/route.ts` (`OPTIONS`, `POST`, `nodejs`, `maxDuration=60`): Bounded form-batch planning via `executePlan` (`src/lib/ai/autofill-orchestrator.ts`).
  - `extension/autofill/choose/route.ts` (`OPTIONS`, `POST`, `nodejs`, `maxDuration=60`): Async/custom DOM combobox selection via `executeChoose` (`src/lib/ai/autofill-orchestrator.ts`).
  - `extension/generate-answer/route.ts` (`OPTIONS`, `PUT`, `POST`, `nodejs`, `maxDuration=60`): Drafts open-ended screening answers grounded in candidate evidence & JD (`extensionResumeActor`).
- **Resume & External Jobs (`extension/resume-file/`, `extension/save-external-job/`)**:
  - `extension/resume-file/route.ts` (`OPTIONS`, `GET`): Streams confirmed resume bytes for ATS file-upload inputs.
  - `extension/save-external-job/route.ts` (`OPTIONS`, `GET`, `POST`): Saves/reads external job postings (`outside_jobs`) with sanitized HTML (`sanitizeJobHtml`).
- **Submission Capture & Pairing (`extension/auto-submit/`, `extension/quick-pair/`)**:
  - `extension/auto-submit/route.ts` (`OPTIONS`, `POST`): Validates submission observations (`validateApplicationAnswers`, `allowedCaptureUrl`, `validateObservation`), enforces URL/idempotency keys, and atomically writes `job_submissions`, `outside_jobs`, answer snapshots, and applied resume records.
  - `extension/quick-pair/route.ts` (`OPTIONS`, `POST`): Mints an extension credential directly from an active same-origin cookie session (`checkRateLimit`).

### `jobseeker/` — Dashboard Profile & Resume Persistence
- `jobseeker/resume/route.ts` (`OPTIONS`, `GET`, `POST`, `DELETE`): Persists full `CandidateProfileState` (versioned optimistic locking, explicit field clearing, EEO stripping) to `candidates` and syncs to `v1` tables (`syncLegacyResumeSaveToV1Tables`). Accepts both extension bearer tokens (`extensionProfile`) and Supabase cookies.

### `outside-jobs/` — External Applied/Saved Jobs
- `outside-jobs/route.ts` (`GET`): Lists owner-scoped `outside_jobs` deduplicated by `applicationUrlKey` (`protectedRoute`).

### `resumes/` — Resume Upload, Parsing & Document Lifecycle
- `resumes/route.ts` (`POST`, `nodejs`, `maxDuration=60`): Uploads a resume for a candidate (`uploadResume`, `candidateAccess`).
- `resumes/parse/route.ts` (`POST`, `nodejs`, `maxDuration=60`): Rate-limited PDF/DOCX parse (`parseResumeFile`) + private Storage upload (`storeCandidateResumeBytes`).
- `resumes/[id]/route.ts` (`GET`, `DELETE`): Reads or deletes an owned `candidate_documents` record (`ownDocument`).
- `resumes/[id]/confirm/route.ts` (`POST`): Confirms reviewed extraction fields and saves candidate truth (`ownDocument`, `candidateInput`).
- `resumes/[id]/download/route.ts` (`GET`): Streams an owned resume file from Storage (`ownDocument`).
- `resumes/[id]/process/route.ts` (`POST`): Re-triggers or checks background extraction task state for a document (`ownDocument`).

### `rtr/` — Right-to-Represent Agreements & OCR
- `rtr/route.ts` (`GET`, `POST`, `nodejs`, `maxDuration=60`): Lists or creates `rtr_documents` multipart uploads (`protectedRoute`, `candidateAccess`, `ensureOwnedCandidate`).
- `rtr/ocr/route.ts` (`POST`, `nodejs`, `maxDuration=60`): Extracts RTR dates, counterparties, and pay rates via AI/OCR (`getAIModel`, `readResume`).
- `rtr/[id]/route.ts` (`GET`, `PATCH`, `DELETE`): Reads, updates, or deletes an RTR record (`rtr_documents` with submission metadata fallback).
- `rtr/[id]/document/route.ts` (`GET`): Downloads the stored RTR document (`sanitizeRtrId`, `parseRtrMetadata`).

### `submissions/` — Portal & Merged Job Submissions
- `submissions/route.ts` (`GET`, `POST`, `PATCH`, `DELETE`): Lists merged `job_submissions` + `outside_jobs` and creates/updates/deletes owned submissions (`protectedRoute`, `appliedResumeSchema`, `parseRtrMetadata`).

### `tasks/` — Background Task Control
- `tasks/[id]/process/route.ts` (`POST`, `nodejs`, `maxDuration=60`): Manually executes a queued task with `withAIExecutionWindow` and `handleTask`.

### `v1/` — Canonical Versioned Auth & Candidate `v1/me/*` APIs
- **Auth (`v1/auth/`)**:
  - `v1/auth/extension/connect/route.ts` (`HEAD`, `GET`): Browser extension OAuth-style connect redirect minting an `extension_credentials` bearer token (`requireProfile`, `EXTENSION_CONNECT_PATH`, `checkRateLimit`).
  - `v1/auth/me/route.ts` (`OPTIONS`, `GET`): Bearer-only identity verification (`resolveV1UserId(..., { bearerOnly: true })`, `profileAccess`).
- **Autofill, Profile Save, Screening & Answer Bank (`v1/me/`)** (delegating to `src/lib/v1/me/*` unless noted):
  - `v1/me/profile/save/route.ts` (`OPTIONS`, `POST`, `PUT`, `nodejs`): Explicit manual candidate profile save & Supabase sync (`candidates`, `profiles`, `user_profiles`, `screening_answers`, `candidate_experience_atoms`) supporting Extension Bearer tokens, Supabase JWTs, and same-origin session cookies.
  - `v1/me/autofill-profile/route.ts` (`OPTIONS`, `GET`): Bearer-only canonical autofill payload merging `profiles`, `candidates`, and `screening_answers` (`baseCountry`, `resolveAutofillScreening`).
  - `v1/me/screening-answers/route.ts` (`GET`, `PUT`, `DELETE`, `nodejs`): Typed `screening_answers` CRUD (`src/lib/v1/me/screening-answers.ts`).
  - `v1/me/demographic-preferences/route.ts` (`OPTIONS`, `GET`, `PUT`, `DELETE`, `nodejs`): Isolated `demographic_preferences` CRUD (`src/lib/v1/me/demographic-preferences.ts`).
  - `v1/me/answer-bank/route.ts` (`OPTIONS`, `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `nodejs`): Reusable `screening_answer_bank` CRUD (`src/lib/v1/me/answer-bank.ts`).

### `webhooks/` — Async Worker & Submission Webhooks
- `webhooks/application-submitted/route.ts` (`OPTIONS`, `POST`, `nodejs`): Backward-compatibility alias re-exporting `applications/submission-events/route.ts`.
- `webhooks/process-task/route.ts` (`POST`, `nodejs`, `maxDuration=60`): `pg_net` webhook receiver; authenticates `WEBHOOK_SECRET`/`SUPABASE_WEBHOOK_SECRET` with `timingSafeEqual`, claims lease-guarded task, and dispatches `handleTask` (leaving AI tasks for the durable worker when server AI credentials are absent).
