/**
 * What the Web App's first run needs from sign-in (ADR 0148). W2's Account Server client
 * implements it; `fakeAuth.ts` stands in until then.
 */
import type { MutableHostSource, WebRelayCredentials } from "../bridge/index.ts";

/** The signed-in Account, as the first run names it. */
export interface WebAccount {
  /** The GitHub login, without "@". */
  readonly handle: string;
  /** How many Hosts are bound to the Account, for the passkey step's line. */
  readonly hostCount: number;
}

/** A browser that may open the Account's Hosts. */
export interface WebSession {
  readonly account: WebAccount;
  readonly credentials: WebRelayCredentials;
  readonly hosts: MutableHostSource;
  /** Stop directory refresh and relinquish the browser’s Relay connection. */
  readonly close?: () => void;
}

/** Why there is no open session yet. */
export type WebAuthGap =
  | { readonly needs: "sign-in" }
  | { readonly needs: "other-tab"; readonly close?: () => void }
  /** Signed in without a passkey ceremony: the step-up opens the Hosts. */
  | { readonly needs: "passkey"; readonly account: WebAccount; readonly close?: () => void }
  /** The Account already holds its most live browsers; one is revoked in Account Settings first. */
  | { readonly needs: "browser-limit"; readonly account: WebAccount; readonly close?: () => void }
  /** The Account has no passkey yet; one is added in Account Settings first. */
  | { readonly needs: "add-passkey"; readonly account: WebAccount };

export type SignInMethod = "passkey" | "github";

export type ExpiredReason = "passkey" | "signed-out";

/** A session that drops back to the passkey step hands its new sign-out watcher to the view. */
export type OnExpired = (reason: ExpiredReason, close?: () => void) => void;

export interface WebAuth {
  /** The session this browser holds, or what it lacks. Rejects when the Account Server is out. */
  readonly open: (onExpired: OnExpired) => Promise<WebSession | WebAuthGap>;
  /** Leaves for the Account Server; the page comes back signed in. */
  readonly signIn: (method: SignInMethod) => void;
  /** Leaves for the passkey ceremony (`acr=urn:polaris:acr:passkey`). */
  readonly stepUp: () => void;
  readonly logout?: {
    readonly pending: () => boolean;
    readonly subscribe: (listener: () => void) => () => void;
    readonly retry: () => void;
  };
  readonly signOut: () => Promise<void>;
  readonly server: {
    /** "Polaris Cloud", or the self-hosted Account Server's name. */
    readonly label: string;
    /** Account Settings (`{iss}/account`), where passkeys are added and browsers revoked. */
    readonly settingsUrl: string;
  };
}

export const isSession = (value: WebSession | WebAuthGap): value is WebSession =>
  "credentials" in value;
