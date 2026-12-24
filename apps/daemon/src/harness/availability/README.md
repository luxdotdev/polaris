# Harness availability

Tells Clients, per Host, whether each catalogue Harness is usable (ENG-201, decisions ENG-199 Q9, ADR 0001). Capability `harness.availability`.

| File | Role |
|---|---|
| `probe.ts` | `probeHarness(entry, env)`: one Harness. `harnessBinary` finds the binary (`POLARIS_CLAUDE` / `POLARIS_CODEX` / `POLARIS_OPENCODE` / `POLARIS_ANTIGRAVITY` / `POLARIS_COPILOT` / `POLARIS_CURSOR` / `POLARIS_FX` / `POLARIS_MUSE`, else absolute PATH entries), at probe time, so a Harness installed after the Daemon started is found. PATH is the user's: `polaris serve` merges their interactive login shell's PATH (and `~/.local/bin`, `~/.bun/bin`, …) into its own at start (`service/userPath.ts`), since launchd, systemd and `ssh host cmd` all start it bare. |
| `Availability.ts` | The `Availability` service: the cached `HostHarnesses` report and its changes. `createProbeRuns` runs one probe at a time, shared by every ask, with or without the usage checks (model: `probeRuns.tear.ts`). Its layer also provides `HarnessSignIn` (below). |
| `AvailabilityRpcs.ts` | `harness.availability` and `harness.watchAvailability` share one user-access check. Without user access, they only read the cache, which starts with every Harness `unknown`. A watch also receives later reports without requesting probes. Both omit sign-in commands without user access. |

## Statuses

<!-- Status order and sign-in argv from stageHarnessProbe in probe.ts -->

Checked in this order, stopping at the first that applies:

1. **`unsupported`**: the Harness has no build for this Host's platform, so nothing is run and no install is offered; `detail` says so. Only a Client that announces `harness.unsupported-status` gets it. `AvailabilityRpcs.ts` answers the others with `not-installed` and the same `detail` (ENG-1787).
2. **`not-installed`**: no binary. `signInArgv` is null; Clients can show the catalogue's `setup.install` line and link `setup.docsUrl` when there is a guide. Polaris never installs a Harness.
3. **`unknown`**: `<binary> --version` failed or did not report a recognized version. `detail` gives a fixed reason, such as a timeout, an exit code, or unrecognized version output. It never includes the CLI’s stderr.
4. **`outdated`**: the version is below the catalogue entry's `minVersion`. Each Harness accepts only its known, bounded version format; Cursor CLI reports the date without its build hash. Sign-in isn't checked: an old binary may not have the status command.
5. **`needs-sign-in`** / **`ready`** / **`unknown`**, from the Harness's own status command (below). Claude Code and Codex may also report a known plan or provider classification; raw sign-in labels never leave the probe.

`signInArgv` is the catalogue's `setup.signInCommand` with the binary the Daemon found as `argv[0]`, for `terminal.open` on the Host. That matters under launchd / systemd, whose PATH often lacks nvm or Homebrew. Polaris never signs in for the user; the Harness does, in its own terminal. Once that terminal exits, a Client asks `harness.availability` with `refresh: true`.

## A sign-in a provider refused (ENG-1153)

A status command only says whether credentials are on disk: `codex login status` says signed in with a token its provider no longer takes. So the Turns say too. A driver sets `signInRefused` on a failed `TurnEnded` when its provider refused the sign-in (Codex: `codexErrorInfo` `unauthorized` or any variant with `httpStatusCode` 401, `../codex/signIn.ts`; Claude Code: an assistant message with `error: "authentication_failed"`, `../claude/usageLimit.ts`). The registry taps every session's events (`../signIn.ts`) into `HarnessSignIn`:

