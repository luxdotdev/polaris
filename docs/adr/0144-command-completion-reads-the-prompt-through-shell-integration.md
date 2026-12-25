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
  integration (for zsh through `ZDOTDIR`, with an rc shim) that emits OSC 133 prompt marks and
  binds the accept request. It is on by default, and the user can turn it off for each Host. It
  runs alongside any integration that iTerm2, VS Code or Ghostty already installs. PowerShell
  comes later.
- **Reading the line.** The command line is read from the xterm buffer after the OSC 133;B mark.
  zsh also sends its buffer as a check. Fish sends marks only because it has no hook for every
  edit. With no marks, such as after `ssh` inside a Terminal or in a full-screen program, no popup
  appears. Autosuggestion ghost text after the cursor (zsh-autosuggestions, fish) is not part of
  the line: when a buffer report ends at the cursor, the rest of the drawn line is ghost text.
  Without a report, text after the cursor counts as ghost text only when it all has one dim or
  grey style that differs from the character before the cursor.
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
  the popup. → stays with zsh-autosuggestions.
- **Accepting.** The shell makes the edit, not the Desktop App. An accept (Tab, Enter or a click)
  writes one accept request to the PTY as input and nothing else: no backspaces, no text, no
  carriage return. Shell Integration binds the request to a line-editor function, so the shell
  reaches it in order, after everything typed before it. The function compares the request's
  expected text with what is really before the cursor. If they are equal it replaces that text
  and redraws; otherwise it does nothing. `packages/protocol/src/shellIntegration.ts` holds the
  byte format, the rules each shell follows and the reference decoder.
- **Quoting.** A value from a generator is escaped for the quotes the cursor is in. One scan follows
  quotes, `$'…'`, comments and substitutions as bash, zsh and fish do. Where they read a line
  differently, or it has syntax the scan doesn't follow (a here-document, a `case` pattern, `$[…]`,
  history expansion), the popup offers only the spec's own matches and runs no generator.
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

The nonce reaches zsh, Bash and Fish in a per-Terminal `0600` file inside the Daemon's `0700`
integration directory, never in an environment or command line. The shell's environment names the
file. The shim reads it into a non-exported variable, removes it and unsets the name: zsh and Bash
before they source user rc files, Fish in its init command after configuration. Daemon cleanup also
removes an unread file when the Terminal ends. One stays unread when the shim never runs, as when
`/etc/zshenv` sets ZDOTDIR: children then inherit the file's name, but not the nonce (V-169). The
nonce protects against output forgery, not arbitrary code inside the login shell or same-user access
to its process or Daemon state.

A Host generator requires a cwd from an authenticated OSC 7 in the startup or post-command
prompt window. An authenticated `133;C` clears both the previous cwd and any pending report.
With an older Daemon that provides no nonce, prompt marks can still drive built-in spec matches,
but cwd reports are ignored and no Host generator can run.

A Host generator also requires that the user wrote the line (E5). After an authenticated
`133;B`, the first typed character on an empty line makes the line the user's, and every later
reading must match the exact edits their keys or an accept could produce. Any other change, such
as ↑ history recall, the shell's own completion or background output, makes the line's author
unknown.

Authorship restarts only when the user's own keys empty a prompt that began at an authenticated
`133;B`, and a restart is the only way a line reaches "" with credit. On a line the user wrote, a
tracked key such as Ctrl+U, Ctrl+W, Alt+Backspace, Backspace or Delete must take the line to "";
Ctrl+W and Alt+Backspace erase whitespace alone, as the shells do. They count only on text every
shell erases whole (one word of letters and digits, at most one other character after it, then
spaces), because some keep `foo/` of `foo/bar`; on other text the shell's own buffer report must
show the empty line (V-185). So in Bash and Fish, which send no report, erasing a lone `foo/bar`
that way stops Host generators until the next prompt or a Ctrl+U that empties the line. On a line whose author is
unknown only Ctrl+U counts, since output may have repainted the drawn text a shorter key acts on.
The prompt is then fresh again, so clearing a recalled line and typing re-enables Host generators.
Keys typed after the clearing key, which the shell may not have echoed yet, replay from the empty
line; keys before it, accepts, and keys that change nothing on an empty line do not. Any other
reading of "" (background output, a shell's word rule that removes more than a word, a widget the
parser doesn't know) makes the author unknown and drops the tracked keys. Enter, Ctrl+C, Ctrl+D
and every other key that isn't text or a line edit drop them too, a pending accept included. An
accept's redraw keeps credit across its `133;B` only when the line it shows is the accept's; an
empty line there is a new prompt (V-192). A prompt that never had an authenticated
`133;B` does not restart.

A paste never makes a line the user's. Data that reaches the Terminal without a key behind it (a
bracketed or plain paste, IME or dictation input) makes the author unknown and drops the tracked
keys in every state, a line the user typed included. It stays unknown until the next authenticated
`133;B` or a Ctrl+U of the user's that empties it. Terminal reports without a key (focus, mouse,
cursor position) edit nothing and leave authorship alone. Residual: the drawn line that a clearing
key is replayed against can still be repainted by output (V-185, V-191).

