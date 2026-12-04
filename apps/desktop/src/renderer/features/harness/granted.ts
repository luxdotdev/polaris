/**
 * The one access check on every Model the Desktop App sends (ENG-1084): the composer's picker
 * and slash commands, a Fork, and a new session. A Model the Harness account can't run is
 * never sent; the user reads the Daemon's words instead. See `model/security.ts`.
 */
import type { HarnessKind } from "@polaris/protocol";
import { PixelFailedIcon, showToast } from "@polaris/ui";
import { createElement } from "react";
import { listingOf, useHarnessModels } from "./live.ts";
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
    const denied = refusal(listing, choice.model);

    if (denied === null) send(choice);
    else showDenied(title, denied);
  };

export interface ModelGateView {
  readonly listing: Listing;
  /** Why the account can't run `model`, or null. */
  readonly refusal: (model: string | null) => string | null;
  /** `send`, behind the check: "Couldn't switch" over the refusal when it can't go. */
  readonly gate: (title: string, send: (choice: ModelChoice) => void) => (c: ModelChoice) => void;
}

export const useModelGate = (hostKey: string, harness: HarnessKind | null): ModelGateView => {
  const models = useHarnessModels(hostKey, harness ?? "claude", harness !== null);
  const listing = listingOf(models);

  return {
    listing,
    refusal: (model) => refusal(listing, model),
    gate: (title, send) => gateModel(listing, title, send),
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
    waiting: choice !== null && awaitingAccess(listing, choice.model),
  };
};
