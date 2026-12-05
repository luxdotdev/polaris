/** Stop on an ACP agent (engine/README.md, "Stop"): what closing a session ends, and the restart. */
import { afterEach, expect, test } from "bun:test";
import { SessionId } from "@polaris/protocol";
import { Effect, Exit, Scope } from "effect";
import { HarnessEvent } from "../HarnessDriver.ts";
import { makeAcpDriver } from "./AcpDriver.ts";
import { COPILOT } from "./harnesses.ts";
import { collect, fakeBinary } from "./testing/harness.ts";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

/** A Copilot driver on the fake agent, and sessions opened on it. */
const start = async () => {
  const fake = fakeBinary({});
  const scope = Effect.runSync(Scope.make());

  const driver = await run(
    Scope.provide(
      makeAcpDriver({ harness: COPILOT, binaryPath: () => fake.binary, listCwd: fake.dir }),
      scope
    )
  );

  cleanups.push(async () => {
    await run(Scope.close(scope, Exit.void));
    fake.remove();
  });

  const open = async (id: string) => {
    const sessionScope = Effect.runSync(Scope.make());

    const session = await run(
      Scope.provide(
        driver.open({
          sessionId: SessionId.make(id),
          cwd: fake.dir,
          permissionMode: "supervised",
          model: null,
          effort: null,
          resumeCursor: null,
        }),
        sessionScope
      )
    );

    return {
      session,
      ...collect(session),
      close: () => run(Scope.close(sessionScope, Exit.void)),
    };
  };

  return { driver, open, initialized: () => fake.methods().filter((m) => m === "initialize") };
};

test("only the last session on the agent stops its work by closing; a restart ends it for all", async () => {
  const agent = await start();
  const first = await agent.open("s-1");
  const second = await agent.open("s-2");

  // Beside another session the process outlives a close, so a Turn it won't cancel runs on.
  expect(await run(first.session.stopsOnClose!)).toBe(false);
  await second.close();
  expect(await run(first.session.stopsOnClose!)).toBe(true);

  const third = await agent.open("s-3");
  await run(agent.driver.restartServer!);
  expect(await first.waitFor("Exited")).toEqual(HarnessEvent.Exited({ error: null }));
  expect(await third.waitFor("Exited")).toEqual(HarnessEvent.Exited({ error: null }));

  await agent.open("s-4");
  expect(agent.initialized()).toHaveLength(2);
});
