/**
 * One Terminal's Command Completion (ADR 0143): reads its prompt at most once a frame,
 * shows spec matches at once, refines them with Host generators after a pause, and asks
 * the shell to insert the pick with an accept request.
 */
import {
  complete,
  completeSync,
  defaultRegistry,
  tokenize,
  type RunGenerator,
  type SpecRegistry,
  type Suggestion,
} from "@polaris/command-completion";
import { applyShellAcceptRequest, encodeShellAcceptRequest } from "@polaris/protocol";
import type { PromptReading, ViewportCell } from "../prompt/index.ts";
import { decideKey, insertKeysOf, type InsertKeys, type KeyLike } from "./keys.ts";
import {
  acceptable,
  acceptRequestsOf,
  codePointLength,
  replacementOf,
  utf16Index,
  wordIsSelection,
} from "./text.ts";

/** Typing pauses this long before generators run; spec matches never wait. */
export const GENERATOR_DEBOUNCE_MS = 150;

const MAX_SUGGESTIONS = 50;

export interface PopupView {
  readonly open: boolean;
  readonly items: ReadonlyArray<Suggestion>;
  readonly selected: number;
  /** The cell the replaced word starts at; the popup hangs from it. */
  readonly anchor: ViewportCell | null;
  /** What Tab and Enter do now, so the announcement says what each key will do. */
  readonly keys: InsertKeys;
}

export const closedView: PopupView = {
  open: false,
  items: [],
  selected: 0,
  anchor: null,
  keys: "none",
};

export interface CompletionDeps {
  readonly reading: () => PromptReading;
  /** Writes input to the PTY, in order with the user's typing. */
  readonly write: (text: string) => void;
  /** Runs `fn` before the next paint. */
  readonly frame: (fn: () => void) => void;
  readonly setTimer: (fn: () => void, ms: number) => () => void;
  readonly terminalId: string;
  /** The Terminal's Shell Integration nonce from the Daemon; undefined on an older Daemon. */
  readonly nonce?: () => string | undefined;
  readonly heldKeys?: Set<string>;
  /** False while a reattached Terminal replays scrollback the Daemon already had. */
  readonly canStartPrompt?: () => boolean;
  readonly registry?: SpecRegistry;
}

export interface CompletionConfig {
  /** Null without the Host's `terminal.completion` capability: spec matches only. */
  readonly runGenerator: RunGenerator | null;
  /** Where generators run, read when they do; null while unknown, so none run. */
  readonly cwd: () => string | null;
}

interface Line {
  readonly text: string;
  /** In UTF-16 units. */
  readonly cursor: number;
  readonly cursorCell: ViewportCell;
}

type KeyEventLike = KeyLike & {
  readonly type: string;
  /** The keyboard's auto-repeat of a held key. */
  readonly repeat?: boolean;
  readonly preventDefault: () => void;
};

const submits = (data: string) => data.includes("\r") || data.includes("\n");

const interrupts = (data: string) =>
  submits(data) || data.includes("\x03") || data.includes("\x04") || data.includes("\x0f");

/** Whether completion applies: a command is named and part of the current word is typed. */
const wantsCompletion = (line: string, cursor: number) => {
  const tokenized = tokenize(line, cursor);

  return (
    tokenized.command !== null &&
    !tokenized.atCommandPosition &&
    cursor > tokenized.currentToken.start
  );
};

const wordAnchor = (line: Line, item: Suggestion | undefined): ViewportCell => {
  if (item === undefined) return line.cursorCell;
  const { start } = replacementOf(line.text, line.cursor, item);
  const back = codePointLength(line.text.slice(start, line.cursor));

  return { row: line.cursorCell.row, col: Math.max(0, line.cursorCell.col - back) };
};

const caretOf = (reading: PromptReading) => ({
  text: reading.line,
  cursor: utf16Index(reading.line, reading.cursor),
});

interface Caret {
  readonly text: string;
  readonly cursor: number;
}

type PendingEdit =
  | { readonly kind: "insert"; readonly text: string }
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

