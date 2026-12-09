# Product Telemetry ingest (ENG-1387, ADR 0142)

All paths in this table are POST under `/api/telemetry/v1`. Bodies are strict UTF-8 JSON. The wire schemas and signing helpers are in `@polaris/telemetry`.

| Path | Body | Success |
| --- | --- | --- |
| `/register` | `InstallationIdentityPublic` | `204`, including an unchanged registration |
| `/reports` | `SignedTelemetryEnvelope` (64 KiB) | `204`, including a previously confirmed identical Report |
| `/crashes` | `SignedCrashReport` (64 KiB), signed with `sign(crashSigningBytes(report), identity)` | `204`, including a previously confirmed identical crash stack |
| `/profiles` | `ProfileUpload` (8 KiB), signed with `sign(profileSigningBytes(request), identity)` | `200` with `{ url, headers }` for one gzip PUT |

Errors use the site's `{ error, code, fix, docs }` envelope. Register and retry on `401 not_registered`; other `401`s mean verification failed. `429` and `503` include `Retry-After`. Never change a Report body after submitting it. A conflicting Report for the same Installation ID, hour and process gets `409`.

The site uses its existing shared Upstash Redis instead of an append-only Axiom dataset for registration: permanent `SET NX` pins each hybrid key pair, including across Vercel instances. There is no memory fallback. The limiter reads only Vercel's source header, uses per-route, per-minute HMAC keys (IPv6 `/64`), and discards the raw source; Redis retains only short-lived counters. The routes don't emit request logs or propagate provider errors. Use a non-evicting Redis store and monitor its capacity: both pins and the idempotency ledger are security state.

A reservation spans the complete possible replay window (up to 365 days for Reports because a seed can be that old; eight days for crash stacks). A confirmed Axiom write commits the reservation; explicit refusal releases it. An ambiguous result leaves it pending and returns `503` rather than acknowledging a lost Report or writing a duplicate. For repair, check the stable `reportId` in Axiom before changing the reservation. Reads and writes do not store request envelopes, signatures or IPs. Exact retries check the ledger without looking up the Release. The Daemon backs off a pending Report independently, allowing unrelated hours to drain.

A permanent Redis set records published Stable and Nightly versions (by channel) from every page of the GitHub Releases API. New versions are discovered on a miss and by the hourly refresh at `GET /api/telemetry/refresh-releases`. Removal from GitHub does not remove admission, and GitHub failures do not affect versions already recorded; unknown versions get a retryable `503` until a full refresh can verify them. Drafts and mismatched channels are not added. A Nightly published and pruned before any successful observation (for example, during a week-long refresh outage) cannot be recovered from the live feed.

The CPU Profile request binds the ID, compressed byte count, SHA-256 and expiry to both signatures. The URL expires in at most 120 seconds and before the next UTC day. In the final UTC second, the route returns `429 profile_day_ending` with `Retry-After: 1` without reserving a slot. It signs the exact length, `application/gzip`, the digest metadata, and `If-None-Match: *`, limiting writes to creation of one object under `<installationId>/<profileId>` per Installation ID per UTC day. The same object and metadata may be retried. [R2 lists SHA-256 as composite only](https://developers.cloudflare.com/r2/api/s3/api/#checksum-types), not a full-object checksum for a single PUT: the signed metadata does not independently verify the bytes. Verify SHA-256 before consuming a Profile. The Daemon scrubs and compresses it before uploading; the ingest route does not read the gzip payload. Include `cpuProfileId` in an hourly Report only after successful PUT; the Report is the Axiom pointer.

## Production activation

1. In Vercel's `doellsoftware/polaris` project, install a [Firewall rate-limit rule](https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting) for POSTs whose path starts with `/api/telemetry/v1/`: count by IP over 60 seconds, limit 300, action `429`, not Log. Keep the application limiter as a backstop (register 60, reports 240, crashes 60, profiles 15 per source/minute, plus 6,000/minute globally). Review Vercel access logs and drains independently of the application before enabling this route; don't export incoming headers or request bodies.
2. Verify the site's shared `KV_REST_API_URL` / `KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_*`). Use a distinct Redis database for any enabled Preview or test deployment. Set a dedicated `CRON_SECRET` in Production to authorize the Vercel cron, and optionally a read-only `GITHUB_TOKEN` for higher GitHub API quotas. Deploy and confirm a successful refresh before enabling ingest; the refresh runs independently of the ingest gate.
3. Create the [Axiom](https://axiom.co/docs/restapi/endpoints/ingestToDataset) event datasets `telemetry-reports` (90 days of raw rows) and `telemetry-crashes` (30 days of stacks). Before the 90-day expiry, persist daily aggregates without Installation IDs; the ingest function doesn't run retention or aggregation jobs. Create a dedicated API token scoped to ingest on only those two datasets. Set `TELEMETRY_AXIOM_INGEST_TOKEN` as a sensitive Production variable. Set `TELEMETRY_AXIOM_REGION` if using `eu-central-1` (defaults to `us-east-1`). The query token must remain separate. If seeding, set `TELEMETRY_SEED_INSTALLATION_IDS` to the comma-separated, dedicated seed IDs; it defaults to empty.
4. Create a new private [R2 bucket](https://developers.cloudflare.com/r2/buckets/object-lifecycles/) dedicated to CPU Profiles. Apply the adjacent `r2-lifecycle.json` only to that new bucket; the lifecycle replace command replaces all current rules. Confirm the 30-day object expiration and seven-day multipart abort rules with `cf r2 buckets lifecycle get <bucket>`. Issue Object Read & Write credentials scoped to that bucket only. Set `TELEMETRY_R2_ACCOUNT_ID`, `TELEMETRY_R2_BUCKET`, and the sensitive `TELEMETRY_R2_ACCESS_KEY_ID` and `TELEMETRY_R2_SECRET_ACCESS_KEY` in Production. Don't enable public access.
5. Use `request_secret` for credentials; pass the delivered file on stdin to `vercel env add <NAME> production --sensitive --scope doellsoftware --project polaris --yes --non-interactive`. Do not print secret files or use `--value`. Once the per-provider configuration and retention are confirmed, set `TELEMETRY_INGEST_ENABLED=1` and deploy. Until then the endpoints return `503`; a missing vendor configuration also disables writes to that vendor.
6. Before enabling clients, use a synthetic signed installation and verify WAF rejection, one Axiom row for two identical submissions, dataset retention, a signed R2 PUT, rejection of a changed length/type, and the R2 expiration header. Never use a real CPU Profile or a real crash stack for the smoke test.

## Redis integration test

`store.slow.test.ts` is opt-in and runs the production Lua through the Upstash adapter against
an isolated Redis 7 instance (not Upstash itself). With Docker, from the repository root:

```sh
redis=$(docker run --rm -d -p 127.0.0.1::6379 redis:7-alpine redis-server --save '' --appendonly no)
trap 'docker stop "$redis" >/dev/null' EXIT
endpoint=$(docker port "$redis" 6379/tcp)
(cd apps/site && POLARIS_TEST_TELEMETRY_REDIS_URL="redis://$endpoint" bun test lib app)
```
