# Desktop Product Telemetry Diagnostics

Scrubbed crash reports and opt-in CPU Profiles for the Desktop App main process (ADR 0142, ENG-1386).

## Wiring

`wireDesktopTelemetry` composes `crashRecorder` (the local `crashes.log`, Developer Mode
Self-Trace crash spans, and the scrubbed Product Telemetry crash queue). Only sending crash consent
installs Node's `uncaughtExceptionMonitor`. It writes synchronously without changing Node's fatal
behavior. Product Telemetry doesn't use Electron minidumps (`crashReporter`).

Usage Metrics and Diagnostics share one Installation ID kept in `SecureStorage`, and its raised
registration proof (`registration-work.json`), so either can register it. Reset cancels
pending diagnostics work and removes `crashes.json`, `profile-day`, and the obsolete plaintext
identity file. The Desktop App also removes the obsolete file at startup.

A renderer batch can trigger CPU Profile capture on a measured Workspace switch or long frame,
independently of Usage Metrics. The shared hourly tick flushes crashes and links an uploaded Profile
ID to the next eligible Client Report. If there is no usage draft for that hour, it sends a
profile-only Report. The Profile ID is cleared only after the Report enters the queue.
