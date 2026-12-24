# terminal/

The `Terminals` service and the `terminal.open/attach/attachBinary/input/completionGenerate/resize/close` handlers, built on `Bun.Terminal` (never node-pty).

## Design

- `open` runs `Bun.spawn(argv, { terminal: { cols, rows, data } })` in `cwd`, with `TERM=xterm-256color`. With no `argv`, it runs the Host user's login shell (the passwd entry, else `$SHELL`, else `/bin/sh`) with `-l`. A missing `cwd` is a `FileError`. `argv[0]` starts by its absolute path (`programIn`): a bare name is found on the child's own `PATH`, never in `cwd`, which Windows would search first (ADR 0070); a relative path is `cwd`'s. A command found nowhere is a `FileError` too.
- **On macOS the command is gated** (ADR 0052): it starts behind `/bin/sh -c 'read -r _ <&3; exec "$0" "$@"'` and runs only once `Bun.spawn` has returned. A command that exited before Bun watched it could deadlock the Daemon's event loop (Bun's blocking `wait4` against XNU waiting for the PTY to drain). The command is resolved before the gate, so a missing one stays a `FileError`.
- **The Daemon owns terminals**: they outlive Client disconnects. Any number of Clients can attach. Each terminal keeps a **256 KiB scrollback** ring (`SCROLLBACK_BYTES`), which is replayed first to every attacher. The replay and the live subscription happen synchronously, so no output is lost or duplicated between them.
- **Output is gathered** before it goes out: PTY reads are small (often ≤ 1 KiB) and each chunk sent on its own costs far more than its bytes. Output collects for up to `OUTPUT_FLUSH_MS` (4 ms, under a 120 Hz frame) or `OUTPUT_FLUSH_BYTES` (64 KiB), then reaches the scrollback and every attacher as one chunk. Exit, close and the upgrade hand-off flush first.
- **Two ways to attach.** `terminal.attach` sends each chunk base64 in JSON (every Client). `terminal.attachBinary` (capability `terminal.binary`) sends the output as one long-lived blob on the Wire's side channel, raw bytes, then `Exit`; the blob is stream-sourced, so a slow Client backpressures it (4 chunks in flight). `attachTerminal` in `@polaris/client` picks one from the Daemon's capabilities and gives the same items either way; it handles `Exit` only after the blob has ended, since JSON frames can overtake blob chunks.
- When the process exits, `Exit { code }` is sent (after 200 ms for the PTY to drain) and attach streams end. A signal gives `code: null`. An exited terminal still replays its scrollback and `Exit` until it is closed.
- `close` sends SIGHUP (as closing a terminal window does), closes the PTY, sends `Exit { code: null }`, and forgets the terminal. Closing the layer's scope (Daemon shutdown) closes every terminal.
- **On Windows** (ConPTY, docs/adr/0061-windows-process-trees.md): the default shell is `pwsh`, else `powershell`, else `ComSpec` (`shell.ts`), with `-NoLogo`; the spawn gets three stdio entries (ConPTY refuses more); there is no PTY fd to note or hand over (upgrades are off there). `close` runs `taskkill /T /F` on the shell before closing the console, since closing it leaves the shell's children running; Daemon shutdown does the same synchronously.
- **Handlers**: `TerminalRpcsLive` is a partial `DaemonRpcs` handler layer. It needs `Terminals`: `TerminalsDaemonLive` in `polaris serve` (recorded under `~/.polaris/`, handed across upgrades), `TerminalsLive` (in memory only) in tests. It also needs `EventStore`: a Terminal whose cwd is inside a Review Checkout starts with `repositoryEnv`. The path used to select the policy is the same canonical cwd passed to spawn (`environment.ts`, docs/adr/0054-repository-code-gets-an-allowlisted-environment.md).
- The login shell (`shell.ts`) comes from `userInfo().shell`, then `/etc/passwd`, then `$SHELL`, then `/bin/sh`. Bun reports `"unknown"` for the passwd shell in some containers (seen in Alpine and Debian), which is why the passwd file is read directly.

## Shell Integration

[ADR 0144](../../../../docs/adr/0144-command-completion-reads-the-prompt-through-shell-integration.md) adds Shell Integration to implicit zsh, bash and fish login shells. Explicit commands are untouched. The Host setting `terminal.shellIntegration` defaults on and applies to new Terminals; turning it off leaves the original argv and environment unchanged.

- **zsh** redirects `ZDOTDIR` only for the `.zshenv` shim. It restores the user's `ZDOTDIR` before sourcing their `.zshenv`, then zsh reads the remaining system and user startup files normally. The prompt, preexec and ZLE hooks emit command marks and edit reports.
- **bash** runs as a login shell, including on Bash 3.2. A one-time `PROMPT_COMMAND` bootstrap reads `/etc/profile`, the first readable user login profile, and its chosen history file before drawing the first prompt. It preserves existing prompt commands, including exported arrays, and uses bash-preexec's hook arrays when present. Bash runs its native logout hook. Bash 3 leaves an unrelated DEBUG trap alone rather than replacing it to add command marks.
- **fish** loads its usual config before `--init-command`. Polaris uses fish events for the agreed BEL-terminated prompt marks and wraps the existing left prompt to mark its end. No bindings are changed. Fish has no hook for every edit, so it sends marks only and the Client reads the line after OSC 133;B.

The Daemon writes static shims at startup to a private, content-addressed directory under `POLARIS_HOME` (0700 directory, 0600 files). It falls back to the original shell if shims cannot be installed safely. Each shell takes its nonce from a one-time file in that directory, never from its environment. Nothing is added to the user's startup files or the Daemon's idle loop. Running shells retain their hooks across an execve upgrade, and the previous shims remain available to shells still starting.

