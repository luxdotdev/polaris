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
import { Effect, Fiber, Result } from "effect";
import { Rpc } from "effect/rpc";
import { HarnessError, HarnessEvent } from "../harness/HarnessDriver.ts";
import { EventStore } from "../store/EventStore.ts";
import { patchSession } from "../store/patch.ts";
import { queueOf } from "../store/queuedTurns.ts";
import { Engine } from "./Engine.ts";
import { dispatchForClient } from "./rpc.ts";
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

const parent = SessionId.make("parent");

const child = SessionId.make("child");

const worker = SubagentId.make("native-worker");

const commandTask = new BackgroundTask({
  id: "terminal",
  kind: "command",
  description: "Watch files",
});

const end = (turnId: Parameters<typeof HarnessEvent.TurnEnded>[0]["turnId"]) =>
  HarnessEvent.TurnEnded({ turnId, status: "completed", error: null });

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ command, commandId: cid(), deviceLabel: "test" })
  );

const archive = Command.cases.ArchiveSession.make({ sessionId: parent, deleteMergedBranch: false });

const tighten = Command.cases.SetPermissionMode.make({
  sessionId: parent,
  permissionMode: "supervised",
});

interface NativeStopRequests {
  readonly commands: string[];
  readonly workers: SubagentId[];
}

const setup = ({ refuse = false, endChildTurn = true, shared = true } = {}) => {
  const fake = makeFakeDriver("codex", {
    sharedServer: () => shared,
    onTurn: (input, session) =>
      session.options.sessionId === parent && session.turns.length > 1 ? [end(input.turnId)] : [],
  });

  const requests: NativeStopRequests = { commands: [], workers: [] };

  const driver = {
    ...fake.driver,
    open: (options: Parameters<typeof fake.driver.open>[0]) =>
      Effect.map(fake.driver.open(options), (session) => ({
        ...session,
        stopBackground: (ids: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            requests.commands.push(...ids);

            if (refuse)
              return yield* new HarnessError({
                harness: "codex",
                message: "Cannot stop the terminal",
              });
          }),
        stopSubagent: (id: SubagentId) =>
          Effect.sync(() => {
            requests.workers.push(id);
          }),
      })),
  };

  const layer = engineLayer({
    filename: join(tempDir(), "state.sqlite"),
    fakes: makeFakes(),
    drivers: [{ ...fake, driver }],
    interruptGrace: "200 millis",
  });

  const start = Effect.gen(function* () {
    const store = yield* EventStore;
    yield* dispatch(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }));
    const { workspaces } = yield* waitFor((m) => m.workspaces.size === 1);
    yield* dispatch(
      Command.cases.StartSession.make({
        sessionId: parent,
        workspaceId: [...workspaces.keys()][0]!,
        harness: "codex",
        placement: SessionPlacement.cases.InPlace.make({}),
        permissionMode: "full-access",
        model: null,
        effort: null,
        prompt: "Check the parser",
        attachments: [],
      })
    );
    yield* waitUntil(() => fake.latest(parent)?.turns.length === 1);
    const parentHarness = fake.latest(parent)!;
    const parentTurn = parentHarness.turns[0]!;
    const record = (yield* store.model).sessions.get(parent)!;

    const session = patchSession(record.session, {
      id: child,
      title: "Check fixtures",
      state: "dormant",
      turnCount: 0,
      currentUserTurn: null,
      subagent: {
        parentSessionId: parent,
        parentTurnId: parentTurn.turnId,
        name: "fixtures",
        background: true,
      },
    });

    yield* store.commit({
      commandId: null,
      decide: () => Effect.succeed([DomainEvent.cases.SessionCreated.make({ session })]),
    });
    yield* dispatch(
      Command.cases.SendTurn.make({ sessionId: child, prompt: "Check fixtures", attachments: [] })
    );
    yield* waitUntil(() => fake.latest(child)?.turns.length === 1);
    const harness = fake.latest(child)!;
    const { turnId } = harness.turns[0]!;
    harness.emit(
      HarnessEvent.SubagentStarted({
        subagentId: worker,
        turnId,
        title: "Native worker",
        agent: null,
        model: null,
        parentItemId: null,
        background: true,
      }),
      HarnessEvent.BackgroundTasksChanged({ tasks: [commandTask] })
    );
    yield* waitFor((m) => m.sessions.get(child)?.session.backgroundTasks.length === 1);

    if (!endChildTurn) return harness;
    harness.emit(end(turnId));
    yield* waitFor((m) => m.sessions.get(child)?.session.state === "idle");
    parentHarness.emit(end(parentTurn.turnId));
    yield* waitFor(
      (m) =>
        m.sessions.get(parent)?.turns.length === 2 &&
        m.sessions.get(parent)?.session.state === "idle"
    );

    return harness;
  });

  return { fake, requests, layer, start };
};

