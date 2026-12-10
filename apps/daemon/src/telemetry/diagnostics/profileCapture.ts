/**
 * In-process CPU Profile capture over `node:inspector` (ADR 0142, ENG-1386).
 * Loaded lazily only when `cpuProfiles` consent is active and a budget is breached.
 */
import { Option, Schema } from "effect";
import { RawCpuProfile } from "./profileScrub.ts";

const ignoreProfilerStopError = () => {};

export type ProfileCaptureFn = (
  durationMs: number,
  signal: AbortSignal
) => Promise<RawCpuProfile | null>;

const decodeRawProfile = Schema.decodeUnknownOption(RawCpuProfile);

const sleepAbortable = (ms: number, signal: AbortSignal): Promise<boolean> =>
  new Promise(function sleepUntilAborted(resolve) {
    if (signal.aborted) {
      resolve(false);

      return;
    }

    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };

    const timer = setTimeout(function sleepElapsed() {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);

    signal.addEventListener("abort", onAbort, { once: true });
  });

const postInspector = <T>(
  session: { post: (method: string, callback: (err: Error | null, result?: T) => void) => void },
  method: string
): Promise<T | undefined> =>
  new Promise(function postToInspector(resolve, reject) {
    session.post(method, (err, result) => {
      if (err !== null) reject(err);
      else resolve(result);
    });
  });

/** Captures a live V8/Bun CPU profile for `durationMs`; returns `null` if aborted or unavailable. */
export const captureInspectorCpuProfile: ProfileCaptureFn = async (durationMs, signal) => {
  if (signal.aborted) return null;
  const { Session } = await import("node:inspector");

  if (signal.aborted) return null;
  const session = new Session();
  let connected = false;
  let started = false;

  try {
    session.connect();
    connected = true;
    await postInspector(session, "Profiler.enable");

    if (signal.aborted) return null;
    await postInspector(session, "Profiler.start");
    started = true;

    const completed = await sleepAbortable(Math.max(10, durationMs), signal);

    if (!completed || signal.aborted) return null;

    const result = await postInspector<{ readonly profile?: Schema.Json }>(
      session,
      "Profiler.stop"
    );

    started = false;

    return result?.profile === undefined
      ? null
      : Option.getOrNull(decodeRawProfile(result.profile));
  } catch {
    return null;
  } finally {
    if (started) {
      await postInspector(session, "Profiler.stop").catch(ignoreProfilerStopError);
    }

    if (connected) {
      try {
        session.disconnect();
      } catch {
        // Ignore disconnect errors during teardown.
      }
    }
  }
};
