import { Option, Schema } from "effect";
import { executableOf } from "../../platform/executable.ts";
import { harnessEnv } from "../environment.ts";

export const START_AGENT = "polaris-acp-start";

export const STOP_AGENT = "polaris-acp-stop";

const decodeControl = Schema.decodeUnknownOption(Schema.Literals([START_AGENT, STOP_AGENT]));

const START_TIMEOUT_MS = 5_000;

/** Inherit the ACP pipes unchanged. The parent never sends protocol frames over IPC. */
export const runAcpSupervisor = async (
  argv: ReadonlyArray<string>,
  startTimeout = START_TIMEOUT_MS
): Promise<number> => {
  if (process.send === undefined) return 1;
  const stopped = new AbortController();
  const start = Promise.withResolvers<boolean>();

  const onDisconnect = () => {
    start.resolve(false);
    stopped.abort();
  };

  const onMessage = (message: Parameters<typeof decodeControl>[0]) => {
    const control = Option.getOrUndefined(decodeControl(message));

    if (control === START_AGENT) start.resolve(true);

    if (control === STOP_AGENT) onDisconnect();
  };

  process.once("disconnect", onDisconnect);

  if (process.platform === "linux") process.once("SIGTERM", onDisconnect);
  process.on("message", onMessage);
  const deadline = setTimeout(() => start.resolve(false), startTimeout);

  if (process.connected === false) onDisconnect();

  try {
    const permitted = await start.promise;
    clearTimeout(deadline);

    if (stopped.signal.aborted) return 0;

    if (!permitted) throw new Error("Timed out waiting to start the dedicated ACP agent");

    const adopt =
      process.platform === "linux" ? (await import("./subreaper.ts")).becomeSubreaper() : undefined;

    if (stopped.signal.aborted) return 0;

    const [program, ...args] = argv;
    const env = harnessEnv();

    const child = Bun.spawn([executableOf(program ?? "", env), ...args], {
      env,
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
