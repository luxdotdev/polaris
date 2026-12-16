import { expect, test } from "bun:test";
import { ScheduleRule, SessionId, Starter } from "@polaris/protocol";
import { Effect } from "effect";
import { makeFakeDriver, makeFakes } from "../engine/testing.ts";
import { userActor } from "../transport/actor.ts";
import {
  create,
  daemon,
  registerWorkspace,
  run,
  runNow,
  scheduleInput,
  startedBy,
  stateFile,
  testClock,
} from "./live.testing.ts";
import { Schedules } from "./service.ts";
import { command } from "./testing.ts";

const once = ScheduleRule.cases.Once.make({ at: "2026-12-10T16:00:00.000Z" });

// V-328: a pause recorded only "requested", so an agent could resume what the user paused.
test("the user's pause is recorded as the user's; an agent's as requested", async () => {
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
      const schedules = yield* Schedules;
      const workspaceId = yield* registerWorkspace;
      const agent = { kind: "agentSession", sessionId: SessionId.make("maker") } as const;
      const users = yield* create(scheduleInput(workspaceId, { rule: once }));
      const agents = yield* create(scheduleInput(workspaceId, { rule: once }));

      expect((yield* schedules.pause(users.id, userActor, command())).pauseReason).toBe("user");
      expect((yield* schedules.pause(agents.id, agent, command())).pauseReason).toBe("requested");
    })
  );
});

// V-323: a firing's session had a fresh Starter chain, outside the agent's that made the Schedule.
test("a session an agent's Schedule starts carries that agent's Starter chain", async () => {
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
      const maker = SessionId.make("maker");
      const workspaceId = yield* registerWorkspace;

      const made = yield* create(scheduleInput(workspaceId, { rule: once }), {
        kind: "agentSession",
        sessionId: maker,
      });

      yield* runNow(made.id, command());
      const [started] = yield* startedBy(made.id);

      expect(started?.session.starter).toEqual(
        Starter.cases.Schedule.make({ scheduleId: made.id, chain: [maker] })
      );
    })
  );
});
