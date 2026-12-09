# Daemon Product Telemetry Diagnostics

Scrubbed crash reports and opt-in CPU Profiles for the Daemon (ADR 0142, ENG-1386).

## Crash reports (`crashReports` tier)

- `scrubStack` / `buildCrashReport` verify and skip the full message before reading V8-style
  frames. With no verified boundary, no frames are sent. The Daemon build embeds a source manifest
  derived from its emitted sourcemaps, excluding untracked files and dependencies outside the
  checkout. Only exact locations from the manifest keep a package-relative file, position and
  identifier. A source run without the manifest treats every frame as opaque. The receiver validates
  named frames against the manifest published with that Release (maximum 64 frames per Report).
- Native crash signals record `tag: "crash-native-signal"` with empty `frames: []`. No minidumps.
- `createCrashSender` queues scrubbed reports privately in `telemetry/crashes.json` (mode 0600,
  7-day / 1 MiB cap, oldest dropped first), purges immediately when `crashReports` turns off, and
  posts C2-signed envelopes (`crashSigningBytes`) to `TELEMETRY_CRASH_UPLOAD_URL` reusing D2's
  `identityFiles` and `postTelemetry`.

## Opt-in CPU Profiles (`cpuProfiles` tier)

- Off on Stable by default, on on Nightly by default. No profile is captured when the tier is off
  or while notice is pending (`!consent.send`).
- Captures via `node:inspector` (`Profiler.enable`/`start`/`stop`, imported lazily) only when a
  performance budget (`turn-latency`, `workspace-switch`, `frame-budget`) is exceeded, capped at
  one capture per UTC day (persisted in `telemetry/profile-day`).
- `scrubCpuProfile` reduces Polaris URLs to `<package>/<relative-file>`, replaces third-party and
  user frames with `(external)`, strips extra fields (`deoptReason`), gzips (at most 16 MiB),
  signs `profileSigningBytes`, posts to `TELEMETRY_PROFILE_UPLOAD_URL`, and PUTs the exact gzip
  bytes and returned headers to the 120-second presigned R2 URL.
- `takeUploadedProfileId(hour)` yields the uploaded `ProfileId` only after the R2 PUT succeeds,
  for attachment to the hourly `TelemetryReport.cpuProfileId`.

## Wiring

`DaemonDiagnosticsLive` (exported from `lazy.ts`, re-exported from `index.ts`) is mounted in
`apps/daemon/src/transport/serve.ts` alongside `DaemonTelemetryLive` (attaching process crash hooks
and flushing queued crashes on the hourly schedule when telemetry is not locked off, without loading
`@noble/*` or `node:inspector` until a crash or opt-in profile capture runs). Remaining collector seams:

- Call `diagnostics.takeUploadedProfileId(hour)` when building an hourly `HourlyReportDraft`.
- Call `diagnostics.reportBudgetBreach({ metric, observedMs })` on Turn latency budget breaches.
- Call `diagnostics.reset()` when `telemetry.resetInstallationIds` rotates keys.
