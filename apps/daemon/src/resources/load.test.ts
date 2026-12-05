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
  { load: 8, shrunk: false, expected: { cap: 4, shrunk: false } },
  { load: 12, shrunk: false, expected: { cap: 4, shrunk: false } },
  { load: 13, shrunk: false, expected: { cap: 3, shrunk: true } },
  { load: 24, shrunk: false, expected: { cap: 2, shrunk: true } },
  { load: 453, shrunk: false, expected: { cap: 1, shrunk: true } },
  // Inside the band (0.85–1.0× the cores) a shrunk cap stays shrunk; below it, it is restored.
  { load: 11, shrunk: true, expected: { cap: 3, shrunk: true } },
  { load: 10.2, shrunk: true, expected: { cap: 3, shrunk: true } },
  { load: 10, shrunk: true, expected: { cap: 4, shrunk: false } },
])("cap 4 at load $load on 12 cores (shrunk: $shrunk)", ({ load, shrunk, expected }) => {
  expect(capUnderLoad(4, load, 12, shrunk)).toEqual(expected);
});

const clockWith = (sleep: Clock.Clock["sleep"]) =>
  Effect.map(Clock.Clock, (clock) =>
    Layer.succeed(Clock.Clock)({
      currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe(),
      currentTimeMillis: clock.currentTimeMillis,
      currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
      currentTimeNanos: clock.currentTimeNanos,
      monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
      monotonicTimeNanos: clock.monotonicTimeNanos,
      sleep,
    })
  );

const eventually = async (predicate: () => boolean) => {
  for (let n = 0; n < 200; n++) {
    if (predicate()) return;
    await Bun.sleep(5);
  }

  throw new Error("condition did not become true");
};

/** Host resources on 12 cores at the load `load()` reads, with worker cap 3. */
const loaded = async (load: () => number, clock: Layer.Layer<never>) => {
  const home = newTempDir("polaris-worker-load-");
  homes.push(home);
  process.env.POLARIS_HOME = home;

  const runtime = ManagedRuntime.make(
    HostResources.layer.pipe(
      Layer.provideMerge(EventStore.layerSqlite(join(home, "state.sqlite"))),
      Layer.provide(Layer.succeed(HostLoad)({ sample: () => ({ load: load(), cores: 12 }) })),
      Layer.provide(clock)
    )
  );

  const resources = await runtime.runPromise(HostResources);
  await runtime.runPromise(resources.setWorkerCap(CommandId.make("cap"), 3));
  const started: string[] = [];

  const worker = (name: string) =>
    runtime.runFork(
      Effect.scoped(
        Effect.gen(function* () {
          yield* resources.acquireWorker(SessionId.make(name));
          started.push(name);
          yield* Effect.never;
        })
      )
    );

  return { runtime, resources, started, worker };
};

test("worker slots wait while the Host is loaded and start once the load falls", async () => {
  let load = 48;
  const quick = await Effect.runPromise(clockWith(() => Effect.promise(() => Bun.sleep(5))));
  const { runtime, resources, started, worker } = await loaded(() => load, quick);

  try {
    const fibers = ["one", "two", "three"].map(worker);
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

test("once no worker waits on the load, its pending recheck is canceled", async () => {
  let sleeping = 0;

  const parked = await Effect.runPromise(
    clockWith(() =>
      Effect.sync(() => {
        sleeping++;
      }).pipe(
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            sleeping--;
          })
        )
      )
    )
  );

  const { runtime, started, worker } = await loaded(() => 48, parked);

  try {
    const holder = worker("one");
    await eventually(() => started.length === 1);
    const waiter = worker("two");
    await eventually(() => sleeping === 1);
    await runtime.runPromise(Fiber.interrupt(waiter));
    // The Daemon is left with nothing to wake for.
    expect(sleeping).toBe(0);
    await runtime.runPromise(Fiber.interrupt(holder));
    expect(sleeping).toBe(0);
  } finally {
    await runtime.dispose();
  }
});
