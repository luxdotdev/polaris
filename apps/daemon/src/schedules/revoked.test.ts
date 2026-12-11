import { expect, test } from "bun:test";
import { ScheduleRule } from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { makeFakeDriver, makeFakes } from "../engine/testing.ts";
import {
  create,
  daemon,
  permissivePolicy,
  registerWorkspace,
  run,
  runNow,
  scheduleInput,
  startedBy,
  stateFile,
  testClock,
} from "./live.testing.ts";
import { command } from "./testing.ts";

const once = ScheduleRule.cases.Once.make({ at: "2026-12-10T16:00:00.000Z" });

// V-318: authority was checked on a snapshot and the firing dispatched after, so a revoke between them didn't stop it.
test("a Grant revoked after the firing's first check but before its commit stops it: refused, nothing started", async () => {
  let checks = 0;

  const f = {
    filename: stateFile(),
    driver: makeFakeDriver("claude"),
    fakes: makeFakes(),
    clock: testClock(),
    // The first check passes; by the commit's check the user has revoked the Grant.
    policy: permissivePolicy(() =>
      ++checks === 1
        ? null
        : {
            reason: "revoked",
            detail: "The schedule Grant this Schedule was made under was revoked.",
          }
    ),
  };

  await Effect.runPromise(f.clock.setTime(Date.parse("2026-12-10T15:00:00Z")));

  await run(
    daemon(f),
    Effect.gen(function* () {
      const made = yield* create(scheduleInput(yield* registerWorkspace, { rule: once }));
      const after = yield* runNow(made.id, command());
      const outcome = after.lastFiring?.outcome;

      expect(checks).toBeGreaterThanOrEqual(2);
      expect(Predicate.isTagged(outcome, "Failed") && outcome.reason).toBe("revoked");
      expect(yield* startedBy(made.id)).toHaveLength(0);
    })
  );
});
