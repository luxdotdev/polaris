import { writeFile } from "node:fs/promises";
import { Session, type Profiler } from "node:inspector";
import { join } from "node:path";
import { Duration, Effect, Schedule, Stream } from "effect";
import { ProfileError, type SessionId } from "@polaris/protocol";
import type { DeveloperModeState } from "../../developerMode/service.ts";
import { DAEMON_SERVICE } from "../self/tracer.ts";
import type { Profiles } from "./service.ts";

const MAX_SELF_PROFILE_BYTES = 64 * 1024 * 1024;

const DEFAULT_INSPECTOR_TIMEOUT_MS = 5_000;

const DEFAULT_GATE_POLL_MS = 500;

export interface InspectorSession {
  connect(): void;
  disconnect(): void;
  post(
    method: "Profiler.enable" | "Profiler.start" | "Profiler.disable",
    callback: (error: Error | null) => void
  ): void;
  post(
    method: "Profiler.stop",
    callback: (error: Error | null, params: Profiler.StopReturnType) => void
  ): void;
}

export interface SelfProfilerDeps {
  readonly createSession?: () => InspectorSession;
  readonly inspectorTimeoutMs?: number;
  readonly maxBytes?: number;
  readonly developerMode?: DeveloperModeState["Service"];
  readonly pollMs?: number;
  readonly secondMs?: number;
}

export interface SelfProfileOptions<E = never> {
  /** Recheck before persisting; a failure discards the recording instead of finishing it. */
  readonly beforeFinish?: Effect.Effect<void, E>;
}

class InspectorTimeoutError extends Error {
  readonly method: string;

  constructor(method: string) {
    super(`Inspector ${method} timed out.`);
    this.method = method;
  }
}

const selfTimedOut = () =>
  new ProfileError({
    code: "E-PROFILE-UNAVAILABLE",
    message: "Daemon self-profiling timed out waiting for the profiler.",
    fix: "The Daemon's profiler didn't answer. Retry after a moment or restart the Daemon.",
  });

const selfInspectorUnavailable = () =>
  new ProfileError({
    code: "E-PROFILE-UNAVAILABLE",
    message: "Daemon self-profiling couldn't start the in-process profiler.",
    fix: "Check that this Daemon runs a Bun build with node:inspector Profiler support and that no other inspector is attached.",
  });

const selfStopFailed = () =>
  new ProfileError({
    code: "E-PROFILE-UNAVAILABLE",
    message: "Daemon self-profiling couldn't read the completed CPU profile.",
    fix: "Check that no other inspector disconnected the Daemon's profiler, then try a shorter recording.",
  });

const selfWriteFailed = () =>
  new ProfileError({
    code: "E-PROFILE-UNAVAILABLE",
    message: "Daemon self-profile couldn't be written.",
    fix: "Check free space and permissions in the Daemon's home directory.",
  });

const selfDisabled = () =>
  new ProfileError({
    code: "E-PROFILE-UNAVAILABLE",
    message: "Daemon self-profiling is available only while Developer Mode is on.",
    fix: "Turn on Developer Mode in Settings from the Polaris Workspace.",
  });

const selfBusy = () =>
  new ProfileError({
    code: "E-PROFILE-BUSY",
    message: "A Daemon self-profile is already recording.",
    fix: "Wait for the current self-profile to finish, then retry.",
  });

const withTimeout = <A>(
  run: (resolve: (value: A) => void, reject: (error: Error) => void) => void,
  method: string,
  timeoutMs: number
): Promise<A> =>
  new Promise<A>((resolve, reject) => {
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new InspectorTimeoutError(method));
    }, timeoutMs);

    const finish = (cb: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cb();
    };

    try {
      run(
        (value) => finish(() => resolve(value)),
        (error) => finish(() => reject(error))
      );
    } catch (error) {
      finish(() => reject(error));
    }
  });

const postVoid = (
  session: InspectorSession,
  method: "Profiler.enable" | "Profiler.start" | "Profiler.disable",
  timeoutMs: number
) =>
  withTimeout<void>(
    (resolve, reject) => {
      session.post(method, (error) => {
        if (error !== null) reject(error);
        else resolve();
      });
    },
    method,
    timeoutMs
  );

const postStop = (session: InspectorSession, timeoutMs: number) =>
  withTimeout<Profiler.StopReturnType>(
    (resolve, reject) => {
      session.post("Profiler.stop", (error, result) => {
        if (error !== null) reject(error);
        else resolve(result);
      });
    },
    "Profiler.stop",
    timeoutMs
  );

const disconnectQuietly = (session: InspectorSession) => {
  try {
    session.disconnect();
  } catch {}
};