An accept request carries the same nonce, and the shell drops a request whose nonce is not its
own, so bytes a program manages to feed into the PTY's input cannot edit the line. Pasted bytes
cannot either: the nonce is never printed, so it is not on screen to copy. The request is a
private CSI (`ESC [ = 6973 ; … _`) that no key, mouse event or terminal report produces. Its
payload is data: the shell never evaluates it, prints nothing in response, and never runs the
line. An accept by Enter is the same request, so accepting only ever inserts text. A request
that is malformed, over 1024 bytes, or whose expected text no longer matches changes nothing.

A request that reaches something other than the prompt it was meant for is the remaining risk.
One that waits in the input queue while a command runs is read by the shell at the next prompt,
where the expected text no longer matches. One read by a running program arrives as an unknown
escape sequence. The Desktop App therefore sends a request only at a prompt that announced the
binding, in a single write. It also stops for the rest of that prompt after any key that isn't
text, a line edit, a history step or the shell's own completion, because the key may submit the
line (Ctrl+O, a CSI-u Enter), start a program that reads the terminal (fzf's Ctrl+T, `bind -x`)
or take the next byte literally (Ctrl+V) (V-170, V-172). A lone Esc counts too: it may prefix a Meta
binding (Esc then C is fzf's Alt+C) or enter vi command mode, where some keys wait for a character.
Tab and Enter then go to the shell until the next announcement. Residual: input from another Client
and a program started by the shell's own Tab (fzf-tab) look like normal editing from here.

A request that reaches the line editor late or with a stray control byte in it is read to its end
and dropped or applied whole, so its nonce is never typed on the line: a byte may take 2 seconds
to arrive in zsh and Bash. Fish 3 still ends a request at a stray byte.

Bash 4.0 to 4.3 reports `133;C` only from a DEBUG trap. There the binding is announced only while
that trap is Polaris's own (V-171).

Suggestions from a generator are escaped as data. Inside an open `` `...` `` the shell removes the
backslash before `` ` ``, `$` and `\` once more, so values that hold one of those are not offered
there (V-184); `$(...)` needs no such rule.

## Acceptance moved into the shell

The first version had the Desktop App work out the edit: it read the line from the screen, then
wrote backspaces over the partial word and the new text. That needs the screen to match the
shell's line at the moment the bytes arrive, and it can't be made to. Keys the shell expands
(↑, native Tab, Ctrl+Y), interactive programs and a reattached Terminal each left the screen
and the line out of step, and the backspaces deleted the wrong text (ENG-1408, review rounds RE
to RE6). The Desktop App's echo tracking, which tried to tell its own input from fresh output
and suspended accepting in between, is removed.

**Legacy fallback.** A shell announces the binding with every prompt
(`OSC 6973 ; accept ; 1`, authenticated like the other reports). Without that announcement, as
with a Daemon from before this change, a shell where the binding failed, Bash older than 4, or
Fish 4.x (whose CSI parser intercepts private CSI sequences before `bind` and would leak the
request body onto the command line, so Shell Integration omits the binding and `accept;1`),
the popup still shows, Tab and Enter go to the shell unchanged, and a click on a suggestion
does nothing. The Desktop App never falls back to writing backspaces.

## Consequences

- Every zsh, bash and fish Terminal now starts with code we add to its startup. A bug there affects
  every shell, so the injected integration and the generator RPC each get a security loop.
- Enter accepting a completion is a bet. Nightly testing decides whether it stays.
- Each shell's integration now also changes key bindings, in every keymap. A user binding that
  starts with `ESC [ =` would shadow it; none is known.
- Accepting needs a Daemon whose Shell Integration has the binding. Older Daemons keep the popup
  but lose accepting until they are upgraded.
- The longest accept is 487 bytes of expected text and replacement together. A longer one is not
  sent, and the keys go to the shell as in the legacy fallback.
- Fig spec updates arrive only with Desktop App releases.
