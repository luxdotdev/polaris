# In dev, the Desktop App runs its own Daemon, apart from the real one

`bun run --cwd apps/desktop dev` connects the local Host to `~/.polaris/daemon.sock` when a Daemon answers there. When none does, it starts one from source (`bun apps/daemon/src/main.ts serve --foreground`) as its own child, with `POLARIS_HOME=$TMPDIR/polaris-desktop-dev` and `POLARIS_BENCH_HARNESS=1`, and stops it when the app quits. `POLARIS_DESKTOP_DAEMON=dev|system` forces either. Packaged builds never start a Daemon: they connect to the installed user service (or report its Connection State).

A development build may connect to the system Daemon but never installs, upgrades or restarts it (ENG-1077). That is `bun run dev`, and any app that isn't packaged (`electron .`): `resolveLocalDaemon` gives the system Daemon no `installedHome`, so no channel exists to act on it, in the background or when the user asks. Settings → Hosts says so in place of Restart daemon, Start daemon and Upgrade. A packaged app still manages this Mac's Daemon, whatever version it carries (ADR 0041).

## Why

- A dev Daemon in the real `~/.polaris` would write bench sessions into the user's real event log, and a later real Daemon would recover them.
- The scripted bench Harness spends no tokens, so the proof screen's "Start proof session" can run on every launch; it is offered only when the local Daemon runs it (`HostView.proofHarness`).
- `dev` used to adopt the running system Daemon, upgrade it to the checkout's build and restart it, which ended every Agent Session on the Host.
- Owning the child keeps the machine clean: no orphaned Daemon after the app exits.

## Considered Options

- **Always start a dev Daemon in `~/.polaris`.** Rejected: pollutes real state, and clashes with the installed user service's lock.
- **Never start one; require `bun run --cwd apps/daemon dev`.** Workable, but every dev launch then needs a second terminal, and the real Harnesses would run.

## Consequences

- When the system Daemon speaks an older protocol than the checkout, `dev` can't connect to it: upgrade it from the installed app, or run with `POLARIS_DESKTOP_DAEMON=dev`.
- Smoke tests and benchmarks point the app at any socket with `POLARIS_DESKTOP_LOCAL_SOCKET` (plus `POLARIS_DESKTOP_BENCH_HARNESS=1` when it runs the bench Harness).
- The dev Daemon's state survives app restarts (same temp home) until the OS clears `$TMPDIR`.
