import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ApprovalDecision,
  Command,
  DomainEvent,
  type PermissionMode,
  SessionId,
  SessionPlacement,
  TurnId,
} from "@polaris/protocol";
import { Deferred, Effect, Exit, Option, Schema, Scope, Stream } from "effect";
import { Engine } from "../../engine/Engine.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
} from "../../engine/testing.ts";
import { LiveItem } from "../../store/EventStore.ts";
import type { HarnessDriver } from "../HarnessDriver.ts";
import { HarnessEvent, type OpenOptions } from "../HarnessDriver.ts";
import { processStatus } from "../../platform/processTable.ts";
import { makeAcpDriver } from "./AcpDriver.ts";
import { type AcpHarness, COPILOT, FX } from "./harnesses.ts";
import type { Scenario } from "./testing/fakeAgent.ts";
import { collect, fakeBinary } from "./testing/harness.ts";

const dedicated: AcpHarness = {
  ...COPILOT,
  processPerSession: true,
  sessionArgs: ({ permissionMode, model }) =>
    model === null ? ["--mode", permissionMode] : ["--mode", permissionMode, "--model", model],
  modeOnArgv: true,
};

const WAIT_MS = 15_000;

const run = Effect.runPromise;

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const spawnRecord = Schema.decodeUnknownSync(
  Schema.Struct({ pid: Schema.Int, argv: Schema.Array(Schema.String) })
);

const toolRecord = Schema.decodeUnknownSync(Schema.Struct({ pid: Schema.Int }));

const start = async (scenario: Scenario, harness = dedicated) => {
  const fake = fakeBinary({ ...scenario, oneSessionPerConnection: true });
  const scope = Effect.runSync(Scope.make());
  cleanups.push(async () => {
    await run(Scope.close(scope, Exit.void));

    for (const pid of toolPids())
      if (Number.isInteger(pid) && pid > 0 && alive(pid)) process.kill(pid, "SIGKILL");
    fake.remove();
  });

  const driver = await run(
    Scope.provide(
      makeAcpDriver({
        harness,
        binaryPath: () => fake.binary,
        listCwd: fake.dir,
        bridgeDir: fake.dir,
      }),
      scope
    )
  );

  let nextSession = 0;

  const openSession = (settings: Partial<Pick<OpenOptions, "permissionMode" | "model">> = {}) =>
    driver.open({
      sessionId: SessionId.make(`s-${++nextSession}`),
      cwd: fake.dir,
      permissionMode: "supervised",
      model: null,
      effort: null,
      resumeCursor: null,
      ...settings,
    });

  const open = async (settings?: Parameters<typeof openSession>[0]) => {
    const sessionScope = await run(Scope.fork(scope));
    const session = await run(Scope.provide(sessionScope)(openSession(settings)));

    return {
      session,
      ...collect(session),
      close: () => run(Scope.close(sessionScope, Exit.void)),
    };
  };

  const toolPids = () =>
    fake
      .received()
      .filter((m) => m.method === "fake/tool")
      .map((m) => toolRecord(m.params).pid);

  return {
    driver,
    toolPids,
    open,
    openSession,
    received: fake.received,
    methods: fake.methods,
    processes: () =>
      fake
        .received()
        .filter((m) => m.method === "fake/spawn")
        .map((m) => spawnRecord(m.params)),
  };
};

const turn = (id: number, model: string | null = null) => ({
  turnId: TurnId.make(`t-${id}`),
  prompt: "Say hello",
  attachments: [],
  model,
  effort: null,
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);

    return processStatus(pid)?.dead !== true;
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      (error.code === "ESRCH" || error.code === "ENOENT")
    )
      return false;
    throw error;
  }
};

const expectStopped = async (pid: number) => {
  const deadline = performance.now() + 10_000;

  while (alive(pid) && performance.now() < deadline) await Bun.sleep(10);
  expect(alive(pid), `process ${pid} still alive after 10 s`).toBe(false);
};

const modelOption = {
  id: "model",
  name: "Model",
  category: "model",
  type: "select",
  currentValue: "fast",
  options: [
    { value: "fast", name: "Fast" },
    { value: "smart", name: "Smart" },
  ],
};

