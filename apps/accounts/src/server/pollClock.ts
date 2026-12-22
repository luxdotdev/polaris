import { Context } from "effect";

/** The clock a long-poll waits on; tests hold it still and say when a poll rereads. */
export interface PollTiming {
  readonly now: () => number;
  /** Calls `wake` in `ms`; returns a cancel. A poll calls it only once it is listening for changes. */
  readonly after: (ms: number, wake: () => void) => () => void;
}

const systemTiming: PollTiming = {
  now: Date.now,
  after: (ms, wake) => {
    const timer = setTimeout(wake, ms);

    return () => clearTimeout(timer);
  },
};

export const PollClock = Context.Reference<PollTiming>("@polaris/accounts/PollClock", {
  defaultValue: () => systemTiming,
});
