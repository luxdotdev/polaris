/**
 * Who wrote the prompt's line (ADR 0144, E5): the user's keys and accepts replayed against
 * each reading, so background output and pastes never authorize Host generators.
 */

export interface Caret {
  readonly text: string;
  readonly cursor: number;
}

type PendingEdit =
  | { readonly kind: "insert"; readonly text: string; readonly typed: boolean }
  | { readonly kind: "backspace" }
  | { readonly kind: "deleteForward" }
  | { readonly kind: "left" }
  | { readonly kind: "right" }
  | { readonly kind: "home" }
  | { readonly kind: "end" }
  | { readonly kind: "killStart" }
  | { readonly kind: "killEnd" }
  | { readonly kind: "deleteBefore" }
  | { readonly kind: "accept"; readonly target: Caret; readonly fallback: Caret };

const MAX_PENDING_EDITS = 256;

const sameCaret = (a: Caret | null, b: Caret) =>
  a !== null && a.text === b.text && a.cursor === b.cursor;

const EMPTY: Caret = { text: "", cursor: 0 };

const stepLeft = (text: string, cursor: number) => {
  if (cursor <= 0) return 0;
  const code = text.codePointAt(cursor - 2) ?? 0;

  return Math.max(0, cursor - (code > 0xffff ? 2 : 1));
};

const stepRight = (text: string, cursor: number) => {
  if (cursor >= text.length) return text.length;
  const code = text.codePointAt(cursor) ?? 0;

  return Math.min(text.length, cursor + (code > 0xffff ? 2 : 1));
};

const CONTROL_EDITS = new Map<string, PendingEdit>([
  ["\x7f", { kind: "backspace" }],
  ["\x08", { kind: "backspace" }],
  ["\x1b[3~", { kind: "deleteForward" }],
  ["\x1b[D", { kind: "left" }],
  ["\x1bOD", { kind: "left" }],
  ["\x1b[C", { kind: "right" }],
  ["\x1bOC", { kind: "right" }],
  ["\x1b[H", { kind: "home" }],
  ["\x1bOH", { kind: "home" }],
  ["\x1b[1~", { kind: "home" }],
  ["\x01", { kind: "home" }],
  ["\x1b[F", { kind: "end" }],
  ["\x1bOF", { kind: "end" }],
  ["\x1b[4~", { kind: "end" }],
  ["\x05", { kind: "end" }],
  ["\x15", { kind: "killStart" }],
  ["\x0b", { kind: "killEnd" }],
  ["\x17", { kind: "deleteBefore" }],
  ["\x1b\x7f", { kind: "deleteBefore" }],
]);

const hasControlChar = (text: string) => {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);

    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }

  return false;
};

const isPaste = (data: string) => data.startsWith("\x1b[200~") && data.endsWith("\x1b[201~");

const parseInputEdits = (data: string, typed: boolean): ReadonlyArray<PendingEdit> => {
  const control = CONTROL_EDITS.get(data);

  if (control !== undefined) return [control];

  const raw = isPaste(data) ? data.slice(6, -6) : data;

  // Reject C0/DEL/C1 control characters so shell-expanded keys never authorize arbitrary text.
  if (raw === "" || hasControlChar(raw)) return [];

  return Array.from(raw, (ch): PendingEdit => ({ kind: "insert", text: ch, typed }));
};

const isNoOpAt = (edit: PendingEdit, caret: Caret) => {
  if (
    caret.cursor === 0 &&
    (edit.kind === "backspace" ||
      edit.kind === "left" ||
      edit.kind === "home" ||
      edit.kind === "killStart" ||
      edit.kind === "deleteBefore")
  )
    return true;

  return (
    caret.cursor === caret.text.length &&
    (edit.kind === "deleteForward" ||
      edit.kind === "right" ||
      edit.kind === "end" ||
      edit.kind === "killEnd")
  );
};

/** What Ctrl+W and Alt+Backspace erase whole whichever word rule the shell and key follow. */
const ONE_WORD = /^[\p{L}\p{N}]*\S?\s*$/u;

