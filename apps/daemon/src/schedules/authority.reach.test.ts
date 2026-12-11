import { expect, test } from "bun:test";
import { type Schedule, ScheduleTarget, SessionId, Starter, TurnId } from "@polaris/protocol";
import { Effect, Fiber, Result } from "effect";
import { starterChain } from "../engine/sessionGrantPolicy.ts";
import { makeFakeDriver, makeFakes, waitFor } from "../engine/testing.ts";
import { patchSession } from "../store/patch.ts";
import type { Actor } from "../transport/actor.ts";
import { scheduleAuthorityOf, type ScheduleAction } from "./authority.ts";
import {
  agent,
  allowStarts,
  input,
  other,
  patched,
  root,
  runWith,
  scheduleOf,
  setup,
  user,
} from "./authority.testing.ts";
import { patchSchedule } from "./fold.ts";

const run = (program: Parameters<typeof runWith>[0]) =>
  runWith(program, makeFakes(), makeFakeDriver("codex"));

type Setup = Effect.Success<ReturnType<typeof setup>>;

/** Why `authorize` refused, or "allowed". */
const outcome = (
  s: Setup,
  schedule: Schedule,
  action: ScheduleAction,
  by: Actor,
  change?: { readonly message: string }
) =>
  Effect.map(
    Effect.result(s.policy.authorize(schedule, action, by, change === undefined ? {} : { change })),
    (result) => {
      if (Result.isSuccess(result)) return "allowed";

      return "reason" in result.failure ? result.failure.reason : result.failure._tag;
    }
  );

/** `owner` makes a Schedule after the user allows it, remembered at `scope`. */
const made = (
  s: Setup,
  owner: SessionId,
  target: ScheduleTarget,
  scope: "session" | "workspace" = "session"
) =>
  Effect.gen(function* () {
    const admitting = yield* Effect.forkChild(
      s.policy.admit(input(s.workspace, target), agent(owner), yield* s.store.model)
    );

    yield* s.respond(owner, true, scope);

    return scheduleOf(yield* Fiber.join(admitting), s.workspace, target);
  });

const ownSession = (sessionId: SessionId) => ScheduleTarget.cases.OwnSession.make({ sessionId });

// V-321: with the schedule Grant at Workspace scope, another chain rewrote and ran a session's own Schedule.
test("at Workspace scope another chain's own-session Schedule may be paused or cancelled, never changed, resumed or run", () =>
  run(
    Effect.gen(function* () {
      const s = yield* setup();
      yield* s.start(other);
      yield* waitFor((m) => m.sessions.get(other)?.session.state === "working");

      const roots = yield* made(s, root, ownSession(root));
      yield* made(s, other, ownSession(other), "workspace");

      for (const action of ["change", "runNow", "resume"] as const)
        expect(yield* outcome(s, roots, action, agent(other), { message: "Injected" })).toContain(
          "only the session that made it, or the user, can change, resume or run it"
        );

      for (const action of ["pause", "cancel"] as const)
        expect(yield* outcome(s, roots, action, agent(other))).toBe("allowed");

      expect(yield* outcome(s, roots, "change", agent(root), { message: "Mine" })).toBe("allowed");
      expect(yield* outcome(s, roots, "runNow", user)).toBe("allowed");

      // Another chain's NewSession Schedule stays manageable at Workspace scope.
      const fake = patchSchedule(roots, { target: input(s.workspace).target });
      expect(yield* outcome(s, fake, "change", agent(other), { message: "Later" })).toBe("allowed");
    })
  ));

// V-328: the agent resumed or ran a Schedule the user had paused.
test("a Schedule the user paused is resumed or run only by the user; one an agent paused, by the agent too", () =>
  run(
    Effect.gen(function* () {
      const s = yield* setup();
      const mine = yield* made(s, root, ownSession(root));
      const byUser = patchSchedule(mine, { state: "paused", pauseReason: "user" });

      for (const action of ["resume", "runNow"] as const) {
        expect(yield* outcome(s, byUser, action, agent(root))).toBe(
          "The user paused this Schedule: only the user can resume or run it."
        );
        expect(yield* outcome(s, byUser, action, user)).toBe("allowed");
      }

      const byAgent = patchSchedule(mine, { state: "paused", pauseReason: "requested" });
      expect(yield* outcome(s, byAgent, "resume", agent(root))).toBe("allowed");
    })
  ));

