import { describe, expect, test } from "bun:test";
import { Effect, Fiber, Predicate } from "effect";
import { gateFiringCommits } from "./admission.testing.ts";
import { requestReceipt } from "./firing.ts";
import { runningStartedBySchedule } from "./authority.ts";
import { fixture, history, setTime, START } from "./handoff.testing.ts";
import {
  create,
  cron,
  daemon,
  permissivePolicy,
  registerWorkspace,
  run,
  runNow,
  scheduleInput,
  startedBy,
} from "./live.testing.ts";
import { command } from "./testing.ts";

describe("checks inside the firing's commit", () => {
  test("two runs at once with one free slot start one session; the other is refused", async () => {
    const f = fixture();
    await Effect.runPromise(setTime(f, START));

    const policy = permissivePolicy((schedule, current) =>
      runningStartedBySchedule(current, schedule.id) >= 1
        ? { reason: "limit", detail: "This Schedule already has 1 running session." }
        : null
    );

    const first = command();
    const second = command();
    const gate = gateFiringCommits(first, second);
    await run(
      daemon({ ...f, policy, wrapStore: gate.wrapStore }),
      Effect.gen(function* () {
        const input = scheduleInput(yield* registerWorkspace, { rule: cron("0 9 * * *") });
        yield* create(input);

        const a = yield* Effect.forkChild(runNow(input.scheduleId, first));
        const b = yield* Effect.forkChild(runNow(input.scheduleId, second));
        yield* gate.arrived;
        yield* gate.release;
        yield* Fiber.join(a);
        yield* Fiber.join(b);

        expect(yield* startedBy(input.scheduleId)).toHaveLength(1);
        const outcomes = yield* history;
        expect(outcomes.map((e) => e._tag).sort()).toEqual(["ScheduleFailed", "ScheduleFired"]);
        expect(outcomes.find((e) => Predicate.isTagged(e, "ScheduleFailed"))).toMatchObject({
          reason: "limit",
        });
        expect(new Set(outcomes.map((e) => e.firingId))).toEqual(
          new Set([requestReceipt(first), requestReceipt(second)])
        );
      })
    );
  });
});
