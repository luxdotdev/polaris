import { STOP_PROCESS } from "./messages.ts";
import { running } from "./tree.ts";

type Supervisor = Pick<Bun.Subprocess, "exitCode" | "signalCode" | "exited" | "send" | "kill">;

const RETIRE_TIMEOUT_MS = 2_000;

const confirmExit = async (child: Supervisor, timeoutMs: number): Promise<boolean> => {
  const expired = Promise.withResolvers<false>();
  const deadline = setTimeout(() => expired.resolve(false), timeoutMs);

  try {
    return await Promise.race([
      child.exited.then(() => child.signalCode === null),
      expired.promise,
    ]);
  } finally {
    clearTimeout(deadline);
  }
};

export const posixSupervisorRetirement = (child: Supervisor, timeoutMs = RETIRE_TIMEOUT_MS) => {
  let retirement: Promise<boolean> | undefined;

  const stop = async () => {
    if (running(child)) {
      try {
        child.send(STOP_PROCESS);
      } catch {
        child.kill("SIGTERM");
      }
    }

    return confirmExit(child, timeoutMs);
  };

  return () => (retirement ??= stop());
};
