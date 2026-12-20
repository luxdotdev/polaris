/**
 * The states of the recovery and binding pages (ENG-1713), apart from the requests that move
 * them, so the server's first paint renders them without the browser's WebAuthn types.
 */
import { Data, Schema } from "effect";
import type { CreationOptionsJSON } from "./webauthnJson.ts";

/** What a started recovery holds: the code to read out, when it lapses, the passkey's options. */
export interface Started {
  readonly code: string;
  readonly expiresAt: string;
  readonly options: CreationOptionsJSON;
}

export type Recovery = Data.TaggedEnum<{
  /** "Lost every passkey?": what recovery does, and Start. */
  Offer: Record<never, never>;
  Starting: Record<never, never>;
  /** The code is shown; a Desktop App hasn't approved it yet. */
  Waiting: { readonly started: Started };
  /** Approved: the new passkey can be made; `reason` says why the last try didn't finish. */
  Approved: { readonly started: Started; readonly reason: string | null };
  /** The browser's passkey sheet is up for the new passkey. */
  Adding: { readonly started: Started };
  Expired: Record<never, never>;
  /** Spent, or no longer this sign-in's: used here or by another try. */
  Used: { readonly reason: string | null };
  /** No Host is bound now, so no Desktop App can approve. */
  Unavailable: Record<never, never>;
  Limited: Record<never, never>;
  Refused: { readonly reason: string };
  /** The new passkey replaced every old one and every browser was signed out, this one too. */
  Recovered: Record<never, never>;
  SignedOut: Record<never, never>;
}>;

export const Recovery = Data.taggedEnum<Recovery>();

export const BindDetails = Schema.Struct({
  hostId: Schema.String,
  name: Schema.String,
  relayAddress: Schema.String,
  relayUrl: Schema.String,
  /** The requesting app's name, when its sign-in recorded one. */
  deviceName: Schema.NullOr(Schema.String),
  /** When the requesting app signed in. */
  signedInAt: Schema.String,
});

export type BindDetails = typeof BindDetails.Type;

export type Bind = Data.TaggedEnum<{
  Loading: Record<never, never>;
  /** Shown for a decision; `reason` says why the last passkey step didn't finish. */
  Asking: { readonly details: BindDetails; readonly reason: string | null };
  Approving: { readonly details: BindDetails };
  Approved: { readonly details: BindDetails };
  /** The person said no here; the Desktop App's wait lapses or is cancelled there. */
  Declined: { readonly details: BindDetails };
  /** Expired, already answered, or not this Account's request. */
  Gone: Record<never, never>;
  /** The Account holds no passkey to approve with. */
  NoPasskey: Record<never, never>;
  Failed: { readonly reason: string };
  SignedOut: Record<never, never>;
}>;

export const Bind = Data.taggedEnum<Bind>();
