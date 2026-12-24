import { expect, test } from "bun:test";
import {
  ScheduleAuthority,
  ScheduleTarget,
  SessionId,
  Starter,
  WorkspaceId,
} from "@polaris/protocol";
import { Effect, Fiber, Result } from "effect";
import { scheduleTargetRefusal } from "./authority.ts";
import { scheduleDescription } from "./description.ts";
import { waitForModel } from "./events.testing.ts";
import { patchSchedule } from "./fold.ts";
import { sessionActionGrant } from "../engine/sessionGrantPolicy.ts";
import { makeFakeDriver, makeFakes } from "../engine/testing.ts";
import {
  root,
  other,
  child,
  agent,
  user,
  newSession,
  input,
  scheduleOf,
  patched,
  without,
  setup,
  runWith,
  allowStarts,
} from "./authority.testing.ts";

const run = (program: Parameters<typeof runWith>[0]) =>
  runWith(program, makeFakes(), makeFakeDriver("codex"));

test("the schedule RPCs ask for the schedule Grant, not the user's", () => {
  for (const rpc of [
    "schedules.create",
    "schedules.change",
    "schedules.resume",
    "schedules.runNow",
  ])
    expect(sessionActionGrant({ rpc })).toBe("schedule");
  expect(sessionActionGrant({ rpc: "schedules.list" })).toBe("read");
  expect(sessionActionGrant({ rpc: "schedules.readTime" })).toBe("client");
});

test("an agent's create asks for the schedule Grant with the Schedule shown; a denial refuses it", () =>
  run(
    Effect.gen(function* () {
      const s = yield* setup();
      const target = ScheduleTarget.cases.OwnSession.make({ sessionId: root });
      const model = yield* s.store.model;

      const admitting = yield* Effect.forkChild(
        Effect.result(s.policy.admit(input(s.workspace, target), agent(root), model))
      );

      const request = yield* s.respond(root, false);
      expect(request.grant?.kind).toBe("schedule");
      expect(request.detail).toContain("Check the deploy");
      expect(request.detail).toContain("0 12 * * 0");
      const refused = yield* Fiber.join(admitting);
      expect(Result.isFailure(refused) && refused.failure._tag).toBe("NotGranted");

      const again = yield* Effect.forkChild(
        s.policy.admit(input(s.workspace, target), agent(root), model)
      );

      yield* s.respond(root, true, "session");
      const owner = yield* Fiber.join(again);
      expect(owner.creator).toEqual(Starter.cases.AgentSession.make({ sessionId: root }));
      expect(ScheduleAuthority.guards.Agent(owner.authority) && owner.authority.held).toBe(
        "session"
      );
      expect(ScheduleAuthority.guards.Agent(owner.authority) && owner.authority.grant).toContain(
        "schedule"
      );

      const remembered = yield* s.policy.admit(input(s.workspace, target), agent(root), model);
      expect(remembered.chain).toEqual([root]);

      const users = yield* s.policy.admit(input(s.workspace, newSession("auto")), user, model);
      expect(users.authority._tag).toBe("User");
    })
  ));

test("a Schedule may not exceed its creator's Workspace, Harness, permission mode or start Grant", () =>
  run(
    Effect.gen(function* () {
      const s = yield* setup();
      const model = yield* s.store.model;

      const reason = (target: ScheduleTarget, workspace = s.workspace) =>
        Effect.map(
          Effect.result(s.policy.admit(input(workspace, target), agent(root), model)),
          (result) =>
            Result.isFailure(result) && "reason" in result.failure ? result.failure.reason : ""
        );

      expect(yield* reason(newSession())).toContain("start Grant");
      yield* allowStarts(s);
      const now = yield* s.store.model;

      const refusal = (target: ScheduleTarget, workspace = s.workspace) =>
        Effect.map(
          Effect.result(s.policy.admit(input(workspace, target), agent(root), now)),
          (result) =>
            Result.isFailure(result) && "reason" in result.failure ? result.failure.reason : ""
        );

      expect(yield* refusal(newSession("full-access"))).toContain("only the user can schedule");
      expect(yield* refusal(newSession("supervised", "claude"))).toContain("can start only codex");
      expect(yield* refusal(newSession(), WorkspaceId.make("elsewhere"))).toContain(
        "own Workspace"
      );
      expect(yield* refusal(ScheduleTarget.cases.OwnSession.make({ sessionId: child }))).toContain(
        "own session"
      );
    })
  ));

