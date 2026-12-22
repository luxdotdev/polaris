/** A real Engine and the Schedule policy over it, for the authority tests. */
import { join } from "node:path";
import {
  ApprovalDecision,
  Command,
  type HarnessKind,
  type PermissionMode,
  Schedule,
  ScheduleId,
  SchedulePlacement,
  type ScheduleState,
  ScheduleShortId,
  ScheduleTarget,
  SessionId,
  SessionPlacement,
  type SessionGrantKind,
  WorkspaceId,
} from "@polaris/protocol";
import { Effect, Fiber } from "effect";
import { Engine } from "../engine/Engine.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  type FakeDriver,
  type Fakes,
  tempDir,
} from "../engine/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import type { ReadModel } from "../store/model.ts";
import { patchSession, type SessionPatch } from "../store/patch.ts";
import type { Actor } from "../transport/actor.ts";
import { waitForModel } from "./events.testing.ts";
import { scheduleAuthorityOf, type ScheduleOwner } from "./authority.ts";

export const root = SessionId.make("root");

export const other = SessionId.make("other");

export const child = SessionId.make("child");

export const agent = (sessionId: SessionId): Actor => ({ kind: "agentSession", sessionId });

export const user: Actor = { kind: "user" };

export const newSession = (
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

export const input = (workspaceId: WorkspaceId, target: ScheduleTarget = newSession()) => ({
  workspaceId,
  target,
  message: "Check the deploy",
  rule: { _tag: "Cron" as const, expression: "0 12 * * 0" },
  zone: "America/New_York",
});

let made = 0;

export const scheduleOf = (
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

export const patched = (model: ReadModel, id: SessionId, patch: SessionPatch): ReadModel => {
  const record = model.sessions.get(id)!;
  const sessions = new Map(model.sessions);
  sessions.set(id, { ...record, session: patchSession(record.session, patch) });

  return { ...model, sessions };
};

export const without = (model: ReadModel, id: SessionId): ReadModel => {
  const sessions = new Map(model.sessions);
  sessions.delete(id);

  return { ...model, sessions };
};

export const setup = (agentLimit = 10) =>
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

    const respond = (
      sessionId: SessionId,
      allow: boolean,
      scope?: "session" | "workspace",
      grant: SessionGrantKind = "schedule"
    ) =>
      Effect.gen(function* () {
        const model = yield* waitForModel((m) =>
          [...(m.sessions.get(sessionId)?.pending.values() ?? [])].some(
            (r) => r.kind === "grant" && r.grant?.kind === grant
          )
        );

        const request = [...model.sessions.get(sessionId)!.pending.values()].find(
          (r) => r.kind === "grant" && r.grant?.kind === grant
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
    yield* waitForModel((m) => m.sessions.get(root)?.session.state === "working");

    return { engine, store, workspace, start, respond, book, policy };
  });

/** Runs `program` on a fresh Engine with `fakes` and `driver` over a new database. */
export const runWith = (
  program: Effect.Effect<void, unknown, Engine | EventStore>,
  fakes: Fakes,
  driver: FakeDriver
) =>
  Effect.runPromise(
    program.pipe(
      Effect.provide(
        engineLayer({ filename: join(tempDir(), "state.sqlite"), fakes, drivers: [driver] })
      )
    )
  );

/** Holds `start` for the session, so a NewSession target is within the agent's reach. */
export const allowStarts = (setupValue: Effect.Success<ReturnType<typeof setup>>) =>
  Effect.gen(function* () {
    const starting = yield* Effect.forkChild(setupValue.start(child, root));
    yield* setupValue.respond(root, true, "session", "start");
    yield* Fiber.join(starting);
  });
