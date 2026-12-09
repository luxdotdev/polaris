# The Desktop App's own Product Telemetry

The Desktop App reports on itself, apart from any Daemon (ADR 0142, ENG-1384). Its Reports have process kind `client` and their own Installation ID.

| File | What |
|---|---|
| `consent.ts` | The user's choice from main's settings file, resolved with `resolveConsent` (DO_NOT_TRACK, POLARIS_TELEMETRY=0, CI and unpackaged builds lock it off). Settings changes arrive through `productTelemetryChanged`. |
| `rollup.ts` | One bucket per active UTC hour: Workspace switch, long frames and dropped frames at the display rate, long tasks, main and renderer memory, startup, feature counters, Host count bucket. |
| `onboarding.ts` | The funnel (`installed`, first Host, Workspace, Agent Session, completed Turn, a return on a later UTC day). Each milestone fires once per install and stays pending until a Report carries it. Installs from before this log report no funnel. |
| `index.ts` | The reporter on `@polaris/telemetry/send`, D2's shared queue (7 days, 1 MiB) and signed sender. The only timer is the hourly flush, at the next hour plus up to 5 minutes of jitter. It isn't armed when consent is locked off. The rollup loads at the first renderer batch, the sender at the first tick or read, and `@noble` crypto only when keys are minted or a Report is signed (`loading.slow.test.ts`). A version that isn't a release version (C4's `AppVersion`) reports nothing. |
| `electron.ts` | Electron wiring. The identity's keys live in `SecureStorage` under `telemetry/installation`, which is the OS keychain through `safeStorage`. The queue, registration and funnel live in `<userData>/telemetry`. |

The renderer (`src/renderer/telemetry`) listens only while main collects. Long frames come from Chromium's `long-animation-frame` and `longtask` observers, so nothing runs per frame. It sends at most one batch a minute, and only when it has something new. An idle app adds no Report and no wakeup.

`POLARIS_DESKTOP_TELEMETRY_HOLD=1` works only in unpackaged scripts such as budgets. It lets a dev build collect and queue while held, and that build never sends anything.
