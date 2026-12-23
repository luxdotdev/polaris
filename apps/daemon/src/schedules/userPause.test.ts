/** V-328: the user's pause holds against an agent, whatever was paused or asked for before it. */
import { expect, test } from "bun:test";
import { ApprovalDecision, Command, type RequestId, type ScheduleId } from "@polaris/protocol";
import { Effect, Fiber } from "effect";
import { EventStore } from "../store/EventStore.ts";
import { userActor } from "../transport/actor.ts";
import { waitForModel } from "./events.testing.ts";
import { AGENT, fixture, history, ownSchedule, setTime, START } from "./handoff.testing.ts";
import { daemon, dispatch, type Env, run } from "./live.testing.ts";
import { ScheduleAuthorityPolicy } from "./policy.ts";
import { Schedules } from "./service.ts";
import { command } from "./testing.ts";

const agent = { kind: "agentSession", sessionId: AGENT } as const;

const REFUSED = "The user paused this Schedule: only the user can resume or run it.";

const answered = new Set<RequestId>();

/** The Grant Approval the agent's session waits on, once per request. */
const asked = Effect.gen(function* () {
  const model = yield* waitForModel((m) =>
    [...(m.sessions.get(AGENT)?.pending.keys() ?? [])].some((id) => !answered.has(id))
  );

  const id = [...model.sessions.get(AGENT)!.pending.keys()].find((r) => !answered.has(r))!;
  answered.add(id);

  return id;
});

const allow = (requestId: RequestId) =>
  dispatch(
    Command.cases.RespondToApproval.make({
      sessionId: AGENT,
      requestId,
      decision: ApprovalDecision.cases.Allow.make({ remember: false }),
    })
  );

const stored = (id: ScheduleId) =>
  Effect.map(
    Effect.flatMap(EventStore, (store) => store.model),
    (m) => m.schedules!.schedules.get(id)
  );

/** The agent's own Schedule under the Daemon's real policy, each Approval allowed once. */
const withSchedule = (program: (id: ScheduleId) => Effect.Effect<void, unknown, Env>) => {
  const f = fixture();

  return run(
    daemon({ ...f, policy: ScheduleAuthorityPolicy.layer }),
    Effect.gen(function* () {
      yield* setTime(f, START);
      const making = yield* Effect.forkChild(ownSchedule());
      yield* allow(yield* asked);
      yield* program((yield* Fiber.join(making)).scheduleId);
    })
  );
};

test("the user's pause takes over one an agent paused, so the agent can't resume it", () =>
  withSchedule((id) =>
    Effect.gen(function* () {
      const schedules = yield* Schedules;
      yield* schedules.pause(id, agent, command());
      expect((yield* schedules.pause(id, userActor, command())).pauseReason).toBe("user");
      // An agent's own pause after it doesn't take it back.
      expect((yield* schedules.pause(id, agent, command())).pauseReason).toBe("user");

      expect(yield* Effect.flip(schedules.resume(id, agent, command()))).toMatchObject({
        reason: REFUSED,
      });
      expect((yield* schedules.resume(id, userActor, command())).state).toBe("active");
    })
  ));

for (const action of ["resume", "runNow"] as const)
  test(`an agent's ${action} waiting on its Approval is refused once the user pauses`, () =>
    withSchedule((id) =>
      Effect.gen(function* () {
        const schedules = yield* Schedules;

        if (action === "resume") yield* schedules.pause(id, agent, command());

        const acting = yield* Effect.forkChild(
          Effect.flip(schedules[action](id, agent, command()))
        );

        const request = yield* asked;
        yield* schedules.pause(id, userActor, command());
        yield* allow(request);

        expect(yield* Fiber.join(acting)).toMatchObject({ reason: REFUSED });
        expect(yield* stored(id)).toMatchObject({
          state: "paused",
          pauseReason: "user",
          pending: [],
        });
        expect(yield* history).toEqual([]);
      })
    ));