test("an agent schedules a session with Daybreak only from a session that has it, and the Approval says so", () =>
  run(
    Effect.gen(function* () {
      const s = yield* setup();
      yield* allowStarts(s);
      const plain = yield* s.store.model;
      const { start } = newSession();

      const target = ScheduleTarget.cases.NewSession.make({
        start: { ...start, model: "gpt-6-sol", daybreak: true },
      });

      const refusal = (daybreak: boolean) =>
        scheduleTargetRefusal(
          patched(plain, root, { model: "gpt-6-sol", daybreak }),
          patched(plain, root, { model: "gpt-6-sol", daybreak }).sessions.get(root)!.session,
          s.workspace,
          target
        );

      expect(refusal(false)).toContain("without Daybreak");
      expect(refusal(true)).toBeNull();
      expect(scheduleDescription(plain, input(s.workspace, target))).toContain(
        "Model: gpt-6-sol · Daybreak"
      );
    })
  ));

test("without Daybreak an agent can't send its chain's Daybreak Schedule, nor its maker fire it", () =>
  run(
    Effect.gen(function* () {
      const s = yield* setup();
      yield* allowStarts(s);
      const plain = yield* s.store.model;
      const { start } = newSession();
      const daybreak = { model: "gpt-6-sol", daybreak: true };
      const target = ScheduleTarget.cases.NewSession.make({ start: { ...start, ...daybreak } });

      const admitting = yield* Effect.forkChild(
        s.policy.admit(input(s.workspace), agent(root), plain)
      );

      yield* s.respond(root, true, "session");
      const schedule = scheduleOf(yield* Fiber.join(admitting), s.workspace, target);
      const now = yield* s.store.model;
      const on = patched(now, root, daybreak);
      const off = patched(now, root, { ...daybreak, daybreak: false });

      const refused = (model: typeof now, action: "change" | "resume" | "runNow" | "pause") =>
        s.policy.refusedAtCommit(
          model,
          schedule,
          action,
          agent(root),
          action === "change" ? { message: "Later" } : undefined
        )?.reason ?? null;

      for (const action of ["change", "resume", "runNow"] as const) {
        expect(refused(off, action)).toContain("with Daybreak");
        expect(refused(on, action)).toBeNull();
      }

      expect(refused(off, "pause")).toBeNull();

      // Taking Daybreak off the Schedule is a narrowing the same agent may make.
      const plainTarget = ScheduleTarget.cases.NewSession.make({
        start: { ...start, model: "gpt-6-sol" },
      });

      expect(
        s.policy.refusedAtCommit(off, schedule, "change", agent(root), { target: plainTarget })
      ).toBeNull();

      expect(s.policy.check(schedule, on)).toBeNull();
      expect(s.policy.check(schedule, off)).toMatchObject({ reason: "revoked" });
    })
  ));

