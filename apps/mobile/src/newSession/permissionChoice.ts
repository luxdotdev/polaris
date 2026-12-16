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

/**
 * The mode a new session starts in and the modes offered: each Host keeps the chip's pick made on it
 * (`picked`, by Host id), else its own last mode. A Harness that can't keep it starts on auto-edits.
 */
export const permissionChoiceOf = (input: {
  readonly host: SheetHost | null;
  readonly harness: Pick<HarnessOption, "name" | "permissionModes"> | null;
  readonly picked: PermissionModes;
  readonly remembered: PermissionModes;
}): StartingMode & { readonly offered: ReadonlyArray<PermissionOption> } => {
  const { host, harness, picked } = input;

  const wanted =
    host === null
      ? "plan"
      : permissionModeOn(host, picked[host.hostId] ?? input.remembered[host.hostId]);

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

/** The mode for `host`; a pick is added to that Host's own, and `setPicked` keeps every Host's. */
export const permissionControl = (input: {
  readonly host: SheetHost | null;
  readonly harness: Pick<HarnessOption, "name" | "permissionModes"> | null;
  readonly picked: PermissionModes;
  readonly remembered: PermissionModes;
  readonly setPicked: (picked: PermissionModes) => void;
}): PermissionControl => {
  const { host, picked, setPicked } = input;

  return {
    ...permissionChoiceOf(input),
    pick: (mode) => {
      if (host !== null) setPicked({ ...picked, [host.hostId]: mode });
    },
  };
};

/** The permission chip's props beside the model chip. */
export const permissionChipProps = (control: PermissionControl) => ({
  mode: control.mode,
  options: control.offered,
  onPick: control.pick,
});
