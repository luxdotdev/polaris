import { realpath, stat } from "node:fs/promises";
import { TerminalCompletionError, type TerminalId } from "@polaris/protocol";
import { Effect } from "effect";
import { isWithin } from "../../files/fs.ts";
import { INVALID_GENERATOR_CWD } from "../../platform/reaper/messages.ts";

export const invalidDirectory = () =>
  new TerminalCompletionError({ message: INVALID_GENERATOR_CWD });

export const resolveGeneratorDirectory = async (
  root: string,
  path: string,
  signal: AbortSignal
) => {
  try {
    const cwd = await realpath(path);
    signal.throwIfAborted();

    return isWithin(root, cwd) && (await stat(cwd)).isDirectory() ? cwd : invalidDirectory();
  } catch {
    return invalidDirectory();
  }
};

/** Bound outstanding filesystem work separately from generator processes. */
export class DirectoryLookups {
  private readonly counts = new Map<TerminalId, number>();
  private size = 0;

  run<A>(id: TerminalId, lookup: () => Promise<A>, signal: AbortSignal) {
    const count = this.counts.get(id) ?? 0;

    if (count >= 2 || this.size >= 16)
      return Promise.resolve(
        new TerminalCompletionError({ message: "Too many generator cwd lookups" })
      );

    return Effect.runPromise(
      Effect.promise(() => this.track(id, count, lookup)),
      { signal }
    );
  }

  private async track<A>(id: TerminalId, count: number, lookup: () => Promise<A>) {
    this.counts.set(id, count + 1);
    this.size++;

    try {
      return await lookup();
    } finally {
      // The deadline ends the wait, not an already-issued filesystem operation.
      const remaining = (this.counts.get(id) ?? 1) - 1;
      this.size--;

      if (remaining === 0) this.counts.delete(id);
      else this.counts.set(id, remaining);
    }
  }
}
