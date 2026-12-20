import { expect, test } from "bun:test";
import { DomainEvent, ScheduleId, ScheduleRule, ScheduleShortId } from "@polaris/protocol";
import { Effect } from "effect";
import { makeFakeDriver, makeFakes } from "../engine/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { patchSchedule } from "./fold.ts";
import {
  cancel,
  create,
  daemon,
  registerWorkspace,
  run,
  scheduleInput,
  stateFile,
  testClock,
} from "./live.testing.ts";
import { command } from "./testing.ts";

const once = ScheduleRule.cases.Once.make({ at: "2026-12-10T16:00:00.000Z" });

// V-322: a Schedule saved under the id "s2" took every call that named the short id s2.
test("a short id names the Schedule numbered with it, not one whose chosen id looks like it", async () => {
  const f = {
    filename: stateFile(),
    driver: makeFakeDriver("claude"),
    fakes: makeFakes(),
    clock: testClock(),
  };

  await Effect.runPromise(f.clock.setTime(Date.parse("2026-12-10T15:00:00Z")));

  await run(
    daemon(f),
    Effect.gen(function* () {
      const store = yield* EventStore;
      const workspaceId = yield* registerWorkspace;
      const first = yield* create(scheduleInput(workspaceId, { rule: once }));
      const decoy = ScheduleId.make("s3");

      // Saved before ids were checked: the protocol now refuses this id on create.
      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            DomainEvent.cases.ScheduleCreated.make({
              schedule: patchSchedule(first, { id: decoy, shortId: ScheduleShortId.make("s2") }),
            }),
          ]),
      });

      const victim = yield* create(scheduleInput(workspaceId, { rule: once }));
      expect(victim.shortId).toBe(ScheduleShortId.make("s3"));
      yield* cancel(ScheduleId.make("s3"), command());

      const left = (yield* store.model).schedules!.schedules;
      expect(left.has(victim.id)).toBe(false);
      expect(left.has(decoy)).toBe(true);
    })
  );
});
