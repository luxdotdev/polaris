/**
 * The Web App access route's states and copy (ENG-1704, ADR 0148; Paper "Web App" D1): what the
 * row says in each state, and which Accounts the bind menu offers. Off by default; turning it on
 * needs an Account chosen in the menu, never one picked for the user.
 */
import type {
  PolarisAccountsView,
  PolarisAccountView,
} from "../../../../shared/accountsContract.ts";
import type { WebAppAccessView } from "../../../../shared/webAppAccessContract.ts";

/** Every state the row can be in, in the order `phaseOf` decides them. */
export type Phase =
  | { readonly kind: "offline"; readonly was: WebAppAccessView | null }
  | { readonly kind: "failed"; readonly message: string }
  | {
      readonly kind: "on";
      readonly view: WebAppAccessView;
      /** Without user access the route is shown, never changed (CONTEXT.md, User access). */
      readonly userAccess: boolean;
    }
  | { readonly kind: "no-access" }
  | { readonly kind: "checking" }
  | { readonly kind: "turning-on"; readonly account: PolarisAccountView | null }
  /** Turning on waits for the binding to be approved with a passkey in Account Settings. */
  | {
      readonly kind: "approving";
      readonly account: PolarisAccountView | null;
      readonly approval: Approval;
    }
  | { readonly kind: "signed-out"; readonly signingIn: boolean }
  | {
      readonly kind: "off";
      /** The Account chosen in the menu; null until the user chooses one. */
      readonly chosen: PolarisAccountView | null;
      /** Why the last turn-on failed, until the next try. */
      readonly failure: Failure | null;
    };

export interface Failure {
  readonly message: string;
  /** The Account Server refused for want of a passkey on the chosen Account. */
  readonly passkey: boolean;
}

/** The passkey approval binding asks for (apps/accounts/README.md, Binding step-up). */
export interface Approval {
  /** Account Settings at `#bindHost=…`, where this exact registration is approved. */
  readonly url: string;
  /** ISO 8601: when the Host's signed registration stops being accepted. */
  readonly expiresAt: string;
  readonly login: string;
}

export interface PhaseInput {
  readonly online: boolean;
  /** This Desktop App holds user access on the Host; turning the route on needs it. */
  readonly userAccess: boolean;
  readonly view: WebAppAccessView | null;
  /** A read answered on this visit; false while `view` is only an earlier visit's. */
  readonly confirmed: boolean;
  readonly readFailure: string | null;
  readonly accounts: PolarisAccountsView | null;
  /** The Account id chosen in the menu, or null. */
  readonly chosenId: string | null;
  readonly turningOn: boolean;
  /** The approval a turn-on waits for, or null. */
  readonly approval: Approval | null;
  readonly failure: Failure | null;
}

/** The Accounts the menu offers: every one signed in here, Polaris Cloud's first. */
export const bindable = (accounts: PolarisAccountsView | null): ReadonlyArray<PolarisAccountView> =>
  (accounts?.accounts ?? [])
    .filter((a) => a.signedOutAt === null)
    .toSorted((a, b) => Number(b.isPolarisCloud) - Number(a.isPolarisCloud));

const chosenOf = (input: PhaseInput) =>
  bindable(input.accounts).find((a) => a.id === input.chosenId) ?? null;

/** Offline, then a failed read, then a route that is on, then what the user lacks, then off. */
export const phaseOf = (input: PhaseInput): Phase => {
  if (!input.online) return { kind: "offline", was: input.view };

  if (input.readFailure !== null) return { kind: "failed", message: input.readFailure };

  if (!input.confirmed || input.view === null) return { kind: "checking" };

  if (input.view.state === "on")
    return { kind: "on", view: input.view, userAccess: input.userAccess };

  if (!input.userAccess) return { kind: "no-access" };

  if (input.approval !== null)
    return { kind: "approving", account: chosenOf(input), approval: input.approval };

  if (input.turningOn) return { kind: "turning-on", account: chosenOf(input) };

  if (bindable(input.accounts).length === 0)
    return { kind: "signed-out", signingIn: (input.accounts?.signIn ?? null) !== null };

  return { kind: "off", chosen: chosenOf(input), failure: input.failure };
};

const boundLine = (view: WebAppAccessView) =>
  view.account === null ? "" : ` · bound to @${view.account.login}`;

