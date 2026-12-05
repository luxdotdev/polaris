/**
 * A runner's process, owned from start to reaping (ADR 0125): it leads its own process group,
 * and closing its scope ends the whole group and waits for it before anything else is released.
 */
import { Duration, Effect, type Scope } from "effect";
import { HarnessError } from "../harness/HarnessDriver.ts";
import { executableOf } from "../platform/executable.ts";
import { killTree, ownProcessGroup } from "../platform/processes.ts";
import { childEnv } from "../service/childEnv.ts";

/** How long a runner has to exit after SIGTERM before its group is killed. */
export const STOP_GRACE = Duration.seconds(2);

export interface OwnedOptions {
  readonly cwd: string;
  readonly env: Record<string, string | undefined>;
  readonly harness: HarnessError["harness"];
  readonly grace?: Duration.Input;
}

const spawnOwned = ([program = "", ...args]: ReadonlyArray<string>, options: OwnedOptions) =>
  Bun.spawn([executableOf(program), ...args], {
    cwd: options.cwd,
    env: childEnv(options.env),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
    detached: ownProcessGroup(),
  });

export type OwnedChild = ReturnType<typeof spawnOwned>;

/** How long the stop waits for a killed group's last member to be reaped by the system. */
const GROUP_GONE = Duration.seconds(1);

/** True while any process is left in `pid`'s group (POSIX; Windows has none). */
const groupAlive = (pid: number): boolean => {
  if (!ownProcessGroup()) return false;

  try {
    process.kill(-pid, 0);

    return true;
  } catch {
    return false;
  }
};

/** Resolves once nothing is left in the killed group, or `GROUP_GONE` passed. */
const groupGone = async (pid: number): Promise<void> => {
  const deadline = Date.now() + Duration.toMillis(GROUP_GONE);

  while (groupAlive(pid) && Date.now() < deadline) await Bun.sleep(5);
};

/** SIGTERM to the group, SIGKILL once `grace` passes or the leader is gone, then the reaping. */
const stopOwned = async (child: OwnedChild, grace: Duration.Duration): Promise<void> => {
  let timer: ReturnType<typeof setTimeout> | undefined;

  await killTree(child.pid, "SIGTERM");
  await Promise.race([
    child.exited,
    new Promise((resolve) => (timer = setTimeout(resolve, Duration.toMillis(grace)))),
  ]);
  clearTimeout(timer);
  // The leader if it ignored SIGTERM, and whatever it left running in its group.
  await killTree(child.pid, "SIGKILL");
  await child.exited;
  await groupGone(child.pid);
};

/** Starts `argv` with piped stdin and stdout; closing the scope ends its group and reaps it. */
export const ownedChild = (
  argv: ReadonlyArray<string>,
  options: OwnedOptions
): Effect.Effect<OwnedChild, HarnessError, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.try({
      try: () => spawnOwned(argv, options),
      catch: (cause) =>
        new HarnessError({
          harness: options.harness,
          message: `Could not start ${argv[0] ?? "the runner"}`,
          cause,
        }),
    }),
    (child) =>
      Effect.promise(() => stopOwned(child, Duration.fromInputUnsafe(options.grace ?? STOP_GRACE)))
  );