// V-327: a paired Sweep's pair or an Inspector scheduled work over the Daemon socket.
test("a session the Daemon withholds scheduling from may pause and cancel, but not make, change, resume or run", () =>
  run(
    Effect.gen(function* () {
      const s = yield* setup();
      const mine = yield* made(s, root, ownSession(root));

      const reason =
        "This session is a pair of R1's paired Sweeps and works alone until they settle.";

      const policy = scheduleAuthorityOf({
        model: s.store.model,
        authorizeSessionAction: s.engine.authorizeSessionAction,
        agentLimit: Effect.succeed(10),
        schedulesOf: () => s.book,
        withheld: (_model, sessionId) => (sessionId === root ? reason : null),
      });

      const create = yield* Effect.result(
        policy.admit(input(s.workspace, ownSession(root)), agent(root), yield* s.store.model)
      );

      expect(Result.isFailure(create) && "reason" in create.failure && create.failure.reason).toBe(
        reason
      );

      for (const action of ["change", "resume", "runNow"] as const) {
        const refused = yield* Effect.result(
          policy.authorize(mine, action, agent(root), { change: { message: "Later" } })
        );

        expect(
          Result.isFailure(refused) && "reason" in refused.failure && refused.failure.reason
        ).toBe(reason);
      }

      for (const action of ["pause", "cancel"] as const)
        yield* policy.authorize(mine, action, agent(root));
    })
  ));

// V-326: a NewSession Schedule kept firing in its old mode after the user lowered or archived its maker.
test("a NewSession Schedule is refused once its maker is archived or runs in a lower mode than it starts", () =>
  run(
    Effect.gen(function* () {
      const s = yield* setup();
      yield* allowStarts(s);
      const starts = yield* made(s, root, input(s.workspace).target);
      const now = yield* s.store.model;

      expect(s.policy.check(starts, now)).toBeNull();

      const lowered = s.policy.check(starts, patched(now, root, { permissionMode: "plan" }));
      expect(lowered).toEqual({
        reason: "revoked",
        detail:
          "The session that made this Schedule now runs in plan, below the supervised it would start a session in.",
      });

      const archived = s.policy.check(starts, patched(now, root, { state: "archived" }));
      expect(archived?.detail).toContain("is archived");
    })
  ));

// V-323: a Subagent with the Grants started sessions through a NewSession Schedule.
test("a Polaris Subagent can't make a NewSession Schedule, and one it made doesn't fire", () =>
  run(
    Effect.gen(function* () {
      const s = yield* setup();
      yield* allowStarts(s);
      const starts = yield* made(s, root, input(s.workspace).target);

      const asSubagent = patched(yield* s.store.model, root, {
        subagent: {
          parentSessionId: other,
          parentTurnId: TurnId.make("t"),
          name: "helper",
          background: false,
        },
      });

      const refusal = "A Polaris Subagent can't start sessions, so its Schedules can't either.";

      const admitted = yield* Effect.result(
        s.policy.admit(input(s.workspace), agent(root), asSubagent)
      );

      expect(
        Result.isFailure(admitted) && "reason" in admitted.failure && admitted.failure.reason
      ).toBe(refusal);
      expect(s.policy.check(starts, asSubagent)).toEqual({ reason: "revoked", detail: refusal });
    })
  ));

// V-323: a Schedule-started session had a fresh chain, and each Schedule its own running budget.
test("a session an agent's Schedule started stays in its maker's chain, and the chain's Schedules share one running budget", () =>
  run(
    Effect.gen(function* () {
      const s = yield* setup();
      yield* allowStarts(s);
      const first = yield* made(s, root, input(s.workspace).target);
      const second = scheduleOf(first, s.workspace);
      const spawned = SessionId.make("spawned");

      const model = patched({ ...(yield* s.store.model), sessionStartLimit: 1 }, root, {});
      const record = model.sessions.get(root)!;
      const sessions = new Map(model.sessions);

      sessions.set(spawned, {
        ...record,
        session: patchSession(record.session, {
          id: spawned,
          state: "working",
          starter: Starter.cases.Schedule.make({ scheduleId: first.id, chain: first.chain }),
        }),
      });
      const now = { ...model, sessions };

      expect([...starterChain(now, spawned)]).toEqual([spawned, root]);
      expect(s.policy.check(second, now)?.reason).toBe("limit");
      expect(s.policy.check(second, { ...now, sessionStartLimit: 2 })).toBeNull();
    })
  ));
