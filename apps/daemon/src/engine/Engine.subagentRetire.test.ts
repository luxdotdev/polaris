import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  BackgroundTask,
  Command,
  CommandRejected,
  DomainEvent,
  SessionId,
  SessionPlacement,
  SubagentId,
} from "@polaris/protocol";
import { Clock, Duration, Effect, Latch } from "effect";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { EventStore } from "../store/EventStore.ts";
import { patchSession } from "../store/patch.ts";
import { endChildWork } from "../subagents/spawn/lifetime.ts";
import { Engine } from "./Engine.ts";
import { decideSession } from "./session.ts";
import * as background from "./subagentBackground.testing.ts";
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

const archiveAsHandover = Effect.fnUntraced(function* (lead: SessionId) {
  const store = yield* EventStore;
  const at = new Date().toISOString();

  // The journal archives the old Lead and fences child work atomically before invoking retirement.
  yield* store.commit({
    commandId: null,
    decide: (model) =>
      Effect.succeed([
        ...decideSession(model.sessions.get(lead), { type: "session.archive", at }).events,
        ...endChildWork(model, lead, at),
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
  const stopEntered = Latch.makeUnsafe(false);
  const liveClock = Effect.runSync(Clock.Clock);

  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: () => liveClock.currentTimeMillisUnsafe(),
    currentTimeMillis: liveClock.currentTimeMillis,
    currentTimeNanosUnsafe: () => liveClock.currentTimeNanosUnsafe(),
    currentTimeNanos: liveClock.currentTimeNanos,
    monotonicTimeNanosUnsafe: () => liveClock.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: liveClock.monotonicTimeNanos,
    sleep: (duration) =>
      Duration.toMillis(duration) === 2_000 ? Effect.never : liveClock.sleep(duration),
  };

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
          }).pipe(Effect.andThen(stopEntered.open)),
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

      yield* archiveAsHandover(parent);
      expect((yield* store.model).sessions.get(parent)?.session.state).toBe("archived");
      expect(retiring.closed).toBe(false);
      yield* engine.retireLead(parent);
      expect(retiring.closed).toBe(true);
      yield* stopEntered.await;
      yield* waitUntil(() => commands.includes(task.id));
      expect(commands).toEqual([task.id]);
      expect(workers).toEqual([worker]);
      expect(harness.closed).toBe(false);

      const pending = (yield* store.model).sessions.get(child);
      expect(pending?.session.backgroundTasks).toEqual([task]);
      expect(pending?.subagents.has(worker)).toBe(true);

      // Restoring the retired Lead removes the archived-parent guard, not the child's native Stop fence.
      yield* dispatch(Command.cases.UnarchiveSession.make({ sessionId: parent }));

      const blocked = yield* Effect.flip(
        dispatch(
          Command.cases.SendTurn.make({
            sessionId: child,
            prompt: "Work after retirement",
            attachments: [],
          })
        )
      );

      if (!(blocked instanceof CommandRejected)) throw blocked;
      expect(blocked.reason).toContain("not confirmed");
      expect(harness.turns.map(({ prompt }) => prompt)).toEqual(["Watch fixtures"]);
      harness.emit(
        HarnessEvent.BackgroundTasksChanged({ tasks: [] }),
        HarnessEvent.SubagentEnded({ subagentId: worker, status: "interrupted" })
      );

      const settled = yield* waitFor((m) => m.sessions.get(child)?.session.state === "dormant");
      expect(settled.sessions.get(child)?.session.backgroundTasks).toEqual([]);
      expect(settled.sessions.get(child)?.subagents.has(worker)).toBe(false);
      expect(retiring.closed).toBe(true);
      expect(fake.server.restarts).toBe(0);
    }).pipe(Effect.provide(layer), Effect.provideService(Clock.Clock, clock))
  );
});

test.each(["native end reports", "a shared Harness disconnect"] as const)(
  "Workspace removal after Lead retirement distinguishes %s from an unanswered Stop",
  async (outcome) => {
    const stopEntered = Latch.makeUnsafe(false);
    const { start, layer } = background.setup({ holdWorkerStop: stopEntered.open });
    await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* start;
        const store = yield* EventStore;
        const model = yield* store.model;
        const workspaceId = model.sessions.get(background.parent)!.session.workspaceId;
        const remove = Command.cases.RemoveWorkspace.make({ workspaceId });
        yield* archiveAsHandover(background.parent);
        yield* (yield* Engine).retireLead(background.parent);
        yield* stopEntered.await;
        const rejected = yield* Effect.flip(dispatch(remove));

        if (!(rejected instanceof CommandRejected)) throw rejected;
        expect(rejected.reason).toContain("not confirm");
        expect((yield* store.model).workspaces.has(workspaceId)).toBe(true);

        if (outcome === "a shared Harness disconnect") {
          harness.emit(HarnessEvent.Exited({ error: "Shared Harness detached" }));
          yield* waitFor(
            (m) => m.sessions.get(background.child)?.session.backgroundTasks.length === 0
          );
          const retried = yield* Effect.flip(dispatch(remove));

          if (!(retried instanceof CommandRejected)) throw retried;
          expect(retried.reason).toContain("not confirm");
          expect((yield* store.model).workspaces.has(workspaceId)).toBe(true);

          return;
        }

        harness.emit(
          HarnessEvent.BackgroundTasksChanged({ tasks: [] }),
          HarnessEvent.SubagentEnded({ subagentId: background.worker, status: "interrupted" })
        );
        yield* waitFor((m) => m.sessions.get(background.child)?.subagents.size === 0);
        yield* dispatch(remove);
        expect((yield* store.model).workspaces.has(workspaceId)).toBe(false);
      }).pipe(Effect.provide(layer))
    );
  }
);
