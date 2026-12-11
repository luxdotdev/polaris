/**
 * What the live view's well and kicker show (11-8, ADR 0145), from the run's state and the
 * preview together: the picture, its note and the kicker read one value, so they can't disagree.
 */
import { Data } from "effect";
import { idleLine, type LiveState, stateKicker } from "../../model/computerUse/index.ts";
import type { PreviewStatus } from "./usePreview.ts";

export type PictureView = Data.TaggedEnum<{
  InUse: Record<never, never>;
  /** Nothing yet from the Host: no picture, and the kicker doesn't claim LIVE. */
  Waiting: Record<never, never>;
  /** A frame is on the canvas; `note` is an idle line under it. */
  Frame: { readonly note: string | null; readonly locked: boolean };
  /** No frame to show, and why. */
  NoFrame: { readonly note: string; readonly locked: boolean };
}>;

export const PictureView = Data.taggedEnum<PictureView>();

export interface PictureInput {
  readonly state: LiveState;
  readonly status: PreviewStatus;
  readonly painted: boolean;
  readonly host: string;
}

export const pictureOf = ({ state, status, painted, host }: PictureInput): PictureView => {
  if (state.kind === "in-use") return PictureView.InUse();
  const locked = state.kind === "locked";
  const idle = status.kind === "idle" ? idleLine(status.reason, host) : null;

  if (painted) return PictureView.Frame({ note: idle, locked });

  if (status.kind === "waiting" && !locked) return PictureView.Waiting();

  return PictureView.NoFrame({ note: idle ?? "No frame yet", locked });
};

/** The kicker: WAITING until the first frame, else the state's own words; Starlight only while live. */
export const kickerOf = (
  state: LiveState,
  picture: PictureView,
  age: string | null
): { readonly live: boolean; readonly text: string } =>
  PictureView.$is("Waiting")(picture)
    ? { live: false, text: "WAITING" }
    : { live: state.kind === "live", text: stateKicker(state, age) };
