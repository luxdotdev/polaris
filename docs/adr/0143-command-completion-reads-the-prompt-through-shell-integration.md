---
status: accepted
---

# Command Completion reads the prompt through Shell Integration

## Context

We want Command Completion in Terminals, like Fig's popup. A Terminal is a shell the Daemon runs in
a PTY on a Host, often a remote one over SSH. The Desktop App draws it with xterm.js. Until now
Polaris had no Shell Integration, so it had no way to tell a shell prompt from program output, or
to know what the user was typing at it.

We weighed three things:
- **Warp-style input** (Polaris replaces the shell's line editor) against a **popup over the real
  prompt**. Replacing the editor would break vi-mode, zle widgets and plugins like
  zsh-autosuggestions, which already provides ghost-text suggestions.
- **Injected Shell Integration** against **scraping the xterm buffer** with no marks, which fails on
  multi-line prompts, right-hand prompts and full-screen programs.
- **Fig's specs** against **reading the shell's own completions** (`compgen`, zsh `_complete`),
  which is fragile and specific to each shell.

## Decision

**A popup over the real prompt, driven by injected Shell Integration and Fig's specs. Specs are
matched in the Desktop App, and generators run on the Host.**

- **Shell Integration.** When the Daemon starts zsh, bash or fish in a Terminal, it injects
  integration (for zsh through `ZDOTDIR`, with an rc shim) that emits OSC 133 prompt marks. It is on
  by default, and the user can turn it off for each Host. It runs alongside any integration that
  iTerm2, VS Code or Ghostty already installs. PowerShell comes later.
- **Reading the line.** The command line is read from the xterm buffer after the OSC 133;B mark.
  zsh also sends its buffer as a check. Fish sends marks only because it has no hook for every
  edit. With no marks, such as after `ssh` inside a Terminal or in a full-screen program, no popup
  appears.
- **Specs.** Specs come from `withfig/autocomplete` (MIT) at a pinned commit, listed in
  `ATTRIBUTION.md`. They are compiled into the Desktop App and load lazily, one command at a time.
  Users and Workspaces can't add specs, because specs are JavaScript and only code we build runs.
- **Where things run.** The Desktop App matches specs and ranks results within one frame of a
  keystroke. Generators (scripts, paths, git refs, `package.json` scripts) run on the Daemon through
  an RPC. Their results are cached for each Terminal and working directory, and the RPC requires the
  same Grant as typing into that Terminal. The Daemon adds no timers.
- **Keys.** The popup opens by itself when something matches, with the first match selected.
  ↑ and ↓ move through the list. Tab or Enter inserts the selection without running it. Enter goes
  to the shell when the word typed already equals the selection or the popup is closed. Esc closes
  the popup. → stays with zsh-autosuggestions. An accepted choice is written to the PTY as input:
  backspaces over the partial word, then the text.
- **Rollout.** Command Completion is on by default, with a switch in Settings → Terminal. It ships
  to Nightly before Stable.
- **Out of scope for v1.** Model-based suggestions, the Mobile App, and a Harness's own terminal UI.

## Security boundary

Each integrated Terminal has a cryptographically random 128-bit nonce. The Daemon provides it
as open and attach metadata, including before any scrollback replay. It is not a log field or
printable terminal text. Shell Integration appends `;polaris-nonce=<hex>` to each OSC 133 mark,
OSC 7 cwd report and OSC 6973 buffer report. The Desktop App compares the suffix against the
nonce from the Daemon, not one learned from the PTY. Plain program output and remote shells
cannot authorize Host generators by printing unauthenticated marks or reports.

The zsh and Bash shims copy the startup environment variable into a non-exported variable and
unset the original before sourcing user rc files. Fish runs its init command after configuration,
so its nonce is in a per-Terminal `0600` file inside the Daemon's `0700` integration directory,
not in its environment or command line. The Fish shim removes the file immediately after reading
it; Daemon cleanup also removes an unread file when the Terminal ends. The nonce protects against
output forgery, not arbitrary code inside the login shell or same-user access to its process or
Daemon state.

A Host generator requires a cwd from an authenticated OSC 7 in the startup or post-command
prompt window. An authenticated `133;C` clears both the previous cwd and any pending report.
With an older Daemon that provides no nonce, prompt marks can still drive built-in spec matches,
but cwd reports are ignored and no Host generator can run. Accepting a spec match only inserts
text; it does not execute the line. Acceptance stays suspended while a fresh echo could be mistaken for outstanding input.

## Consequences

- Every zsh, bash and fish Terminal now starts with code we add to its startup. A bug there affects
  every shell, so the injected integration and the generator RPC each get a security loop.
- Enter accepting a completion is a bet. Nightly testing decides whether it stays.
- Fig spec updates arrive only with Desktop App releases.
