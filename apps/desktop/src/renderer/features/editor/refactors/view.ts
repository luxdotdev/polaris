/**
 * What a refactor shows (06-1): the preview card and the recovery strip, decided together from the
 * controller's one state, so no state shows nothing and no failure loses its words or its action.
 */
import { Data } from "effect";
import type { RefactorState } from "./controller.ts";
import type { Preview } from "./coordinator.ts";
import type { DraftGroup } from "./group.ts";
import { needsUser } from "./lifetime.ts";
import { isBusy } from "./phase.ts";

/** Why an accept left nothing applied: the Host was away (try again), or anything else. */
export type AcceptFailure = "none" | "away" | "changed";

export type PreviewRegion = Data.TaggedEnum<{
  None: Record<never, never>;
  Shown: { readonly preview: Preview; readonly busy: boolean; readonly failure: AcceptFailure };
}>;

export const PreviewRegion = Data.taggedEnum<PreviewRegion>();

export type StripRegion = Data.TaggedEnum<{
  None: Record<never, never>;
  /** A preview is being prepared and nothing shows yet. */
  Preparing: Record<never, never>;
  /** A group that needs the user, with a failure beside it when one happened. */
  Recovery: {
    readonly group: DraftGroup;
    readonly error: string | null;
    readonly busy: boolean;
  };
  Failure: { readonly error: string; readonly busy: boolean };
}>;

export const StripRegion = Data.taggedEnum<StripRegion>();

export interface RefactorView {
  readonly preview: PreviewRegion;
  readonly strip: StripRegion;
}

export type RefactorInput = Pick<
  RefactorState,
  "preview" | "group" | "phase" | "error" | "errorWhileAway" | "restoreError"
>;

const stripOf = ({ preview, group, phase, ...state }: RefactorInput): StripRegion => {
  const busy = isBusy(phase);
  const error = state.error ?? state.restoreError;

  // The preview is a dialog over the editor and words its own failures; the strip waits under it.
  if (preview !== null) return StripRegion.None();

  if (phase.value === "previewing") return StripRegion.Preparing();

  if (group !== null && needsUser(group)) return StripRegion.Recovery({ group, error, busy });

  return error === null ? StripRegion.None() : StripRegion.Failure({ error, busy });
};

export const refactorViewOf = (state: RefactorInput): RefactorView => ({
  preview:
    state.preview === null
      ? PreviewRegion.None()
      : PreviewRegion.Shown({
          preview: state.preview,
          busy: isBusy(state.phase),
          // Only an accept's own failure words the preview; a failed restore is the strip's.
          failure: state.error === null ? "none" : state.errorWhileAway ? "away" : "changed",
        }),
  strip: stripOf(state),
});