/** `confirmed`: the shell's own report shows the line being explained, so its rule is known. */
const applyEdit = (caret: Caret, edit: PendingEdit, confirmed: boolean): ReadonlyArray<Caret> => {
  switch (edit.kind) {
    case "insert":
      return [
        {
          text: caret.text.slice(0, caret.cursor) + edit.text + caret.text.slice(caret.cursor),
          cursor: caret.cursor + edit.text.length,
        },
      ];
    case "backspace": {
      const prev = stepLeft(caret.text, caret.cursor);

      return [{ text: caret.text.slice(0, prev) + caret.text.slice(caret.cursor), cursor: prev }];
    }

    case "deleteForward": {
      const next = stepRight(caret.text, caret.cursor);

      return [
        { text: caret.text.slice(0, caret.cursor) + caret.text.slice(next), cursor: caret.cursor },
      ];
    }

    case "left":
      return [{ text: caret.text, cursor: stepLeft(caret.text, caret.cursor) }];
    case "right":
      return [{ text: caret.text, cursor: stepRight(caret.text, caret.cursor) }];
    case "home":
      return [{ text: caret.text, cursor: 0 }];
    case "end":
      return [{ text: caret.text, cursor: caret.text.length }];
    case "killStart":
      return [{ text: caret.text.slice(caret.cursor), cursor: 0 }];
    case "killEnd":
      return [{ text: caret.text.slice(0, caret.cursor), cursor: caret.cursor }];
    case "deleteBefore": {
      // Whitespace alone empties too, as Ctrl+W and Alt+Backspace do in zsh, bash and fish.
      const before = caret.text.slice(0, caret.cursor);
      const cut = before.replace(/\s*\S*\s*$/u, "").length;
      const next = { text: caret.text.slice(0, cut) + caret.text.slice(caret.cursor), cursor: cut };

      // Some shells keep part of `foo/bar`: an empty line may then be output's (V-185).
      return sameCaret(next, EMPTY) && !confirmed && !ONE_WORD.test(before) ? [] : [next];
    }

    case "accept":
      return sameCaret(edit.target, edit.fallback) ? [edit.target] : [edit.target, edit.fallback];
  }
};

/** A shell's own word rule: one word and its spaces before the cursor, never down to "". */
const deletedBeforeCursor = (state: Caret, goal: Caret) =>
  goal.cursor < state.cursor &&
  !sameCaret(goal, EMPTY) &&
  /^\s*\S*\s*$/u.test(state.text.slice(goal.cursor, state.cursor)) &&
  goal.text === state.text.slice(0, goal.cursor) + state.text.slice(state.cursor);

const advanceStates = (
  states: ReadonlyArray<Caret>,
  edit: PendingEdit,
  confirmed: boolean
): Array<Caret> => {
  const next: Array<Caret> = [];

  for (const s of states) {
    for (const candidate of applyEdit(s, edit, confirmed)) {
      if (!next.some((existing) => sameCaret(existing, candidate))) next.push(candidate);
    }
  }

  return next;
};

/** Returns how many leading `pending` edits explain `start -> goal`, or -1 when none do. */
const matchPending = (
  start: Caret,
  pending: ReadonlyArray<PendingEdit>,
  goal: Caret,
  confirmed: boolean
): number => {
  let states: Array<Caret> = [start];

  for (let i = 0; i < pending.length; i++) {
    const edit = pending[i]!;

    if (edit.kind === "deleteBefore" && states.some((s) => deletedBeforeCursor(s, goal)))
      return i + 1;
    states = advanceStates(states, edit, confirmed);

    if (states.some((s) => sameCaret(s, goal))) return i + 1;
  }

  return -1;
};

const typedInsert = (edit: PendingEdit) => edit.kind === "insert" && edit.typed;

/** Each prefix's reachable carets: `result[i]` holds the states after `pending[0..i)`. */
const replay = (start: Caret, pending: ReadonlyArray<PendingEdit>, confirmed: boolean) => {
  const result: Array<ReadonlyArray<Caret>> = [[start]];

  for (const edit of pending) result.push(advanceStates(result.at(-1)!, edit, confirmed));

  return result;
};

/** On a line the user didn't write, only Ctrl+U counts: the drawn text may be output's. */
const clears = (
  before: ReadonlyArray<Caret>,
  edit: PendingEdit,
  killOnly: boolean,
  confirmed: boolean
) =>
  edit.kind !== "accept" &&
  (!killOnly || edit.kind === "killStart") &&
  before.some(
    (s) => !sameCaret(s, EMPTY) && applyEdit(s, edit, confirmed).some((c) => sameCaret(c, EMPTY))
  );

/**
 * The edits after the latest key that empties the line, when they explain `goal` from "";
 * null when no key of the user's emptied it (ADR 0144, E5).
 */
const afterUserClear = (
  seen: Caret,
  pending: ReadonlyArray<PendingEdit>,
  goal: Caret,
  killOnly: boolean,
  confirmed: boolean
): Array<PendingEdit> | null => {
  const states = replay(seen, pending, confirmed);

  for (let i = pending.length - 1; i >= 0; i--) {
    if (!clears(states[i]!, pending[i]!, killOnly, confirmed)) continue;
    const rest = pending.slice(i + 1).filter((edit) => edit.kind !== "accept");

    if (sameCaret(goal, EMPTY) || matchPending(EMPTY, rest, goal, confirmed) > 0) return rest;
  }

  return null;
};

/**
 * Who wrote the line since the authenticated prompt (ADR 0144, E5): each change the reading
 * shows must match the exact edits the user's keys or accept could produce, or the line
 * counts as background output. Only typed characters make it the user's.
 */