test("dedicated sessions and Model listing get distinct processes and closing one leaves the other", async () => {
  const agent = await start({ setup: { configOptions: [modelOption] } });
  const first = await agent.open({ permissionMode: "supervised", model: "fast" });
  const second = await agent.open({ permissionMode: "full-access", model: "smart" });

  expect((await run(agent.driver.listModels!)).map(({ id }) => id)).toEqual(["fast", "smart"]);
  const [a, b, listing] = agent.processes();
  expect(new Set([a!.pid, b!.pid, listing!.pid]).size).toBe(3);
  expect(a!.argv).toEqual([...COPILOT.acpArgs, "--mode", "supervised", "--model", "fast"]);
  expect(b!.argv).toEqual([...COPILOT.acpArgs, "--mode", "full-access", "--model", "smart"]);
  expect(listing!.argv).toEqual(COPILOT.acpArgs);
  await expectStopped(listing!.pid);

  await first.close();
  expect(await first.waitFor("Exited")).toEqual(HarnessEvent.Exited({ error: null }));
  await expectStopped(a!.pid);

  await run(second.session.sendTurn(turn(1, "smart")));
  expect(await second.waitFor("TurnEnded")).toEqual(
    HarnessEvent.TurnEnded({ turnId: turn(1).turnId, status: "completed", error: null })
  );
  expect(agent.processes()).toHaveLength(3);
});

test.each(["resume", "load"] as const)(
  "argv changes reopen the same session with session/%s",
  async (method) => {
    const modeOption = {
      id: "policy",
      name: "Mode",
      category: "mode",
      type: "select",
      currentValue: "default",
      options: [
        { value: "default", name: "Default" },
        { value: "yolo", name: "YOLO" },
      ],
    };

    const agent = await start({
      initialize: {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: method === "resume" ? { resume: {} } : {},
        },
      },
      setup: {
        modes: {
          currentModeId: "default",
          availableModes: [
            { id: "default", name: "Default" },
            { id: "yolo", name: "YOLO" },
          ],
        },
        configOptions: method === "resume" ? [modelOption] : [modelOption, modeOption],
      },
      replay: [{ sessionUpdate: "session_info_update", title: "Already recorded" }],
      prompts: [
        { steps: [{ update: { sessionUpdate: "session_info_update", title: "Live title" } }] },
      ],
    });

    const open = await agent.open({ permissionMode: "full-access", model: "smart" });
    const assigned = await open.waitFor("CursorAssigned");

    if (!HarnessEvent.$is("CursorAssigned")(assigned)) throw new Error("Missing ACP cursor");

    await run(open.session.sendTurn(turn(1, "smart")));
    await open.waitFor("TurnEnded");
    await run(open.session.setPermissionMode("supervised"));
    expect(agent.processes()).toHaveLength(1);
    await run(open.session.sendTurn(turn(2, "smart")));
    await open.waitFor("TurnEnded", 2);
    await run(open.session.sendTurn(turn(3, "fast")));
    await open.waitFor("TurnEnded", 3);

    const processes = agent.processes();
    expect(processes.map(({ argv }) => argv.slice(COPILOT.acpArgs.length))).toEqual([
      ["--mode", "full-access", "--model", "smart"],
      ["--mode", "supervised", "--model", "smart"],
      ["--mode", "supervised", "--model", "fast"],
    ]);
    expect(processes.slice(0, 2).map(({ pid }) => alive(pid))).toEqual([false, false]);
    const reopened = agent.received().filter((m) => m.method === `session/${method}`);
    expect(reopened.map((m) => m.params?.sessionId)).toEqual([assigned.cursor, assigned.cursor]);
    expect(agent.methods().filter((m) => m === "session/new")).toHaveLength(1);
    expect(agent.methods()).not.toContain("session/set_mode");
    expect(agent.methods()).not.toContain("session/set_config_option");
    expect(open.events.filter(HarnessEvent.$is("CursorAssigned"))).toEqual([assigned]);
    expect(open.events.filter(HarnessEvent.$is("TitleSuggested")).map((e) => e.title)).toEqual([
      "Live title",
      "Live title",
      "Live title",
    ]);
    expect(open.events.filter(HarnessEvent.$is("Exited"))).toEqual([]);
  }
);

