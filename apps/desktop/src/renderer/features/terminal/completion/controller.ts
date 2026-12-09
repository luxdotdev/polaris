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
import { decideKey, type KeyLike } from "./keys.ts";
import {
  acceptInput,
  codePointLength,
  replacementOf,
  utf16Index,
  wordIsSelection,
} from "./text.ts";

/** Typing pauses this long before generators run; spec matches never wait. */
export const GENERATOR_DEBOUNCE_MS = 150;

/** Input the line doesn't show yet makes Tab and Enter go to the shell for this long at most. */
export const STALE_INPUT_MS = 1000;

const MAX_SUGGESTIONS = 50;

export interface PopupView {
  readonly open: boolean;
  readonly items: ReadonlyArray<Suggestion>;
  readonly selected: number;
  /** The cell the replaced word starts at; the popup hangs from it. */
  readonly anchor: ViewportCell | null;
}

export const closedView: PopupView = { open: false, items: [], selected: 0, anchor: null };

export interface CompletionDeps {
  readonly reading: () => PromptReading;
  /** Writes input to the PTY, in order with the user's typing. */
  readonly write: (text: string) => void;
  /** Runs `fn` before the next paint. */
  readonly frame: (fn: () => void) => void;
  readonly now: () => number;
  readonly setTimer: (fn: () => void, ms: number) => () => void;
  readonly terminalId: string;
  readonly registry?: SpecRegistry;
}

export interface CompletionConfig {
  /** Null without the Host's `terminal.completion` capability: spec matches only. */
  readonly runGenerator: RunGenerator | null;
  /** Where generators run, read when they do. */
  readonly cwd: () => string;
}

interface Line {
  readonly text: string;
  /** In UTF-16 units. */
  readonly cursor: number;
  readonly cursorCell: ViewportCell;
}

type KeyEventLike = KeyLike & { readonly type: string; readonly preventDefault: () => void };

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
  let config: CompletionConfig = { runGenerator: null, cwd: () => "/" };
  let enabled = false;
  let view = closedView;
  let line: Line | null = null;
  /** Esc or an insert closed the popup on this line; it stays closed until the line changes. */
  let dismissed: string | null = null;
  let generation = 0;
  let lastInputAt = Number.NEGATIVE_INFINITY;
  let lastChangeAt = Number.NEGATIVE_INFINITY;
  let framePending = false;
  let cancelTimer: (() => void) | null = null;
  let inFlight: AbortController | null = null;
  let swallowing: string | null = null;
  const listeners = new Set<() => void>();

  const publish = (next: PopupView) => {
    if (next === view) return;
    view = next;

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
  const show = (items: ReadonlyArray<Suggestion>, keepSelection: boolean) => {
    if (line === null || items.length === 0) return close();
    const previous = keepSelection ? view.items[view.selected]?.name : undefined;
    const kept = previous === undefined ? -1 : items.findIndex((i) => i.name === previous);
    const selected = Math.max(0, kept);

    publish({ open: true, items, selected, anchor: wordAnchor(line, items[selected]) });
  };

  const runAsync = (current: Line, ticket: number) => {
    const runGenerator = config.runGenerator;

    if (runGenerator === null) return;
    const controller = new AbortController();

    inFlight = controller;
    void complete(current.text, current.cursor, {
      cwd: config.cwd(),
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
      void registry.load(command).then(() => {
        if (ticket === generation && view.items.length === 0) completeLine(current);
      });

    cancelTimer = deps.setTimer(() => runAsync(current, ticket), GENERATOR_DEBOUNCE_MS);
  };

  const recompute = () => {
    const reading = deps.reading();

    if (!enabled || !reading.atPrompt || reading.anchor === null) {
      line = null;
      generation++;

      return close();
    }

    const cursor = utf16Index(reading.line, reading.cursor);
    const same = line !== null && line.text === reading.line && line.cursor === cursor;

    line = { text: reading.line, cursor, cursorCell: reading.anchor };

    if (same) {
      if (view.open) publish({ ...view, anchor: wordAnchor(line, view.items[view.selected]) });

      return;
    }

    lastChangeAt = deps.now();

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

  const accept = (index: number) => {
    const item = view.items[index];

    if (line === null || item === undefined) return;
    deps.write(acceptInput(line.text, line.cursor, item));
    dismiss();
  };

  const select = (index: number) => {
    const item = view.items[index];

    if (!view.open || line === null || item === undefined || index === view.selected) return;
    publish({ ...view, selected: index, anchor: wordAnchor(line, item) });
  };

  const keyState = () => {
    const item = view.items[view.selected];

    return {
      open: view.open,
      wordIsSelection:
        line !== null && item !== undefined && wordIsSelection(line.text, line.cursor, item),
      stale: lastInputAt > lastChangeAt && deps.now() - lastInputAt < STALE_INPUT_MS,
    };
  };

  /** True when the popup took the key, so the terminal must not send it. */
  const handleKey = (event: KeyEventLike): boolean => {
    if (event.type !== "keydown") {
      const swallowed = swallowing !== null && event.key === swallowing;

      if (event.type === "keyup" && swallowed) swallowing = null;

      return swallowed;
    }

    swallowing = null;
    const action = decideKey(keyState(), event);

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
        break;
      case "close":
        dismiss();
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
    /** The user typed or pasted: the line on screen lags until the shell echoes it. */
    noteInput: () => {
      lastInputAt = deps.now();
    },
    configure: (next: CompletionConfig) => {
      config = next;
    },
    /** Settings → Terminal's switch: off closes the popup and stops reading the prompt. */
    setEnabled: (next: boolean) => {
      if (next === enabled) return;
      enabled = next;
      line = null;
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
