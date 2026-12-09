/**
 * The prompt reader of every Terminal (ADR 0143): whether its shell waits at a
 * prompt, the command line typed there, the cursor, and the cell to anchor a popup on.
 */
import type { Terminal } from "@xterm/xterm";
import { useCallback, useSyncExternalStore } from "react";
import {
  attachPromptReader,
  notAtPrompt,
  type PromptReader,
  type PromptReading,
} from "./reader.ts";

export type { PromptReading, ViewportCell } from "./reader.ts";

const readers = new Map<string, PromptReader>();

const registryListeners = new Set<() => void>();

const keyOf = (hostKey: string, terminalId: string) => `${hostKey}\u0000${terminalId}`;

const registryChanged = () => {
  for (const listener of registryListeners) listener();
};

/** Starts reading `term`'s prompt; the runtime calls the returned dispose with the terminal's. */
export const registerPromptReader = (
  hostKey: string,
  terminalId: string,
  term: Terminal,
  nonce: () => string | undefined = () => undefined
) => {
  const key = keyOf(hostKey, terminalId);
  const reader = attachPromptReader(term, nonce);

  readers.get(key)?.dispose();
  readers.set(key, reader);
  registryChanged();

  return () => {
    reader.dispose();

    if (readers.get(key) === reader) readers.delete(key);
    registryChanged();
  };
};

export const promptReadingOf = (hostKey: string, terminalId: string): PromptReading =>
  readers.get(keyOf(hostKey, terminalId))?.reading() ?? notAtPrompt;

/** Re-renders when the terminal's reading changes; not at prompt while it has no reader. */
export const usePromptReading = (hostKey: string, terminalId: string): PromptReading => {
  const subscribe = useCallback(
    (onChange: () => void) => {
      let unsubscribe = readers.get(keyOf(hostKey, terminalId))?.subscribe(onChange);

      const onRegistry = () => {
        unsubscribe?.();
        unsubscribe = readers.get(keyOf(hostKey, terminalId))?.subscribe(onChange);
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

  return useSyncExternalStore(subscribe, () => promptReadingOf(hostKey, terminalId));
};
