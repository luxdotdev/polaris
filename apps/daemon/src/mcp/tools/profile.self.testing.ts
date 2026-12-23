import { expect } from "bun:test";
import { readdir, writeFile } from "node:fs/promises";
import type { Profiler } from "node:inspector";
import { join } from "node:path";
import type { SessionId } from "@polaris/protocol";
import { Clock, Duration, Effect } from "effect";
import type { Profiles } from "../../traces/profiles/index.ts";
import type { InspectorSession } from "../../traces/profiles/self.ts";

export const GUARD = "15 seconds";

export const CAPTURE_SECONDS = 20;

const cpuProfile: Profiler.Profile = {
  nodes: [
    {
      id: 1,
      callFrame: {
        functionName: "profileFixtureWork",
        scriptId: "1",
        url: "src/fixture.ts",
        lineNumber: 3,
        columnNumber: 0,
      },
    },
  ],
  startTime: 1000,
  endTime: 2000,
  samples: [1],
  timeDeltas: [1000],
};

export const fakeInspector = (hangStop = false) => {
  const calls: string[] = [];

  function post(
    method: "Profiler.enable" | "Profiler.start" | "Profiler.disable",
    callback: (error: Error | null) => void
  ): void;
  function post(
    method: "Profiler.stop",
    callback: (error: Error | null, params: Profiler.StopReturnType) => void
  ): void;
  function post(
    method: "Profiler.enable" | "Profiler.start" | "Profiler.disable" | "Profiler.stop",
    callback:
      | ((error: Error | null) => void)
      | ((error: Error | null, params: Profiler.StopReturnType) => void)
  ): void {
    calls.push(method);

    if (method === "Profiler.stop") {
      if (!hangStop) callback(null, { profile: cpuProfile });
    } else {
      // SAFETY: The non-stop overload takes only the error parameter.
      (callback as (error: Error | null) => void)(null);
    }
  }

  const inspector: InspectorSession = {
    connect() {},
    disconnect: () => {
      calls.push("disconnect");
    },
    post,
  };

  return { inspector, calls };
};

export const pauseGate = () => {
  const started = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();

  return {
    started: started.promise,
    released: released.promise,
    markStarted: () => started.resolve(),
    release: () => released.resolve(),
  };
};

export const waitForGate = (gate: ReturnType<typeof pauseGate>, name: string) =>
  Effect.promise(() => gate.started).pipe(
    Effect.timeoutOrElse({
      duration: GUARD,
      orElse: () => Effect.die(new Error(`Never reached ${name}`)),
    })
  );

export const captureGate = () => {
  const gate = pauseGate();

  const hold = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.clockWith((live) =>
      effect.pipe(
        Effect.provideService(Clock.Clock, {
          currentTimeMillis: live.currentTimeMillis,
          currentTimeMillisUnsafe: () => live.currentTimeMillisUnsafe(),
          currentTimeNanos: live.currentTimeNanos,
          currentTimeNanosUnsafe: () => live.currentTimeNanosUnsafe(),
          monotonicTimeNanos: live.monotonicTimeNanos,
          monotonicTimeNanosUnsafe: () => live.monotonicTimeNanosUnsafe(),
          sleep: (duration) =>
            Duration.toMillis(duration) === CAPTURE_SECONDS * 1000
              ? Effect.promise(() => {
                  gate.markStarted();

                  return gate.released;
                })
              : live.sleep(duration),
        })
      )
    );

  return { ...gate, hold };
};

export const assertNoArtifacts = async (root: string) => {
  const directory = join(root, "profiles");

  for (const bucket of await readdir(directory)) {
    expect(await readdir(join(directory, bucket))).toEqual([]);
  }
};

export const seedProfile = (profiles: Profiles["Service"], id: SessionId, self = false) =>
  Effect.scoped(
    Effect.gen(function* () {
      const recording = yield* profiles.record(id, {
        command: self ? "polaris daemon" : "bun fixture.ts",
        pid: 4242,
        runtime: "bun",
        self,
      });

      yield* Effect.promise(() =>
        writeFile(join(recording.directory, "fixture.cpuprofile"), JSON.stringify(cpuProfile))
      );

      return yield* recording.finish;
    })
  );
