import type { DesktopCrashDiagnostics } from "./crash.ts";

export interface DesktopProcessErrorTarget {
  on(event: "uncaughtExceptionMonitor", listener: NodeJS.UncaughtExceptionListener): this;
  off(event: "uncaughtExceptionMonitor", listener: NodeJS.UncaughtExceptionListener): this;
}

/** Observes Node's fatal path without changing its exit or rejection handling. */
export const installDesktopCrashHooks = (
  diagnostics: Pick<DesktopCrashDiagnostics, "recordMainError">,
  target: DesktopProcessErrorTarget = process
): (() => void) => {
  const onFatal: NodeJS.UncaughtExceptionListener = (error, origin) => {
    try {
      diagnostics.recordMainError(origin, error);
    } catch {
      // A failed diagnostic write must not replace the original fatal error.
    }
  };

  target.on("uncaughtExceptionMonitor", onFatal);

  return () => target.off("uncaughtExceptionMonitor", onFatal);
};