- **Refused:** the Harness shows `needs-sign-in` (detail `SIGN_IN_REFUSED`) even while its status command says ready, and that Harness alone is probed again. A refusal of a Harness already refused probes nothing, and refusals probe one Harness at most once per `REFUSAL_PROBE_COOLDOWN` (30 s), checked against the clock when a refusal arrives, so no timer runs: a burst of failing workers costs one probe.
- **A Turn completed:** the refusal is forgotten; if the Harness's own status command last said `needs-sign-in`, that Harness is probed once more. A Turn that completes while all is well probes nothing.
- **`harness.availability` with `refresh: true`** (a Client's refresh once a sign-in terminal exits) is cache-only without user access. With user access it forgets refusals and joins the in-flight probe or starts a full probe at most once per minute. A full probe still publishes before the agy usage check completes.

Polaris starts no process to recover: Claude Code reads its sign-in at each session's start, and Codex's shared app-server re-reads `auth.json` when a request gets a 401, so a `codex login` reaches it without restarting the Daemon or the app-server.

## Versions: a tested version and a soft floor

Each catalogue entry has a `testedVersion`, the one its driver was built and tested against, and a `minVersion`, the oldest it works with. A version below `minVersion` is `outdated`. One at or above it but below `testedVersion` gets its status as usual (usually `ready`) with `olderThanTested` set to the tested version, which Clients show as a quiet "older than tested (2.1.283)" caption, never a signal colour or an update action (DESIGN.md, Settings S1). Polaris never updates a Harness.

| Harness | `testedVersion` | `minVersion` | What was checked |
|---|---|---|---|
| Claude Code | `2.1.283`, the `claudeCodeVersion` the pinned Agent SDK (0.3.283) is built for | `2.1.0` | The SDK checks no CLI version. The flags our options make it pass (`--output-format`, `--input-format`, `--verbose`, `--effort`, `--model`, `--permission-prompt-tool`, `--resume`, `--setting-sources`, `--permission-mode`, `--allow-dangerously-skip-permissions`, `--include-partial-messages`, `--add-dir`; for listing Models `--strict-mcp-config`, `--no-session-persistence`, `--settings`) are all in `claude --help` of 2.1.272 (the oldest on a real Host), and so are the control requests (`initialize` with `forwardSubagentText`, `set_model`, `set_permission_mode`, `apply_flag_settings`) and messages (`task_started`, `task_notification`, `user_message_uuids`) we use. Nothing was checked below 2.1.272; 2.1.0 is the same minor. If an older one refuses `apply_flag_settings`, the Turn still runs on the effort the query had (`ClaudeDriver.ts`, `tryControl`); a refused `set_model` fails the Turn before its prompt is sent, so it never runs on a Model the user didn't pick (`claude/mythos.ts`, `switchModel`, ENG-1084). |
| Codex | `0.158.0`, the codex-cli the app-server bindings in `../codex/generated/` came from | `0.154.0` | The app-server's params (the JSON schemas `codex app-server generate-json-schema` writes) allow unknown fields, so an older one ignores the newer optional ones. An enum value it doesn't know (`approvalsReviewer: "auto_review"`) is refused with "invalid params": then `thread/start`, `thread/resume` and `turn/start` are sent once more without `approvalsReviewer` (approvals go to the user), `effort` and `excludeTurns` (`../codex/compat.ts`). `model/list` failing leaves the Model list unavailable; Subagents need multi-agent items, which an older one simply doesn't send. |
| OpenCode | `2.4.3`, the opencode the server types in `../opencode/generated/` came from | `2.4.3` | The driver speaks OpenCode 2's `/api` only (ADR 0118), so an OpenCode 1 is `outdated`. |
| Antigravity CLI, Copilot CLI | `1.5.21`, `1.0.89` (measured) | see `../acp/README.md` | Their floors are the ACP features they need. |
| fx | `0.0.18` (measured) | `0.0.18` | Tested with the ACP startup flags, Model listing and terminal resume. |
| Muse Code | `1.4.28` (measured) | `1.4.28` | Tested with startup MCP settings, ACP modes and Model listing. |
| Cursor CLI | `2026.12.01` (measured, build `2cce722`) | `2026.12.01` | The only build checked; its ACP surface (modes, MCP naming) is undocumented, so older ones aren't assumed. |

## Detecting sign-in without credentials

Each Harness reports its own sign-in state. Polaris never opens, reads or parses a credential file, the keychain or a token. Where needed, it checks whether the Harness's config directory exists (a `stat`). It keeps the readiness state and, when supported, the sign-in kind. The fx and Antigravity CLI probes never forward or log raw status output.

| Harness | Command | Reading | Chosen over |
|---|---|---|---|
| Claude Code | `claude auth status --json` | `{"loggedIn": bool, …}`, exit 1 when signed out. Only `loggedIn` is decoded. Unparseable output → `unknown`. | The Agent SDK's `accountInfo()`: it needs a live `query()`, which starts a session and imports the SDK (ENG-196). |
| OpenCode | none | Installed is `ready`: OpenCode's free models (OpenCode Zen) work without any provider. `signInArgv` is `opencode auth login`, for connecting a provider. | `opencode providers list`: nothing to decide from it, since zero providers is still usable, and it reads OpenCode's credential store. |
| Codex | `codex login status` | Exit 0 when signed in; exit 1 with `Not logged in` on stderr when not; anything else → `unknown`. | app-server `account/read`: it needs the app-server, which starts a long-lived process and loads the Codex bindings. |
| Cursor CLI | `cursor-agent status` | "Logged in as …" (exit 0) is `ready`, "Not logged in" (also exit 0) `needs-sign-in`, else `unknown`; the email is never kept. Not run where its config directory (`$CURSOR_CONFIG_DIR`, else `~/.cursor`) doesn't exist. | ACP `session/new`. |
| Antigravity CLI | `agy usage --json` | Exit 0 with `{"status":"SUCCESS"}` → `ready`. Exit 1 with empty stdout and the exact sign-in message on stderr → `needs-sign-in`. Anything else → `unknown`. Skipped when `~/.gemini/antigravity-cli` is absent (`needs-sign-in`). | ACP `session/new`, which starts an agent session. |
| fx | `fx status --json` | On exit 0, a nonempty `connected_providers` list → `ready`; an empty list or the measured `auth: "missing"` with the list absent → `needs-sign-in`. Anything else → `unknown`. Availability sends the list as `connectedProviders` only if all entries validate (at most 16 ids, each `codex`, `gateway` or `grok`); otherwise null. No account or auth text is sent. | Starting the ACP agent to check credentials. |
| Muse Code | `muse usage` | Exit 0 with a Muse Code tier line → `ready`; exit 1 with the exact not-logged-in message → `needs-sign-in`; otherwise `unknown`. No tier or usage numbers are kept. | Starting the ACP agent to check credentials. |
| GitHub Copilot CLI (ACP) | none | Without its config directory the Harness has never run here (`needs-sign-in`); otherwise `unknown`, and an `open` that isn't signed in fails with the sign-in hint. See `../acp/README.md`. | ACP `session/new`, which starts an agent session. |

Side effects, measured on macOS with Claude Code 2.1.284 and codex-cli 0.158.0:

- On a Host where each has run before, `--version` and both status commands leave `~/.claude.json` untouched (same mtime) and `~/.codex` unchanged (same number of `tmp/arg0` entries; Codex reuses them).
- **Claude on a Host where it never ran:** `claude auth status` creates `~/.claude.json` and a backup under `~/.claude/backups/`. So when the config file (`$CLAUDE_CONFIG_DIR/.claude.json`, else `~/.claude.json`) doesn't exist, the probe skips the command and reports `needs-sign-in` ("Claude Code hasn't been run on this host yet"). A user signed in only through `ANTHROPIC_API_KEY` who has never run `claude` is therefore shown as needing sign-in; running the sign-in argv fixes that.
- **Codex on a Host where it never ran:** any `codex` invocation, `--version` included, creates `~/.codex/tmp/arg0/…` (helper links). With `CODEX_HOME` set explicitly to a directory that doesn't exist, Codex warns and creates nothing. So every probe command gets `CODEX_HOME` explicitly (the user's, else `~/.codex`), and when that directory doesn't exist `codex login status` is skipped and the Harness reports `needs-sign-in`.
- **OpenCode**: any `opencode` invocation, `--version` included, creates its XDG directories (`~/.config/opencode`, `~/.local/share/opencode`, …). So `--version` runs with `XDG_DATA_HOME`, `XDG_CONFIG_HOME`, `XDG_STATE_HOME` and `XDG_CACHE_HOME` under a fresh private directory in `$TMPDIR`, removed afterwards (a fixed name there could be created first by another user, V-27), and nothing else runs.
- Claude probes also run with `DISABLE_AUTOUPDATER=1` and `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, so a probe never starts an update or phones home.
- **Antigravity CLI:** `agy --version` writes nothing, even in an empty home (1.5.21). On macOS, `agy usage --json` (1.5.25) took 2.61 s signed in and exceeded 5 s with outbound networking denied by `sandbox-exec`. Before/after metadata under `~/.gemini/antigravity-cli` showed one file added and 12 changed, including cache, logs, SQLite, and updater metadata. In an empty temporary home it exited in 276 ms with `Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.` on stderr and created 62 files under `.gemini`. The config-directory guard avoids creating those files on a fresh Host.
- **Copilot CLI:** `--version` unpacks its package cache into `~/Library/Caches/copilot`, as every start does (1.0.89).
- **fx:** `--version` leaves `$FX_HOME` (default `~/.fx`) untouched. On macOS, `fx status --json` (0.0.18) took 111 ms signed in; it still reported the same provider count with outbound networking denied (77 ms). The plain run changed metadata on `auth.lock` only. With a temporary home it reported `auth: "missing"` in 68–73 ms, creating `auth.lock` only if `$FX_HOME` already existed.
- **Muse Code on Windows:** Muse ships only macOS and Linux builds, so a Windows Host reports `unsupported` with "Muse Code isn't supported on Windows hosts." and runs nothing (ENG-1422, ENG-1787).
- **Muse Code:** `--version` leaves `$XDG_CONFIG_HOME/muse` (default `~/.config/muse`) untouched. The probe disables the launcher’s background updates and automatic login.
- **Cursor CLI:** `--version` writes `~/.cursor/cli-config.json`, so it runs with `CURSOR_CONFIG_DIR` on an empty scratch directory; both commands also write its compile cache under `~/Library/Caches/cursor-compile-cache`, as every start does. `status` leaves `cli-config.json` unchanged. Measured with 2026.12.01-2cce722.

## Probe subprocesses

<!-- Probe subprocess environment, output, and cleanup in probe.ts -->

- Commands run in the user's home directory with stdin closed, a 5 s timeout, and a 64 KiB cap on each output stream. A timeout or overflow is `unknown`; partial output is discarded.
- The child environment contains only PATH (absolute entries), home, user, locale, temporary directories, standard XDG locations, Windows startup variables, and the selected Harness's config and no-update settings. For fx this includes [`FX_HOME`](https://fx.sh/docs/configure-fx/configuration); agy uses its home under `~/.gemini/antigravity-cli` and gets no extra variables. `POLARIS_*` binary overrides are used for lookup, not passed to the child. A binary override that explicitly names a relative file resolves against the Daemon’s working directory. Provider keys, tokens, proxy credentials and `SSH_AUTH_SOCK` are not inherited.
- fx and Antigravity CLI must print a bounded numeric `major.minor.patch` release version. Failed version probes put only the classified reason on the wire. If the CLI wrote to stderr, the Daemon's debug log records a redaction marker instead of any subprocess text.
- On POSIX, probes own a process group. A timeout, output overflow, interruption, or a helper left in the group at completion triggers SIGTERM; the group gets SIGKILL after a 100 ms grace if still present. Windows uses `taskkill /T /F` while the probe's root is alive (ADR 0061). Neither mechanism is a sandbox for a process that leaves its group or tree.

Tests use fake binaries on PATH to check the environment, classified reports, sign-in behavior, and timeout cleanup.

## Cost

- **On demand.** A Client with user access can start a probe through `harness.availability` or `harness.watchAvailability`. Without user access, neither can start one. Concurrent asks share a probe. No timer periodically wakes the Daemon.
- **Antigravity CLI and Muse Code do not hold up other Harnesses.** The first report follows their version probes without waiting for their networked usage checks. It carries each previous status for the same binary and version, or `unknown` until sign-in is checked. The watch publishes each updated row when usage answers or times out.
- **Staleness.** A report older than `STALE_AFTER` (1 min) may miss a sign-in or install. `get(false)` answers it at once and requests a background probe; `get("when-stale")` waits for the first report (used for Suggested Reply). An explicit `get(true)` waits for the full report if a probe is due or already running. All batch requests share a one-minute minimum interval.
- **A Remote Agent never starts a usage check (ENG-1290).** `get("without-usage")` is `get(false)` for the Remote binding: a probe it starts runs the version and local sign-in checks only, so Antigravity CLI and Muse Code keep the row the user's last probe left, or `unknown`. The user's next ask runs a full probe even within the minute, and one that joins such a probe turns it into a full one.
- **No driver is loaded.** This module imports neither the Claude Agent SDK, the Codex bindings nor the OpenCode driver, and doesn't go through `HarnessDriver.probe` (which would load them through `lazyDriver`). `probe.slow.test.ts` checks, in a fresh process, that probing leaves them unloaded.
- The first report runs the local status probes in parallel per Harness. In one live run on the measured Mac, the first report reached the watch in 1.01 s and the Antigravity CLI result followed at 2.88 s. Its network check has a 5 s timeout.
- `POLARIS_BENCH_HARNESS=1` (benchmarks, the dev Desktop App) reports Claude Code and Codex `ready` at version `bench` without probing them: the bench Harness stands in for exactly those (`../bench/kinds.ts`). Every other Harness is probed as usual.

## Gaps

- The Codex driver still resolves `codex` once, when the registry is built, so a Codex installed after the Daemon started shows `ready` here but can't open a session until the Daemon restarts. Claude's path is looked up per session.
- Nothing refreshes the moment a sign-in terminal exits; the Client asks, and otherwise the next ask after `STALE_AFTER` probes. A Daemon-side refresh on that terminal's exit would need the terminal module to know which terminals are sign-ins.
