/**
 * Pipes that end in a shell or interpreter given no program of its own: it runs what it is sent
 * (`curl … | sh`), which only shows when text the command holds is what was sent (ADR 0153). Pure.
 */

const SHELL = /^(?:ba|da|z|k|fi)?sh$/;

const INTERPRETER = /^(?:python[\d.]*|node|bun|deno|tsx|perl|ruby|php|lua|osascript)$/;

/** Run the command after their own options and assignments. */
const WRAPPER = /^(?:sudo|env|exec|time|command|timeout|nice|nohup|stdbuf|xargs|then|do|else|!)$/;

const REDIRECTION = /(?:\d{0,3}|&)(?:>>?|<>?)(?:&[\d-]*|\|?\s*[^\s<>]*)/g;

/** Options of a shell or interpreter whose next word is their value, not a script to run. */
const TAKES_VALUE = /^(?:[-+][oO]|-[WXCLI]|--(?:rcfile|init-file|require|import))$/;

const SHELL_CODE = /^-[a-zA-Z]*c$/;

const INTERPRETER_CODE = /^(?:-[a-zA-Z]*[ceErpm]|--(?:eval|print)(?:=.*)?)$/;

const nameOf = (word: string) => word.slice(word.lastIndexOf("/") + 1).replace(/\.exe$/i, "");

/** Whether `args` leave a shell or interpreter to read its program from its input. */
const readsProgram = (args: ReadonlyArray<string>, code: RegExp): boolean => {
  if (args.some((arg) => arg === "-" || arg === "/dev/stdin")) return true;
  let value = false;

  for (const arg of args) {
    if (!value && code === SHELL_CODE && /^-[a-z]*s$/.test(arg)) return true;

    if (!value && (code.test(arg) || !/^[-+]/.test(arg))) return false;
    value = !value && TAKES_VALUE.test(arg);
  }

  return true;
};

/** Whether a stage of a pipe runs what it is sent. */
const runsInput = (stage: string): boolean => {
  const words = stage
    .replace(REDIRECTION, " ")
    .split(/[\s(){}]+/)
    .filter((word) => word !== "");

  const at = words.findIndex((word) => SHELL.test(nameOf(word)) || INTERPRETER.test(nameOf(word)));

  if (at < 0 || (at > 0 && !WRAPPER.test(nameOf(words[0]!)) && !/^\w+=/.test(words[0]!)))
    return false;

  return readsProgram(
    words.slice(at + 1),
    SHELL.test(nameOf(words[at]!)) ? SHELL_CODE : INTERPRETER_CODE
  );
};

/** Prints only text that stands in the command: no variable, substitution, escape or file. */
const PRINTS = /^\s*(?:echo|printf)\s[^$`<>(){}]*$/;

/** What is left of a `cat` once its here-document is taken out. */
const PRINTS_DOCUMENT = /^\s*cat\s*$/;

/**
 * Whether a pipe in `bare` ends in such a program: `shown` when all it is sent stands in the
 * command, `unseen` when any may not. `documents` says whether here-documents were taken out.
 */
export const pipedPrograms = (bare: string, documents: boolean): "none" | "shown" | "unseen" => {
  let found: "none" | "shown" = "none";

  for (const line of bare.replace(/(\|&?)\s*\n/g, "$1 ").split(/[\n;]|&&|\|\|/)) {
    const stages = line.split(/\|&?/);

    for (const [at, stage] of stages.entries()) {
      if (at === 0 || !runsInput(stage)) continue;
      const sent = stages[at - 1]!;
      const shown = at === 1 && (PRINTS.test(sent) || (documents && PRINTS_DOCUMENT.test(sent)));

      if (!shown) return "unseen";
      found = "shown";
    }
  }

  return found;
};
