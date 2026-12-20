/**
 * The Web App's first run as one pure step (ADR 0145): sign in, the passkey step, then the
 * Hosts. Sign-in and the step-up leave the page, so "leaving" is a state, not a spinner forever.
 */
import { Data } from "effect";
import {
  type ExpiredReason,
  isSession,
  type SignInMethod,
  type WebAccount,
  type WebAuthGap,
  type WebSession,
} from "./auth.ts";

export type FirstRun = Data.TaggedEnum<{
  /** Asking the Account Server what this browser holds. */
  Opening: Record<never, never>;
  /** Opening failed; Try again asks once more, as Check again does after AddPasskey. */
  Unreachable: { readonly reason: OpenFailure };
  SignIn: {
    readonly leaving: SignInMethod | null;
    /** Why this sign-in is shown again: a session ended here, or the last sign-in was refused. */
    readonly again: SignInAgain;
  };
  Passkey: { readonly account: WebAccount; readonly leaving: boolean };
  AddPasskey: { readonly account: WebAccount };
  /** This browser would be one too many; Check again after revoking one in Account Settings. */
  BrowserLimit: { readonly account: WebAccount };
  Open: { readonly session: WebSession };
}>;

export const FirstRun = Data.taggedEnum<FirstRun>();

/** "unsupported": this browser can't hold a device key or a passkey (`BrowserUnsupported`). */
export type OpenFailure = "unsupported" | "unreachable" | "other-tab";

export type SignInAgain = "first" | "ended" | "refused";

export type FirstRunEvent = Data.TaggedEnum<{
  Opened: { readonly result: WebSession | WebAuthGap };
  OpenFailed: { readonly reason: OpenFailure };
  Retry: Record<never, never>;
  SignIn: { readonly method: SignInMethod };
  StepUp: Record<never, never>;
  Expired: { readonly reason: ExpiredReason };
  SignedOut: Record<never, never>;
}>;

export const FirstRunEvent = Data.taggedEnum<FirstRunEvent>();

export const initialFirstRun: FirstRun = FirstRun.Opening();

/** The Account Server sent the page back with `?signin=failed`: say so over the sign-in. */
export const firstRunAt = (search: string): FirstRun =>
  new URLSearchParams(search).get("signin") === "failed"
    ? FirstRun.SignIn({ leaving: null, again: "refused" })
    : initialFirstRun;

const gapState = (gap: WebAuthGap): FirstRun => {
  switch (gap.needs) {
    case "other-tab":
      return FirstRun.Unreachable({ reason: "other-tab" });
    case "sign-in":
      return FirstRun.SignIn({ leaving: null, again: "first" });
    case "passkey":
      return FirstRun.Passkey({ account: gap.account, leaving: false });
    case "add-passkey":
      return FirstRun.AddPasskey({ account: gap.account });
    case "browser-limit":
      return FirstRun.BrowserLimit({ account: gap.account });
  }
};

const opened = (result: WebSession | WebAuthGap): FirstRun =>
  isSession(result) ? FirstRun.Open({ session: result }) : gapState(result);

const accountOf = (state: FirstRun): WebAccount | null =>
  FirstRun.$match(state, {
    Opening: () => null,
    Unreachable: () => null,
    SignIn: () => null,
    Passkey: (s) => s.account,
    AddPasskey: (s) => s.account,
    BrowserLimit: (s) => s.account,
    Open: (s) => s.session.account,
  });

/** Only an Opening state takes the Account Server's answer; a late one is dropped. */
const whileOpening = (state: FirstRun, next: () => FirstRun): FirstRun =>
  FirstRun.$is("Opening")(state) ? next() : state;

const expired = (state: FirstRun, reason: ExpiredReason): FirstRun => {
  const account = accountOf(state);

  return reason === "passkey" && account !== null
    ? FirstRun.Passkey({ account, leaving: false })
    : FirstRun.SignIn({ leaving: null, again: FirstRun.$is("Open")(state) ? "ended" : "first" });
};

export const stepFirstRun = (state: FirstRun, event: FirstRunEvent): FirstRun =>
  FirstRunEvent.$match(event, {
    Opened: ({ result }) => whileOpening(state, () => opened(result)),
    OpenFailed: ({ reason }) => whileOpening(state, () => FirstRun.Unreachable({ reason })),
    Retry: () =>
      FirstRun.$is("Unreachable")(state) ||
      FirstRun.$is("AddPasskey")(state) ||
      FirstRun.$is("BrowserLimit")(state)
        ? FirstRun.Opening()
        : state,
    SignIn: ({ method }) =>
      FirstRun.$is("SignIn")(state) && state.leaving === null
        ? FirstRun.SignIn({ leaving: method, again: state.again })
        : state,
    StepUp: () =>
      FirstRun.$is("Passkey")(state) && !state.leaving
        ? FirstRun.Passkey({ account: state.account, leaving: true })
        : state,
    Expired: ({ reason }) => expired(state, reason),
    SignedOut: () => FirstRun.SignIn({ leaving: null, again: "first" }),
  });
