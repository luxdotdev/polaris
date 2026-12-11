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

/** Classify the canonical cwd that the caller will pass to spawn without resolving it again. */
export const terminalEnvironmentForCwd = async (
  model: ReadModel,
  cwd: string,
  signal: AbortSignal
): Promise<TerminalEnvironment> => {
  for (const checkout of model.reviewCheckouts.values()) {
    const path = resolveHostPath(checkout.path);

    if (isWithin(path, cwd)) return "repository";
    signal.throwIfAborted();
    const unresolved = () => path;
    const root = await realpath(path).catch(unresolved);
    signal.throwIfAborted();

    if (isWithin(root, cwd)) return "repository";
  }

  return "user";
};
