import { Effect } from "effect";

type StopReason = "timed out" | "was interrupted" | "could not retire";

/** An interrupted Effect waits for its command’s retirement attempt. */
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

export const collectWithRetirement = async <A>(
  owned: {
    readonly retire: () => Promise<boolean | void>;
  },
  options: { readonly signal: AbortSignal; readonly timeoutMs?: number },
  collect: () => Promise<A>,
  stopped: (reason: StopReason) => A
) => {
  const { signal, timeoutMs } = options;
  const pendingStop = Promise.withResolvers<A>();
  const interrupt = () => pendingStop.resolve(stopped("was interrupted"));

  const timer =
    timeoutMs === undefined
      ? undefined
      : setTimeout(() => pendingStop.resolve(stopped("timed out")), timeoutMs);

  signal.addEventListener("abort", interrupt, { once: true });
  let outcome: PromiseSettledResult<A>;
  let confirmed: boolean | void;

  try {
    const result = signal.aborted
      ? stopped("was interrupted")
      : await Promise.race([pendingStop.promise, collect()]);

    outcome = { status: "fulfilled", value: result };
  } catch (reason) {
    outcome = { status: "rejected", reason };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", interrupt);
    confirmed = await owned.retire();
  }

  return { retired: confirmed !== false, outcome };
};

export const collectUntilRetired = async <A>(
  owned: Parameters<typeof collectWithRetirement>[0],
  options: Parameters<typeof collectWithRetirement>[1],
  collect: () => Promise<A>,
  stopped: (reason: StopReason) => A
): Promise<A> => {
  const { retired, outcome } = await collectWithRetirement(owned, options, collect, stopped);

  if (outcome.status === "rejected") throw outcome.reason;

  return retired ? outcome.value : stopped("could not retire");
};
