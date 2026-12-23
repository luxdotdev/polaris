import { expect } from "bun:test";
import { join } from "node:path";
import { Command, CommandId, SessionId, SessionPlacement } from "@polaris/protocol";
import { Effect } from "effect";
import { Engine } from "../engine/Engine.ts";
import { engineLayer, fakeRepo, waitFor, waitUntil } from "../engine/testing.ts";
// oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- The Engine's test fakes have no Layer.
import { makeFakeDriver, makeFakes } from "../engine/testing.ts";
// oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- Inject the fake ACP binary into the real driver.
import { makeAcpDriver } from "../harness/acp/AcpDriver.ts";
import { COPILOT } from "../harness/acp/harnesses.ts";
import { fakeBinary } from "../harness/acp/testing/harness.ts";
import { EventStore } from "../store/EventStore.ts";
import { abstractEvent } from "./engine.reference.testing.ts";

const sessionId = SessionId.make("s1");

const runReconnect = (repo: string, resumeIsWaiting: () => boolean) =>
  Effect.gen(function* () {
    const engine = yield* Engine;
    const store = yield* EventStore;
    const commands: Record<string, { device: string; command: Command }> = {};

    const dispatch = (id: string, command: Command) => {
      commands[id] = { device: "mac", command };

      return engine.dispatch({ commandId: CommandId.make(id), command, deviceLabel: "mac" });
    };

    yield* dispatch("workspace", Command.cases.RegisterWorkspace.make({ path: repo, name: null }));
    const model = yield* store.model;
    yield* dispatch(
      "setup-s1-start",
      Command.cases.StartSession.make({
        sessionId,
        workspaceId: [...model.workspaces.keys()][0]!,
        harness: COPILOT.kind,
        placement: SessionPlacement.cases.InPlace.make({}),
        permissionMode: "supervised",
        model: null,
        effort: null,
        prompt: "first Turn",
        attachments: [],
      })
    );
    yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "idle");
    yield* dispatch(
      "mode",
      Command.cases.SetPermissionMode.make({ sessionId, permissionMode: "full-access" })
    );
    yield* dispatch(
      "send",
      Command.cases.SendTurn.make({ sessionId, prompt: "second Turn", attachments: [] })
    );
    yield* waitUntil(resumeIsWaiting, undefined, "the ACP resume is waiting");
    yield* dispatch("stop", Command.cases.Interrupt.make({ sessionId }));

    const stopped = yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "dormant");
    const events = yield* store.readEvents({ after: 0, upTo: stopped.sequence, sessionId });
    const log = events.map(abstractEvent);
    expect(log.slice(-3)).toMatchObject([
      { tag: "InterruptRequested", commandId: "stop" },
      { what: "TurnEnded:interrupted", commandId: null },
      { what: "state:dormant", reason: null, commandId: null },
    ]);

    return { log, commands, restarts: [] };
  });

export const cancelledReconnectTrace = Effect.gen(function* () {
  const repo = fakeRepo();

  const agent = yield* Effect.acquireRelease(
    Effect.sync(() =>
      fakeBinary({
        oneSessionPerConnection: true,
        resumeGate: join(repo, "resume"),
        initialize: {
          protocolVersion: 1,
          agentCapabilities: { sessionCapabilities: { resume: {} } },
        },
      })
    ),
    (fake) => Effect.sync(fake.remove)
  );

  const driver = yield* makeAcpDriver({
    harness: { ...COPILOT, processPerSession: true, modeOnArgv: true },
    binaryPath: () => agent.binary,
    listCwd: agent.dir,
    bridgeDir: agent.dir,
  });

  const trace = yield* runReconnect(repo, () => agent.methods().includes("session/resume")).pipe(
    Effect.provide(
      engineLayer({
        filename: join(agent.dir, "state.sqlite"),
        fakes: makeFakes(),
        drivers: [{ ...makeFakeDriver(driver.kind), driver }],
      })
    )
  );

  expect(agent.methods().filter((method) => method === "session/prompt")).toHaveLength(1);

  return trace;
}).pipe(Effect.scoped);