for (const [name, trigger] of [
  ["archiving", archive],
  ["tightening", tighten],
] as const) {
  test(`${name} a parent stops and confirms native work after the Polaris Subagent's Turn`, async () => {
    const { fake, requests, layer, start } = setup();
    await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* start;
        const store = yield* EventStore;
        yield* dispatch(trigger);
        yield* waitUntil(
          () => requests.commands.length > 0 && requests.workers.length > 0,
          600,
          "child-owned native Stop requests"
        );
        expect(requests).toEqual({ commands: [commandTask.id], workers: [worker] });
        expect(harness.closed).toBe(false);
        expect((yield* store.model).sessions.get(child)?.session.backgroundTasks).toEqual([
          commandTask,
        ]);
        expect((yield* store.model).sessions.get(child)?.subagents.has(worker)).toBe(true);
        harness.emit(
          HarnessEvent.BackgroundTasksChanged({ tasks: [] }),
          HarnessEvent.SubagentEnded({ subagentId: worker, status: "interrupted" })
        );
        const model = yield* waitFor((m) => m.sessions.get(child)?.session.state === "dormant");
        expect(model.sessions.get(child)?.session.backgroundTasks).toEqual([]);
        expect(model.sessions.get(child)?.subagents.has(worker)).toBe(false);
        expect(fake.server.restarts).toBe(0);
      }).pipe(Effect.provide(layer))
    );
  });
}

test("a refused stop and an unconfirmed stop leave shared native work attached and visible", async () => {
  const { fake, requests, layer, start } = setup({ refuse: true });
  await Effect.runPromise(
    Effect.gen(function* () {
      const harness = yield* start;
      const store = yield* EventStore;
      yield* dispatch(tighten);
      yield* waitUntil(() => harness.modes.includes("supervised"));
      const record = (yield* store.model).sessions.get(child);
      expect(record?.session.permissionMode).toBe("supervised");
      expect(record?.session.backgroundTasks).toEqual([commandTask]);
      expect(record?.subagents.has(worker)).toBe(true);
      expect(requests).toEqual({ commands: [commandTask.id], workers: [worker] });
      expect(harness.closed).toBe(false);
      expect(fake.server.restarts).toBe(0);
    }).pipe(Effect.provide(layer))
  );
});

