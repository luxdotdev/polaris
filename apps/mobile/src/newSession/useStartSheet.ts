/**
 * The composer's model sheet before the session exists (MX-AO): the same sheet as a running
 * session's, but each pick only changes what the first send starts with.
 */
import { useState } from "react";
import type { ModelSheetInput } from "../composer/useModelSheet.ts";
import type { PermissionChoice } from "./permissionModes.ts";
import type { ListingStatus } from "./selection/index.ts";
import type { HarnessChoice } from "./useSelection.ts";

/** What the sheet says in place of rows it has none of. */
const LISTING: Readonly<Record<ListingStatus, NonNullable<ModelSheetInput["listing"]>>> = {
  unknown: "pending",
  pending: "pending",
  listed: "answered",
  unlisted: "answered",
  failed: "failed",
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
    // Rows it listed last stay tappable while it answers; none is checked until one is the pick.
    models: chosen.models,
    model: chosen.checked,
    label: chosen.label,
    listing: LISTING[chosen.status],
    effort: chosen.effort,
    change: { kind: "set" },
    // The permission chip beside it owns the mode and its note (MR-4a).
    note: null,
    forkTo: options.filter((o) => o.kind !== harness && o.startable),
    harnessPick: "choose",
    permission: permission.mode,
    permissions: [],
    error: null,
    pickModel: choice.pick,
    pickPermission: permission.pick,
    forkOn: choice.setHarness,
  };
};
