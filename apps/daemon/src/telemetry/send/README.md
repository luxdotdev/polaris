# Daemon Product Telemetry

`productTelemetry` is a user-only Host Setting. An enrolled Desktop App or a Linked Device can
write it through `settings.set` with `scope: "host"`. Each Host resolves it against its own build
and environment. It queues Usage Metrics while notice is pending but makes no network requests.
Hard overrides do not arm a timer.

Turning a tier off purges its data from the queued Reports and the last Report on disk at once,
and aborts an in-flight delivery; one already received by ingest cannot be withdrawn. Data of the
tiers still on stays queued. A Report left with nothing is dropped, and with every tier off the
queue file is deleted, as is one that can't be read. A failed purge is retried before anything
else is queued or sent, even if the tier is back on by then. A sender that hasn't loaded yet loads
to purge a queue left by an earlier run. Collected drafts leave memory only once the queue has
saved them. `packages/telemetry/src/send/delivery.tear.ts` models all of this.

The scoped Effect schedule wakes after the next UTC hour boundary, plus up to five minutes of
jitter, then no more than once an hour. It collects completed UTC hours, or at most one daily
heartbeat covering a completed UTC hour when there is no newer activity. Backoff and
`Retry-After` are checked on that same schedule, without a retry timer. Held and offline Reports
stay in the private, atomically replaced `telemetry/reports.json` for at most seven days, bounded
by 1 MiB on disk. The Daemon sends no more than 12 due Reports per tick, oldest first. A retryable
failure backs off that Report, not later hours. Registration failures and HTTP 429 still pause
the entire queue. Report backoff resets on Daemon restart; the ingest ledger still prevents re-writes.

On the same tick, before collecting, `servedModels.ts` refreshes the Model list polaris.lux.dev serves
if it is over a day old and Usage Metrics may be sent (ADR 0172). The list is kept in
`telemetry/models.json`. The collector folds by it after this build's catalogue, and a failed fetch
keeps the last list.

Installation keys are saved separately with mode 0600. Whichever sender uploads first (Reports,
crash reports or CPU Profiles) registers the Installation ID and persists the acknowledgement.
When ingest asks for a raised proof-of-work, they share its bounded solve and its saved progress in
`telemetry/registration-work.json`. A server `not_registered` response
invalidates that acknowledgement. Reset rotates the keys and discards queued Reports; it does not
send anything by itself. Linked Devices see a placeholder for `installationId` in `lastReport`;
local Clients see the exact Report body. Neither preview includes signing keys or signatures.

## Collector wiring

`DaemonTelemetryLive` loads the `DaemonTelemetrySource` only when the Host isn't locked off.
The layer is ready to start collection synchronously on a Host Setting change. Its
`collect(now, consent)` supplies `HourlyReportDraft[]` for completed UTC hours, without an Installation ID.
Return no drafts when there was no activity; the sender supplies the heartbeat in that case.
The optional `consentChanged` callback runs on initial consent and on Host Setting changes: use it
to stop the collector and discard in-memory drafts when consent is withdrawn. Nothing on a Turn
waits for signing, disk queue drainage or ingest.
