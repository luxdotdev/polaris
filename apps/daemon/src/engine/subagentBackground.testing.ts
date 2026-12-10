import { join } from "node:path";
import {
  BackgroundTask,
  Command,
  DomainEvent,
  SessionId,
  SessionPlacement,
  SubagentId,
} from "@polaris/protocol";
import { Effect, Latch } from "effect";
import { HarnessError, HarnessEvent } from "../harness/HarnessDriver.ts";
import { EventStore } from "../store/EventStore.ts";
import { patchSession } from "../store/patch.ts";
import { Engine } from "./Engine.ts";
import { decideSession } from "./session.ts";
import { cid, engineLayer, fakeRepo, tempDir, waitFor, waitUntil } from "./testing.ts";
// oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- The Engine's test fakes have no Layer.
import { makeFakeDriver, makeFakes } from "./testing.ts";

export const parent = SessionId.make("parent");

export const child = SessionId.make("child");

export const worker = SubagentId.make("native-worker");

export const commandTask = new BackgroundTask({
  id: "terminal",
  kind: "command",
  description: "Watch files",
});

export const end = (turnId: Parameters<typeof HarnessEvent.TurnEnded>[0]["turnId"]) =>
  HarnessEvent.TurnEnded({ turnId, status: "completed", error: null });

export const dispatch = (command: Command, commandId = cid()) =>
  Effect.flatMap(Engine, (engine) => engine.dispatch({ command, commandId, deviceLabel: "test" }));

export const archive = Command.cases.ArchiveSession.make({
  sessionId: parent,
  deleteMergedBranch: false,
});

export const tighten = Command.cases.SetPermissionMode.make({
  sessionId: parent,
  permissionMode: "supervised",
});

interface NativeStopRequests {
  readonly commands: string[];
  readonly workers: SubagentId[];
}

export const setup = ({
  refuse = false,
  endChildTurn = true,
  shared = true,
  holdWorkerStop = Effect.void,
} = {}) => {
  const fake = makeFakeDriver("codex", {
    sharedServer: () => shared,
    onTurn: (input, session) =>
      session.options.sessionId === parent && session.turns.length > 1 ? [end(input.turnId)] : [],
  });

  const ownerExit = Latch.makeUnsafe(false);
  const requests: NativeStopRequests = { commands: [], workers: [] };

  const driver = {
    ...fake.driver,
    open: (options: Parameters<typeof fake.driver.open>[0]) =>
      Effect.map(fake.driver.open(options), (session) => ({
        ...session,
        ownerExit: () => ownerExit.await,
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
          }).pipe(Effect.andThen(holdWorkerStop)),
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

  return { fake, requests, layer, start, ownerExit };
};

/** A Workspace opened from a log written before archive waited for native Stops. */
export const legacyArchive = Effect.gen(function* () {
  const store = yield* EventStore;
  yield* store.commit({
    commandId: null,
    decide: (model) =>
      Effect.succeed(
        decideSession(model.sessions.get(parent), {
          type: "session.archive",
          at: new Date().toISOString(),
        }).events
      ),
  });
});
