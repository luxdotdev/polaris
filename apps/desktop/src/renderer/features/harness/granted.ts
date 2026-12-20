/**
 * The access check in the views (ENG-1084): the picker's send, and a new session's saved Model.
 * `sendGate.ts` makes the same check on every command sent; see `model/security.ts`.
 */
import type { HarnessKind } from "@polaris/protocol";
import { PixelFailedIcon, showToast } from "@polaris/ui";
import { createElement } from "react";
import { listingOf } from "./listings.ts";
import { useHarnessModels } from "./live.ts";
import type { ModelChoice } from "./model/models.ts";
import {
  awaitingAccess,
  type GrantedChoice,
  grantedChoice,
  type Listing,
  refusal,
} from "./model/security.ts";

const showDenied = (title: string, message: string) =>
  showToast({
    source: "starlight",
    icon: createElement(PixelFailedIcon, { size: 16 }),
    title,
    message,
  });

/** Sends `choice` through `send` unless the account can't run its Model; then says why. */
export const gateModel =
  (listing: Listing, title: string, send: (choice: ModelChoice) => void) =>
  (choice: ModelChoice) => {
    const denied = refusal(listing, choice.model, choice.daybreak === true);

    if (denied === null) send(choice);
    else showDenied(title, denied);
  };

export interface ModelGateView {
  readonly listing: Listing;
  /** Why the account can't run `model` (with Daybreak when `daybreak`), or null. */
  readonly refusal: (model: string | null, daybreak?: boolean) => string | null;
}

export const useModelGate = (hostKey: string, harness: HarnessKind | null): ModelGateView => {
  const models = useHarnessModels(hostKey, harness ?? "claude", harness !== null);
  const listing = listingOf(models);

  return {
    listing,
    refusal: (model, daybreak = false) => refusal(listing, model, daybreak),
  };
};

export interface NewSessionModel extends GrantedChoice {
  /** A gated Model whose access isn't known yet: the session waits to start. */
  readonly waiting: boolean;
}

/** The new-session page's Model: a saved one the account can't run gives way to the default. */
export const useGrantedChoice = (
  hostKey: string,
  harness: HarnessKind | null,
  choice: ModelChoice | null
): NewSessionModel => {
  const { listing } = useModelGate(hostKey, harness);

  if (harness === null) return { choice, note: null, waiting: false };

  return {
    ...grantedChoice(harness, choice, listing),
    waiting: choice !== null && awaitingAccess(listing, choice.model, choice.daybreak === true),
  };
};
