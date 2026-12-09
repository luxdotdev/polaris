# Shell Integration recordings

These are PTY outputs from zsh 5.9, Bash 5.3.20, and Fish 4.9.3 on macOS, not generated escape sequences. `prompt.test.ts` replays each output chunk into xterm without launching a shell.

To re-record, use the setup in `apps/daemon/src/terminal/shellIntegration.slow.test.ts`: create an isolated temporary `HOME` and state directory, set `shellArgv` to the absolute shell path and `-l`, open with `argv: null` at 24 columns by 8 rows, and collect `TerminalItem.Output` via `attach` with a streaming UTF-8 decoder. Wait for the injected OSC 133;B mark and the initial redraw before sending input. Use a fresh Terminal for each trace and split output after each input has redrawn.

- zsh `.zshrc`: `PROMPT=$'fixture\n> '; RPROMPT=main; PS2='quote> '; bindkey -e; unsetopt PROMPT_SP`.
- Bash `.bash_profile`: `PS1='fixture\n> '; PS2='quote> '; HISTFILE=/dev/null`. Point `INPUTRC` at a temporary file with Emacs mode, bracketed paste on, and horizontal scroll mode off.
- Fish `fish/config.fish` under the temporary `XDG_CONFIG_HOME`: clear `fish_greeting`, disable autosuggestions, set normal/command/error/quote colors to `normal`, and use an empty `fish_title` and `function fish_prompt; printf 'fixture\n> '; end`. Set `fish_features=no-query-term` for the capture (the replay does not answer terminal queries).

| Trace | Inputs in order |
| --- | --- |
| `edit` | `git stus`, Left twice, `at` |
| `wrap` | `git commit -m 'a message long enough to wrap twice'`, Ctrl-A, Right three times |
| `quote` | `echo "a`, Enter, `b` |
| `erase` (Fish only) | `echo test`, Ctrl-W |

Each startup transcript was identical across its shell's traces and is stored once. Fish's OSC 7 working-directory announcement was removed because it contains the capture Host name and temporary directory. All remaining output, including redraws and reports, is retained in order.
