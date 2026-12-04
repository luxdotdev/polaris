/**
 * Runs each Service's extraction in a child process (`polaris exposure-extract`, `child.ts`) with
 * a deadline and a memory cap, so nothing in a checkout can block the Daemon or exhaust its heap.
 * One child per scan, ended with it; one past its deadline or cap, or that fails, is killed, and
 * the next Service gets a fresh one. Its memory is checked only while a job runs.
 */
import { fileURLToPath } from "node:url";
import type { Subprocess } from "bun";
import { Option, Schema } from "effect";
import type { ScanLimit } from "@polaris/protocol";
import type { AstGrep } from "../../rules/patterns/native.ts";
import { isEmbeddedPath } from "../../platform/index.ts";
import { childEnv } from "../../service/childEnv.ts";
import { extract, Extracted, type ExtractJob } from "./extract.ts";
import { residentBytes } from "./memory.ts";

/** How long one Service's code may take to read and extract. */
export const EXTRACT_DEADLINE_MS = 10_000;

/**
 * The most a child may hold resident: a Bun process and ast-grep (about 60 MiB), 32 MiB of
 * source and its parse trees, well inside a 1 GiB Raspberry Pi 4.
 */
export const MAX_CHILD_BYTES = 256 * 1024 * 1024;

/** How often a running job's child is weighed; never while idle. */
export const MEMORY_CHECK_MS = 250;

/** The longest reply line read from a child; a longer one is a failure. */
const MAX_REPLY_CHARS = 4 * 1024 * 1024;

/** Why a Service's extraction was cut off. */
export type Cut = Extract<ScanLimit, "timeout" | "memory" | "failed">;

/** A Service's extraction, or why there isn't one. */
export type Outcome =
  | { readonly cut: null; readonly extracted: Extracted }
  | { readonly cut: Cut; readonly extracted: null };

const cut = (reason: Cut): Outcome => ({ cut: reason, extracted: null });

export interface Limits {
  readonly deadlineMs: number;
  readonly memoryBytes: number;
}

export interface Extractor {
  /** Rejects with the signal's reason once it aborts, killing the child that ran the job. */
  readonly extract: (
    job: ExtractJob,
    limits?: Partial<Limits>,
    signal?: AbortSignal
  ) => Promise<Outcome>;
  /** Ends the child, if one is running. */
  readonly close: () => void;
}

const childCommand = (): ReadonlyArray<string> =>
  isEmbeddedPath(import.meta.path)
    ? [process.execPath, "exposure-extract"]
    : [
        process.execPath,
        fileURLToPath(new URL("../../main.ts", import.meta.url)),
        "exposure-extract",
      ];

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Extracted));

const counts = { live: 0, peak: 0 };

/** Children running now, and the most at once since the last reset: for tests and diagnostics. */
export const childCounts = () => ({ ...counts });

export const resetChildPeak = () => {
  counts.peak = counts.live;
};

/** Reads a stream line by line, giving up on a line longer than `MAX_REPLY_CHARS`. */
const lineReader = (stream: ReadableStream<Uint8Array>) => {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let searched = 0;

  return async (): Promise<string | undefined> => {
    for (;;) {
      const newline = buffer.indexOf("\n", searched);

      if (newline !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        searched = 0;

        return line;
      }

      searched = buffer.length;

      if (buffer.length > MAX_REPLY_CHARS) return undefined;
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));

      if (done || value === undefined) return undefined;
      buffer += decoder.decode(value, { stream: true });
    }
  };
};

interface Child {
  readonly proc: Subprocess<"pipe", "pipe", "ignore">;
  readonly next: () => Promise<string | undefined>;
}

const spawnChild = (): Child => {
  const proc = Bun.spawn([...childCommand()], {
    env: childEnv(),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  });

  counts.live += 1;
  counts.peak = Math.max(counts.peak, counts.live);

  return { proc, next: lineReader(proc.stdout) };
};

const DEFAULT_LIMITS: Limits = { deadlineMs: EXTRACT_DEADLINE_MS, memoryBytes: MAX_CHILD_BYTES };

/** Extraction in a child process; jobs run one at a time. */
export const childExtractor = (): Extractor => {
  let child: Child | undefined;
  let queue: Promise<unknown> = Promise.resolve();

  const end = () => {
    if (child === undefined) return;
    child.proc.kill("SIGKILL");
    child = undefined;
    counts.live -= 1;
  };

  const run = (job: ExtractJob, limits: Limits, signal: AbortSignal | undefined) =>
    new Promise<Outcome>((resolve, reject) => {
      if (signal?.aborted === true) return reject(signal.reason);
      const current = (child ??= spawnChild());
      let done = false;

      const settle = () => {
        done = true;
        clearTimeout(timer);
        clearInterval(weigh);
        signal?.removeEventListener("abort", abort);
      };

      const cutOff = (reason: Cut) => {
        if (done) return;
        settle();
        end();
        resolve(cut(reason));
      };

      const abort = () => {
        if (done) return;
        settle();
        end();
        reject(signal?.reason);
      };

      const timer = setTimeout(() => cutOff("timeout"), limits.deadlineMs);

      const weighNow = () => {
        if ((residentBytes(current.proc.pid) ?? 0) > limits.memoryBytes) cutOff("memory");
      };

      const weigh = setInterval(weighNow, MEMORY_CHECK_MS);

      signal?.addEventListener("abort", abort, { once: true });
      weighNow();
      void current.proc.stdin.write(`${JSON.stringify(job)}\n`);
      void current.proc.stdin.flush();

      void current.next().then((line) =>
        Option.match(line === undefined ? Option.none() : decode(line), {
          onNone: () => cutOff("failed"),
          onSome: (extracted) => {
            if (done) return;
            settle();
            resolve({ cut: null, extracted });
          },
        })
      );
    });

  return {
    extract: (job, limits = {}, signal) => {
      const next = queue.then(() => run(job, { ...DEFAULT_LIMITS, ...limits }, signal));
      queue = next.catch(() => undefined);

      return next;
    },
    close: end,
  };
};

/** Extraction on the calling thread, with no deadline: for tests of what is extracted. */
export const inProcessExtractor = (napi: AstGrep): Extractor => ({
  extract: async (job, _limits, signal) => {
    signal?.throwIfAborted();

    return { cut: null, extracted: await extract(napi, job) };
  },
  close: () => {},
});
