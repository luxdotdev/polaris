import { realpath, stat } from "node:fs/promises";
import { TerminalCompletionError, type TerminalId } from "@polaris/protocol";
import { Effect } from "effect";
import { isWithin } from "../../files/fs.ts";
import { INVALID_GENERATOR_CWD } from "../../platform/reaper/messages.ts";

export const invalidDirectory = () =>
  new TerminalCompletionError({ message: INVALID_GENERATOR_CWD });

/** `cd` refuses what isn't a directory; macOS's own `pwd` also gives a path its true case. */
const PHYSICAL = 'cd -P -- "$1" && if [ -x /bin/pwd ]; then exec /bin/pwd -P; else pwd -P; fi';

/**
 * The directory's canonical path, or null. A stale mount can hang the lookup for good: in the
 * Daemon that would hold a thread every other file operation needs, but a process can be killed.
 */
const lookUp = async (path: string, signal: AbortSignal) => {
  if (process.platform === "win32") {
    const cwd = await realpath(path);
    signal.throwIfAborted();

    return (await stat(cwd)).isDirectory() ? cwd : null;
  }

  const child = Bun.spawn(["/bin/sh", "-c", PHYSICAL, "sh", path], {
    cwd: "/",
    env: {},
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    signal,
    killSignal: "SIGKILL",
  });

  const [shown, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);

  return code === 0 && shown.endsWith("\n") ? shown.slice(0, -1) : null;
};

export const resolveGeneratorDirectory = async (
  root: string,
  path: string,
  signal: AbortSignal
) => {
  try {
    const cwd = await lookUp(path, signal);

    return cwd !== null && isWithin(root, cwd) ? cwd : invalidDirectory();
  } catch {
    return invalidDirectory();
  }
};

const PER_TERMINAL = 2;

const PER_HOST = 16;

/**
 * Bounds outstanding lookups separately from generator processes. One that outlives its request
 * still counts against its own Terminal, but not against the Host's others (V-147).
 */
export class DirectoryLookups {
  private readonly counts = new Map<TerminalId, number>();
  private waiting = 0;

  run<A>(id: TerminalId, lookup: () => Promise<A>, signal: AbortSignal) {
    if ((this.counts.get(id) ?? 0) >= PER_TERMINAL || this.waiting >= PER_HOST)
      return Promise.resolve(
        new TerminalCompletionError({ message: "Too many generator cwd lookups" })
      );

    this.waiting++;

    const settled = () => this.add(id, -1);

    const tracked = () => {
      this.add(id, 1);

      return lookup().finally(settled);
    };

    // The deadline ends the wait, not a lookup the filesystem still holds.
    const answered = () => {
      this.waiting--;
    };

    return Effect.runPromise(Effect.promise(tracked), { signal }).finally(answered);
  }

  private add(id: TerminalId, change: 1 | -1) {
    const count = (this.counts.get(id) ?? 0) + change;

    if (count === 0) this.counts.delete(id);
    else this.counts.set(id, count);
  }
}
