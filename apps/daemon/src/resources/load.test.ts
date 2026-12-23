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
  { cap: 4, load: 8, shrunk: false, expected: { cap: 4, shrunk: false } },
  { cap: 4, load: 12, shrunk: false, expected: { cap: 4, shrunk: false } },
  { cap: 4, load: 13, shrunk: false, expected: { cap: 3, shrunk: true } },
  // 12 cores keep a floor of three: the backoff stops there however high the load runs.
  { cap: 4, load: 24, shrunk: false, expected: { cap: 3, shrunk: true } },
  { cap: 4, load: 453, shrunk: false, expected: { cap: 3, shrunk: true } },
  { cap: 12, load: 87, shrunk: false, expected: { cap: 3, shrunk: true } },
  { cap: 12, load: 30, shrunk: false, expected: { cap: 4, shrunk: true } },
  // A cap at or under the floor is never held back.
  { cap: 3, load: 130, shrunk: false, expected: { cap: 3, shrunk: false } },
  { cap: 2, load: 130, shrunk: false, expected: { cap: 2, shrunk: false } },
  // Inside the band (0.85–1.0× the cores) a shrunk cap stays shrunk; below it, it is restored.
  { cap: 12, load: 11, shrunk: true, expected: { cap: 11, shrunk: true } },
  { cap: 12, load: 10.2, shrunk: true, expected: { cap: 11, shrunk: true } },
  { cap: 12, load: 10, shrunk: true, expected: { cap: 12, shrunk: false } },
])("cap $cap at load $load on 12 cores (shrunk: $shrunk)", ({ cap, load, shrunk, expected }) => {
  expect(capUnderLoad(cap, load, 12, shrunk)).toEqual(expected);
});

test.each([
  // A Raspberry Pi 4 still backs off to one slot.
  { cores: 4, cap: 4, load: 16, expected: 1 },
  { cores: 4, cap: 4, load: 6, expected: 2 },
  { cores: 6, cap: 2, load: 30, expected: 1 },
  { cores: 8, cap: 8, load: 64, expected: 2 },
  { cores: 16, cap: 16, load: 200, expected: 4 },
])(
  "cap $cap at load $load on $cores cores shrinks to $expected",
  ({ cores, cap, load, expected }) => {
    expect(capUnderLoad(cap, load, cores, false)).toEqual({ cap: expected, shrunk: true });
  }
);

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

const eventually = async (predicate: () => boolean | Promise<boolean>) => {
  for (let n = 0; n < 2000; n++) {
    if (await predicate()) return;
    await Bun.sleep(5);
  }

  throw new Error("condition did not become true");
};

const nextTurn = () =>
  new Promise<void>(function onTurn(resolve) {
    setImmediate(resolve);
  });

/** A clock whose every sleep is over on the next turn; `sleeps` counts them. */
const quickClock = async () => {
  let sleeps = 0;

  const clock = await Effect.runPromise(
    clockWith(() =>
      Effect.promise(() => {
        sleeps++;

        return nextTurn();
      })
    )
  );

  return { clock, sleeps: () => sleeps };
};

/** Host resources on `cores` at the load `load()` reads, with worker cap `cap`. */
const loaded = async (
  load: () => number,
  clock: Layer.Layer<never>,
  { cores, cap }: { readonly cores: number; readonly cap: number } = { cores: 4, cap: 3 }
) => {
  const home = newTempDir("polaris-worker-load-");
  homes.push(home);
  process.env.POLARIS_HOME = home;

  const runtime = ManagedRuntime.make(
    HostResources.layer.pipe(
      Layer.provideMerge(EventStore.layerSqlite(join(home, "state.sqlite"))),
      Layer.provide(Layer.succeed(HostLoad)({ sample: () => ({ load: load(), cores }) })),
      Layer.provide(clock)
    )
  );

  const resources = await runtime.runPromise(HostResources);
  await runtime.runPromise(resources.setWorkerCap(CommandId.make("cap"), cap));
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

/** Waits until `waiting` workers are queued and the load was then checked again and left them so. */
const rechecked = async (
  runtime: Awaited<ReturnType<typeof loaded>>["runtime"],
  resources: HostResources["Service"],
  quick: Awaited<ReturnType<typeof quickClock>>,
  waiting: number
) => {
  await eventually(
    async () => (await runtime.runPromise(resources.get)).workerCap.waiting === waiting
  );
  // Each sleep follows a whole recheck, so the second from now follows one that saw them all.
  const before = quick.sleeps();
  await eventually(() => quick.sleeps() >= before + 2);
};

test("worker slots wait while the Host is loaded and start once the load falls", async () => {
  let load = 16;
  const quick = await quickClock();
  const { runtime, resources, started, worker } = await loaded(() => load, quick.clock);

  try {
    const fibers = ["one", "two", "three"].map(worker);
    await eventually(() => started.length === 1);
    await rechecked(runtime, resources, quick, 2);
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

  const { runtime, started, worker } = await loaded(() => 16, parked);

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

test("on a loaded 12-core Host the floor's slots start and the snapshot names the held-back cap", async () => {
  const quick = await quickClock();

  const { runtime, resources, started, worker } = await loaded(() => 87.04, quick.clock, {
    cores: 12,
    cap: 12,
  });

  try {
    const fibers = ["one", "two", "three", "four"].map(worker);
    await eventually(() => started.length === 3);
    await rechecked(runtime, resources, quick, 1);
    expect(started).toEqual(["one", "two", "three"]);
    const { workerCap } = await runtime.runPromise(resources.get);
    expect({ ...workerCap, default: 0 }).toEqual({
      cap: 12,
      default: 0,
      working: 3,
      waiting: 1,
      effective: 3,
      load: { average: 87, cores: 12 },
    });

    for (const fiber of fibers) await runtime.runPromise(Fiber.interrupt(fiber));
  } finally {
    await runtime.dispose();
  }
});
