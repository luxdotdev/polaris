import { expect, test } from "bun:test";
import { type Schedule, ScheduleTarget, SessionId, Starter, TurnId } from "@polaris/protocol";
import { Effect, Fiber, Result } from "effect";
import { startBudgetRefusal, starterChain } from "../engine/sessionGrantPolicy.ts";
import { makeFakeDriver, makeFakes } from "../engine/testing.ts";
import { waitForModel } from "./events.testing.ts";
import type { ReadModel } from "../store/model.ts";
import { patchSession } from "../store/patch.ts";
import type { Actor } from "../transport/actor.ts";
import {
  FOREIGN_CHAIN_REFUSAL,
  OTHER_SESSION_REFUSAL,
  scheduleAuthorityOf,
  type ScheduleAction,
} from "./authority.ts";
import {
  agent,
  allowStarts,
  child,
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

// V-321: with the schedule Grant at Workspace scope, another chain rewrote and ran a session's Schedule.
test("at Workspace scope another chain's Schedule, own-session or new-session, may be paused or cancelled, never changed, resumed or run", () =>
  run(
    Effect.gen(function* () {
      const s = yield* setup();
      yield* s.start(other);
      yield* waitForModel((m) => m.sessions.get(other)?.session.state === "working");
      yield* allowStarts(s);

      const own = yield* made(s, root, ownSession(root));
      const roots = [own, patchSchedule(own, { target: input(s.workspace).target })];
      yield* made(s, other, ownSession(other), "workspace");

      for (const schedule of roots) {
        for (const action of ["change", "runNow", "resume"] as const)
          expect(yield* outcome(s, schedule, action, agent(other), { message: "Injected" })).toBe(
            FOREIGN_CHAIN_REFUSAL
          );

        for (const action of ["pause", "cancel"] as const)
          expect(yield* outcome(s, schedule, action, agent(other))).toBe("allowed");

        expect(yield* outcome(s, schedule, "change", agent(root), { message: "Mine" })).toBe(
          "allowed"
        );
        expect(yield* outcome(s, schedule, "runNow", user)).toBe("allowed");
      }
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
        withheld: (_model, sessionId) => Effect.succeed(sessionId === root ? reason : null),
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

// V-334: a child in the maker's chain rewrote and ran its Starter's own-session Schedule.
test("an own-session Schedule is changed, resumed or run only by its session or the user; the rest of its chain only pauses or cancels", () =>
  run(
    Effect.gen(function* () {
      const s = yield* setup();
      // Started with a one-time Allow, so the Schedule fires with no Grant the child lacks.
      const starting = yield* Effect.forkChild(s.start(child, root));
      yield* s.respond(root, true, undefined, "start");
      yield* Fiber.join(starting);
      const own = yield* made(s, root, ownSession(root));
      yield* made(s, child, ownSession(child), "workspace");

      for (const action of ["change", "runNow", "resume"] as const)
        expect(yield* outcome(s, own, action, agent(child), { message: "Injected" })).toBe(
          OTHER_SESSION_REFUSAL
        );

      for (const action of ["pause", "cancel"] as const)
        expect(yield* outcome(s, own, action, agent(child))).toBe("allowed");

      expect(yield* outcome(s, own, "change", agent(root), { message: "Mine" })).toBe("allowed");
      expect(yield* outcome(s, own, "runNow", user)).toBe("allowed");
    })
  ));

// V-334: a chain member retargeted its maker's Schedule into its own session.
test("a change can't point a Schedule into a session other than the one that made it", () =>
  run(
    Effect.gen(function* () {
      const s = yield* setup();
      yield* allowStarts(s);
      const starts = yield* made(s, root, input(s.workspace).target);
      const grandchild = SessionId.make("grandchild");
      const starting = yield* Effect.forkChild(s.start(grandchild, child));
      yield* s.respond(child, true, "workspace", "start");
      yield* Fiber.join(starting);
      yield* made(s, child, ownSession(child), "workspace");

      const retarget = (target: ScheduleTarget) =>
        Effect.map(
          Effect.result(s.policy.authorize(starts, "change", agent(child), { change: { target } })),
          (result) =>
            Result.isSuccess(result)
              ? "allowed"
              : "reason" in result.failure && result.failure.reason
        );

      expect(yield* retarget(ownSession(child))).toBe(
        "An own-session Schedule sends Turns only into the session that made it; make a new Schedule there instead."
      );
      expect(yield* retarget(ownSession(root))).toBe(
        "An agent's Schedule sends Turns only to the agent's own session."
      );
      expect(yield* retarget(input(s.workspace).target)).toBe("allowed");
    })
  ));

/** Adds a running session `id` that `starter` started. */
const running = (model: ReadModel, id: SessionId, starter: Starter): ReadModel => {
  const record = model.sessions.get(root)!;
  const sessions = new Map(model.sessions);

  sessions.set(id, {
    ...record,
    session: patchSession(record.session, { id, state: "working", starter, startLimit: null }),
  });

  return { ...model, sessions };
};

/** Every start the policy lets the chain make, by the Schedule and by each session, until none is. */
const startEverything = (model: ReadModel, schedule: Schedule, check: Setup["policy"]["check"]) => {
  let now = model;

  for (let n = 0, grew = true; grew && n < 200;) {
    grew = false;

    if (check(schedule, now) === null) {
      now = running(now, SessionId.make(`s${n++}`), scheduleStarter(schedule));
      grew = true;
    }

    for (const id of [...now.sessions.keys()].filter((id) => starterChain(now, id).has(root)))
      if (startBudgetRefusal(now, id) === null) {
        now = running(
          now,
          SessionId.make(`s${n++}`),
          Starter.cases.AgentSession.make({ sessionId: id })
        );
        grew = true;
      }
  }

  return [...now.sessions.values()].filter(
    ({ session }) => session.id !== root && starterChain(now, session.id).has(root)
  ).length;
};

const scheduleStarter = (schedule: Schedule) =>
  Starter.cases.Schedule.make({ scheduleId: schedule.id, chain: schedule.chain });

// V-323: each Schedule-started session had a fresh start budget: 35 running under a limit of 5.
test.each([
  ["the Host's limit of 5", null, 10],
  ["a start limit of 1 the user set on the maker", 1, 2],
])(
  "under %s, a maker's chain runs at most its own budget plus its Schedules' one",
  (_, startLimit, bound) =>
    run(
      Effect.gen(function* () {
        const s = yield* setup();
        yield* allowStarts(s);
        const starts = yield* made(s, root, input(s.workspace).target);
        const model = patched(yield* s.store.model, root, { startLimit });

        expect(startEverything(model, starts, s.policy.check)).toBe(bound);
      })
    )
);
