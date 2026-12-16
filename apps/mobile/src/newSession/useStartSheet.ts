/**
 * The composer's model sheet before the session exists (MX-AO): the same sheet as a running
 * session's, but each pick only changes what the first send starts with.
 */
import { useState } from "react";
import type { ModelSheetInput } from "../composer/useModelSheet.ts";
import type { PermissionChoice } from "./permissionModes.ts";
import { MODEL_PENDING } from "./cards.ts";
import { ModelChange } from "../composer/modelSheet.ts";
import type { ModelView } from "./selection/index.ts";
import type { HarnessChoice } from "./useSelection.ts";

/** What the sheet says in place of rows it has none of. */
const changeOf = ({ status, sheet }: ModelView) => {
  if (sheet.models.length > 0) return ModelChange.Set();

  if (status === "pending" || status === "unknown")
    return ModelChange.Unchecked({ reason: MODEL_PENDING });

  if (status === "failed")
    return ModelChange.Unchecked({
      reason: `${sheet.label} · couldn't list this harness's models`,
    });

  return ModelChange.Set();
};

/** Null while no Harness is chosen: the chip reads "No harness" and opens nothing. */
export const useStartSheet = (
  choice: HarnessChoice,
  permission: PermissionChoice
): ModelSheetInput | null => {
  const [open, setOpen] = useState(false);
  const { harness, chosen } = choice;

  if (harness === null || chosen === null) return null;

  const options = choice.load.kind === "loaded" ? choice.load.options : [];

  return {
    open,
    setOpen,
    harness,
    ...chosen.sheet,
    change: changeOf(chosen),
    // The permission chip beside it owns the mode and its note (MR-4a).
    note: null,
    forkTo: options.filter((o) => o.kind !== harness && o.startable),
    harnessPick: "choose",
    permission: permission.mode,
    permissions: [],
    error: null,
    pickModel: choice.pick,
    setDaybreak: choice.setDaybreak,
    pickPermission: permission.pick,
    forkOn: choice.setHarness,
  };
};