test.skipIf(process.platform !== "darwin")(
  "a completed tool process does not block a dedicated mode restart",
  async () => {
    const agent = await start({
      initialize: {
        protocolVersion: 1,
        agentCapabilities: { sessionCapabilities: { resume: {} } },
      },
      prompts: [{ steps: [{ runTrue: true }] }],
    });

    const open = await agent.open({ permissionMode: "full-access" });
    await run(open.session.sendTurn(turn(1)));
    expect(await open.waitFor("TurnEnded")).toMatchObject({ status: "completed" });

    await run(open.session.setPermissionMode("supervised"));
    await run(open.session.sendTurn(turn(2)));

    const restarted = () =>
      open.events.find(
        (event) =>
          HarnessEvent.$is("Exited")(event) ||
          (HarnessEvent.$is("TurnEnded")(event) && event.turnId === turn(2).turnId)
      );

    await run(waitUntil(() => restarted() !== undefined, WAIT_MS));
    expect(restarted()).toMatchObject({ status: "completed" });
    expect(agent.processes().map(({ argv }) => argv.slice(-2))).toEqual([
      ["--mode", "full-access"],
      ["--mode", "supervised"],
    ]);
  },
  20_000
);

test("a crash only fails the session on that process", async () => {
  const agent = await start({});
  const first = await agent.open();
  const second = await agent.open();
  process.kill(agent.processes()[0]!.pid, "SIGKILL");

  const exited = await first.waitFor("Exited");
  expect(HarnessEvent.$is("Exited")(exited) && exited.error).toMatch(/copilot exited/);
  await run(second.session.sendTurn(turn(1)));
  expect(await second.waitFor("TurnEnded")).toEqual(
    HarnessEvent.TurnEnded({ turnId: turn(1).turnId, status: "completed", error: null })
  );
  expect(second.events.filter(HarnessEvent.$is("Exited"))).toEqual([]);
  expect(agent.processes()).toHaveLength(2);
});

const ask = {
  toolCall: { toolCallId: "shell", title: "Run tests", kind: "execute", status: "pending" },
  options: [{ optionId: "yes", name: "Allow", kind: "allow_once" }],
};

test("loosening during a Turn keeps the process and cancel route while Polaris answers in the new mode", async () => {
  const agent = await start({
    initialize: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } },
    prompts: [{ steps: [{ permission: ask }, { permission: ask }, { waitForCancel: true }] }],
  });

  const open = await agent.open();
  await run(open.session.sendTurn(turn(1)));
  const first = await open.waitFor("ApprovalRequested");

  if (!HarnessEvent.$is("ApprovalRequested")(first)) throw new Error("Missing Approval request");

  await run(open.session.setPermissionMode("full-access"));
  await run(
    open.session.respond(first.requestId, ApprovalDecision.cases.Allow.make({ remember: false }))
  );
  await run(
    waitUntil(() => agent.received().filter((m) => m.result !== undefined).length === 2, WAIT_MS)
  );
  expect(agent.processes()).toHaveLength(1);
  expect(agent.processes()[0]?.argv).toContain("supervised");

  await run(open.session.interrupt);
  expect(await open.waitFor("TurnEnded")).toEqual(
    HarnessEvent.TurnEnded({ turnId: turn(1).turnId, status: "interrupted", error: null })
  );

  await run(open.session.sendTurn(turn(2)));
  await run(
    waitUntil(() => agent.received().filter((m) => m.result !== undefined).length === 4, WAIT_MS)
  );
  expect(agent.processes()).toHaveLength(2);
  expect(agent.processes()[1]?.argv).toContain("full-access");
  expect(open.events.filter(HarnessEvent.$is("ApprovalRequested"))).toHaveLength(1);
  await run(open.session.interrupt);
  await open.waitFor("TurnEnded", 2);
}, 20_000);

