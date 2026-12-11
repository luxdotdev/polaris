/**
 * What a pull request with no usable Review Checkout shows, and whether it checks out on its own
 * (ADR 0145). One function decides both, so the sentence and the effect can't disagree (09-2).
 */
import type { ReviewCheckoutBlocker } from "@polaris/protocol";
import { Data } from "effect";
import { orderPlaces, placeToOpen } from "../checkout/model/hosts.ts";
import type { PullDetail } from "../data/pullDetail.ts";
import type { CheckoutPlace, CheckoutWait } from "../data/source.ts";

/** The pull request's detail as the checkout needs it. */
export type DetailState = "loading" | "open" | "closed" | "merged" | "failed";

export interface CheckoutInput {
  readonly wait: CheckoutWait;
  readonly detail: DetailState;
  /** Where it would check out on its own: `placeToOpen`, null when no such Host is connected. */
  readonly place: CheckoutPlace | null;
  readonly lastHost: string | null;
  /** `checkOutOnce` already asked for this pull request in this launch. */
  readonly alreadyAsked: boolean;
}

export type CheckoutView = Data.TaggedEnum<{
  NoWorkspace: Record<never, never>;
  CheckingOut: { readonly hostKey: string };
  /** Opening it checks it out on `place` now. */
  AutoCheckout: { readonly place: CheckoutPlace };
  Blocked: { readonly blocker: ReviewCheckoutBlocker | undefined };
  ReadingPull: Record<never, never>;
  PullUnreadable: Record<never, never>;
  NotCheckedOut: { readonly reason: "closed" | "merged" | "removed" };
  WaitingForHost: { readonly hostKey: string };
}>;

export const CheckoutView = Data.taggedEnum<CheckoutView>();

const noneView = (
  hosts: ReadonlyArray<CheckoutPlace>,
  { detail, place, lastHost, alreadyAsked }: CheckoutInput
): CheckoutView => {
  const [first] = orderPlaces(hosts, lastHost);

  if (first === undefined) return CheckoutView.NoWorkspace();

  if (detail === "loading") return CheckoutView.ReadingPull();

  if (detail === "failed") return CheckoutView.PullUnreadable();

  if (detail !== "open") return CheckoutView.NotCheckedOut({ reason: detail });

  if (place === null) return CheckoutView.WaitingForHost({ hostKey: first.hostKey });

  return alreadyAsked
    ? CheckoutView.NotCheckedOut({ reason: "removed" })
    : CheckoutView.AutoCheckout({ place });
};

export const checkoutViewOf = (input: CheckoutInput): CheckoutView => {
  const { wait } = input;

  if (wait.kind === "fetching") return CheckoutView.CheckingOut({ hostKey: wait.hostKey });

  if (wait.kind === "failed")
    return CheckoutView.Blocked({ blocker: wait.checkout.blocked?.blocker });

  return noneView(wait.hosts, input);
};

export interface CheckoutFacts {
  readonly wait: CheckoutWait;
  readonly detail: PullDetail;
  /** The Workspaces that hold the repository. */
  readonly places: ReadonlyArray<CheckoutPlace>;
  readonly lastHost: string | null;
  readonly connected: (hostKey: string) => boolean;
  readonly alreadyAsked: boolean;
}

/** The one input both the placeholder and the checkout chip decide from. */
export const checkoutInputOf = (facts: CheckoutFacts): CheckoutInput => ({
  wait: facts.wait,
  detail: facts.detail.kind === "ok" ? facts.detail.detail.state : facts.detail.kind,
  place: placeToOpen(facts.places, facts.lastHost, facts.connected),
  lastHost: facts.lastHost,
  alreadyAsked: facts.alreadyAsked,
});
