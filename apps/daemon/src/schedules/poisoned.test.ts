import { expect, test } from "bun:test";
import { DomainEvent, ScheduleId, ScheduleRule, ScheduleShortId } from "@polaris/protocol";
import { Effect } from "effect";
import { makeFakeDriver, makeFakes, waitFor } from "../engine/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { patchSchedule } from "./fold.ts";
import {
  create,
  daemon,
  firedAt,
  registerWorkspace,
  run,
  scheduleInput,
  startedBy,
  stateFile,
  testClock,
} from "./live.testing.ts";

const once = ScheduleRule.cases.Once.make({ at: "2026-12-10T15:01:00.000Z" });

/** A Schedule saved before the protocol bounded grace: adding it to the due time throws. */
const POISON = ScheduleId.make("poisoned");

// V-325: one Schedule that can't be evaluated stopped every firing on the Host and spun the timer.
test("a stored Schedule whose grace can't be added is paused as invalid; the others still fire, after a restart too", async () => {
  const f = {
    filename: stateFile(),
    driver: makeFakeDriver("claude"),
    fakes: makeFakes(),
    clock: testClock(),
  };

  await Effect.runPromise(f.clock.setTime(Date.parse("2026-12-10T15:00:00Z")));

  const users = await run(
    daemon(f),
    Effect.gen(function* () {
      const store = yield* EventStore;
      const input = scheduleInput(yield* registerWorkspace, { rule: once });
      const made = yield* create(input);

      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            DomainEvent.cases.ScheduleCreated.make({
              schedule: patchSchedule(made, {
                id: POISON,
                shortId: ScheduleShortId.make("s2"),
                graceSeconds: 9_000_000_000_000_000,
              }),
            }),
          ]),
      });

      return input.scheduleId;
    })
  );

  await run(
    daemon(f),
    Effect.gen(function* () {
      yield* f.clock.setTime(Date.parse("2026-12-10T15:01:00Z"));
      const fired = yield* firedAt(users, "2026-12-10T15:01:00.000Z");
      expect(fired.lastFiring?.outcome._tag).toBe("Fired");

      const model = yield* waitFor(
        (m) => m.schedules?.schedules.get(POISON)?.state === "paused",
        2000,
        "the poisoned Schedule paused"
      );

      expect(model.schedules?.schedules.get(POISON)).toMatchObject({
        pauseReason: "invalid",
        nextFiringAt: null,
      });
      expect(yield* startedBy(POISON)).toHaveLength(0);
    })
  );
});
