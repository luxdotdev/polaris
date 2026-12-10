/**
 * Command Completion for every Terminal (ADR 0143): the runtime attaches one per xterm,
 * the surface configures it, and the popup renders its view.
 */
import type { GeneratorRequest, RunGenerator } from "@polaris/command-completion";
import {
  announcesShellAccept,
  authenticateShellPayload,
  SHELL_BUFFER_OSC,
  SHELL_PROMPT_MARKS,
  SHELL_PROMPT_OSC,
  type TerminalId,
} from "@polaris/protocol";
import type { Terminal } from "@xterm/xterm";
import { useCallback, useSyncExternalStore } from "react";
import { polaris } from "../../bridge.ts";
import { settingsStore } from "../../settings/store.ts";
import { parsePromptMark } from "../prompt/parse.ts";
import { promptReadingOf } from "../prompt/index.ts";
import { closedView, createCompletion, type Completion, type PopupView } from "./controller.ts";
import { trackCwd, type CwdTracker } from "./cwd.ts";

export type { PopupView } from "./controller.ts";

export const COMPLETION_CAPABILITY = "terminal.completion";

interface Entry {
  readonly completion: Completion;
  readonly term: Terminal;
  readonly cwd: CwdTracker;
  readonly nonce: () => string | undefined;
}

const entries = new Map<string, Entry>();

const registryListeners = new Set<() => void>();

const keyOf = (hostKey: string, terminalId: string) => `${hostKey}\u0000${terminalId}`;

const hostGenerator =
  (hostKey: string, terminalId: string): RunGenerator =>
  async (request: GeneratorRequest) => {
    const { terminalId: _fromSpec, ...generator } = request;

    const input = {
      hostKey,
      // SAFETY: terminal ids come from `terminal.open` answers, persisted as strings.
      terminalId: terminalId as TerminalId,
      ...generator,
    };

    const result = await polaris().request("terminal.completionGenerate", input);

    if (!result.ok) throw new Error(result.error.message);

    return result.value;
  };

/** Starts Command Completion on `term`; the runtime calls `dispose` with the terminal's. */
export const attachCompletion = (
  hostKey: string,
  terminalId: string,
  term: Terminal,
  write: (text: string) => void,
  {
    heldKeys,
    hostName,
    canStartPrompt,
  }: {
    heldKeys: Set<string>;
    hostName: () => string | null;
    canStartPrompt: () => boolean;
  }
) => {
  const key = keyOf(hostKey, terminalId);
  let nonce: string | undefined;

  const completion = createCompletion({
    terminalId,
    heldKeys,
    nonce: () => nonce,
    canStartPrompt,
    reading: () => promptReadingOf(hostKey, terminalId),
    write,
    frame: (fn) => requestAnimationFrame(fn),
    setTimer: (fn, ms) => {
      const timer = setTimeout(fn, ms);

      return () => clearTimeout(timer);
    },
  });

  const entry: Entry = {
    completion,
    term,
    cwd: trackCwd(term, hostName, () => nonce),
    nonce: () => nonce,
  };

  completion.setEnabled(settingsStore.getState().commandCompletion);

  const subscriptions = [
    term.onWriteParsed(completion.changed),
    term.onCursorMove(completion.changed),
    term.onScroll(completion.changed),
    term.onResize(completion.changed),
    term.onKey(completion.noteKeystroke),
    term.onData(completion.noteInput),
    term.onBinary(completion.noteInput),
    term.parser.registerOscHandler(SHELL_PROMPT_OSC, (data) => {
      const payload = nonce === undefined ? data : authenticateShellPayload(data, nonce);
      const mark = payload === null ? null : parsePromptMark(payload);

      if (mark !== null && mark !== "commandEnd")
        completion.promptBoundary(mark, nonce !== undefined);
      // A forged C still closes the popup and the accept window; it can't open either.
      else if (payload === null && data.split(";", 1)[0] === SHELL_PROMPT_MARKS.commandStart)
        completion.promptBoundary("commandStart");

      return false;
    }),
    term.parser.registerOscHandler(SHELL_BUFFER_OSC, (data) => {
      const payload = authenticateShellPayload(data, nonce);

      if (payload !== null && announcesShellAccept(payload)) completion.announceAccept();

      return false;
    }),
    entry.cwd,
  ];

  entries.get(key)?.completion.dispose();
  entries.set(key, entry);
  applyPlacement(hostKey, terminalId, entry);

  for (const listener of registryListeners) listener();

  return {
    handleKey: completion.handleKey,
    suspend: completion.suspend,
    announceAccept: completion.announceAccept,
    setShellIntegrationNonce: (value: string) => {
      if (nonce === value) return;
      nonce = value;
      applyPlacement(hostKey, terminalId, entry);
    },
    dispose: () => {
      for (const subscription of subscriptions) subscription.dispose();
      completion.dispose();

      if (entries.get(key) === entry) {
        entries.delete(key);
      }

      for (const listener of registryListeners) listener();
    },
  };
};