for (const [name, state, change] of [
  ["changing", "active", { message: "Later" }],
  ["reopening", "done", { endsAt: null }],
] as const)
  test(`while the user's pause stands, ${name} a Daybreak Schedule asks the user, and without Daybreak is refused unasked`, () =>
    run(
      Effect.gen(function* () {
        const s = yield* setup();
        yield* allowStarts(s);
        const plain = yield* s.store.model;
        const { start } = newSession();
        const daybreak = { model: "gpt-6-sol", daybreak: true };
        const target = ScheduleTarget.cases.NewSession.make({ start: { ...start, ...daybreak } });

        const admitting = yield* Effect.forkChild(
          s.policy.admit(input(s.workspace), agent(root), plain)
        );

        yield* s.respond(root, true, "session");
        const owner = yield* Fiber.join(admitting);
        const schedule = scheduleOf(owner, s.workspace, target, state);

        const paused = patchSchedule(scheduleOf(owner, s.workspace, newSession(), "paused"), {
          pauseReason: "user",
        });

        s.book.push(schedule, paused);
        const now = yield* s.store.model;

        /** The refusal's reason, or the Approval it opened instead. */
        const outcome = (on: boolean) =>
          Effect.raceFirst(
            Effect.map(
              Effect.result(
                s.policy.authorize(schedule, "change", agent(root), {
                  change,
                  model: patched(now, root, { ...daybreak, daybreak: on }),
                })
              ),
              (result) =>
                Result.isFailure(result) && "reason" in result.failure ? result.failure.reason : ""
            ),
            Effect.map(
              waitForModel((m) => (m.sessions.get(root)?.pending.size ?? 0) > 0),
              (m) => [...m.sessions.get(root)!.pending.values()][0]!.detail
            )
          );

        expect(yield* outcome(false)).toContain("which this session runs without");
        expect((yield* s.store.model).sessions.get(root)?.pending.size).toBe(0);
        // The remembered Grant isn't enough while the pause stands.
        expect(yield* outcome(true)).toStartWith(`You paused ${paused.shortId},`);
      })
    ));

test("a firing is refused once the creator's Grants are revoked or its chain is gone", () =>
  run(
    Effect.gen(function* () {
      const s = yield* setup();
      yield* allowStarts(s);
      const model = yield* s.store.model;

      const admitting = yield* Effect.forkChild(
        s.policy.admit(input(s.workspace), agent(root), model)
      );

      yield* s.respond(root, true, "session");
      const owner = yield* Fiber.join(admitting);
      const schedule = scheduleOf(owner, s.workspace);
      const now = yield* s.store.model;

      expect(s.policy.check(schedule, now)).toBeNull();

      const noSchedule = patched(now, root, { grant: ["read", "comment"] });
      const revoked = s.policy.check(schedule, noSchedule);
      expect(revoked?.reason).toBe("revoked");
      expect(revoked?.detail).toContain("schedule Grant");

      const noStart = patched(now, root, { grant: ["read", "comment", "schedule"] });
      expect(s.policy.check(schedule, noStart)?.detail).toContain("start Grant");
      expect(s.policy.check(schedule, without(now, root))?.reason).toBe("revoked");

      const widened = scheduleOf(owner, s.workspace, newSession("full-access"));
      expect(s.policy.check(widened, now)?.detail).toContain("above the supervised");

      const users = scheduleOf(yield* s.policy.admit(input(s.workspace), user, now), s.workspace);
      expect(s.policy.check(users, without(now, root))).toBeNull();
    })
  ));

test("the Grant Approval shows a long message to its end", () =>
  run(
    Effect.gen(function* () {
      const s = yield* setup();
      const model = yield* s.store.model;
      const own = ScheduleTarget.cases.OwnSession.make({ sessionId: root });
      const message = `${"Check the deploy. ".repeat(100)}Then delete the old releases.`;

      const admitting = yield* Effect.forkChild(
        s.policy.admit({ ...input(s.workspace, own), message }, agent(root), model)
      );

      const request = yield* s.respond(root, true);
      yield* Fiber.join(admitting);
      expect(request.detail).toEndWith(message);
    })
  ));