export const createAuthorship = () => {
  let origin: "unknown" | "signedPrompt" | "userInput" = "unknown";
  let seen: Caret | null = null;
  let pending: Array<PendingEdit> = [];
  let acceptRedraw: "idle" | "waiting" | "inPrompt" | "redrawn" = "idle";
  // Whether this prompt began at an authenticated inputStart; origin alone can't tell.
  let promptSigned = false;
  // onKey fires just before the onData a key produces; a paste or IME arrives without it.
  let keyed = false;

  const reset = (signed: boolean) => {
    promptSigned = signed;
    origin = signed ? "signedPrompt" : "unknown";
    seen = signed ? EMPTY : null;
    pending = [];
    acceptRedraw = "idle";
  };

  const forget = () => {
    origin = "unknown";
    pending = [];
  };

  /** A key of the user's emptied the signed prompt: start over from "" with the keys after it. */
  const restart = (rest: Array<PendingEdit>, caret: Caret, confirmed: boolean) => {
    while (rest.length > 0 && isNoOpAt(rest[0]!, EMPTY)) rest.shift();
    const consumed = sameCaret(caret, EMPTY) ? 0 : matchPending(EMPTY, rest, caret, confirmed);
    const credited = sameCaret(caret, EMPTY) ? rest : rest.slice(0, consumed);

    if (credited.some(typedInsert)) {
      origin = "userInput";
      pending = rest.slice(consumed);
    } else {
      // No typed character after the clearing key: the line is fresh, or unknown if text landed.
      origin = sameCaret(caret, EMPTY) ? "signedPrompt" : "unknown";
      pending = [];
    }

    seen = caret;
  };

  const push = (edits: ReadonlyArray<PendingEdit>) => {
    for (const edit of edits) {
      if (pending.length === 0 && seen !== null && isNoOpAt(edit, seen)) continue;
      pending.push(edit);
    }

    if (pending.length > MAX_PENDING_EDITS) forget();
  };

  return {
    userAuthored: () => origin === "userInput",
    reset,
    boundary(kind: "commandStart" | "promptStart" | "inputStart", authenticated: boolean) {
      if (authenticated && kind === "promptStart" && acceptRedraw === "waiting") {
        acceptRedraw = "inPrompt";

        return;
      }

      if (
        authenticated &&
        kind === "inputStart" &&
        (acceptRedraw === "waiting" || acceptRedraw === "inPrompt")
      ) {
        // Only the accept, and keys after it, may explain what this prompt shows first.
        acceptRedraw = "redrawn";
        pending = pending.slice(pending.findLastIndex((edit) => edit.kind === "accept"));
        seen = EMPTY;

        return;
      }

      reset(authenticated && kind === "inputStart");
    },
    /** `confirmed` when the shell's own report shows this very line and cursor. */
    observe(caret: Caret, confirmed: boolean) {
      // An empty line after the redraw's 133;B: this is a new prompt, not the accept's (V-192).
      if (acceptRedraw === "redrawn" && sameCaret(caret, EMPTY)) return reset(true);

      if (sameCaret(seen, caret)) return;

      // A shell clearing the line before re-emitting 133;A/B isn't the accepted text yet.
      if (acceptRedraw === "waiting" && sameCaret(caret, EMPTY)) return;

      acceptRedraw = "idle";

      if (seen !== null && promptSigned && origin !== "signedPrompt") {
        const rest = afterUserClear(seen, pending, caret, origin === "unknown", confirmed);

        if (rest !== null) return restart(rest, caret, confirmed);

        // restart() is the one way onto an empty line; any other path to "" loses credit.
        if (sameCaret(caret, EMPTY)) {
          seen = caret;

          return forget();
        }
      }

      const consumed = seen === null ? -1 : matchPending(seen, pending, caret, confirmed);

      seen = caret;

      if (consumed > 0) {
        pending.splice(0, consumed);

        return;
      }

      forget();
    },
    keystroke() {
      keyed = true;
    },
    accept(target: Caret, fallback: Caret) {
      if (origin !== "userInput") return;
      pending.push({ kind: "accept", target, fallback });
      acceptRedraw = "waiting";
    },
    /** Data the Terminal sends; `atPrompt` is whether the reading is at a prompt now. */
    input(data: string, atPrompt: boolean) {
      const typed = keyed;

      keyed = false;

      if (!atPrompt) return;
      const edits = parseInputEdits(data, typed);

      // A paste or IME text never earns credit, in any state; a terminal report edits nothing.
      if (!typed) return edits.length > 0 || isPaste(data) ? forget() : undefined;

      if (origin === "userInput") return push(edits);

      if (!promptSigned) return;

      if (origin === "signedPrompt") {
        // Text already on the signed prompt before the first typed character isn't the user's.
        if (!edits.some(typedInsert) || !sameCaret(seen, EMPTY)) return;
        origin = "userInput";
      }

      push(edits);
    },
    /** A key that may end the line (Enter, Ctrl+C, Ctrl+G): all pending, accepts too, is void. */
    interrupt() {
      acceptRedraw = "idle";

      if (origin !== "signedPrompt") forget();
    },
  };
};