test("Polaris asks for approval on a permission request received after auto tightens to supervised", async () => {
  const deleteRequest = {
    ...ask,
    toolCall: { ...ask.toolCall, toolCallId: "delete", kind: "delete" },
  };

  const agent = await start({
    prompts: [{ steps: [{ permission: deleteRequest }, { permission: ask }] }],
  });

  const open = await agent.open({ permissionMode: "auto" });
  await run(open.session.sendTurn(turn(1)));
  const first = await open.waitFor("ApprovalRequested");

  if (!HarnessEvent.$is("ApprovalRequested")(first)) throw new Error("Missing Approval request");
  await run(open.session.setPermissionMode("supervised"));
  await run(
    open.session.respond(first.requestId, ApprovalDecision.cases.Allow.make({ remember: false }))
  );
  const approvals = () => open.events.filter(HarnessEvent.$is("ApprovalRequested"));
  await run(
    waitUntil(
      () => approvals().length === 2 || open.events.some(HarnessEvent.$is("TurnEnded")),
      WAIT_MS
    )
  );
  const second = approvals()[1];

  if (second === undefined) throw new Error("Polaris answered the execute request automatically");
  expect(second.kind).toBe("command");
  expect(agent.received().filter((m) => m.result !== undefined)).toHaveLength(1);
  await run(open.session.interrupt);
  expect(await open.waitFor("ApprovalWithdrawn")).toEqual(
    HarnessEvent.ApprovalWithdrawn({ requestId: second.requestId })
  );
}, 20_000);

test("if the replacement cannot resume, it stops and preserves the saved cursor", async () => {
  const agent = await start({});
  const open = await agent.open();
  const cursor = await open.waitFor("CursorAssigned");

  await run(open.session.setPermissionMode("full-access"));
  await run(open.session.sendTurn(turn(1)));
  const exited = await open.waitFor("Exited");

  expect(HarnessEvent.$is("Exited")(exited) && exited.error).toMatch(/cannot resume this session/);
  expect(agent.methods().filter((method) => method === "session/new")).toHaveLength(1);
  expect(agent.processes()).toHaveLength(2);
  expect(agent.processes().map(({ pid }) => alive(pid))).toEqual([false, false]);
  expect(open.events.filter(HarnessEvent.$is("CursorAssigned"))).toEqual(
    HarnessEvent.$is("CursorAssigned")(cursor) ? [cursor] : []
  );
});

const endings = ["shutdown", "close", "restart", "crash"] as const;

const stopAgent = async (
  agent: Awaited<ReturnType<typeof start>>,
  open: Awaited<ReturnType<Awaited<ReturnType<typeof start>>["open"]>>,
  ending: (typeof endings)[number]
) => {
  switch (ending) {
    case "shutdown":
      return run(open.session.signalShutdown!);
    case "close":
      return open.close();
    case "restart": {
      await run(open.session.setPermissionMode("supervised"));
      await run(open.session.sendTurn(turn(1)));
      expect(await open.waitFor("TurnEnded")).toEqual(
        HarnessEvent.TurnEnded({ turnId: turn(1).turnId, status: "completed", error: null })
      );

      return;
    }

    case "crash": {
      process.kill(agent.processes()[0]!.pid, "SIGKILL");
      const exited = await open.waitFor("Exited");

      expect(HarnessEvent.$is("Exited")(exited) && exited.error).toMatch(/copilot exited/);
    }
  }
};

const toolKind = "orphaned";

test.skipIf(process.platform !== "darwin")(
  "closing one Agent Session leaves another macOS orphan alone",
  async () => {
    const agent = await start({ spawnTool: toolKind });
    const first = await agent.open();
    await agent.open();
    const [owned, unrelated] = agent.toolPids();

    await first.close();
    await expectStopped(owned!);
    expect(alive(unrelated!)).toBe(true);
    expect(agent.methods().filter((method) => method === "fake/tool-term")).toHaveLength(1);
  }
);

for (const ending of endings) {
  test(`a dedicated agent's ${toolKind} tool process stops on ${ending}`, async () => {
    const agent = await start({
      spawnTool: toolKind,
      initialize: {
        protocolVersion: 1,
        agentCapabilities: { sessionCapabilities: { resume: {} } },
      },
    });

    const open = await agent.open({ permissionMode: "full-access" });
    const [tool] = agent.toolPids();

    expect(alive(tool!)).toBe(true);
    await stopAgent(agent, open, ending);

    if (ending === "restart") expect(alive(tool!)).toBe(false);
    else await expectStopped(tool!);

    if (process.platform !== "win32" && ending !== "crash")
      expect(agent.methods()).toContain("fake/tool-term");
  }, 20_000);
}

