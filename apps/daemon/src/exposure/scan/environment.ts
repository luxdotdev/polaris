/** A Service's Requests variables (ADR 0098): the env files nearest its folder, in one environment. */
import { posix } from "node:path";
import { ExposureError } from "@polaris/protocol";
import { Result } from "effect";
import { variableSources } from "../../requests/format/index.ts";
import type { EnvironmentOf } from "./index.ts";

/**
 * The lookup for one scan, or the error when the checkout's root env files lack `environment`
 * or don't parse. A Service whose nearer env files lack it reads no variables.
 */
export const environmentLookup = async (
  root: string,
  environment: string | undefined
): Promise<Result.Result<EnvironmentOf, ExposureError>> => {
  const checked = await variableSources(root, undefined, {}, environment);

  if (Result.isFailure(checked))
    return Result.fail(
      new ExposureError({
        code: "E-INPUT",
        message: checked.failure.message,
        fix: checked.failure.fix,
      })
    );

  return Result.succeed(async (id) => {
    const sources = await variableSources(root, posix.join(id, "_"), {}, environment);

    return Result.isSuccess(sources)
      ? { ...sources.success.public, ...sources.success.private }
      : {};
  });
};
