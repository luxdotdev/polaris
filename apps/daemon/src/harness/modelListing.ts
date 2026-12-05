import { unknownModelAccess } from "@polaris/protocol";
import { Effect } from "effect";
import type { HarnessDriver, HarnessError, ModelListing } from "./HarnessDriver.ts";

/** A driver's Models with its gated access; a driver that can't tell reports unknown access. */
export const modelListing = (
  driver: Pick<HarnessDriver, "listModels" | "listModelAccess">
): Effect.Effect<ModelListing, HarnessError> =>
  driver.listModelAccess ??
  (driver.listModels ?? Effect.succeed([])).pipe(
    Effect.map((models) => ({ models, access: unknownModelAccess() }))
  );
