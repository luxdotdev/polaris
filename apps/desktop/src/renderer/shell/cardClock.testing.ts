/** A virtual clock for the offline card's timers: its unit tests and its Tear model. */
import type { CardClock } from "./offlineCard.ts";

/** A clock that moves only when told: timers due by `now` run in order. */
export const virtualClock = () => {
  let now = 0;
  let next = 0;
  const timers = new Map<number, { readonly at: number; readonly run: () => void }>();

  const clock: CardClock = {
    set: (run, ms) => {
      next += 1;
      const id = next;

      timers.set(id, { at: now + ms, run });

      return () => void timers.delete(id);
    },
  };

  const advance = (to: number) => {
    for (;;) {
      const due = [...timers].filter(([, t]) => t.at <= to).sort(([, a], [, b]) => a.at - b.at)[0];

      if (due === undefined) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].run();
    }

    now = to;
  };

  return {
    clock,
    advance,
    now: () => now,
    pending: () => timers.size,
    /** When each pending timer is due. */
    due: () => [...timers.values()].map((t) => t.at),
  };
};
