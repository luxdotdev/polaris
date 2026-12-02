/** Stdin as a test feeds it to `polaris mcp-bridge` or `mcp-gateway`, and every line written back. */
import type { BridgeIO } from "./mcpBridge.ts";
import { type Json, type JsonObject, parseJson } from "./mcpWire.ts";

export const pipes = () => {
  const written: Array<Json> = [];
  const errors: Array<string> = [];
  const waiters: Array<() => void> = [];
  const queue: Array<string | null> = [];

  const wake = () => {
    for (const waiter of waiters.splice(0)) waiter();
  };

  async function* lines() {
    for (;;) {
      const next = queue.shift();

      if (next === null) return;

      if (next === undefined) await new Promise<void>((resolve) => waiters.push(resolve));
      else yield next;
    }
  }

  const io: BridgeIO = {
    lines: lines(),
    write: (line) => {
      written.push(parseJson(line) ?? null);
      wake();
    },
    err: (text) => void errors.push(text),
  };

  const until = async (done: () => boolean) => {
    while (!done()) await new Promise<void>((resolve) => waiters.push(resolve));
  };

  return {
    io,
    written,
    errors,
    /** Writes a message to stdin; null ends it. */
    send: (message: JsonObject | null) => {
      queue.push(message === null ? null : JSON.stringify(message));
      wake();
    },
    wrote: (count: number) => until(() => written.length >= count),
  };
};