test.each(["", "--another-option"])(
  "rejects Model id %p before spawn and before replacing a process",
  async (model) => {
    const agent = await start({});
    const refused = await run(Effect.scoped(Effect.flip(agent.openSession({ model }))));

    expect(refused.message).toMatch(/Model id/);
    expect(agent.processes()).toHaveLength(0);

    const open = await agent.open();
    const error = await run(Effect.flip(open.session.sendTurn(turn(1, model))));
    expect(error.message).toMatch(/Model id/);

    await run(open.session.sendTurn(turn(2)));
    expect(await open.waitFor("TurnEnded")).toEqual(
      HarnessEvent.TurnEnded({ turnId: turn(2).turnId, status: "completed", error: null })
    );
    expect(agent.processes()).toHaveLength(1);
  }
);

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ command, commandId: cid(), deviceLabel: "Test Host" })
  );

const startEngineSession = Effect.fnUntraced(function* (
  driver: HarnessDriver,
  sessionId: SessionId,
  permissionMode: PermissionMode = "supervised"
) {
  yield* dispatch(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }));
  const model = yield* waitFor((m) => m.workspaces.size > 0, WAIT_MS);

  yield* dispatch(
    Command.cases.StartSession.make({
      sessionId,
      workspaceId: [...model.workspaces.keys()][0]!,
      harness: driver.kind,
      placement: SessionPlacement.cases.InPlace.make({}),
      permissionMode,
      model: null,
      effort: null,
      prompt: "first Turn",
      attachments: [],
    })
  );
});

const onEngine = (
  driver: HarnessDriver,
  settings: Pick<
    Parameters<typeof engineLayer>[0],
    "idleTimeout" | "interruptGrace" | "wrapStore"
  > = {}
) =>
  Effect.provide(
    engineLayer({
      filename: join(tempDir(), "state.sqlite"),
      fakes: makeFakes(),
      drivers: [{ ...makeFakeDriver(driver.kind), driver }],
      ...settings,
    })
  );

const sessionId = SessionId.make("acp-settings");

test("reducing a deferred loosening keeps fx's supervised Turn running", async () => {
  const agent = await start({ prompts: [{ steps: [{ waitForCancel: true }] }] }, FX);
  await run(
    Effect.gen(function* () {
      yield* startEngineSession(agent.driver, sessionId);
      yield* waitUntil(() => agent.methods().includes("session/prompt"), WAIT_MS);

      for (const permissionMode of ["full-access", "auto"] as const)
        yield* dispatch(Command.cases.SetPermissionMode.make({ sessionId, permissionMode }));

      const model = yield* waitFor(
        (m) => m.sessions.get(sessionId)?.session.permissionMode === "auto",
        WAIT_MS
      );

      const current = model.sessions.get(sessionId)?.turns[0];

      expect(current?.status).toBe("working");
      expect(current?.interruptRequestedAt ?? null).toBeNull();
      expect(agent.processes()).toHaveLength(1);

      yield* dispatch(Command.cases.Interrupt.make({ sessionId }));
      yield* waitFor((m) => m.sessions.get(sessionId)?.turns[0]?.status === "interrupted", WAIT_MS);
    }).pipe(onEngine(agent.driver))
  );
}, 20_000);

