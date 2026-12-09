# Desktop Product Telemetry Diagnostics

Scrubbed crash reports and opt-in CPU Profiles for the Desktop App main process (ADR 0142, ENG-1386).

## Wiring seams

- Pass `diagnostics.crashSink` into `crashRecorder(...)` in `apps/desktop/src/main/crashes/index.ts`.
- Attach `installDesktopCrashHooks(diagnostics)` in `apps/desktop/src/main/index.ts`.
- Call `diagnostics.updateConsent(resolveDesktopTelemetryConsent(...))` when `settings.productTelemetry`
  or `settings.appUpdateChannel` changes.
- Call `diagnostics.flushCrashes()` on the Client telemetry sender's hourly tick (passing `internetFetch`
  as `request` and U3's Client Installation ID store as `identity`).
- Call `diagnostics.reportBudgetBreach({ metric, observedMs })` when a Workspace switch, frame budget,
  or Turn latency exceeds budget, and attach `diagnostics.takeUploadedProfileId(hour)` to the hourly
  Client `TelemetryReport.cpuProfileId`.
- Never enable Electron minidumps (`crashReporter`) for Product Telemetry.