/** The mono line under "Web App access". */
export const stateLine = (phase: Phase): string => {
  switch (phase.kind) {
    case "offline":
      return phase.was?.state === "on" ? "On · host offline" : "Host offline";
    case "failed":
      return `Couldn't check · ${phase.message}`;
    case "on":
      if (phase.view.bindingGone === true) return `Needs attention${boundLine(phase.view)}`;

      return `${phase.view.connected ? "On" : "On · connecting…"}${boundLine(phase.view)}`;
    case "no-access":
      return "Off · needs user access";
    case "checking":
      return "Checking…";
    case "turning-on":
      return "Turning on…";
    case "approving":
      return `Waiting for your passkey · @${phase.approval.login}`;
    case "signed-out":
      return phase.signingIn ? "Signing in…" : "Off · sign in to turn on";
    case "off":
      if (phase.failure !== null) return "Couldn't turn on";

      return phase.chosen === null ? "Off · choose an account" : `Off · as @${phase.chosen.login}`;
  }
};

/** The switch moves only off with an Account chosen, or on with user access to turn it off. */
export const switchable = (phase: Phase, busy: boolean): boolean =>
  !busy &&
  ((phase.kind === "on" && phase.userAccess && phase.view.account !== null) ||
    (phase.kind === "off" && phase.chosen !== null));

/** What the account well says under "Polaris account". */
export const accountCaption = (hostLabel: string) =>
  `Signing in to this account with a passkey opens ${hostLabel} in a browser, as a linked device. It never gets user access.`;

/** Said while on: no browser arrives unannounced. */
export const ANNOUNCED = "Each new browser shows in Devices and notifies this Mac and your phone.";

/** Said while the Account Server no longer knows the Host's binding (L2F, `binding-gone`). */
export const bindingGoneNote = (view: WebAppAccessView, userAccess: boolean) => {
  const server = view.account?.serverLabel ?? "The account server";
  const lost = `${server} no longer recognises this host's binding, so browsers can't reach it.`;

  return userAccess
    ? `${lost} Turn Web App access off and on again to bind it again.`
    : `${lost} A desktop app with user access on this host can turn Web App access off and on again to bind it again.`;
};

/** Said while turning on waits for the passkey approval in the browser. */
export const approvalNote = (approval: Approval) =>
  `Approve binding this host to @${approval.login} with your passkey in Account Settings, open in your browser. Nothing is bound until you do, and the request lapses after five minutes.`;

/** The note under the row, if any. */
export const noteOf = (phase: Phase): string | null => {
  switch (phase.kind) {
    case "offline":
      return "Change Web App access when this host is back online.";
    case "no-access":
      return "Only a desktop app with user access on this host can turn on Web App access.";
    case "off":
      return phase.failure?.message ?? null;
    case "on":
      if (phase.view.bindingGone === true) return bindingGoneNote(phase.view, phase.userAccess);

      return phase.userAccess
        ? ANNOUNCED
        : "Only a desktop app with user access on this host can turn off Web App access.";
    case "approving":
      return approvalNote(phase.approval);
    default:
      return null;
  }
};

/** The menu's second line for an Account. */
export const accountDetail = (account: PolarisAccountView, needsPasskey: boolean) =>
  needsPasskey ? `${account.serverLabel} · needs a passkey first` : account.serverLabel;

/** The menu's first line for an Account. */
export const accountTitle = (account: PolarisAccountView) =>
  account.name === null ? `@${account.login}` : `${account.name} · @${account.login}`;

/** The trigger's text: the bound Account while on (or on before its host went), else the chosen one. */
export const triggerText = (phase: Phase): string | null => {
  const bound = phase.kind === "offline" ? phase.was?.account : null;

  if (bound !== null && bound !== undefined) return `@${bound.login} · ${bound.serverLabel}`;

  if (phase.kind === "on" && phase.view.account !== null)
    return `@${phase.view.account.login} · ${phase.view.account.serverLabel}`;

  if (phase.kind === "off" && phase.chosen !== null)
    return `@${phase.chosen.login} · ${phase.chosen.serverLabel}`;

  if ((phase.kind === "turning-on" || phase.kind === "approving") && phase.account !== null)
    return `@${phase.account.login} · ${phase.account.serverLabel}`;

  return null;
};

/** The menu can be opened only while the route is off: another Account means turning it off first. */
export const choosable = (phase: Phase, busy: boolean) => !busy && phase.kind === "off";

/** Where the Account's passkeys are added: Account Settings on its Account Server. */
export const accountSettingsUrl = (server: string) => new URL("/account", server).toString();
