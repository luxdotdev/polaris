# Daemon Product Telemetry Diagnostics

Scrubbed crash reports and opt-in CPU Profiles for the Daemon (ADR 0142, ENG-1386).

## Crash reports (`crashReports` tier)

- `scrubStack` / `buildCrashReport` verify and skip the full message before reading V8-style
  frames. With no verified boundary, no frames are sent. The Daemon build embeds a source manifest
  derived from its emitted sourcemaps, excluding untracked files and dependencies outside the
  checkout. Only exact locations from the manifest keep a package-relative file, position and
  identifier. A source run without the embedded list treats every frame as opaque. Ingest validates
  frame shape (maximum 64 frames per Report).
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
- A successful R2 PUT leaves a pending pointer. Once its UTC hour is over, the sender attaches it to
  that hour's Report and clears it after the Report is saved in the queue. A pointer older than the
  queue's seven days is dropped. With Usage Metrics off, the Report carries no Usage
  Metrics, just the pointer and required metadata.

Budgets and their thresholds are `@polaris/telemetry/profileBudget`, shared with the Desktop App.

## Wiring

`daemonTelemetryWithDiagnostics` mounts both services with one Installation ID and one scoped
hourly clock. The clock cancels its sleep when the enabled tiers have no hourly work. Fatal JS
errors are queued synchronously from `uncaughtExceptionMonitor` while crash reports can be sent;
the Daemon never installs an exception or rejection handler that changes Bun's fatal policy.

Separately, `../recentCrashes.ts` listens for fatal errors even with Diagnostics off (ADR 0150).
It keeps only the last four Crash Signatures and times in `recent-crashes.json` under the Polaris
home, not the upload queue. The next Daemon includes entries less than a week old in the owner's
`hello` so the Desktop App can offer Feedback. Neither frames nor error messages go on the wire.

Only live, measured Turn request-to-first-token breaches trigger a Daemon CPU Profile. Resetting
the Installation ID aborts in-flight Diagnostics and removes the crash queue and profile-day file.
