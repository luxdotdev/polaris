/**
 * What the Aside tab shows (09-9): the open Aside or a cleared one, whether the last refusal
 * shows, and what its composer does. One function, so the order answers arrive in never matters.
 */
import { Data } from "effect";

export type AsideComposerView = Data.TaggedEnum<{
  /** The Host is out of reach: nothing can be typed; an answer may still be streaming there. */
  Away: { readonly reason: string; readonly answering: boolean };
  /** An answer streams: Stop, not Ask. */
  Answering: Record<never, never>;
  /** The Host answers no Asides: the tab its refusal keeps open can't ask either. */
  Unsupported: Record<never, never>;
  /** An ask is on its way. */
  Asking: Record<never, never>;
  Ready: Record<never, never>;
}>;

export const AsideComposerView = Data.taggedEnum<AsideComposerView>();

export interface AsideViewInput {
  /** Why the Host is out of reach; null when connected. */
  readonly away: string | null;
  /** The Host has `session.asides`. */
  readonly capable: boolean;
  /** The open Aside's last entry is answering. */
  readonly answering: boolean;
  readonly asking: boolean;
  /** What the store's `viewing` names: nothing, a cleared Aside in history, or one gone from it. */
  readonly viewing: "open" | "cleared" | "gone";
  readonly refusal: boolean;
}

export interface AsideView {
  /** A cleared Aside shows, read-only, with no composer. */
  readonly past: boolean;
  /** The last refusal shows: it is about the open Aside, so only under it. */
  readonly refusal: boolean;
  readonly composer: AsideComposerView;
}

const composerOf = (input: AsideViewInput): AsideComposerView => {
  if (input.away !== null)
    return AsideComposerView.Away({ reason: input.away, answering: input.answering });

  if (input.answering) return AsideComposerView.Answering();

  if (!input.capable) return AsideComposerView.Unsupported();

  return input.asking ? AsideComposerView.Asking() : AsideComposerView.Ready();
};

export const asideViewOf = (input: AsideViewInput): AsideView => {
  const past = input.viewing === "cleared";

  return { past, refusal: input.refusal && !past, composer: composerOf(input) };
};