At startup the Daemon also clears the folders earlier versions left, unless a shell it recorded still runs. The first versions could make zsh save its history there (V-157). Such `.zsh_history` files and `.zsh_sessions` folders are never deleted or merged: they move to `recovered-shell-history` under `POLARIS_HOME`, and the Daemon's log names each one. To use one, read it into a zsh with `fc -R <file>`. The old folder goes at the next start that finds no history in it, and only if it holds nothing but the Daemon's own unchanged files.

## Command Completion

`terminal.completionGenerate` (capability `terminal.completion`, ADR 0144) has the same access as
`terminal.input`. The requested cwd must be at or below the Terminal's canonical starting directory
both before any filesystem lookup and after resolving symlinks. A generator runs argv directly or a
string through the Host user's shell. It uses the allowlisted environment if the Terminal opened
with that policy, or if the resolved cwd, or any argument or word in one taken as a path (through its
links) or as a program on `PATH`, is inside a Review Checkout. While the Host has a Review Checkout,
a script whose paths can't be known before it runs gets the allowlisted environment too: a string or
any argv with a shell in it, options such as `-C` and `--cwd`, a path joined to a short option, and a path with `..` that doesn't
resolve. That environment still has `PATH` and `HOME`. A path that another program builds in its own
code (`awk`, `node -e`) isn't seen. It does not read exports from the live shell.

A generator keeps at most 256 KiB of stdout and has a 1 s request deadline by default (5 s maximum),
including cwd resolution and waiting for a replacement slot. The limits are two per Terminal and
sixteen per Host, tracked separately for outstanding cwd lookups and generator keys. A cwd
lookup runs in a short process (on Windows, in the Daemon), which the deadline kills. One the
filesystem still holds counts against its own Terminal until it returns, not against the Host
(V-147). When the Terminal exits or closes,
its generators are cancelled. The RPC still waits for the reaper's attempt at tree retirement (using
a Job Object on Windows). An unconfirmed tree counts and blocks replacements while its Terminal is
alive, until the reaper confirms retirement. Ending the Terminal releases that accounting without
stopping the reaper.

Successful results are cached by Terminal, cwd, script and effective environment policy for 2 s,
with a 32-entry bound and no idle timer. When the cwd could change the environment policy, the
Daemon resolves it before using the cache; otherwise a hit needs no filesystem lookup.

## Across Daemon restarts

| Event | Terminals |
|---|---|
| **execve upgrade** (`polaris upgrade`) | **Keep running.** Same terminal ids, same shells (with their variables and jobs), scrollback replayed, input, resize and the exit code all work afterwards. |
| **crash, `systemctl`/`launchctl` restart, reboot** | **End.** The PTY master closes with the process, so each shell gets SIGHUP. The next Daemon lists them as ended (`exit: { code: null }`, `endedBy: "daemon-restart"`, with their `cwd` and `argv`); a Client that re-attaches gets the `Exit { code: null }` rather than NotFound, and can offer to open a new terminal in the same `cwd`. |

How the upgrade hand-off works (verified by `handoff.slow.test.ts` on macOS arm64, Debian arm64 (glibc) and Alpine arm64 (musl)):

1. `open` notes the PTY **master fd** that `Bun.Terminal` opened: the lowest fd that was not open before the spawn and has a slave device (`ptsname`). Bun keeps a few dups of it; one is enough. `Bun.Terminal` does not expose its fd, hence the scan (1024 `fcntl` probes, synchronous with the spawn).
2. The terminals register a `HandoffContributor` (`service/upgrade.ts`): at upgrade time they hand over `terminal:<id>` → master fd and shell pid (the shell stays our child: same PID), and write `~/.polaris/terminals-handoff.json` (ids, cwd, argv, environment policy, size, slave device, exit states, base64 scrollback).
3. The new image finds `terminal:<id>` in the hand-off and **adopts** the fd: reads with `Bun.file(fd).stream()` (the fd is non-blocking; Bun's reader waits for readiness, while `fs.createReadStream` and `tty.ReadStream` fail with EAGAIN), writes with `writeSync` plus a retry queue on EAGAIN, and resizes with `stty -f/-F <slave> cols C rows R` (`ioctl(TIOCSWINSZ)` is variadic, which bun:ffi can't call correctly on Apple arm64). Bun doesn't know the adopted shell, so it is reaped with `waitpid` every 200 ms to get its exit code.

Output read by the old image after the hand-off file is written (a few ms before the exec) is lost from the scrollback; Clients were disconnected by the exec anyway and see everything after it.

## Known gaps / TODOs

- Each attacher's queue is unbounded, so a stalled Client buffers output in the Daemon until it detaches (for `attachBinary` too: the blob pulls from that queue).
- `terminal.input` is still base64 in JSON: keystrokes are tiny and pastes are one message, so it isn't worth a binary path yet.
- Exited terminals stay until `close`. There is no TTL yet.
- A `close` the Desktop App couldn't deliver, because the Host was away, waits in the app's main process
  (`apps/desktop/src/main/ipc/terminalClose.ts`) for that Host to return, also when its connection
  settings change meanwhile. It isn't saved: quitting the app first drops it, and the terminal then
  stays until another `close` or the Daemon restarts (V-343, V-346). If the app hasn't yet learned the
  Host's ID, as after a relaunch while the Host is away, changing the settings drops it too.
- Terminals are not tied to a Workspace id. `open` takes only a `cwd`, as the protocol does.
- Terminals don't survive a crash or a service restart (see above). A shell that ignores SIGHUP is left running, orphaned; nothing kills it.
- Terminals ended by a restart stay listed until `close`.