test("tightening fx to supervised interrupts the Turn and starts the next with ask on argv", async () => {
  const agent = await start(
    {
      initialize: {
        protocolVersion: 1,
        agentCapabilities: { sessionCapabilities: { resume: {} } },
      },
      prompts: [{ steps: [{ waitForCancel: true, latePermission: ask }] }],
    },
    FX
  );

  await run(
    Effect.gen(function* () {
      yield* startEngineSession(agent.driver, sessionId, "full-access");
      yield* waitUntil(() => agent.methods().includes("session/prompt"), WAIT_MS);
      yield* dispatch(
        Command.cases.SetPermissionMode.make({ sessionId, permissionMode: "supervised" })
      );

      const changed = yield* waitFor(
        (m) => m.sessions.get(sessionId)?.session.permissionMode === "supervised",
        WAIT_MS
      );

      expect(changed.sessions.get(sessionId)?.turns[0]?.interruptRequestedAt).toBeString();

      const stopped = yield* waitFor(
        (m) => m.sessions.get(sessionId)?.turns[0]?.status === "interrupted",
        WAIT_MS
      );

      expect(stopped.sessions.get(sessionId)?.pending.size).toBe(0);
      expect(agent.methods()).toContain("session/cancel");
      expect(agent.received().flatMap((m) => (m.result === undefined ? [] : [m.result]))).toEqual([
        { outcome: { outcome: "cancelled" } },
      ]);
      expect(agent.processes()).toHaveLength(1);

      yield* dispatch(Command.cases.SendTurn.make({ sessionId, prompt: "next", attachments: [] }));
      yield* waitUntil(
        () => agent.methods().filter((m) => m === "session/prompt").length === 2,
        WAIT_MS
      );
      expect(agent.processes().map(({ argv }) => argv.slice(FX.acpArgs.length))).toEqual([
        ["--permission-mode", "full-access"],
        ["--permission-mode", "ask"],
      ]);
      expect(agent.methods().filter((m) => m === "session/resume")).toHaveLength(1);
      expect(agent.methods()).not.toContain("session/set_mode");
      expect(agent.methods()).not.toContain("session/set_config_option");
    }).pipe(onEngine(agent.driver))
  );
}, 20_000);

const sendAfterModeChange = Effect.gen(function* () {
  yield* dispatch(
    Command.cases.SetPermissionMode.make({ sessionId, permissionMode: "full-access" })
  );
  yield* dispatch(
    Command.cases.SendTurn.make({ sessionId, prompt: "second Turn", attachments: [] })
  );
});

test("a forced Stop reaps the dedicated agent's tool after its cancel goes unanswered", async () => {
  const agent = await start({
    spawnTool: toolKind,
    prompts: [{ steps: [{ waitForFile: join(tempDir(), "never-released") }] }],
  });

  await run(
    Effect.gen(function* () {
      yield* startEngineSession(agent.driver, sessionId);
      yield* waitUntil(() => agent.methods().includes("session/prompt"), WAIT_MS);
      const [tool] = agent.toolPids();

      expect(alive(tool!)).toBe(true);
      yield* dispatch(Command.cases.Interrupt.make({ sessionId }));
      yield* waitFor((m) => m.sessions.get(sessionId)?.turns[0]?.status === "interrupted", WAIT_MS);
      yield* Effect.promise(() => expectStopped(tool!));
      expect(agent.methods()).toContain("session/cancel");
    }).pipe(onEngine(agent.driver, { interruptGrace: "200 millis" }))
  );
}, 20_000);

test.each(["settings replacement", "Dormant reopen", "Dormant resume refusal"] as const)(
  "a committed Stop settles a pending ACP reconnect without sending the prompt (%s)",
  async (path) => {
    const resumeGate = join(tempDir(), "resume");
    const dormant = path !== "settings replacement";
    const refusal = path === "Dormant resume refusal";

    const agent = await start({
      resumeGate,
      resumeError: refusal,
      initialize: {
        protocolVersion: 1,
        agentCapabilities: { sessionCapabilities: { resume: {} } },
      },
    });

    await run(
      Effect.gen(function* () {
        yield* startEngineSession(agent.driver, sessionId);
        yield* waitFor(
          (m) => m.sessions.get(sessionId)?.turns.at(-1)?.status === "completed",
          WAIT_MS
        );

        if (dormant) {
          yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "dormant", WAIT_MS);
          yield* dispatch(
            Command.cases.SendTurn.make({ sessionId, prompt: "resume", attachments: [] })
          );
        } else {
          yield* sendAfterModeChange;
        }

        yield* waitUntil(
          () => agent.methods().includes("session/resume"),
          WAIT_MS,
          "resume is waiting"
        );
        yield* dispatch(Command.cases.Interrupt.make({ sessionId }));

        if (refusal) yield* Effect.sync(() => writeFileSync(resumeGate, ""));

        // `interruptGrace` is 60 s, so settling within WAIT_MS proves Stop settled the reconnect directly.
        const model = yield* waitFor(
          (m) => m.sessions.get(sessionId)?.turns.at(-1)?.endedAt != null,
          WAIT_MS
        );

        const record = model.sessions.get(sessionId);
        const stopped = record?.turns.at(-1);

        expect(stopped?.status).toBe("interrupted");
        expect(stopped?.interruptRequestedAt).not.toBeNull();
        expect(record?.session.state).toBe("dormant");
        expect(agent.methods().filter((m) => m === "session/prompt")).toHaveLength(1);
        expect(agent.processes().map(({ pid }) => alive(pid))).toEqual([false, false]);
      }).pipe(
        onEngine(agent.driver, {
          idleTimeout: dormant ? "30 millis" : "30 minutes",
          interruptGrace: "60 seconds",
          // In the error case, hold the notification so the refusal wins the race with the feed.
          wrapStore: (store) =>
            refusal
              ? {
                  ...store,
                  subscribe: (options) =>
                    store
                      .subscribe(options)
                      .pipe(
                        Effect.map(
                          Stream.filter(
                            (item) =>
                              !LiveItem.$is("Event")(item) ||
                              !DomainEvent.guards.InterruptRequested(item.envelope.event)
                          )
                        )
                      ),
                }
              : store,
        })
      )
    );
  },
  25_000
);