const parseInputEdits = (data: string): ReadonlyArray<PendingEdit> => {
  const control = CONTROL_EDITS.get(data);

  if (control !== undefined) return [control];

  const raw = data.startsWith("\x1b[200~") && data.endsWith("\x1b[201~") ? data.slice(6, -6) : data;

  // Reject C0/DEL/C1 control characters so shell-expanded keys never authorize arbitrary text.
  if (raw === "" || hasControlChar(raw)) return [];

  return Array.from(raw, (ch): PendingEdit => ({ kind: "insert", text: ch }));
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

const applyEdit = (caret: Caret, edit: PendingEdit): ReadonlyArray<Caret> => {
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
      const cut = caret.text.slice(0, caret.cursor).replace(/\s*\S+\s*$/u, "").length;

      return [{ text: caret.text.slice(0, cut) + caret.text.slice(caret.cursor), cursor: cut }];
    }

    case "accept":
      return sameCaret(edit.target, edit.fallback) ? [edit.target] : [edit.target, edit.fallback];
  }
};

const deletedBeforeCursor = (state: Caret, goal: Caret) =>
  goal.cursor <= state.cursor &&
  goal.text === state.text.slice(0, goal.cursor) + state.text.slice(state.cursor);

const advanceStates = (states: ReadonlyArray<Caret>, edit: PendingEdit): Array<Caret> => {
  const next: Array<Caret> = [];

  for (const s of states) {
    for (const candidate of applyEdit(s, edit)) {
      if (!next.some((existing) => sameCaret(existing, candidate))) next.push(candidate);
    }
  }

  return next;
};

/** Returns how many leading `pending` edits explain `start -> goal`, or -1 when none do. */
const matchPending = (start: Caret, pending: ReadonlyArray<PendingEdit>, goal: Caret): number => {
  let states: Array<Caret> = [start];

  for (let i = 0; i < pending.length; i++) {
    const edit = pending[i]!;

    if (edit.kind === "deleteBefore" && states.some((s) => deletedBeforeCursor(s, goal)))
      return i + 1;
    states = advanceStates(states, edit);

    if (states.some((s) => sameCaret(s, goal))) return i + 1;
  }

  return -1;
};

/**
 * Who wrote the line since the authenticated prompt (ADR 0143, E5): each change the reading
 * shows must match the exact edits the user's keys or accept could produce, or the line
 * counts as background output.
 */
const createAuthorship = () => {
  let origin: "unknown" | "signedPrompt" | "userInput" = "unknown";
  let seen: Caret | null = null;
  let pending: Array<PendingEdit> = [];
  let acceptRedraw: "idle" | "waiting" | "inPrompt" = "idle";
  // Whether this prompt began at an authenticated inputStart; origin alone can't tell.
  let promptSigned = false;

  const reset = (signed: boolean) => {
    promptSigned = signed;
    origin = signed ? "signedPrompt" : "unknown";
    seen = signed ? { text: "", cursor: 0 } : null;
    pending = [];
    acceptRedraw = "idle";
  };

  return {
    userAuthored: () => origin === "userInput",
    reset,
    boundary(kind: "commandStart" | "promptStart" | "inputStart", authenticated: boolean) {
      if (authenticated && kind === "promptStart" && acceptRedraw === "waiting") {
        acceptRedraw = "inPrompt";

        return;
      }

      if (authenticated && kind === "inputStart" && acceptRedraw !== "idle") {
        acceptRedraw = "idle";
        seen = { text: "", cursor: 0 };

        return;
      }

      reset(authenticated && kind === "inputStart");
    },
    observe(caret: Caret) {
      if (sameCaret(seen, caret)) return;

      // A shell clearing the line before re-emitting 133;A/B isn't the accepted text yet.
      if (acceptRedraw === "waiting" && caret.text === "" && caret.cursor === 0) return;

      acceptRedraw = "idle";
      const consumed = seen === null ? -1 : matchPending(seen, pending, caret);

      seen = caret;

      if (consumed > 0) pending.splice(0, consumed);

      if (consumed > 0 && origin !== "unknown") return;

      if (promptSigned && caret.text === "" && caret.cursor === 0) {
        // An emptied signed prompt starts over; keys not yet echoed replay from "" (ADR 0143, E5).
        origin = pending.length > 0 ? "userInput" : "signedPrompt";

        return;
      }

      origin = "unknown";

      if (consumed <= 0) pending = [];
    },
    keystroke(reading: PromptReading) {
      if (origin !== "signedPrompt") return;
      // Text already on the signed prompt before the first key isn't the user's.
      origin = reading.atPrompt && reading.line === "" ? "userInput" : "unknown";
    },
    accept(target: Caret, fallback: Caret) {
      if (origin !== "userInput") return;
      pending.push({ kind: "accept", target, fallback });
      acceptRedraw = "waiting";
    },
    input(data: string) {
      // An unknown line on a signed prompt still tracks keys, for a restart at an empty line.
      if (origin === "signedPrompt" || (origin === "unknown" && !promptSigned)) return;

      for (const edit of parseInputEdits(data)) {
        if (pending.length === 0 && seen !== null && isNoOpAt(edit, seen)) continue;
        pending.push(edit);
      }

      if (pending.length > MAX_PENDING_EDITS) {
        origin = "unknown";
        pending = [];
      }
    },
    cancelAcceptRedraw: () => {
      acceptRedraw = "idle";
    },
  };
};

