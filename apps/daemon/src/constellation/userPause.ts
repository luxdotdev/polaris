/** Who may end a pause (V-413, V-520): the user ends any, a Lead only one recorded as its own. */
import type { Constellation } from "@polaris/protocol";
import type { ConstellationBinding } from "../engine/constellation.inputs.ts";

/** Why `binding` may not end this Constellation's pause; null when it isn't paused or it may. */
export const userPauseRefusal = (
  { name, state, pausedBy }: Constellation,
  binding: ConstellationBinding
) =>
  state !== "paused" || binding.kind === "user" || pausedBy === "lead"
    ? null
    : {
        code: "E-AUTHORITY",
        message:
          pausedBy === "user"
            ? `The user paused Constellation "${name}": only the user can resume it`
            : `Constellation "${name}" was paused before Polaris recorded who paused it: only the user can resume it`,
        fix: "Leave it paused; ask the user to resume it from the Constellation view if work must go on.",
      };
