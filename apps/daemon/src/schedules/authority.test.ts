import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  ApprovalDecision,
  Command,
  type HarnessKind,
  type PermissionMode,
  Schedule,
  ScheduleAuthority,
  ScheduleId,
  SchedulePlacement,
  type ScheduleState,
  ScheduleShortId,
  ScheduleTarget,
  SessionId,
  SessionPlacement,
  Starter,
  WorkspaceId,
} from "@polaris/protocol";
import { Effect, Fiber, Result } from "effect";
import { Engine } from "../engine/Engine.ts";
import { sessionActionGrant } from "../engine/sessionGrantPolicy.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
} from "../engine/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import type { ReadModel } from "../store/model.ts";
import { patchSession, type SessionPatch } from "../store/patch.ts";
import type { Actor } from "../transport/actor.ts";
import { scheduleAuthorityOf, type ScheduleOwner } from "./authority.ts";

const root = SessionId.make("root");

const other = SessionId.make("other");

const child = SessionId.make("child");

const agent = (sessionId: SessionId): Actor => ({ kind: "agentSession", sessionId });

const user: Actor = { kind: "user" };

const newSession = (
  permissionMode: PermissionMode = "supervised",
  harness: HarnessKind = "codex"
) =>
  ScheduleTarget.cases.NewSession.make({
    start: {
      harness,
      model: null,
      effort: null,
      permissionMode,
      placement: SchedulePlacement.cases.InPlace.make({}),
    },
  });

const input = (workspaceId: WorkspaceId, target: ScheduleTarget = newSession()) => ({
  workspaceId,
  target,
  message: "Check the deploy",
  rule: { _tag: "Cron" as const, expression: "0 12 * * 0" },
  zone: "America/New_York",
});

let made = 0;

const scheduleOf = (
  owner: ScheduleOwner,
  workspaceId: WorkspaceId,
  target: ScheduleTarget = newSession(),
  state: ScheduleState = "active"
) => {
  made++;

  return new Schedule({
    ...input(workspaceId, target),
    ...owner,
    id: ScheduleId.make(`schedule-${made}`),
    shortId: ScheduleShortId.make(`s${made}`),
    graceSeconds: 3600,
    endsAt: null,
    state,
    pauseReason: null,
    nextFiringAt: null,
    lastFiring: null,
    consecutiveFailures: 0,
    createdAt: "2026-12-10T15:00:00.000Z",
  });
};

const patched = (model: ReadModel, id: SessionId, patch: SessionPatch): ReadModel => {
  const record = model.sessions.get(id)!;
  const sessions = new Map(model.sessions);
  sessions.set(id, { ...record, session: patchSession(record.session, patch) });

  return { ...model, sessions };
};

const without = (model: ReadModel, id: SessionId): ReadModel => {
  const sessions = new Map(model.sessions);
  sessions.delete(id);

  return { ...model, sessions };
};

const setup = (agentLimit = 10) =>
  Effect.gen(function* () {
    const engine = yield* Engine;
    const store = yield* EventStore;
    yield* engine.dispatch({
      commandId: cid(),
      deviceLabel: "test",
      command: Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }),
    });
    const workspace = [...(yield* store.model).workspaces.values()][0]!.id;

    const start = (sessionId: SessionId, agentSessionId?: SessionId) =>
      engine.dispatch({
        commandId: cid(),
        deviceLabel: "test",
        agentSessionId,
        command: Command.cases.StartSession.make({
          sessionId,
          workspaceId: workspace,
          harness: "codex",
          placement: SessionPlacement.cases.InPlace.make({}),
          permissionMode: "supervised",
          model: null,
          effort: null,
          prompt: "Work",
          attachments: [],
        }),
      });

    const respond = (sessionId: SessionId, allow: boolean, scope?: "session" | "workspace") =>
      Effect.gen(function* () {
        const model = yield* waitFor((m) =>
          [...(m.sessions.get(sessionId)?.pending.values() ?? [])].some((r) => r.kind === "grant")
        );

        const request = [...model.sessions.get(sessionId)!.pending.values()].find(
          (r) => r.kind === "grant"
        )!;

        yield* engine.dispatch({
          commandId: cid(),
          deviceLabel: "test",
          command: Command.cases.RespondToApproval.make({
            sessionId,
            requestId: request.id,
            decision: allow
              ? ApprovalDecision.cases.Allow.make(
                  scope === undefined ? { remember: false } : { remember: true, grantScope: scope }
                )
              : ApprovalDecision.cases.Deny.make({ reason: null }),
          }),
        });

        return request;
      });

    const book: Array<Schedule> = [];

    const policy = scheduleAuthorityOf({
      model: store.model,
      authorizeSessionAction: engine.authorizeSessionAction,
      agentLimit: Effect.succeed(agentLimit),
      schedulesOf: () => book,
    });

    yield* start(root);
    yield* waitFor((m) => m.sessions.get(root)?.session.state === "working");

    return { engine, store, workspace, start, respond, book, policy };
  });

const run = (program: Effect.Effect<void, unknown, Engine | EventStore>) =>
  Effect.runPromise(
    program.pipe(
      Effect.provide(
        engineLayer({
          filename: join(tempDir(), "state.sqlite"),
          fakes: makeFakes(),
          drivers: [makeFakeDriver("codex")],
        })
      )
    )
  );

/** Holds `start` for the session, so a NewSession target is within the agent's reach. */
const allowStarts = (setupValue: Effect.Success<ReturnType<typeof setup>>) =>
  Effect.gen(function* () {
    const starting = yield* Effect.forkChild(setupValue.start(child, root));
    yield* setupValue.respond(root, true, "session");
    yield* Fiber.join(starting);
  });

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

test("the 11th active Schedule of a Starter chain is refused; the user's are never counted", () =>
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

      s.book.pop();
      s.book.push(scheduleOf(owner, s.workspace, target, "paused"));
      expect(s.policy.limitAtCommit(model, owner, "create")).toBeNull();
    })
  ));

test("an agent sees and changes only its Starter chain's Schedules, unless it holds the Grant for the Workspace", () =>
  run(
    Effect.gen(function* () {
      const s = yield* setup();
      yield* s.start(other);
      yield* waitFor((m) => m.sessions.get(other)?.session.state === "working");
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
