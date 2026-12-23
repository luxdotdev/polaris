/**
 * Whether a shell command's text can leave a process running after it returns (ADR 0153): its
 * writes come later, where no snapshot sees them. A script that detaches by itself isn't seen. Pure.
 */

/** A line continued, an escape, a comment, or a quoted stretch: none is an operator. */
const NOT_SYNTAX = /\\\r?\n|\\.|(?<![^\s;&|(])#[^\n]*|'[^']*'|"(?:\\[^]|[^"\\])*"/g;

/** A lone `&`: not `&&`, nor part of a redirection or pipe (`2>&1`, `&>`, `<&3`, `|&`). */
const BACKGROUND = /(?<![&|<>])&(?![&>])/;

/** Programs that only ever detach, wherever they stand (`timeout 5 nohup …`). */
const DETACHES =
  /(?<![^\s;&|(`/])(?:nohup|setsid|disown|daemonize|systemd-run|start-stop-daemon|start-process|start-job)(?![^\s;&|)`])/i;

/** Common words too, so only as the command run, behind a wrapper or a variable at most. */
const RUNS_ELSEWHERE =
  /(?:^|[\n;&|({`])[^\S\n]*(?:(?:then|do|else|sudo|env|exec|time|command|\w+=[^\s;&|]*)\s+)*(?:[\w./-]*\/)?(?:at|batch|screen|tmux|coproc)(?![^\s;&|)`])/;

/** Shells that run a quoted argument as a command. */
const RUNS_TEXT =
  /(?<![\w-])(?:(?:ba|da|z|k|fi)?sh(?:\.exe)?\s(?:[^\n;&|]*\s)?-\w*c|eval|ssh)(?!\S)/;

const SUBSTITUTION = /`|\$\(/;

export const leavesRunning = (command: string): boolean => {
  const quoted: Array<string> = [];

  const plain = command.replace(NOT_SYNTAX, (text) => {
    if (text.startsWith("#")) return "";

    if (text.startsWith("\\")) return /[\r\n]/.test(text) ? " " : "_";
    quoted.push(text);

    return "_";
  });

  if (BACKGROUND.test(plain) || DETACHES.test(plain) || RUNS_ELSEWHERE.test(plain)) return true;
  const runsText = RUNS_TEXT.test(plain);

  return quoted.some(
    (text) =>
      (runsText || (text.startsWith('"') && SUBSTITUTION.test(text))) &&
      leavesRunning(text.slice(1, -1))
  );
};