test("a queued Turn waits for native stop reports even if the interrupted Turn completes", async () => {
  const { layer, start, requests } = setup({ endChildTurn: false });
  await Effect.runPromise(
    Effect.gen(function* () {
      const harness = yield* start;
      const engine = yield* Engine;

      const command = Command.cases.SendTurn.make({
        sessionId: child,
        prompt: "Follow up",
        attachments: [],
      });

      yield* dispatchForClient(
        engine,
        new Rpc.ServerClient(1),
        { command, commandId: cid() },
        true
      );
      const store = yield* EventStore;
      expect(
        queueOf((yield* store.model).sessions.get(child)!).map(({ prompt }) => prompt)
      ).toEqual(["Follow up"]);
      yield* dispatch(tighten);
      yield* waitUntil(() => requests.commands.length > 0 && requests.workers.length > 0);
      harness.emit(end(harness.turns[0]!.turnId));
      yield* waitFor((m) => m.sessions.get(child)?.turns.length === 2);
      expect(harness.turns.map(({ prompt }) => prompt)).toEqual(["Check fixtures"]);
      harness.emit(
        HarnessEvent.BackgroundTasksChanged({ tasks: [] }),
        HarnessEvent.SubagentEnded({ subagentId: worker, status: "interrupted" })
      );
      yield* waitUntil(() => harness.turns.length === 2);
      expect(harness.turns[1]?.prompt).toBe("Follow up");
      expect(harness.modes.at(-1)).toBe("supervised");
    }).pipe(Effect.provide(layer))
  );
});

test("an owning Harness can confirm an idle Polaris Subagent's work stopped by closing", async () => {
  const { layer, start } = setup({ refuse: true, shared: false });
  await Effect.runPromise(
    Effect.gen(function* () {
      const harness = yield* start;
      yield* dispatch(tighten);
      yield* waitUntil(() => harness.closed);
      const model = yield* waitFor((m) => m.sessions.get(child)?.session.state === "dormant");
      expect(model.sessions.get(child)?.session.backgroundTasks).toEqual([]);
      expect(model.sessions.get(child)?.subagents.has(worker)).toBe(false);
    }).pipe(Effect.provide(layer))
  );
});

for (const [outcome, behavior] of [
  ["confirmed", "waits for native Stop confirmation"],
  ["unanswered", "refuses without native Stop confirmation"],
  ["detached", "refuses when the shared Harness detaches instead of confirming Stop"],
] as const) {
  test(`Workspace removal ${behavior}`, async () => {
    const { layer, start, requests } = setup();
    await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* start;
        const store = yield* EventStore;
        const workspaceId = (yield* store.model).sessions.get(parent)!.session.workspaceId;
        yield* dispatch(archive);
        yield* waitUntil(() => requests.commands.length === 1 && requests.workers.length === 1);
        const remove = Command.cases.RemoveWorkspace.make({ workspaceId });
        const pending = yield* dispatch(remove).pipe(Effect.result, Effect.forkChild);

        // Archive's first attempt receives no acknowledgement. Removal must try again before purging.
        yield* waitUntil(
          () => requests.commands.length === 2 && requests.workers.length === 2,
          1200,
          "Workspace removal's native Stop requests"
        );
        expect((yield* store.model).workspaces.has(workspaceId)).toBe(true);
        expect(harness.closed).toBe(false);

        if (outcome === "confirmed") {
          harness.emit(
            HarnessEvent.BackgroundTasksChanged({ tasks: [] }),
            HarnessEvent.SubagentEnded({ subagentId: worker, status: "interrupted" })
          );
          expect(Result.isSuccess(yield* Fiber.join(pending))).toBe(true);
          expect((yield* store.model).workspaces.has(workspaceId)).toBe(false);

          return;
        }

        if (outcome === "detached") {
          harness.emit(HarnessEvent.Exited({ error: "Shared Harness subscription closed" }));
          yield* waitFor((m) => m.sessions.get(child)?.session.backgroundTasks.length === 0);
        }

        const refused = yield* Fiber.join(pending);

        if (!Result.isFailure(refused) || !(refused.failure instanceof CommandRejected))
          throw new Error("expected Workspace removal to be refused");
        expect(refused.failure.reason).toContain("not confirm");
        expect((yield* store.model).workspaces.has(workspaceId)).toBe(true);

        if (outcome === "unanswered") {
          expect((yield* store.model).sessions.get(child)?.session.backgroundTasks).toEqual([
            commandTask,
          ]);
          expect(harness.closed).toBe(false);
        }
      }).pipe(Effect.provide(layer))
    );
  });
}
