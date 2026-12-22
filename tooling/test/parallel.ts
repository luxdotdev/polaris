/**
 * Every watchdog run isolates files. CI defaults to one worker because Turbo already runs packages
 * concurrently; locally, POLARIS_TEST_PARALLEL=N can override the worker count.
 */
import { availableParallelism } from "node:os";

const SCHEDULING = /^--(?:parallel|isolate)(?:=|$)/;

const NO_ISOLATE = /^--no-isolate(?:=|$)/;

export interface Machine {
  readonly cores: number;
}

export const thisMachine = (): Machine => ({ cores: availableParallelism() });

/**
 * Workers for a local run: half the cores, at least 2. Fixed: scaling down with load
 * fell to 2 workers on a busy Mac, where the Daemon's tests then took minutes longer.
 */
export const defaultWorkers = ({ cores }: Machine): number => Math.max(2, Math.floor(cores / 2));

const parseOverride = (value: string): number => {
  const workers = Number(value);

  if (!Number.isInteger(workers) || workers < 1)
    throw new Error(
      `POLARIS_TEST_PARALLEL must be a whole number of workers, 1 or more: "${value}"`
    );

  return workers;
};

const inCi = (value: string | undefined) => Boolean(value) && value !== "false" && value !== "0";

const workersFor = (
  env: Readonly<Record<string, string | undefined>>,
  machine: () => Machine
): number => {
  const override = env.POLARIS_TEST_PARALLEL;

  if (override) return parseOverride(override);

  if (inCi(env.CI)) return 1;

  return defaultWorkers(machine());
};

/** Add a worker count unless the caller already selected an isolating mode. */
export const parallelFlags = (
  args: ReadonlyArray<string>,
  env: Readonly<Record<string, string | undefined>>,
  machine: () => Machine = thisMachine
): ReadonlyArray<string> => {
  if (args.some((arg) => NO_ISOLATE.test(arg)))
    throw new Error("--no-isolate is unsupported: tests must isolate every file");

  if (args.some((arg) => SCHEDULING.test(arg))) return [];

  return [`--parallel=${workersFor(env, machine)}`];
};
