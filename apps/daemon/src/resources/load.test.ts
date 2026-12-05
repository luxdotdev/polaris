import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { CommandId, SessionId } from "@polaris/protocol";
import { Clock, Effect, Fiber, Layer, ManagedRuntime } from "effect";
import { EventStore } from "../store/EventStore.ts";
import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";
import { HostResources } from "./index.ts";
import { capUnderLoad, HostLoad } from "./load.ts";

const homes: string[] = [];

const originalHome = process.env.POLARIS_HOME;

afterEach(() => {
  if (originalHome === undefined) delete process.env.POLARIS_HOME;
  else process.env.POLARIS_HOME = originalHome;

  for (const home of homes.splice(0)) removeTempDir(home);
});

test.each([
  { cap: 4, load: 8, cores: 12, expected: 4 },
  { cap: 4, load: 24, cores: 12, expected: 2 },
  { cap: 4, load: 453, cores: 12, expected: 1 },
  { cap: 4, load: 13, cores: 12, expected: 3 },
])("cap $cap at load $load on $cores cores is $expected", ({ cap, load, cores, expected }) => {
  expect(capUnderLoad(cap, load, cores)).toBe(expected);
});

/** A clock whose sleeps take 5 ms of real time, so the load recheck runs within the test. */
const quickClock = Effect.map(Clock.Clock, (clock) =>
  Layer.succeed(Clock.Clock)({
    currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe(),
    currentTimeMillis: clock.currentTimeMillis,
    currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
    currentTimeNanos: clock.currentTimeNanos,
    monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: clock.monotonicTimeNanos,
    sleep: () => Effect.promise(() => Bun.sleep(5)),
  })
);

const eventually = async (predicate: () => boolean) => {
  for (let n = 0; n < 200; n++) {
    if (predicate()) return;
    await Bun.sleep(5);
  }

  throw new Error("condition did not become true");
};

test("worker slots wait while the Host is loaded and start once the load falls", async () => {
  const home = newTempDir("polaris-worker-load-");
  homes.push(home);
  process.env.POLARIS_HOME = home;
  let load = 48;

  const runtime = ManagedRuntime.make(
    HostResources.layer.pipe(
      Layer.provideMerge(EventStore.layerSqlite(join(home, "state.sqlite"))),
      Layer.provide(Layer.succeed(HostLoad)({ sample: () => ({ load, cores: 12 }) })),
      Layer.provide(await Effect.runPromise(quickClock))
    )
  );

  try {
    const resources = await runtime.runPromise(HostResources);
    await runtime.runPromise(resources.setWorkerCap(CommandId.make("cap"), 3));
    const started: string[] = [];

    const fibers = ["one", "two", "three"].map((name) =>
      runtime.runFork(
        Effect.scoped(
          Effect.gen(function* () {
            yield* resources.acquireWorker(SessionId.make(name));
            started.push(name);
            yield* Effect.never;
          })
        )
      )
    );

    await eventually(() => started.length === 1);
    await Bun.sleep(30);
    // Load at 4× the cores leaves one slot of three; the rest wait rather than start.
    expect(started).toEqual(["one"]);
    expect((await runtime.runPromise(resources.get)).workerCap.waiting).toBe(2);

    load = 2;
    await eventually(() => started.length === 3);
    expect(started).toEqual(["one", "two", "three"]);

    for (const fiber of fibers) await runtime.runPromise(Fiber.interrupt(fiber));
  } finally {
    await runtime.dispose();
  }
});