test("Retry after a failed settings change preserves the cursor when the agent cannot resume", async () => {
  const agent = await start({});

  await run(
    Effect.gen(function* () {
      yield* startEngineSession(agent.driver, sessionId);

      const before = yield* waitFor(
        (m) => m.sessions.get(sessionId)?.turns.at(-1)?.status === "completed",
        WAIT_MS
      );

      const cursor = before.sessions.get(sessionId)?.session.harnessCursor;

      expect(cursor).toMatch(/^fake-/);
      yield* sendAfterModeChange;
      yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "failed", WAIT_MS);
      yield* dispatch(Command.cases.Retry.make({ sessionId }));

      const retried = yield* waitFor((m) => {
        const record = m.sessions.get(sessionId);

        return (
          record !== undefined && record.turns.length === 3 && record.turns.at(-1)?.endedAt != null
        );
      }, WAIT_MS);

      expect(retried.sessions.get(sessionId)?.session.state).toBe("failed");
      expect(retried.sessions.get(sessionId)?.session.harnessCursor).toBe(cursor);
      expect(agent.processes()).toHaveLength(3);
      expect(agent.methods().filter((m) => m === "session/new")).toHaveLength(1);
      expect(agent.methods().filter((m) => m === "session/prompt")).toHaveLength(1);
    }).pipe(onEngine(agent.driver))
  );
}, 20_000);

test("Engine shutdown signals all dedicated processes before waiting for their scopes together", async () => {
  const fake = makeFakeDriver("copilot");
  const allClosing = Effect.runSync(Deferred.make<void>());
  const closing: Array<{ signalled: number; overlapped: boolean }> = [];
  let signalled = 0;
  let waiting = 0;

  const driver: HarnessDriver = {
    ...fake.driver,
    open: (options) =>
      Effect.gen(function* () {
        const open = yield* fake.driver.open(options);
        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            const atClose = signalled;

            if (++waiting === 2) yield* Deferred.succeed(allClosing, undefined);

            const ready = yield* Deferred.await(allClosing).pipe(
              Effect.timeoutOption("10 seconds")
            );

            closing.push({ signalled: atClose, overlapped: Option.isSome(ready) });
          })
        );

        return { ...open, signalShutdown: Effect.sync(() => void (signalled += 1)) };
      }),
  };

  await run(
    Effect.gen(function* () {
      yield* startEngineSession(driver, sessionId);
      yield* startEngineSession(driver, SessionId.make("acp-settings-2"));
      yield* waitUntil(
        () => fake.sessions.every((each) => each.turns.length === 1) && fake.sessions.length === 2,
        WAIT_MS,
        "two open sessions"
      );
    }).pipe(onEngine(driver))
  );

  expect(closing).toEqual([
    { signalled: 2, overlapped: true },
    { signalled: 2, overlapped: true },
  ]);
  expect(fake.sessions.map((each) => each.closed)).toEqual([true, true]);
}, 20_000);
