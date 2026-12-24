/** V-327: the Daemon's own policy layer withholds Schedules from a running pair, not only the tools. */
import { expect, test } from "bun:test";
import { Effect } from "effect";
import { sweepingEvents } from "../constellation/sweeps/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { waitForModel } from "./events.testing.ts";
import { AGENT, fixture, ownSchedule, setTime, START } from "./handoff.testing.ts";
import { daemon, run } from "./live.testing.ts";
import { ScheduleAuthorityPolicy } from "./policy.ts";

test("a pair of a running paired Sweep creates no Schedule and asks the user for none", () => {
  const f = fixture();

  return run(
    daemon({ ...f, policy: ScheduleAuthorityPolicy.layer }),
    Effect.gen(function* () {
      yield* setTime(f, START);
      const store = yield* EventStore;

      yield* store.commit({
        commandId: null,
        decide: () => Effect.succeed(sweepingEvents(AGENT)),
      });

      const asked = waitForModel((m) => (m.sessions.get(AGENT)?.pending.size ?? 0) > 0);

      const outcome = yield* Effect.raceFirst(
        Effect.flip(ownSchedule()),
        Effect.as(asked, "asked the user")
      );

      expect(JSON.stringify(outcome)).toContain("paired Sweeps and works alone");
      expect((yield* store.model).schedules?.schedules.size ?? 0).toBe(0);
    })
  );
});
