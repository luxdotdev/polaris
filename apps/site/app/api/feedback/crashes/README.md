# Daily Crash Signature cron (ENG-1674, ADR 0145)

`GET /api/feedback/crashes` runs once a day via Vercel Cron (`23 2 * * *` in `apps/site/vercel.json`) and reconciles the previous complete UTC day's anonymous Diagnostics crash counts from Axiom (`telemetry-crashes`) with Linear `ENG` issues.

- **Auth:** Constant-time check on `Authorization: Bearer <CRON_SECRET>` returning `404` when unset or invalid (matching `/api/telemetry/refresh-releases`). Missing backend config or upstream failures return `503` without echoing provider errors.
- **Anonymity:** Installation IDs and report IDs stay inside Axiom `summarize` stages to count distinct Hosts and crashes. Neither leaves Axiom, and no Account or Host identifier is written to Linear.
- **Branches:**
  - **Open:** A new Crash Signature observed in a published Release opens an `ENG` Triage issue with `Crash Signature: <hex>` on line 1 (shared with Feedback dedupe), priority from distinct affected Hosts (`>=25` Urgent, `>=5` High, `>=2` Medium, `1` Low), and the `Crash` label (plus `Daemon`/`Desktop`/`Mobile` when unambiguous and present in ENG).
  - **Daily comment:** An open canonical issue receives at most one comment per UTC day with counts and version breakdown (idempotent via day-heading check and deterministic comment UUID).
  - **Regression reopen:** A closed canonical issue whose Crash Signature reappears in a strictly newer published Release reopens into `ENG` Triage, appends the `Regression` label (must exist in ENG), upgrades priority if more urgent, and posts the daily regression comment. Tail crashes on already-seen or older versions are skipped.
- **Required env:** `CRON_SECRET`, `TELEMETRY_AXIOM_QUERY_TOKEN` (plus optional `TELEMETRY_AXIOM_CRASH_DATASET`, `AXIOM_QUERY_DOMAIN`, `AXIOM_ORG_ID`), `FEEDBACK_LINEAR_CLIENT_ID`, `FEEDBACK_LINEAR_CLIENT_SECRET`, and Upstash Redis (`KV_REST_API_URL`/`KV_REST_API_TOKEN` or `UPSTASH_REDIS_REST_*`, plus optional `GITHUB_TOKEN`) for Release verification.
