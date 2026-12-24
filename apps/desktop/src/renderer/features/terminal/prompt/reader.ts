/**
 * One Terminal's prompt reader: OSC handlers feed the reducer, and a reading
 * combines its state with the buffer and the shell's buffer report.
 */
import { authenticateShellPayload, SHELL_BUFFER_OSC, SHELL_PROMPT_OSC } from "@polaris/protocol";
import type { IDisposable, IMarker, Terminal } from "@xterm/xterm";
import { parseBufferReport, parsePromptMark } from "./parse.ts";
import { readBufferLine } from "./read.ts";
import {
  initialPromptState,
  nextPromptState,
  type PromptEvent,
  type PromptState,
} from "./state.ts";

/** Where editable input starts: a marker follows its row through scrolling and trimming. */
export interface InputStart {
  readonly marker: IMarker;
  readonly col: number;
}

/** A cell in the viewport: `row` 0 is the top visible row. */
export interface ViewportCell {
  readonly col: number;
  readonly row: number;
}

/**
 * What the popup reads. `cursor` counts Unicode code points into `line`, as the
 * buffer report does; `anchor` is the cursor's cell, null when it's off screen.
 */
export interface PromptReading {
  readonly atPrompt: boolean;
  readonly line: string;
  readonly cursor: number;
  readonly anchor: ViewportCell | null;
  /** The shell's authenticated report shows this very line and cursor: output didn't draw it. */
  readonly confirmed: boolean;
}

export const notAtPrompt: PromptReading = {
  atPrompt: false,
  line: "",
  cursor: 0,
  anchor: null,
  confirmed: false,
};

export interface PromptReader {
  readonly reading: () => PromptReading;
  /** Calls `listener` after anything that can change the reading. */
  readonly subscribe: (listener: () => void) => () => void;
  readonly dispose: () => void;
}

const anchorOf = (term: Terminal): ViewportCell | null => {
  const buffer = term.buffer.active;
  const row = buffer.baseY + buffer.cursorY - buffer.viewportY;

  if (row < 0 || row >= term.rows) return null;

  return { col: Math.min(buffer.cursorX, term.cols - 1), row };
};

/** The reading for a state, checked against the shell's report if available. */
const readingOf = (term: Terminal, state: PromptState<InputStart>): PromptReading => {
  if (state.kind !== "input" || term.buffer.active.type === "alternate") return notAtPrompt;
  const { marker, col } = state.start;

  if (marker.isDisposed || marker.line < 0) return notAtPrompt;

  const read = readBufferLine(
    term.buffer.active,
    term.cols,
    { line: marker.line, col },
    state.report
  );

  if (read === null) return notAtPrompt;

  return {
    atPrompt: true,
    line: read.text,
    cursor: read.cursor,
    anchor: anchorOf(term),
    confirmed: state.report?.text === read.text && state.report.cursor === read.cursor,
  };
};

const same = (a: PromptReading, b: PromptReading) =>
  a.atPrompt === b.atPrompt &&
  a.line === b.line &&
  a.cursor === b.cursor &&
  a.confirmed === b.confirmed &&
  a.anchor?.col === b.anchor?.col &&
  a.anchor?.row === b.anchor?.row;

export const attachPromptReader = (
  term: Terminal,
  nonce: () => string | undefined
): PromptReader => {
  let state: PromptState<InputStart> = initialPromptState;
  let cached = notAtPrompt;
  let dirty = false;
  const listeners = new Set<() => void>();

  const changed = () => {
    dirty = true;

    for (const listener of listeners) listener();
  };

  const dispatch = (event: PromptEvent<InputStart>) => {
    const before = state;

    state = nextPromptState(state, event);

    if (before.kind === "input" && (state.kind !== "input" || state.start !== before.start))
      before.start.marker.dispose();
    changed();
  };

  const promptPayload = (data: string) => {
    const expected = nonce();

    return expected === undefined ? data : authenticateShellPayload(data, expected);
  };

  const onMark = (data: string) => {
    const payload = promptPayload(data);
    const kind = payload === null ? null : parsePromptMark(payload);

    if (kind === null) return false;

    if (kind !== "inputStart") {
      dispatch({ kind });

      return false;
    }

    if (term.buffer.active.type === "alternate") {
      dispatch({ kind: "lost" });

      return false;
    }

    const marker = term.registerMarker(0);
    const start = { marker, col: term.buffer.active.cursorX };

    marker.onDispose(() => {
      if (state.kind === "input" && state.start === start) dispatch({ kind: "lost" });
    });
    dispatch({ kind: "inputStart", start });

    return false;
  };

  const onReport = (data: string) => {
    const payload = authenticateShellPayload(data, nonce());
    const report = payload === null ? null : parseBufferReport(payload);

    if (report !== null) dispatch({ kind: "report", report });

    return false;
  };

  const subscriptions: Array<IDisposable> = [
    term.parser.registerOscHandler(SHELL_PROMPT_OSC, onMark),
    term.parser.registerOscHandler(SHELL_BUFFER_OSC, onReport),
    term.onWriteParsed(changed),
    term.onCursorMove(changed),
    term.onScroll(changed),
    term.onResize(changed),
    term.buffer.onBufferChange(changed),
  ];

  return {
    reading: () => {
      if (!dirty) return cached;
      dirty = false;
      const next = readingOf(term, state);

      if (!same(next, cached)) cached = next;

      return cached;
    },
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    dispose: () => {
      for (const subscription of subscriptions) subscription.dispose();

      if (state.kind === "input") state.start.marker.dispose();
      state = initialPromptState;
      listeners.clear();
    },
  };
};
