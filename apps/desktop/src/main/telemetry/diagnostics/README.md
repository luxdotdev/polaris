# Desktop Product Telemetry Diagnostics

Scrubbed crash reports and opt-in CPU Profiles for the Desktop App main process (ADR 0142, ENG-1386).

## Wiring

`wireDiagnostics` (`electron.ts`) is mounted in `apps/desktop/src/main/index.ts`, composing
`crashRecorder` (`crashes.log`, Developer Mode Self-Trace crash spans, and `diagnostics.crashSink`),
installing main-process crash hooks, syncing consent on `updateSettings`, and disposing on
`will-quit`. Remaining Client telemetry seams for U3:

- Share U3's Client Installation ID store via `identity` if unifying with Client hourly Reports.
- Call `diagnostics.reportBudgetBreach({ metric, observedMs })` on Workspace switch, frame budget,
  or Turn latency breaches, and attach `diagnostics.takeUploadedProfileId(hour)` to the hourly
  Client `TelemetryReport.cpuProfileId`.
- Never enable Electron minidumps (`crashReporter`) for Product Telemetry.
