import { Effect } from "effect";

type StopReason = "timed out" | "was interrupted" | "could not retire";

/** An interrupted Effect does not finish until its command has retired. */
export const runOwnedCommand = <A>(run: (signal: AbortSignal) => Promise<A>, failed: () => A) =>
  Effect.callback<A>((resume) => {
    const controller = new AbortController();
    const done = run(controller.signal).catch(failed);
    void done.then((result) => resume(Effect.succeed(result)));

    return Effect.promise(async () => {
      controller.abort();
      await done;
    });
  });

export const collectUntilRetired = async <A>(
  owned: {
    readonly retire: () => Promise<boolean | void>;
    readonly watchActivity?: () => () => void;
  },
  options: { readonly signal: AbortSignal; readonly timeoutMs: number },
  collect: () => Promise<A>,
  stopped: (reason: StopReason) => A
): Promise<A> => {
  const { signal, timeoutMs } = options;
  const pendingStop = Promise.withResolvers<A>();
  const interrupt = () => pendingStop.resolve(stopped("was interrupted"));
  const timer = setTimeout(() => pendingStop.resolve(stopped("timed out")), timeoutMs);
  signal.addEventListener("abort", interrupt, { once: true });
  let result: A;
  let confirmed: boolean | void;

  try {
    owned.watchActivity?.();
    result = signal.aborted
      ? stopped("was interrupted")
      : await Promise.race([pendingStop.promise, collect()]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", interrupt);
    confirmed = await owned.retire();
  }

  return confirmed === false ? stopped("could not retire") : result;
};
