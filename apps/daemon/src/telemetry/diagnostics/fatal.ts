import { crashStackOf, type CrashStack } from "@polaris/telemetry/crashStack";

export type FatalOrigin = "uncaughtException" | "unhandledRejection";

type FatalListener = (error: Error, origin: FatalOrigin) => void;

export interface ProcessErrorTarget {
  on(event: "uncaughtExceptionMonitor", listener: FatalListener): this;
  off(event: "uncaughtExceptionMonitor", listener: FatalListener): this;
}

/** Observe only fatal errors the runtime reports to its non-intercepting monitor. */
export const monitorFatalErrors = (
  record: (origin: FatalOrigin, stack: CrashStack | null) => boolean,
  target: ProcessErrorTarget
): (() => void) => {
  const onFatal: FatalListener = (error, origin) => {
    try {
      record(origin === "unhandledRejection" ? origin : "uncaughtException", crashStackOf(error));
    } catch {
      // Recording must not interfere with the runtime's fatal path.
    }
  };

  target.on("uncaughtExceptionMonitor", onFatal);

  return () => target.off("uncaughtExceptionMonitor", onFatal);
};
