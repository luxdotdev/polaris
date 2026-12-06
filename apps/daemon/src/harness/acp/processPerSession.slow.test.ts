import { afterEach, expect, test } from "bun:test";
import { ApprovalDecision, SessionId, TurnId } from "@polaris/protocol";
import { Effect, Exit, Schema, Scope } from "effect";
import { HarnessEvent, type OpenOptions } from "../HarnessDriver.ts";
import { makeAcpDriver } from "./AcpDriver.ts";
import { type AcpHarness, COPILOT } from "./harnesses.ts";
import type { Scenario } from "./testing/fakeAgent.ts";
import { collect, fakeBinary } from "./testing/harness.ts";

const dedicated: AcpHarness = {
  ...COPILOT,
  processPerSession: true,
  sessionArgs: ({ permissionMode, model }) =>
    model === null ? ["--mode", permissionMode] : ["--mode", permissionMode, "--model", model],
  modeOnArgv: true,
};

const run = Effect.runPromise;

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const spawnRecord = Schema.decodeUnknownSync(
  Schema.Struct({ pid: Schema.Int, argv: Schema.Array(Schema.String) })
);

const start = async (scenario: Scenario) => {
  const fake = fakeBinary({ ...scenario, oneSessionPerConnection: true });
  const scope = Effect.runSync(Scope.make());
  cleanups.push(async () => {
    await run(Scope.close(scope, Exit.void));
    fake.remove();
  });

  const driver = await run(
    Scope.provide(
      makeAcpDriver({
        harness: dedicated,
        binaryPath: () => fake.binary,
        listCwd: fake.dir,
        bridgeDir: fake.dir,
      }),
      scope
    )
  );

  let nextSession = 0;

  const open = async (settings: Partial<Pick<OpenOptions, "permissionMode" | "model">> = {}) => {
    const sessionScope = await run(Scope.fork(scope));

    const session = await run(
      Scope.provide(sessionScope)(
        driver.open({
          sessionId: SessionId.make(`s-${++nextSession}`),
          cwd: fake.dir,
          permissionMode: "supervised",
          model: null,
          effort: null,
          resumeCursor: null,
          ...settings,
        })
      )
    );

    return {
      session,
      ...collect(session),
      close: () => run(Scope.close(sessionScope, Exit.void)),
    };
  };

  return {
    driver,
    open,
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

    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
    throw error;
  }
};

const expectStopped = async (pid: number) => {
  const deadline = performance.now() + 2_000;

  while (alive(pid) && performance.now() < deadline) await Bun.sleep(10);
  expect(alive(pid)).toBe(false);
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

test("changing permission mode during a Turn preserves its approval policy and cancel route", async () => {
  const ask = {
    toolCall: { toolCallId: "shell", title: "Run tests", kind: "execute", status: "pending" },
    options: [{ optionId: "yes", name: "Allow", kind: "allow_once" }],
  };

  const agent = await start({
    initialize: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } },
    prompts: [{ steps: [{ permission: ask }, { permission: ask }] }],
  });

  const open = await agent.open();
  await run(open.session.sendTurn(turn(1)));
  const first = await open.waitFor("ApprovalRequested");

  if (!HarnessEvent.$is("ApprovalRequested")(first)) throw new Error("Missing Approval request");

  await run(open.session.setPermissionMode("full-access"));
  await run(
    open.session.respond(first.requestId, ApprovalDecision.cases.Allow.make({ remember: false }))
  );
  const second = await open.waitFor("ApprovalRequested", 2);

  if (!HarnessEvent.$is("ApprovalRequested")(second)) throw new Error("Missing Approval request");
  expect(agent.processes()).toHaveLength(1);

  await run(open.session.interrupt);
  expect(await open.waitFor("ApprovalWithdrawn")).toEqual(
    HarnessEvent.ApprovalWithdrawn({ requestId: second.requestId })
  );
  await open.waitFor("TurnEnded");

  await run(open.session.sendTurn(turn(2)));
  await open.waitFor("TurnEnded", 2);
  expect(agent.processes()).toHaveLength(2);
  expect(open.events.filter(HarnessEvent.$is("ApprovalRequested"))).toHaveLength(2);
});

test("if the replacement cannot resume, it stops and preserves the saved cursor", async () => {
  const agent = await start({});
  const open = await agent.open();
  const cursor = await open.waitFor("CursorAssigned");

  await run(open.session.setPermissionMode("full-access"));
  const error = await run(Effect.flip(open.session.sendTurn(turn(1))));
  expect(error.message).toMatch(/cannot resume this session/);
  expect(await open.waitFor("Exited")).toEqual(HarnessEvent.Exited({ error: error.message }));
  expect(agent.methods().filter((method) => method === "session/new")).toHaveLength(1);
  expect(agent.processes()).toHaveLength(2);
  expect(agent.processes().map(({ pid }) => alive(pid))).toEqual([false, false]);
  expect(open.events.filter(HarnessEvent.$is("CursorAssigned"))).toEqual(
    HarnessEvent.$is("CursorAssigned")(cursor) ? [cursor] : []
  );
});
