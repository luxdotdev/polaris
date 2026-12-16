# @polaris/feedback

Feedback wire contract, Crash Signature fingerprinting, classification types, R2 record schema and `FeedbackSender` boundary shared by the Desktop App, Mobile App, ingest route (`POST /api/feedback/v1`), classification workflow, weekly digest and admin page ([ADR 0148](../../docs/adr/0148-feedback-is-identified-separate-from-telemetry-and-reaches-agents-through-a-human.md), ENG-1674).

Pure TypeScript + Effect 4 + `@noble/hashes` + standard Web APIs (Hermes-safe; no Node APIs).

## Privacy invariant

Feedback is separate from Product Telemetry (ADR 0142). No schema in this package declares or accepts an Installation ID; strict decoders (`onExcessProperty: "error"`) reject `installationId` at every nesting level. Anonymous Feedback carries `{ kind: "anonymous" }` with zero identity fields. Only a Crash Signature links Feedback to Diagnostics.

## Wire route: `POST /api/feedback/v1`

Base origin: `https://polaris.lux.dev` (`FEEDBACK_INGEST_URL`). Bodies are strict UTF-8 JSON capped at `FEEDBACK_MAX_REQUEST_BYTES` (32 KiB).

- **Rate limits:** 5/hour per IP (`FEEDBACK_ANONYMOUS_RATE_LIMIT_PER_HOUR`), or 20/hour when signed as an Account (`FEEDBACK_ACCOUNT_RATE_LIMIT_PER_HOUR`).
- **Proof-of-work:** Reuses `@polaris/telemetry`'s SHA3-256 proof-of-work (`FEEDBACK_POW_DIFFICULTY_BITS = 17`) over `UTF8("polaris.feedback.pow.v1\0") || UTF8(canonicalJson(requestWithoutPow))`.
- **Success (`202 Accepted`):** `FeedbackAccepted` (`{ id: FeedbackId }`) once persisted and handed to the Vercel Workflow.
- **Errors (`4xx`/`5xx`):** `FeedbackErrorBody`, matching `apps/site`'s `{ code, error, fix, docs? }` envelope with typed `code`:
  - `rate_limited` (`429`, `retryAfterSeconds`, plus `Retry-After` header)
  - `too_long` (`413` / `400`, `maxLength`)
  - `bad_proof` (`400` / `428`, optional `requiredDifficultyBits`)
  - `invalid` (`400`, optional `field`)
  - `unavailable` (`503`, optional `retryAfterSeconds`)

## Modules and Schemas

- `src/constants.ts` — `FEEDBACK_SCHEMA_VERSION`, `FEEDBACK_INGEST_URL`, text bounds (`1..4000`), request/diagnostics size caps, per-hour rate limits, R2 retention windows (180 days for Feedback, 30 days for diagnostics bundles), crash prompt cooldown (7 days), and PoW constants.
- `src/schema.ts` — Wire schemas and strict decoders for `POST /api/feedback/v1`:
  - `FeedbackRequest` — `schemaVersion`, `text` (`FeedbackText`, 1..4000 non-blank chars), `sender` (`FeedbackSenderIdentity`: `{ kind: "anonymous" }` or `{ kind: "account", statement: AccountStatementJwt }`), `context` (`FeedbackContext`: `appVersion`, `channel`, `client`, `os`, `arch`, `performanceClass`, `view`), optional `crashSignature` (`CrashSignature`), optional `diagnostics` (`DiagnosticsBundleRef`), `submittedAt` (`IsoTimestamp`), and `pow` (`FeedbackProofOfWork`, re-exported from `@polaris/telemetry`'s `InstallationProofOfWork`).
  - `DiagnosticsBundle` — scrubbed opt-in payload (`schemaVersion`, `logTail`, `recentCrashSignatures`) stored in R2 for 30 days.
  - `FeedbackAccepted`, `FeedbackErrorCode`, `FeedbackErrorBody`, `FeedbackWireResponse` — HTTP response schemas.
  - `FeedbackRateLimitedError`, `FeedbackTooLongError`, `FeedbackBadProofError`, `FeedbackInvalidError`, `FeedbackUnavailableError`, `FeedbackError`, `FeedbackResponse`, and `feedbackErrorFromBody` — Effect 4 `Schema.TaggedError` types.
- `src/pow.ts` — `feedbackPowInput`, `solveFeedbackProofOfWork`, `verifyFeedbackProofOfWork` wrapping `@polaris/telemetry/identity`'s `solveProofOfWork` and `verifyProofOfWork` with domain separation and canonical payload binding.
- `src/crashSignature.ts` — `CrashSignature` (128-bit lowercase hex branded string), `NormalizedCrashFrame`, `extractPolarisFrames`, `crashSignatureFromStack`, `crashSignatureFromFrames` (interoperable with `@polaris/telemetry`'s `CrashReport.frames`), and `formatCrashSignature` (`XXXX·XXXX`, e.g. `7F3A·C21E`). Strips host paths, home directories, user names, line/column numbers, memory addresses, bundle hashes, error messages, consecutive recursion and third-party frames.
- `src/classification.ts` — `FeedbackKind` (`Bug`, `Crash`, `Request`, `UX`, `Performance`, `Praise`, `Other`), `FeedbackSeverity` (reused from `@polaris/protocol`'s `Severity`), `EngAreaLabel`, `FeedbackClassification` (Jev output), `FeedbackIssueDraft` (Muse Ember title & summary), `isIssueFilingKind`, and `shouldFileLinearIssue`.
- `src/record.ts` — `FeedbackRecord` (R2 JSON schema read by the weekly digest and telemetry-admin feedback page), `StoredFeedbackSender` (verified Account snapshot without raw JWT, or `{ kind: "anonymous" }`), `StoredDiagnosticsRef`, `FeedbackLinearLink`, `FeedbackRecordStatus`, date-partitioned R2 key helpers (`feedbackRecordR2Key`, `feedbackDiagnosticsR2Key`, `feedbackAccountIndexR2Key`), and retention expiry helpers (`feedbackRecordExpiresAt`, `feedbackDiagnosticsExpiresAt`).
- `src/sender.ts` — `FeedbackSender` interface (`send(request) -> Effect<FeedbackAccepted, FeedbackError>`) and `FeedbackSenderService` (`Context.Service` tag), with no implementation.

## Commands

```sh
bun run --cwd packages/feedback typecheck
bun run --cwd packages/feedback test
```
