import { ConstellationTransferError } from "@polaris/protocol";
import { Context } from "effect";
import { EXIT_WAIT_MS, finishingGit, interruptSignal, underSignal } from "../../git/interrupt.ts";

/** How long a cleanup lets git run, and how long its Accept waits for that (V-5). */
export interface CleanupTimes {
  /** One look at a worktree: its registration, status and ancestry. */
  readonly checkMs: number;
  /** One `git worktree remove`, which deletes every file in it. */
  readonly removeMs: number;
  /** After this many timeouts the rest of the run's worktrees are kept unchecked. */
  readonly timeouts: number;
  /** An Accept's whole wait; the cleanup goes on past it (`background.ts`). */
  readonly waitMs: number;
}

export class CleanupLimits extends Context.Reference<CleanupTimes>(
  "polaris/constellation/CleanupLimits",
  { defaultValue: () => ({ checkMs: 15_000, removeMs: 120_000, timeouts: 3, waitMs: 3_000 }) }
) {}

export const GIT_TIMEOUT = "E-GIT-TIMEOUT";

const timedOut = (ms: number) =>
  new ConstellationTransferError({
    code: GIT_TIMEOUT,
    message: `git did not finish within ${ms / 1000} s`,
    retryable: true,
  });

/** `run`, its git killed after `ms`; rejects even when a killed git never exits. */
const limited = async <A>(ms: number, run: () => Promise<A>): Promise<A> => {
  const controller = new AbortController();
  const lost = Promise.withResolvers<never>();
  let exit: ReturnType<typeof setTimeout> | undefined;

  const giveUp = () => lost.reject(timedOut(ms));

  const killGit = () => {
    controller.abort();
    exit = setTimeout(giveUp, EXIT_WAIT_MS);
  };

  const limit = setTimeout(killGit, ms);
  const signal = interruptSignal(controller.signal) ?? controller.signal;

  try {
    const value = await Promise.race([underSignal(signal, run), lost.promise]);

    // A killed git can read as an answer ("not merged"), so what it said doesn't count.
    if (controller.signal.aborted) throw timedOut(ms);

    return value;
  } catch (cause) {
    throw controller.signal.aborted ? timedOut(ms) : cause;
  } finally {
    clearTimeout(limit);
    clearTimeout(exit);
  }
};

/** Git work that fails with `E-GIT-TIMEOUT` after `ms`, inside an uninterruptible region too. */
export const gitWithin = <A>(ms: number, run: () => Promise<A>) =>
  finishingGit({
    try: () => limited(ms, run),
    catch: (cause) =>
      cause instanceof ConstellationTransferError
        ? cause
        : new ConstellationTransferError({
            code: "E-GIT",
            message: cause instanceof Error ? cause.message : String(cause),
            retryable: true,
          }),
  });
