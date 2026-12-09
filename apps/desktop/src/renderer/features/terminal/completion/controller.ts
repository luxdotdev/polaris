/**
 * One Terminal's Command Completion (ADR 0143): reads its prompt at most once a frame,
 * shows spec matches at once, and refines them with Host generators after a pause.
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
import type { PromptReading, ViewportCell } from "../prompt/index.ts";
import { decideKey, insertKeysOf, type InsertKeys, type KeyLike } from "./keys.ts";
import {
  acceptable,
  acceptInput,
  BACKSPACE,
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

interface Caret {
  readonly text: string;
  /** In UTF-16 units. */
  readonly cursor: number;
}

const dropLastCodePoint = (text: string) => {
  const code = text.codePointAt(text.length - 2) ?? 0;

  return text.slice(0, code > 0xffff ? -2 : -1);
};

/** The line once the shell echoes `input`; null unless it's plain typing and backspaces. */
const typed = (from: Caret, input: string): Caret | null => {
  let before = from.text.slice(0, from.cursor);

  for (const char of input) {
    const code = char.codePointAt(0) ?? 0;

    if (char === BACKSPACE || char === "\b") before = dropLastCodePoint(before);
    else if (code < 0x20 || (code >= 0x7f && code < 0xa0)) return null;
    else before += char;
  }

  return { text: before + from.text.slice(from.cursor), cursor: before.length };
};

/** How many of `inputs` past the first `from` lead from `base` to `next`; 0 when none do. */
const typedThrough = (
  base: Caret,
  next: Caret,
  inputs: ReadonlyArray<string>,
  from: number
): number => {
  let state = base;
  let shown = 0;

  for (let index = from; index < inputs.length; index++) {
    const after = typed(state, inputs[index] ?? "");

    if (after === null) break;
    state = after;

    if (state.text === next.text && state.cursor === next.cursor) shown = index + 1;
  }

  return shown;
};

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

export const createCompletion = (deps: CompletionDeps) => {
  const registry = deps.registry ?? defaultRegistry;
  let config: CompletionConfig = { runGenerator: null, cwd: () => null };
  let enabled = false;
  let view = closedView;
  let line: Line | null = null;
  /** Esc or an insert closed the popup on this line; it stays closed until the line changes. */
  let dismissed: string | null = null;
  let generation = 0;
  /** Input sent to the shell that the line doesn't show yet, oldest first, from `echoBase`. */
  let pending: Array<string> = [];
  let echoBase: Line | null = null;
  /** How many of the oldest `pending` sent before a control key's echo `echoBase` may show. */
  let maybeShown = 0;
  let framePending = false;
  let cancelTimer: (() => void) | null = null;
  let inFlight: AbortController | null = null;
  let swallowing: string | null = null;
  /** Keys that inserted or closed: their auto-repeat must not reach the shell until keyup. */
  const held = new Set<string>();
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

  const runAsync = (current: Line, ticket: number) => {
    const runGenerator = config.runGenerator;
    const cwd = config.cwd();

    if (runGenerator === null || cwd === null) return;
    const controller = new AbortController();

    inFlight = controller;
    void complete(current.text, current.cursor, {
      cwd,
      terminalId: deps.terminalId,
      runGenerator,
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

  const forgetInput = () => {
    pending = [];
    echoBase = null;
    maybeShown = 0;
  };

  const sendInput = (data: string) => {
    if (line === null) return;

    if (pending.length === 0) echoBase = line;
    pending.push(data);

    if (view.open && view.keys !== insertKeysOf(keyState(view))) publish({ ...view });
  };

  /**
   * Typing must read exactly as echoed (ADR 0143, Keys). Any other key counts as shown once
   * the line changes; the keys sent before that change may then be shown already, or not.
   */
  const acknowledge = (next: Line, moved: boolean) => {
    if (echoBase === null || pending.length === 0) return;

    for (let assumed = 0; assumed <= Math.min(maybeShown, pending.length - 1); assumed++) {
      const shown = typedThrough(echoBase, next, pending, assumed);

      if (shown > 0) {
        pending = pending.slice(shown);
        echoBase = next;
        maybeShown = 0;

        return;
      }
    }

    if (!moved || typed(echoBase, pending[0] ?? "") !== null) return;
    pending = pending.slice(1);
    echoBase = next;
    maybeShown = pending.length;
  };

  const recompute = () => {
    const reading = deps.reading();

    if (!enabled || !reading.atPrompt || reading.anchor === null) {
      line = null;
      forgetInput();
      generation++;

      return close();
    }

    const cursor = utf16Index(reading.line, reading.cursor);
    const same = line !== null && line.text === reading.line && line.cursor === cursor;

    line = { text: reading.line, cursor, cursorCell: reading.anchor };
    acknowledge(line, !same);

    if (same) {
      if (view.open) publish({ ...view, anchor: wordAnchor(line, view.items[view.selected]) });

      return;
    }

    if (dismissed !== null && dismissed !== reading.line) dismissed = null;

    if (dismissed !== null || !wantsCompletion(line.text, cursor)) {
      generation++;

      return close();
    }

    completeLine(line);
  };

  /** Called on every write and cursor move; reads at most once a frame. */
  const changed = () => {
    if (framePending) return;
    framePending = true;
    deps.frame(() => {
      framePending = false;
      recompute();
    });
  };

  const dismiss = () => {
    dismissed = line?.text ?? null;
    close();
  };

  /**
   * Whether the suggestions still describe the shell's line: the prompt reads as it did
   * when they were computed, and it shows every input sent. Fails closed.
   */
  const fresh = () => {
    if (line === null || pending.length > 0) return false;
    const reading = deps.reading();

    return (
      reading.atPrompt &&
      reading.line === line.text &&
      utf16Index(reading.line, reading.cursor) === line.cursor
    );
  };

  /** Inserts the suggestion at `index`; on a stale line it recomputes instead of editing. */
  const accept = (index: number) => {
    const item = view.items[index];

    if (line === null || item === undefined) return;

    if (!fresh()) {
      changed();

      return;
    }

    const input = acceptInput(line.text, line.cursor, item);

    sendInput(input);
    deps.write(input);
    dismiss();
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
      stale: !fresh(),
    };
  }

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
    handleKey,
    select,
    accept,
    /** The user typed or pasted `data`: the line on screen lags until the shell echoes it. */
    noteInput: sendInput,
    configure: (next: CompletionConfig) => {
      config = next;
    },
    /** Settings → Terminal's switch: off closes the popup and stops reading the prompt. */
    setEnabled: (next: boolean) => {
      if (next === enabled) return;
      enabled = next;
      line = null;
      forgetInput();
      recompute();
    },
    dispose: () => {
      generation++;
      cancelAsync();
      listeners.clear();
    },
  };
};

export type Completion = ReturnType<typeof createCompletion>;
