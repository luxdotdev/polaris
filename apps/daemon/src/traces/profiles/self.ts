import { writeFile } from "node:fs/promises";
import { Session, type Profiler } from "node:inspector";
import { join } from "node:path";
import { Duration, Effect } from "effect";
import { ProfileError, type SessionId } from "@polaris/protocol";
import { DAEMON_SERVICE } from "../self/tracer.ts";
import type { Profiles } from "./service.ts";

const MAX_SELF_PROFILE_BYTES = 64 * 1024 * 1024;

const selfUnavailable = (message = "Daemon self-profiling failed.") =>
  new ProfileError({
    code: "E-PROFILE-UNAVAILABLE",
    message,
    fix: "Retry the self-profile in a moment.",
  });

const selfBusy = () =>
  new ProfileError({
    code: "E-PROFILE-BUSY",
    message: "A Daemon self-profile is already recording.",
    fix: "Wait for the current self-profile to finish, then retry.",
  });

const postVoid = (
  session: Session,
  method: "Profiler.enable" | "Profiler.start" | "Profiler.disable"
) =>
  new Promise<void>((resolve, reject) => {
    session.post(method, (error) => {
      if (error !== null) reject(error);
      else resolve();
    });
  });

const postStop = (session: Session) =>
  new Promise<Profiler.StopReturnType>((resolve, reject) => {
    session.post("Profiler.stop", (error, result) => {
      if (error !== null) reject(error);
      else resolve(result);
    });
  });

const disconnectQuietly = (session: Session) => {
  try {
    session.disconnect();
  } catch {}
};

const openInspector = Effect.acquireRelease(
  Effect.tryPromise({
    try: async () => {
      const session = new Session();
      let started = false;
      let stopped = false;

      const close = async () => {
        if (started && !stopped) {
          stopped = true;
          await postStop(session).catch(() => {});
        }

        await postVoid(session, "Profiler.disable").catch(() => {});
        disconnectQuietly(session);
      };

      try {
        session.connect();
        await postVoid(session, "Profiler.enable");
        await postVoid(session, "Profiler.start");
        started = true;
      } catch (error) {
        await close();
        throw error;
      }

      return {
        stop: async () => {
          stopped = true;
          const { profile } = await postStop(session);

          return JSON.stringify(profile);
        },
        close,
      };
    },
    catch: () => selfUnavailable(),
  }),
  (handle) => Effect.promise(handle.close).pipe(Effect.ignore)
);

/** Single-flight in-process CPU profiler for the running Daemon via `node:inspector`. */
export const selfProfiler = (record: Profiles["Service"]["record"]) => {
  let active = false;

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

  return Effect.fnUntraced(function* (sessionId: SessionId, seconds: number = 5) {
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 30)
      return yield* new ProfileError({
        code: "E-PROFILE-INVALID",
        message: "Profile duration must be between 1 and 30 seconds.",
        fix: "Pass seconds between 1 and 30.",
      });

    return yield* Effect.scoped(
      Effect.gen(function* () {
        yield* acquireSlot;

        const recording = yield* record(sessionId, {
          pid: process.pid,
          command: "polaris daemon",
          runtime: "bun",
          service: DAEMON_SERVICE,
        });

        const inspector = yield* openInspector;
        yield* Effect.sleep(Duration.seconds(seconds));

        const payload = yield* Effect.tryPromise({
          try: inspector.stop,
          catch: () => selfUnavailable(),
        });

        if (Buffer.byteLength(payload) > MAX_SELF_PROFILE_BYTES)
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
          catch: () => selfUnavailable("Daemon self-profile couldn't be written."),
        });

        return yield* recording.finish;
      })
    );
  });
};
