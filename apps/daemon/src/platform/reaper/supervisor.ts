import { childEnv } from "../../service/childEnv.ts";
import { isAbsolute } from "node:path";
import { Option } from "effect";
import { executableOf } from "../executable.ts";
import { decodeControl, STOP_PROCESS } from "./messages.ts";

const START_TIMEOUT_MS = 5_000;

/** Inherit the command’s stdio unchanged. The parent never sends protocol frames over IPC. */
export const runProcessSupervisor = async (
  [cwd, program, ...args]: ReadonlyArray<string>,
  startTimeout = START_TIMEOUT_MS
): Promise<number> => {
  if (process.send === undefined || !cwd || !program || !isAbsolute(program)) return 1;
  const stopped = new AbortController();
  const start = Promise.withResolvers<Record<string, string> | undefined>();

  const onDisconnect = () => {
    start.resolve(undefined);
    stopped.abort();
  };

  const onMessage = (message: Parameters<typeof decodeControl>[0]) => {
    const control = Option.getOrUndefined(decodeControl(message));

    if (control === STOP_PROCESS) onDisconnect();
    else if (control !== undefined) start.resolve(control.env);
  };

  process.once("disconnect", onDisconnect);

  if (process.platform === "linux") process.once("SIGTERM", onDisconnect);
  process.on("message", onMessage);
  const deadline = setTimeout(() => start.resolve(undefined), startTimeout);

  if (process.connected === false) onDisconnect();

  try {
    const env = await start.promise;
    clearTimeout(deadline);

    if (stopped.signal.aborted) return 0;

    if (env === undefined) throw new Error("Timed out waiting to start the supervised process");

    const adopt =
      process.platform === "linux" ? (await import("./subreaper.ts")).becomeSubreaper() : undefined;

    if (stopped.signal.aborted) return 0;

    const child = Bun.spawn([executableOf(program), ...args], {
      cwd,
      env: childEnv(env),
      detached: process.platform === "linux",
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });

    const cleanup = adopt?.(child);
    let retirement: Promise<void> | undefined;
    const retire = () => (retirement ??= cleanup?.() ?? Promise.resolve());

    stopped.signal.addEventListener("abort", retire, { once: true });
    const code = await child.exited;
    await retire();

    return child.signalCode === null ? code : 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));

    return 1;
  } finally {
    process.off("disconnect", onDisconnect);
    process.off("SIGTERM", onDisconnect);
    process.off("message", onMessage);
  }
};