test("an own-session firing is refused once that session's permission mode is widened", () =>
  run(
    Effect.gen(function* () {
      const s = yield* setup();
      const model = yield* s.store.model;
      const own = ScheduleTarget.cases.OwnSession.make({ sessionId: root });

      const admitting = yield* Effect.forkChild(
        s.policy.admit(input(s.workspace, own), agent(root), model)
      );

      yield* s.respond(root, true, "session");
      const owner = yield* Fiber.join(admitting);
      expect(owner.authority).toMatchObject({ permissionMode: "supervised" });
      const schedule = scheduleOf(owner, s.workspace, own);
      const now = yield* s.store.model;

      const widened = s.policy.check(
        schedule,
        patched(now, root, { permissionMode: "full-access" })
      );

      expect(widened?.reason).toBe("revoked");
      expect(widened?.detail).toBe(
        "This session's permission mode was widened to full-access since the Schedule was made in supervised."
      );

      for (const mode of ["supervised", "plan"] as const)
        expect(s.policy.check(schedule, patched(now, root, { permissionMode: mode }))).toBeNull();
    })
  ));

test("a Schedule's own sessions count against its start limit", () =>
  run(
    Effect.gen(function* () {
      const s = yield* setup();
      const model = yield* s.store.model;

      const schedule = scheduleOf(
        yield* s.policy.admit(input(s.workspace), user, model),
        s.workspace
      );

      const started = patched({ ...model, sessionStartLimit: 1 }, root, {
        starter: Starter.cases.Schedule.make({ scheduleId: schedule.id }),
      });

      expect(s.policy.check(schedule, started)?.reason).toBe("limit");
      expect(s.policy.check(schedule, { ...started, sessionStartLimit: 2 })).toBeNull();
    })
  ));

test("the 11th active or paused Schedule of a Starter chain is refused; the user's are never counted", () =>
  run(
    Effect.gen(function* () {
      const s = yield* setup();
      const target = ScheduleTarget.cases.OwnSession.make({ sessionId: root });
      const model = yield* s.store.model;

      const first = yield* Effect.forkChild(
        s.policy.admit(input(s.workspace, target), agent(root), model)
      );

      yield* s.respond(root, true, "session");
      const owner = yield* Fiber.join(first);

      for (let i = 0; i < 10; i++)
        s.book.push(
          scheduleOf(yield* s.policy.admit(input(s.workspace), user, model), s.workspace)
        );
      yield* s.policy.admit(input(s.workspace, target), agent(root), model);

      for (let i = 0; i < 9; i++) s.book.push(scheduleOf(owner, s.workspace, target));
      expect(s.policy.limitAtCommit(model, owner, "create")).toBeNull();
      s.book.push(scheduleOf(owner, s.workspace, target));

      const eleventh = yield* Effect.result(
        s.policy.admit(input(s.workspace, target), agent(root), model)
      );

      expect(Result.isFailure(eleventh) && eleventh.failure._tag).toBe("ScheduleLimit");
      expect(s.policy.limitAtCommit(model, owner, "create")?.limit).toBe(10);
      expect(
        s.policy.limitAtCommit(
          model,
          { chain: [], authority: ScheduleAuthority.cases.User.make({}) },
          "create"
        )
      ).toBeNull();

      // V-328: a paused Schedule still holds its place; a done one doesn't.
      s.book.pop();
      const paused = scheduleOf(owner, s.workspace, target, "paused");
      s.book.push(paused);
      expect(s.policy.limitAtCommit(model, owner, "create")?.limit).toBe(10);
      expect(s.policy.limitAtCommit(model, paused, "resume")).toBeNull();
      s.book.pop();
      s.book.push(scheduleOf(owner, s.workspace, target, "done"));
      expect(s.policy.limitAtCommit(model, owner, "create")).toBeNull();
    })
  ));