export const createCompletion = (deps: CompletionDeps) => {
  const registry = deps.registry ?? defaultRegistry;
  let config: CompletionConfig = { runGenerator: null, cwd: () => null };
  let enabled = false;
  let view = closedView;
  let line: Line | null = null;
  /** Esc or an insert closed the popup on this line; it stays closed until the line changes. */
  let dismissed: string | null = null;
  let generation = 0;
  let betweenPrompts = false;
  let disposed = false;
  /** The current prompt announced the accept binding, and no Enter or 133;C has followed it. */
  let acceptReady = false;
  let framePending = false;
  let frameToken = 0;
  let cancelTimer: (() => void) | null = null;
  let inFlight: AbortController | null = null;
  let swallowing: string | null = null;
  const authorship = createAuthorship();
  /** Keys that inserted or closed: their auto-repeat must not reach the shell until keyup. */
  const held = deps.heldKeys ?? new Set<string>();
  const listeners = new Set<() => void>();

  const publish = (next: PopupView) => {
    if (next === view) return;
    view = next.open ? { ...next, keys: insertKeysOf(keyState(next)) } : next;

    for (const listener of listeners) listener();
  };

  const cancelAsync = () => {
    cancelTimer?.();
    cancelTimer = null;
    inFlight?.abort();
    inFlight = null;
  };

  const close = () => {
    cancelAsync();
    publish(closedView);
  };

  /** Keeps the selected row when refined results still hold it. */
  const show = (all: ReadonlyArray<Suggestion>, keepSelection: boolean) => {
    if (line === null) return close();
    const cursor = line.cursor;
    const items = all.filter((item) => acceptable(cursor, item));

    if (items.length === 0) return close();
    const previous = keepSelection ? view.items[view.selected]?.name : undefined;
    const kept = previous === undefined ? -1 : items.findIndex((i) => i.name === previous);
    const selected = Math.max(0, kept);

    publish({
      open: true,
      items,
      selected,
      anchor: wordAnchor(line, items[selected]),
      keys: view.keys,
    });
  };

  const sameLine = (a: Line | null, b: Line) =>
    a !== null && a.text === b.text && a.cursor === b.cursor;

  /** The prompt still reads as `current` did (ignoring whether a frame is pending). */
  const readingMatches = (current: Line) => {
    const reading = deps.reading();

    return (
      !betweenPrompts &&
      reading.atPrompt &&
      reading.anchor !== null &&
      reading.line === current.text &&
      utf16Index(reading.line, reading.cursor) === current.cursor
    );
  };

  /** The prompt still reads as `current` did and no unread change is queued. */
  const unchanged = (current: Line) => !framePending && readingMatches(current);

  const runAsync = (current: Line, ticket: number) => {
    const runGenerator = config.runGenerator;
    const cwd = config.cwd();

    const authorized = () =>
      !disposed &&
      enabled &&
      ticket === generation &&
      authorship.userAuthored() &&
      unchanged(current);

    if (runGenerator === null || cwd === null || !authorized()) return;
    const controller = new AbortController();

    inFlight = controller;
    void complete(current.text, current.cursor, {
      cwd,
      terminalId: deps.terminalId,
      runGenerator: (request) => {
        // Specs may load, retry or queue work after the debounce; check at the actual Host call.
        if (!authorized() || config.runGenerator !== runGenerator || controller.signal.aborted)
          return Promise.reject(new DOMException("Completion is no longer current", "AbortError"));

        return runGenerator(request);
      },
      registry,
      signal: controller.signal,
      maxSuggestions: MAX_SUGGESTIONS,
    }).then(
      (items) => {
        if (ticket === generation && !controller.signal.aborted) show(items, true);
      },
      () => undefined
    );
  };

  const completeLine = (current: Line) => {
    const ticket = ++generation;

    cancelAsync();
    show(
      completeSync(current.text, current.cursor, { registry, maxSuggestions: MAX_SUGGESTIONS }),
      false
    );

    const command = tokenize(current.text, current.cursor).command;

    if (command !== null && registry.getCached(command) === null && registry.has(command))
      // Only a spec that loaded can add matches; a failed chunk stays null and isn't retried.
      void registry.load(command).then((spec) => {
        if (spec !== null && ticket === generation && view.items.length === 0)
          completeLine(current);
      });

    cancelTimer = deps.setTimer(() => runAsync(current, ticket), GENERATOR_DEBOUNCE_MS);
  };

  const leavePrompt = () => {
    betweenPrompts = true;
    line = null;
    dismissed = null;
    generation++;
    close();
  };

  /** A 133 mark; `authenticated` when it carried the Terminal's nonce. */
  const promptBoundary = (
    kind: "commandStart" | "promptStart" | "inputStart",
    authenticated = false
  ) => {
    // Any C, even one a program printed, closes the window for accept requests (ADR 0143).
    if (kind === "commandStart") acceptReady = false;
    authorship.boundary(kind, authenticated);
    leavePrompt();
    betweenPrompts = kind !== "inputStart";
  };

  const recompute = () => {
    if (disposed) return;
    const reading = deps.reading();

    if (betweenPrompts || !reading.atPrompt || reading.anchor === null) {
      line = null;
      generation++;

      return close();
    }

    const caret = caretOf(reading);
    const same = line !== null && line.text === caret.text && line.cursor === caret.cursor;

    line = { ...caret, cursorCell: reading.anchor };
    authorship.observe(caret);

    if (!enabled) return close();

    if (same) {
      if (view.open) publish({ ...view, anchor: wordAnchor(line, view.items[view.selected]) });

      return;
    }

    if (dismissed !== null && dismissed !== reading.line) dismissed = null;

    if (dismissed !== null || !wantsCompletion(line.text, caret.cursor)) {
      generation++;

      return close();
    }

    completeLine(line);
  };

  const flushFrame = () => {
    if (!framePending) return;
    framePending = false;
    frameToken++;
    recompute();
  };

  /** Called on every write and cursor move; reads at most once a frame. */
  const changed = () => {
    if (framePending) return;
    framePending = true;
    const token = ++frameToken;

    deps.frame(() => {
      if (token !== frameToken) return;
      framePending = false;
      recompute();
    });
  };

  const dismiss = () => {
    dismissed = line?.text ?? null;
    close();
  };

  /** The accept request and its bytes for `item`, or null when the prompt can't take one. */
  const requestFor = (item: Suggestion | undefined) => {
    const nonce = deps.nonce?.();

    if (!acceptReady || nonce === undefined || line === null || item === undefined) return null;

    for (const request of acceptRequestsOf(line.text, line.cursor, item)) {
      const bytes = encodeShellAcceptRequest(request, nonce);

      if (bytes !== null) return { request, bytes };
    }

    return null;
  };

  /**
   * Asks the shell to insert the suggestion at `index` (ADR 0143, Accepting): one accept
   * request and nothing else. Without one to send it does nothing.
   */
  const accept = (index: number, rendered = view) => {
    if (line === null || rendered !== view || !view.open) return false;
    const current = line;
    const item = view.items[index];
    const flushed = framePending;

    if (flushed) flushFrame();

    if (!sameLine(line, current) || !readingMatches(current)) {
      if (!flushed) recompute();

      return false;
    }

    const encoded = requestFor(item);

    if (encoded === null) return false;

    const applied = applyShellAcceptRequest(encoded.request, {
      before: current.text.slice(0, current.cursor),
      after: current.text.slice(current.cursor),
    });

    // The shell's redraw of the edit is the user's doing.
    if (applied !== null)
      authorship.accept(
        { text: applied.before + applied.after, cursor: applied.before.length },
        { text: current.text, cursor: current.cursor }
      );
    deps.write(encoded.bytes);
    dismiss();

    return true;
  };

  const select = (index: number) => {
    const item = view.items[index];

    if (!view.open || line === null || item === undefined || index === view.selected) return;
    publish({ ...view, selected: index, anchor: wordAnchor(line, item) });
  };

  function keyState(of: PopupView) {
    const item = of.items[of.selected];

    return {
      open: of.open,
      wordIsSelection:
        line !== null && item !== undefined && wordIsSelection(line.text, line.cursor, item),
      canAccept: requestFor(item) !== null,
    };
  }

  const refreshKeys = () => {
    if (view.open && view.keys !== insertKeysOf(keyState(view))) publish({ ...view });
  };

  /** True when the popup took the key, so the terminal must not send it. */
  const handleKey = (event: KeyEventLike): boolean => {
    if (event.type !== "keydown") {
      const swallowed = swallowing !== null && event.key === swallowing;

      if (event.type === "keyup" && swallowed) swallowing = null;

      if (event.type === "keyup" && held.delete(event.key)) return true;

      return swallowed;
    }

    if (held.has(event.key)) {
      if (event.repeat === true) {
        event.preventDefault();
        swallowing = event.key;

        return true;
      }

      // A fresh press without auto-repeat: the keyup was lost (focus left), so it's free.
      held.delete(event.key);
    }

    swallowing = null;
    const action = decideKey(keyState(view), event);

    switch (action.kind) {
      case "pass":
        return false;
      case "closeAndPass":
        dismiss();

        return false;
      case "move":
        select((view.selected + action.by + view.items.length) % view.items.length);
        break;
      case "accept":
        accept(view.selected);
        held.add(event.key);
        break;
      case "close":
        dismiss();
        held.add(event.key);
        break;
    }

    event.preventDefault();
    swallowing = event.key;

    return true;
  };

  return {
    view: () => view,
    subscribe: (listener: () => void) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    changed,
    promptBoundary,
    /** An authenticated `OSC 6973 ; accept ; 1`: this prompt's shell takes accept requests. */
    announceAccept: () => {
      if (!(deps.canStartPrompt?.() ?? true)) return;
      acceptReady = true;
      refreshKeys();
    },
    /** The feed dropped or is reattaching: nothing on screen may be trusted. */
    suspend: () => {
      acceptReady = false;
      authorship.reset(false);
      leavePrompt();
    },
    handleKey,
    select,
    accept,
    /** The user typed or pasted `data`; an Enter in it ends the window for accept requests. */
    noteInput: (data: string) => {
      const reading = deps.reading();

      if (reading.atPrompt) authorship.observe(caretOf(reading));
      authorship.input(data);

      if (interrupts(data)) authorship.cancelAcceptRedraw();

      if (!submits(data)) return;
      acceptReady = false;
      leavePrompt();
    },
    noteKeystroke: () => authorship.keystroke(deps.reading()),
    configure: (next: CompletionConfig) => {
      config = next;
    },
    /** Settings → Terminal's switch: off closes the popup. */
    setEnabled: (next: boolean) => {
      if (next === enabled) return;
      enabled = next;
      line = null;

      recompute();
    },
    dispose: () => {
      disposed = true;
      generation++;
      cancelAsync();
      listeners.clear();
    },
  };
};

export type Completion = ReturnType<typeof createCompletion>;
