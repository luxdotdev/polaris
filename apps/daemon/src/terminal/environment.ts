import { realpathSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { isWithin, resolveHostPath } from "../files/fs.ts";
import type { ReadModel } from "../store/model.ts";
import type { TerminalEnvironment } from "./Terminals.ts";

const canonical = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

/**
 * A Review Checkout holds a pull request's code, so a terminal anywhere inside one (Review
 * Run, or a shell opened there) starts with the allowlisted repository environment.
 */
export const terminalEnvironment = (model: ReadModel, cwd: string): TerminalEnvironment => {
  const target = canonical(resolveHostPath(cwd));

  for (const checkout of model.reviewCheckouts.values())
    if (isWithin(canonical(resolveHostPath(checkout.path)), target)) return "repository";

  return "user";
};

/** The policy for work that touches `paths`, each absolute: any path in a Review Checkout decides. */
const environmentForPaths = async (
  model: ReadModel,
  paths: ReadonlyArray<string>,
  signal: AbortSignal
): Promise<TerminalEnvironment> => {
  const within = (root: string) => paths.some((path) => isWithin(root, path));

  for (const checkout of model.reviewCheckouts.values()) {
    const path = resolveHostPath(checkout.path);

    if (within(path)) return "repository";
    signal.throwIfAborted();
    const unresolved = () => path;
    const root = await realpath(path).catch(unresolved);
    signal.throwIfAborted();

    if (within(root)) return "repository";
  }

  return "user";
};

/** Classify the canonical cwd that the caller will pass to spawn without resolving it again. */
export const terminalEnvironmentForCwd = (model: ReadModel, cwd: string, signal: AbortSignal) =>
  environmentForPaths(model, [cwd], signal);

const CLIMBS = /(?:^|[\\/])\.\.(?:[\\/]|$)/;

/**
 * As `terminalEnvironmentForCwd`, and also for the paths a command names, through their links. A
 * path with `..` in it that doesn't resolve may be anywhere, so it counts as a Review Checkout's.
 */
export const terminalEnvironmentForCommand = async (
  model: ReadModel,
  cwd: string,
  named: ReadonlyArray<string>,
  signal: AbortSignal
): Promise<TerminalEnvironment> => {
  const lexical = await environmentForPaths(model, [cwd, ...named], signal);

  if (lexical === "repository") return lexical;
  const targets: Array<string> = [];

  for (const path of named) {
    signal.throwIfAborted();
    const unresolved = () => null;
    const target = await realpath(path).catch(unresolved);

    if (target === null && CLIMBS.test(path)) return "repository";

    if (target !== null && target !== path) targets.push(target);
  }

  return targets.length === 0 ? lexical : environmentForPaths(model, targets, signal);
};
