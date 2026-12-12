/**
 * Whether the setup card's rows can act on a Host (catalog 06-6, ADR 0145): one reading of the
 * Host for both rows and the caption, the same one the ⌘O dialog browses by.
 */
import { Data } from "effect";
import type { HostView } from "../../../../shared/api.ts";
import { browsable } from "../../open-folder/model.ts";

export type SetupView = Data.TaggedEnum<{
  /** Connected, with its HostInfo: Choose folder and Start session both act. */
  Live: { readonly starting: boolean };
  /** Not connected, or connected before it said who it is: both rows wait for it. */
  Locked: Record<never, never>;
}>;

export const SetupView = Data.taggedEnum<SetupView>();

export interface SetupViewInput {
  readonly host: HostView;
  /** The new-session page is open. */
  readonly starting: boolean;
}

export const setupViewOf = ({ host, starting }: SetupViewInput): SetupView =>
  browsable(host) ? SetupView.Live({ starting }) : SetupView.Locked();
