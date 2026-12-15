/** A new session's permission mode from the chip's pick and the Host's remembered one, pure. */
import type { PermissionMode } from "@polaris/protocol";
import { permissionModesFor } from "../composer/modelSheet.ts";
import type { HarnessOption } from "./harness.ts";
import {
  type PermissionModes,
  type PermissionOption,
  permissionModeOn,
  type SheetHost,
  type StartingMode,
  startingMode,
} from "./model.ts";

/** A pick of a permission mode, on the Host it was made for. */
export interface PermissionPick {
  readonly hostId: string;
  readonly mode: PermissionMode;
}

/**
 * The mode a new session starts in and the modes offered: the chip's pick holds for its Host; another
 * Host opens on its own last mode. A Harness that can't keep it starts on auto-edits, with a note.
 */
export const permissionChoiceOf = (input: {
  readonly host: SheetHost | null;
  readonly harness: Pick<HarnessOption, "name" | "permissionModes"> | null;
  readonly picked: PermissionPick | null;
  readonly remembered: PermissionModes;
}): StartingMode & { readonly offered: ReadonlyArray<PermissionOption> } => {
  const { host, harness, picked } = input;
  const pick = picked !== null && picked.hostId === host?.hostId ? picked.mode : undefined;

  const wanted =
    host === null ? "plan" : permissionModeOn(host, pick ?? input.remembered[host.hostId]);

  const offered = permissionModesFor(host?.capabilities ?? [], harness?.permissionModes);

  return { ...startingMode({ wanted, offered, harnessName: harness?.name ?? "" }), offered };
};

/** The chip's and Start's view of the mode: what's chosen, what's offered, and the pick. */
export interface PermissionControl {
  readonly mode: PermissionMode;
  readonly offered: ReadonlyArray<PermissionOption>;
  readonly note: string | null;
  readonly pick: (mode: PermissionMode) => void;
}

/** The mode for `host`, with a pick that holds for that Host; `setPicked` keeps it. */
export const permissionControl = (input: {
  readonly host: SheetHost | null;
  readonly harness: Pick<HarnessOption, "name" | "permissionModes"> | null;
  readonly picked: PermissionPick | null;
  readonly remembered: PermissionModes;
  readonly setPicked: (pick: PermissionPick) => void;
}): PermissionControl => {
  const { host, setPicked } = input;

  return {
    ...permissionChoiceOf(input),
    pick: (mode) => {
      if (host !== null) setPicked({ hostId: host.hostId, mode });
    },
  };
};

/** The permission chip's props beside the model chip. */
export const permissionChipProps = (control: PermissionControl) => ({
  mode: control.mode,
  options: control.offered,
  onPick: control.pick,
});
