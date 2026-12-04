/**
 * Runs each Service's extraction in a Bun Worker with a deadline, so no pattern or expansion in a
 * checkout can block the Daemon. One worker per scan, ended with it; one that runs past its
 * deadline or fails is terminated, and the next Service gets a fresh one.
 */
import { Option, Schema } from "effect";
import type { ScanLimit } from "@polaris/protocol";
import type { AstGrep } from "../../rules/patterns/native.ts";
import { isEmbeddedPath } from "../../platform/detect.ts";
import { extract, Extracted, type ExtractJob } from "./extract.ts";

/** How long one Service's code may take to read and extract. */
export const EXTRACT_DEADLINE_MS = 10_000;

/** Why a Service's extraction was cut off. */
export type Cut = Extract<ScanLimit, "timeout" | "failed">;

/** A Service's extraction, or why there isn't one. */
export type Outcome =
  | { readonly cut: null; readonly extracted: Extracted }
  | { readonly cut: Cut; readonly extracted: null };

const cut = (reason: Cut): Outcome => ({ cut: reason, extracted: null });

export interface Extractor {
  readonly extract: (job: ExtractJob, deadlineMs?: number) => Promise<Outcome>;
  /** Ends the worker, if one is running. */
  readonly close: () => void;
}

const workerUrl = () =>
  isEmbeddedPath(new URL("./worker.ts", import.meta.url).pathname)
    ? new URL("./exposure/scan/worker.js", import.meta.url).href
    : new URL("./worker.ts", import.meta.url).href;

const decode = Schema.decodeUnknownOption(Extracted);

/** Extraction in a worker; jobs run one at a time. */
export const workerExtractor = (): Extractor => {
  let worker: Worker | undefined;
  let queue: Promise<unknown> = Promise.resolve();

  const end = () => {
    worker?.terminate();
    worker = undefined;
  };

  const run = (job: ExtractJob, deadlineMs: number) =>
    new Promise<Outcome>((resolve) => {
      const current = (worker ??= new Worker(workerUrl()));

      const finish = (outcome: Outcome) => {
        clearTimeout(timer);
        current.onmessage = null;
        current.onerror = null;

        if (outcome.cut !== null) end();
        resolve(outcome);
      };

      const timer = setTimeout(() => finish(cut("timeout")), deadlineMs);

      current.onmessage = (event: MessageEvent<unknown>) =>
        finish(
          Option.match(decode(event.data), {
            onNone: () => cut("failed"),
            onSome: (extracted) => ({ cut: null, extracted }),
          })
        );
      current.onerror = () => finish(cut("failed"));
      current.postMessage(job);
    });

  return {
    extract: (job, deadlineMs = EXTRACT_DEADLINE_MS) => {
      const next = queue.then(() => run(job, deadlineMs));
      queue = next;

      return next;
    },
    close: end,
  };
};

/** Extraction on the calling thread, with no deadline: for tests of what is extracted. */
export const inProcessExtractor = (napi: AstGrep): Extractor => ({
  extract: async (job) => ({ cut: null, extracted: await extract(napi, job) }),
  close: () => {},
});
