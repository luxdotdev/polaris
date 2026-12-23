import { afterEach, expect, test } from "bun:test";
import { SessionId, TurnId } from "@polaris/protocol";
import { Effect, Exit, Scope } from "effect";
import { waitUntil } from "../../engine/testing.ts";
import { HarnessEvent } from "../HarnessDriver.ts";
import { makeAcpDriver } from "./AcpDriver.ts";
import { type AcpHarness, COPILOT } from "./harnesses.ts";
import { collect, fakeBinary } from "./testing/harness.ts";
import {
  awaitHelpers,
  HELPER_ESCAPES,
  type HelperEscape,
  helperAlive,
  helperPidFile,
  helperScript,
  killHelpers,
  MACOS_ONLY,
} from "./testing/leftHelpers.ts";

const dedicated: AcpHarness = {
  ...COPILOT,
  processPerSession: true,
  sessionArgs: ({ permissionMode }) => ["--mode", permissionMode],
  modeOnArgv: true,
};

const run = Effect.runPromise;

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  try {
    for (const cleanup of cleanups.splice(0)) await cleanup();
  } finally {
    killHelpers();
  }
});

const open = async (escape: HelperEscape) => {
  const pidFile = helperPidFile();

  const fake = fakeBinary({
    oneSessionPerConnection: true,
    toolShell: helperScript(escape, pidFile),
    initialize: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } },
  });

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

  const sessionScope = await run(Scope.fork(scope));

  const session = await run(
    Scope.provide(sessionScope)(
      driver.open({
        sessionId: SessionId.make("helper"),
        cwd: fake.dir,
        permissionMode: "full-access",
        model: null,
        effort: null,
        resumeCursor: null,
      })
    )
  );

  return {
    session,
    pidFile,
    ...collect(session),
    close: () => run(Scope.close(sessionScope, Exit.void)),
  };
};

type Opened = Awaited<ReturnType<typeof open>>;

const turn = {
  turnId: TurnId.make("t-1"),
  prompt: "Hi",
  attachments: [],
  model: null,
  effort: null,
};

/** Each trigger resolves once it has acted; the restart also returns how its Turn ended. */
const TRIGGERS = {
  Stop: (opened: Opened) => run(opened.session.signalShutdown!),
  close: (opened: Opened) => opened.close(),
  "mode-downgrade restart": async (opened: Opened) => {
    await run(opened.session.setPermissionMode("supervised"));
    await run(opened.session.sendTurn(turn));

    const ended = () =>
      opened.events.find(
        (event) => HarnessEvent.$is("Exited")(event) || HarnessEvent.$is("TurnEnded")(event)
      );

    await run(waitUntil(() => ended() !== undefined, 15_000, "the restarted Turn"));

    return ended();
  },
} satisfies Record<string, (opened: Opened) => Promise<HarnessEvent | undefined | void>>;

const expectGone = async (pid: number) => {
  const deadline = performance.now() + 10_000;

  while (helperAlive(pid) && performance.now() < deadline) await Bun.sleep(10);
  expect(helperAlive(pid), `helper ${pid} still alive after 10 s`).toBe(false);
};

for (const escape of HELPER_ESCAPES)
  for (const [trigger, stop] of Object.entries(TRIGGERS))
    test.skipIf(process.platform !== "darwin")(
      `${escape}: a dedicated ACP tool's helper is gone after ${trigger} (${MACOS_ONLY})`,
      async () => {
        const opened = await open(escape);
        const [helper] = await awaitHelpers(opened.pidFile);

        expect(helperAlive(helper!)).toBe(true);
        const ended = await stop(opened);
        await expectGone(helper!);

        if (trigger === "mode-downgrade restart")
          expect(ended).toEqual(
            HarnessEvent.TurnEnded({ turnId: turn.turnId, status: "completed", error: null })
          );
      },
      30_000
    );