interface Placement {
  readonly canGenerate: boolean;
  readonly openedIn: string;
}

const placements = new Map<string, Placement>();

const applyPlacement = (hostKey: string, terminalId: string, entry: Entry) => {
  const key = keyOf(hostKey, terminalId);
  const placement = placements.get(key);

  if (placement === undefined) return;
  entry.completion.configure({
    runGenerator:
      placement.canGenerate && entry.nonce() !== undefined
        ? hostGenerator(hostKey, terminalId)
        : null,
    cwd: entry.cwd.current,
  });
};

/**
 * Points Command Completion at its Host and requires authenticated Shell Integration (ADR 0143).
 */
export const configureCompletion = (hostKey: string, terminalId: string, placement: Placement) => {
  placements.set(keyOf(hostKey, terminalId), placement);
  const entry = entries.get(keyOf(hostKey, terminalId));

  if (entry !== undefined) applyPlacement(hostKey, terminalId, entry);
};

settingsStore.subscribe((state, previous) => {
  if (state.commandCompletion === previous.commandCompletion) return;

  for (const entry of entries.values()) entry.completion.setEnabled(state.commandCompletion);
});

/** The popup's view for a Terminal; closed while it has no completion attached. */
export const useCompletionView = (hostKey: string, terminalId: string): PopupView => {
  const subscribe = useCallback(
    (onChange: () => void) => {
      let unsubscribe = entries.get(keyOf(hostKey, terminalId))?.completion.subscribe(onChange);

      const onRegistry = () => {
        unsubscribe?.();
        unsubscribe = entries.get(keyOf(hostKey, terminalId))?.completion.subscribe(onChange);
        onChange();
      };

      registryListeners.add(onRegistry);

      return () => {
        registryListeners.delete(onRegistry);
        unsubscribe?.();
      };
    },
    [hostKey, terminalId]
  );

  return useSyncExternalStore(
    subscribe,
    () => entries.get(keyOf(hostKey, terminalId))?.completion.view() ?? closedView
  );
};

export const completionOf = (hostKey: string, terminalId: string) =>
  entries.get(keyOf(hostKey, terminalId))?.completion;

/** Where the Terminal's cells sit inside `box`, for hanging the popup from one. */
export const geometryOf = (hostKey: string, terminalId: string, box: HTMLElement | null) => {
  const term = entries.get(keyOf(hostKey, terminalId))?.term;
  const screen = term?.element?.querySelector(".xterm-screen");

  if (term === undefined || screen == null || box === null || term.cols === 0 || term.rows === 0)
    return null;
  const cells = screen.getBoundingClientRect();
  const origin = box.getBoundingClientRect();

  return {
    left: cells.left - origin.left,
    top: cells.top - origin.top,
    cellWidth: cells.width / term.cols,
    cellHeight: cells.height / term.rows,
  };
};
