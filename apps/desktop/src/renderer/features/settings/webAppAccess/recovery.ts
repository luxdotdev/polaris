/**
 * Approving a passkey recovery from a host page (ENG-1713; apps/accounts/README.md, Recovery):
 * the code Account Settings shows goes to the Host, which signs the approval for its bound
 * Account. The form's view is a pure function of what was typed and the action's state.
 */
import { createActionStore } from "@polaris/view-state";
import type { IpcError } from "../../../../shared/api.ts";
import type { WebAppAccountView } from "../../../../shared/webAppAccessContract.ts";
import type { Phase } from "./model.ts";

/** One approval per Host at a time; its outcome stays until the form opens again. */
export const recoveryApprovals = createActionStore<null, IpcError>({
  defect: (cause) => ({ code: "Failed", message: String(cause) }),
});

/** What the person typed, as the Account Server issues it: spaces and dashes dropped, upper case. */
export const codeOf = (typed: string) => typed.replace(/[\s-]/g, "").toUpperCase();

/** Ten hex digits, as `WebAppRecoveryCode` takes them. */
export const isCode = (code: string) => /^[0-9A-F]{10}$/.test(code);

/** The Account a recovery would be approved for: the one this Host is bound to, while it works. */
export const recoveryAccount = (phase: Phase): WebAppAccountView | null =>
  phase.kind === "on" && phase.userAccess && phase.view.bindingGone !== true
    ? phase.view.account
    : null;

export type RecoveryAction = "idle" | "pending" | "done" | "failed";

export interface RecoveryInput {
  readonly open: boolean;
  /** As typed. */
  readonly typed: string;
  readonly action: RecoveryAction;
  /** The refusal's own words, while the action failed. */
  readonly refusal: string | null;
}

export type RecoveryView =
  | { readonly kind: "closed"; readonly approved: boolean }
  | { readonly kind: "entering"; readonly ready: boolean; readonly refusal: string | null }
  | { readonly kind: "approving" };

/** Pending wins; a closed form says whether the last approval went through. */
export const recoveryViewOf = (input: RecoveryInput): RecoveryView => {
  if (input.action === "pending") return { kind: "approving" };

  if (!input.open) return { kind: "closed", approved: input.action === "done" };

  return {
    kind: "entering",
    ready: isCode(codeOf(input.typed)),
    refusal: input.action === "failed" ? input.refusal : null,
  };
};

const whom = (account: WebAppAccountView) => `@${account.login} on ${account.serverLabel}`;

/** The destructive button names its object (copy.md, rule/destructive-names-object). */
export const approveLabel = (account: WebAppAccountView) =>
  `Approve recovery for @${account.login}`;

/** What approving does, and that it can't be undone. */
export const recoveryConsequence = (account: WebAppAccountView) =>
  `The browser showing this code can then add a passkey to ${whom(account)}. Every other passkey of @${account.login} is removed and every browser signed in to it is signed out. This can't be undone.`;

export const RECOVERY_INTRO =
  "Lost every passkey? Start a recovery in Account Settings in your browser, then enter the code it shows.";

export const approvedLine = (account: WebAppAccountView) =>
  `Recovery approved for @${account.login}. Add the new passkey in the browser that showed the code; the code works for ten minutes from when it was shown.`;

/** The Host's refusal in its own words, as a sentence. */
export const refusalLine = (message: string) => {
  const trimmed = message.trim().replace(/\.$/, "");
  const sentence = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);

  return `Couldn't approve the recovery: ${sentence}.`;
};