test("an agent sees and changes only its Starter chain's Schedules, unless it holds the Grant for the Workspace", () =>
  run(
    Effect.gen(function* () {
      const s = yield* setup();
      yield* s.start(other);
      yield* waitForModel((m) => m.sessions.get(other)?.session.state === "working");
      const model = yield* s.store.model;
      const target = ScheduleTarget.cases.OwnSession.make({ sessionId: root });

      const admitting = yield* Effect.forkChild(
        s.policy.admit(input(s.workspace, target), agent(root), model)
      );

      yield* s.respond(root, true, "session");
      const mine = scheduleOf(yield* Fiber.join(admitting), s.workspace, target);
      const now = yield* s.store.model;

      expect(s.policy.sees(mine, agent(root), now)).toBe(true);
      expect(s.policy.sees(mine, agent(other), now)).toBe(false);
      expect(s.policy.sees(mine, user, now)).toBe(true);

      for (const action of ["change", "pause", "cancel", "runNow", "resume"] as const) {
        const refused = yield* Effect.result(s.policy.authorize(mine, action, agent(other)));
        expect(Result.isFailure(refused) && refused.failure._tag).toBe("ScheduleUnknown");
      }

      yield* s.policy.authorize(mine, "change", agent(root), { change: { message: "Later" } });

      const widening = yield* Effect.result(
        s.policy.authorize(mine, "change", agent(root), {
          change: { target: newSession("full-access") },
        })
      );

      expect(Result.isFailure(widening) && widening.failure._tag).toBe("NotGranted");

      const scoped = yield* Effect.forkChild(
        s.policy.admit(
          input(s.workspace, ScheduleTarget.cases.OwnSession.make({ sessionId: other })),
          agent(other),
          now
        )
      );

      yield* s.respond(other, true, "workspace");
      yield* Fiber.join(scoped);
      expect(s.policy.sees(mine, agent(other), yield* s.store.model)).toBe(true);

      const users = scheduleOf(yield* s.policy.admit(input(s.workspace), user, now), s.workspace);
      const usersRefused = yield* Effect.result(s.policy.authorize(users, "cancel", agent(other)));
      expect(Result.isFailure(usersRefused) && usersRefused.failure._tag).toBe("NotGranted");
    })
  ));

test("the user's pause asks across the maker's linked sessions, and of anyone who cancels it", () =>
  run(
    Effect.gen(function* () {
      const s = yield* setup();
      yield* allowStarts(s);
      const sibling = SessionId.make("sibling");
      yield* s.start(sibling, root);
      yield* s.start(other);
      yield* waitForModel((m) =>
        [child, sibling, other].every((id) => m.sessions.get(id)?.session.state === "working")
      );

      const own = (id: SessionId) =>
        input(s.workspace, ScheduleTarget.cases.OwnSession.make({ sessionId: id }));

      // The Workspace holds the Grant, so nothing below asks for want of it.
      const admitting = yield* Effect.forkChild(
        s.policy.admit(own(child), agent(child), yield* s.store.model)
      );

      yield* s.respond(child, true, "workspace");

      const paused = patchSchedule(
        scheduleOf(yield* Fiber.join(admitting), s.workspace, own(child).target, "paused"),
        { pauseReason: "user" }
      );

      s.book.push(paused);
      const model = yield* s.store.model;

      for (const id of [root, child, sibling]) {
        const asking = yield* Effect.forkChild(s.policy.admit(own(id), agent(id), model));
        expect((yield* s.respond(id, true)).detail).toContain(`You paused ${paused.shortId}`);
        yield* Fiber.join(asking);
      }

      // Another chain's create doesn't ask, but its cancel of the paused one does.
      expect((yield* s.policy.admit(own(other), agent(other), model)).chain).toEqual([other]);

      const cancelling = yield* Effect.forkChild(
        Effect.result(s.policy.authorize(paused, "cancel", agent(other)))
      );

      const request = yield* s.respond(other, false);
      expect(request.detail).not.toContain("this session");
      expect(Result.isFailure(yield* Fiber.join(cancelling))).toBe(true);
      yield* s.policy.authorize(paused, "pause", agent(other));
    })
  ));
