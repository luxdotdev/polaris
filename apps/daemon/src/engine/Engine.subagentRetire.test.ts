import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  BackgroundTask,
  Command,
  DomainEvent,
  SessionId,
  SessionPlacement,
  SubagentId,
} from "@polaris/protocol";
import { Effect, Fiber } from "effect";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { EventStore } from "../store/EventStore.ts";
import { patchSession } from "../store/patch.ts";
import { endChildWork } from "../subagents/spawn/lifetime.ts";
import { Engine } from "./Engine.ts";
import { decideSession } from "./session.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
} from "./testing.ts";

const parent = SessionId.make("retiring-lead");

const child = SessionId.make("lead-subagent");

const worker = SubagentId.make("native-worker");

const task = new BackgroundTask({ id: "terminal", kind: "command", description: "Watch files" });

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ command, commandId: cid(), deviceLabel: "test" })
  );

const startLead = Effect.fnUntraced(function* () {
  yield* dispatch(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }));
  const { workspaces } = yield* waitFor((m) => m.workspaces.size === 1);
  yield* dispatch(
    Command.cases.StartSession.make({
      sessionId: parent,
      workspaceId: [...workspaces.values()][0]!.id,
      harness: "codex",
      placement: SessionPlacement.cases.InPlace.make({}),
      permissionMode: "full-access",
      model: null,
      effort: null,
      prompt: "Review the parser",
      attachments: [],
    })
  );
});

const seedChild = Effect.fnUntraced(function* () {
  const store = yield* EventStore;
  const record = (yield* store.model).sessions.get(parent)!;

  const session = patchSession(record.session, {
    id: child,
    title: "Watch fixtures",
    state: "dormant",
    turnCount: 0,
    currentUserTurn: null,
    subagent: {
      parentSessionId: parent,
      parentTurnId: record.turns[0]!.id,
      name: "fixtures",
      background: true,
    },
  });

  yield* store.commit({
    commandId: null,
    decide: () => Effect.succeed([DomainEvent.cases.SessionCreated.make({ session })]),
  });
  yield* dispatch(
    Command.cases.SendTurn.make({ sessionId: child, prompt: "Watch fixtures", attachments: [] })
  );
});

const archiveAsHandover = Effect.fnUntraced(function* () {
  const store = yield* EventStore;
  const at = new Date().toISOString();

  // The journal archives the old Lead and fences child work atomically before invoking retirement.
  yield* store.commit({
    commandId: null,
    decide: (model) =>
      Effect.succeed([
        ...decideSession(model.sessions.get(parent), { type: "session.archive", at }).events,
        ...endChildWork(model, parent, at),
      ]),
  });
});

test("retiring a Lead stops and confirms an idle Polaris Subagent's native work", async () => {
  const fake = makeFakeDriver("codex", {
    sharedServer: () => true,
    onTurn: ({ turnId }, session) => {
      const done = HarnessEvent.TurnEnded({ turnId, status: "completed", error: null });

      if (session.options.sessionId !== child) return session.turns.length > 1 ? [done] : [];

      return [
        HarnessEvent.SubagentStarted({
          subagentId: worker,
          turnId,
          title: "Native worker",
          agent: null,
          model: null,
          parentItemId: null,
          background: true,
        }),
        HarnessEvent.BackgroundTasksChanged({ tasks: [task] }),
        done,
      ];
    },
  });

  const commands: string[] = [];
  const workers: SubagentId[] = [];

  const driver = {
    ...fake.driver,
    open: (options: Parameters<typeof fake.driver.open>[0]) =>
      Effect.map(fake.driver.open(options), (session) => ({
        ...session,
        stopBackground: (ids: ReadonlyArray<string>) =>
          Effect.sync(() => {
            commands.push(...ids);
          }),
        stopSubagent: (id: SubagentId) =>
          Effect.sync(() => {
            workers.push(id);
          }),
      })),
  };

  const layer = engineLayer({
    filename: join(tempDir(), "state.sqlite"),
    fakes: makeFakes(),
    drivers: [{ ...fake, driver }],
    interruptGrace: "2 seconds",
  });

  await Effect.runPromise(
    Effect.gen(function* () {
      const engine = yield* Engine;
      const store = yield* EventStore;
      yield* startLead();
      yield* waitUntil(() => fake.latest(parent)?.turns.length === 1);
      const lead = fake.latest(parent)!;
      yield* seedChild();
      yield* waitFor((m) => m.sessions.get(child)?.session.state === "idle");
      const harness = fake.latest(child)!;

      lead.emit(
        HarnessEvent.TurnEnded({ turnId: lead.turns[0]!.turnId, status: "completed", error: null })
      );
      yield* waitFor(
        (m) =>
          m.sessions.get(parent)?.turns.length === 2 &&
          m.sessions.get(parent)?.session.state === "idle"
      );
      const retiring = fake.latest(parent)!;

      yield* archiveAsHandover();
      expect((yield* store.model).sessions.get(parent)?.session.state).toBe("archived");
      expect(retiring.closed).toBe(false);
      const retirement = yield* Effect.forkChild(engine.retireLead(parent));

      yield* waitUntil(
        () => commands.length > 0 && workers.length > 0,
        700,
        "native Stop requests from Lead retirement"
      );
      expect(commands).toEqual([task.id]);
      expect(workers).toEqual([worker]);
      expect(harness.closed).toBe(false);
      yield* waitUntil(
        () => retiring.closed,
        700,
        "retiring the old Lead without waiting on the child"
      );
      yield* Fiber.join(retirement);

      const pending = (yield* store.model).sessions.get(child);
      expect(pending?.session.backgroundTasks).toEqual([task]);
      expect(pending?.subagents.has(worker)).toBe(true);
      harness.emit(
        HarnessEvent.BackgroundTasksChanged({ tasks: [] }),
        HarnessEvent.SubagentEnded({ subagentId: worker, status: "interrupted" })
      );

      const settled = yield* waitFor((m) => m.sessions.get(child)?.session.state === "dormant");
      expect(settled.sessions.get(child)?.session.backgroundTasks).toEqual([]);
      expect(settled.sessions.get(child)?.subagents.has(worker)).toBe(false);
      expect(retiring.closed).toBe(true);
      expect(fake.server.restarts).toBe(0);
    }).pipe(Effect.provide(layer))
  );
});
