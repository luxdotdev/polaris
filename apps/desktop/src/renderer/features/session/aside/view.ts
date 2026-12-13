/**
 * What the Aside tab, its tab button and the rail's Aside row show (09-9): the open Aside or a
 * cleared one, the last refusal, the composer, Clear and the answering dot. One function decides.
 */
import { Data } from "effect";

export type AsideComposerView = Data.TaggedEnum<{
  /** The host is out of reach: nothing can be typed; an answer may still be streaming there. */
  Away: { readonly reason: string; readonly answering: boolean };
  /** An answer streams: Stop, not Ask. */
  Answering: Record<never, never>;
  /** The host answers no Asides: the tab its refusal keeps open can't ask either. */
  Unsupported: Record<never, never>;
  /** An ask is on its way, or taken and not yet on the feed. */
  Asking: Record<never, never>;
  Ready: Record<never, never>;
}>;

export const AsideComposerView = Data.taggedEnum<AsideComposerView>();

export interface AsideViewInput {
  /** Why the host is out of reach; null when connected. */
  readonly away: string | null;
  /** The host has `session.asides`. */
  readonly capable: boolean;
  /** The open Aside's last entry is answering. */
  readonly answering: boolean;
  readonly asking: boolean;
  /** What the store's `viewing` names: nothing, a cleared Aside in history, or one gone from it. */
  readonly viewing: "open" | "cleared" | "gone";
  readonly refusal: boolean;
}

/** The answering dot: live while the host streams it, held (no dot) while the host is away. */
export type AsideActivity = "live" | "held" | null;

export interface AsideView {
  /** A cleared Aside shows, read-only, with no composer. */
  readonly past: boolean;
  /** The last refusal shows: it is about the open Aside, so only under it. */
  readonly refusal: boolean;
  readonly composer: AsideComposerView;
  /** Clear aside can reach the host: it is connected and answers Asides, on the open Aside. */
  readonly canClear: boolean;
  readonly activity: AsideActivity;
}

const composerOf = (input: AsideViewInput): AsideComposerView => {
  if (input.away !== null)
    return AsideComposerView.Away({ reason: input.away, answering: input.answering });

  if (input.answering) return AsideComposerView.Answering();

  if (!input.capable) return AsideComposerView.Unsupported();

  return input.asking ? AsideComposerView.Asking() : AsideComposerView.Ready();
};

const activityOf = (input: AsideViewInput): AsideActivity => {
  if (!input.answering) return null;

  return input.away === null ? "live" : "held";
};

export const asideViewOf = (input: AsideViewInput): AsideView => {
  const past = input.viewing === "cleared";

  return {
    past,
    refusal: input.refusal && !past,
    composer: composerOf(input),
    canClear: !past && input.away === null && input.capable,
    activity: activityOf(input),
  };
};
