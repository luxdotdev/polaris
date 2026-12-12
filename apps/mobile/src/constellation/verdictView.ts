/**
 * A handed claim's verdict as one view (17-9, ADR 0145): the All tasks rail, the claim sheet and
 * the Duo pane each render it, from the claim, its delivery in the outbox and the kept unsent choice.
 */
import { Data } from "effect";
import { cancellable, type Delivery, deliveryLine, editable } from "./outbox.ts";
import { chosen, type ClaimRef, claimKey, fresh, typed, type Unsent, unsentFor } from "./unsent.ts";
import { canSend, type Verdict } from "./verdict.ts";

const SEND: Readonly<Record<Verdict, string>> = { accept: "Accept", "send-back": "Send back" };

const HINT: Readonly<Record<Verdict, string>> = {
  accept: "Lead merges the claim",
  "send-back": "Starts another attempt",
};

export type VerdictView = Data.TaggedEnum<{
  /** No claim waits on the user and nothing is on its way: the lead is reviewing. */
  Reviewing: Record<never, never>;
  /** `acceptSends`: this surface's Accept sends at once with no answer (the claim sheet, MX-AA). */
  Choose: { readonly claim: string; readonly acceptSends: boolean };
  /** The one-line answer: typed, on its way, lost (Retry) or refused (edit or Cancel). */
  Reply: {
    readonly claim: string;
    readonly verdict: Verdict;
    readonly text: string;
    /** Nothing reached the Host, so the answer may change. */
    readonly editable: boolean;
    readonly sending: boolean;
    readonly ready: boolean;
    readonly label: string;
    readonly line: string;
    readonly failed: boolean;
    readonly cancellable: boolean;
    /** Not sent yet: the field takes the focus as it opens. */
    readonly fresh: boolean;
  };
  Delivered: { readonly line: string };
}>;

export const VerdictView = Data.taggedEnum<VerdictView>();

export interface VerdictViewInput {
  /** The claim handed to the user; null once it left them. */
  readonly claim: ClaimRef | null;
  readonly delivery: Delivery | null;
  /** The kept choice and answer, for whichever claim it was made on. */
  readonly unsent: Unsent | null;
  /** The surface's Accept sends at once (the claim sheet); elsewhere it opens the answer first. */
  readonly acceptSends: boolean;
}

const unsentReply = (claim: string, verdict: Verdict, draft: string | null): VerdictView => {
  const text = draft ?? "";

  return VerdictView.Reply({
    claim,
    verdict,
    text,
    editable: true,
    sending: false,
    ready: canSend(verdict, text),
    label: SEND[verdict],
    line: HINT[verdict],
    failed: false,
    cancellable: true,
    fresh: true,
  });
};

const deliveryReply = (claim: string, d: Delivery, draft: string | null): VerdictView => {
  const open = editable(d);
  const sending = d.state === "sending";
  const failed = d.state === "failed";
  const { verdict, reply } = d.input;
  // A lost step is retried as it was sent, so its answer stays as the Host may have it.
  const text = open ? (draft ?? reply) : reply;

  return VerdictView.Reply({
    claim,
    verdict,
    text,
    editable: open,
    sending,
    ready: !sending && canSend(verdict, text),
    label: failed && !open ? "Retry" : SEND[verdict],
    line: deliveryLine(d),
    failed,
    cancellable: cancellable(d),
    fresh: false,
  });
};

export const verdictViewOf = ({
  claim,
  delivery,
  unsent,
  acceptSends,
}: VerdictViewInput): VerdictView => {
  if (delivery?.state === "delivered")
    return VerdictView.Delivered({ line: deliveryLine(delivery) });

  // A delivery holds the claim it was for after the claim leaves the user.
  const ref = delivery?.input ?? claim;

  if (ref === null) return VerdictView.Reviewing();
  const key = claimKey(ref);
  const kept = unsentFor(unsent, key);

  if (delivery !== null) return deliveryReply(key, delivery, kept.draft);

  return kept.step.kind === "choose"
    ? VerdictView.Choose({ claim: key, acceptSends })
    : unsentReply(key, kept.step.verdict, kept.draft);
};

/** What each surface's buttons and field do; all of them keep the choice in the same place. */
export interface VerdictHandlers {
  readonly choose: (verdict: Verdict) => void;
  readonly draft: (text: string) => void;
  readonly send: (verdict: Verdict, reply: string) => void;
  readonly cancel: () => void;
}

export const verdictHandlers = (input: {
  readonly view: VerdictView;
  readonly unsent: Unsent | null;
  readonly onUnsent: (next: Unsent) => void;
  readonly onVerdict: (verdict: Verdict, reply: string) => void;
  readonly onCancel: () => void;
}): VerdictHandlers => {
  const claim = VerdictView.$match(input.view, {
    Reviewing: () => null,
    Delivered: () => null,
    Choose: (v) => v.claim,
    Reply: (v) => v.claim,
  });

  const keep = (next: (claim: string) => Unsent) => {
    if (claim !== null) input.onUnsent(next(claim));
  };

  const sends = VerdictView.$is("Choose")(input.view) && input.view.acceptSends;

  return {
    choose: (verdict) =>
      verdict === "accept" && sends
        ? input.onVerdict("accept", "")
        : keep((c) => chosen(c, verdict)),
    draft: (text) => keep((c) => typed(unsentFor(input.unsent, c), text)),
    send: input.onVerdict,
    cancel: () => {
      input.onCancel();
      keep(fresh);
    },
  };
};
