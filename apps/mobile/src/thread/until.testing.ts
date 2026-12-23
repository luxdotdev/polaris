/** Waiting on a thread in tests: for what it holds, never for a stretch of time. */
import { Effect } from "effect";
import type { ThreadController, ThreadState } from "./controller.ts";
import type { FakeHost } from "./daemon.testing.ts";

/** Only a hang reaches it: every wait ends as soon as its condition holds. */
const HANG_MS = 20_000;

/** The timeout for a test that waits here, over `until`'s own so that names what was held. */
export const WAITING_TEST_MS = 60_000;

/** Resolves once `ok` holds, checked on each change and every few ms (a held Host changes nothing). */
export const waitUntil = (
  thread: ThreadController,
  ok: (state: ThreadState) => boolean
): Promise<ThreadState> =>
  new Promise((resolve, reject) => {
    if (ok(thread.get())) return resolve(thread.get());

    const done = () => {
      clearTimeout(timer);
      clearInterval(poll);
      stop();
    };

    const check = () => {
      if (!ok(thread.get())) return;
      done();
      resolve(thread.get());
    };

    const timer = setTimeout(() => {
      done();
      reject(new Error(`never reached; held ${JSON.stringify(thread.get())}`));
    }, HANG_MS);

    const poll = setInterval(check, 5);
    const stop = thread.subscribe(check);
  });

export const until = (thread: ThreadController, ok: (state: ThreadState) => boolean) =>
  Effect.promise(() => waitUntil(thread, ok));

/** Waits until the thread follows drafts and read positions, by a draft another Client left. */
export const untilContinuity = (host: FakeHost, thread: ThreadController) =>
  Effect.gen(function* () {
    yield* host.saveElsewhere("left on the Mac");
    yield* until(thread, (state) => state.text === "left on the Mac");
  });