const startInspectorSession = async (createSession: () => InspectorSession, timeoutMs: number) => {
  const session = createSession();
  let connected = false;
  let started = false;
  let stopped = false;
  let timedOut = false;
  let closed = false;

  const close = async () => {
    if (closed) return;
    closed = true;

    try {
      if (started && !stopped && !timedOut) {
        stopped = true;

        try {
          await postStop(session, timeoutMs);
        } catch (error) {
          if (error instanceof InspectorTimeoutError) timedOut = true;
        }
      }

      if (connected && !timedOut)
        await postVoid(session, "Profiler.disable", timeoutMs).catch(() => {});
    } finally {
      disconnectQuietly(session);
    }
  };

  try {
    session.connect();
    connected = true;
    await postVoid(session, "Profiler.enable", timeoutMs);
    await postVoid(session, "Profiler.start", timeoutMs);
    started = true;
  } catch (error) {
    if (error instanceof InspectorTimeoutError) timedOut = true;
    await close();
    throw error;
  }

  return {
    stop: async () => {
      stopped = true;

      try {
        const { profile } = await postStop(session, timeoutMs);

        return JSON.stringify(profile);
      } catch (error) {
        if (error instanceof InspectorTimeoutError) timedOut = true;
        throw error;
      }
    },
    close,
  };
};

const openInspector = (createSession: () => InspectorSession, timeoutMs: number) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: () => startInspectorSession(createSession, timeoutMs),
      catch: (error) =>
        error instanceof InspectorTimeoutError ? selfTimedOut() : selfInspectorUnavailable(),
    }),
    (handle) => Effect.promise(handle.close).pipe(Effect.ignore)
  );

const watchSelfGate = <E>(
  checkGate: Effect.Effect<void, ProfileError | E>,
  developerMode: DeveloperModeState["Service"] | undefined,
  hasBeforeFinish: boolean,
  pollMs: number
): Effect.Effect<never, ProfileError | E> => {
  const triggers: Array<Stream.Stream<unknown>> = [];

  if (developerMode !== undefined)
    triggers.push(
      developerMode.changes.pipe(
        Stream.changesWith(
          (a, b) => a.effective === b.effective && a.polarisWorkspaceId === b.polarisWorkspaceId
        )
      )
    );

  if (hasBeforeFinish) triggers.push(Stream.fromSchedule(Schedule.spaced(Duration.millis(pollMs))));

  if (triggers.length === 0) return Effect.never;

  return Stream.mergeAll(triggers, { concurrency: "unbounded" }).pipe(
    Stream.runForEach(() => checkGate),
    Effect.andThen(Effect.never)
  );
};

/** Single-flight in-process CPU profiler for the running Daemon via `node:inspector`. */
export const selfProfiler = (
  record: Profiles["Service"]["record"],
  deps: SelfProfilerDeps = {}
) => {
  let active = false;
  const createSession = deps.createSession ?? (() => new Session());
  const timeoutMs = deps.inspectorTimeoutMs ?? DEFAULT_INSPECTOR_TIMEOUT_MS;
  const maxBytes = deps.maxBytes ?? MAX_SELF_PROFILE_BYTES;
  const pollMs = deps.pollMs ?? DEFAULT_GATE_POLL_MS;
  const secondMs = deps.secondMs ?? 1_000;

  const acquireSlot = Effect.acquireRelease(
    Effect.suspend(() => {
      if (active) return Effect.fail(selfBusy());
      active = true;

      return Effect.void;
    }),
    () =>
      Effect.sync(() => {
        active = false;
      })
  );

  return <E = never>(sessionId: SessionId, seconds: number = 5, options?: SelfProfileOptions<E>) =>
    Effect.gen(function* () {
      if (!Number.isInteger(seconds) || seconds < 1 || seconds > 30)
        return yield* new ProfileError({
          code: "E-PROFILE-INVALID",
          message: "Profile duration must be between 1 and 30 seconds.",
          fix: "Pass seconds between 1 and 30.",
        });

      const checkGate: Effect.Effect<void, ProfileError | E> = Effect.gen(function* () {
        if (options?.beforeFinish !== undefined) yield* options.beforeFinish;

        if (deps.developerMode !== undefined && !(yield* deps.developerMode.current).effective)
          return yield* selfDisabled();
      });

      return yield* Effect.scoped(
        Effect.gen(function* () {
          yield* checkGate;
          yield* acquireSlot;

          const recording = yield* record(sessionId, {
            pid: process.pid,
            command: "polaris daemon",
            runtime: "bun",
            service: DAEMON_SERVICE,
            self: true,
          });

          const inspector = yield* openInspector(createSession, timeoutMs);

          yield* Effect.raceFirst(
            Effect.sleep(Duration.millis(seconds * secondMs)),
            watchSelfGate(
              checkGate,
              deps.developerMode,
              options?.beforeFinish !== undefined,
              pollMs
            )
          );

          const payload = yield* Effect.tryPromise({
            try: inspector.stop,
            catch: (error) =>
              error instanceof InspectorTimeoutError ? selfTimedOut() : selfStopFailed(),
          });

          yield* checkGate;

          if (Buffer.byteLength(payload) > maxBytes)
            return yield* new ProfileError({
              code: "E-PROFILE-INVALID",
              message: "The CPU profile is malformed or exceeds the capture limits.",
              fix: "Record for fewer seconds and retry.",
            });

          yield* Effect.tryPromise({
            try: () =>
              writeFile(join(recording.directory, "self.cpuprofile"), payload, {
                mode: 0o600,
                flag: "wx",
              }),
            catch: selfWriteFailed,
          });

          return yield* recording.finish;
        })
      );
    });
};
