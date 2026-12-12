/**
 * What the share sheet shows (14-7, ADR 0145): nothing to say until the accounts feed answers,
 * then signed out or the form; and in the form, when Share sends and what the field allows.
 */
import type { ActionState } from "@polaris/view-state";
import { Data } from "effect";
import type {
  PolarisAccountsView,
  PolarisAccountView,
} from "../../../../shared/accountsContract.ts";

export type SheetView = Data.TaggedEnum<{
  /** The accounts feed hasn't answered: neither sign-in nor the form yet. */
  Loading: Record<never, never>;
  SignedOut: Record<never, never>;
  /** The accounts to share as, and those signed out (to name the one that just left). */
  Form: {
    readonly accounts: ReadonlyArray<PolarisAccountView>;
    readonly signedOut: ReadonlyArray<PolarisAccountView>;
  };
}>;

export const SheetView = Data.taggedEnum<SheetView>();

export const sheetOf = (view: PolarisAccountsView | null): SheetView => {
  if (view === null) return SheetView.Loading();
  const accounts = view.accounts.filter((a) => a.signedOutAt === null);
  const signedOut = view.accounts.filter((a) => a.signedOutAt !== null);

  return accounts.length === 0 ? SheetView.SignedOut() : SheetView.Form({ accounts, signedOut });
};

export interface FormInput {
  /** The account shown is still signed in. */
  readonly account: "shown" | "gone";
  /** The field holds a GitHub handle. */
  readonly handle: boolean;
  /** The invite from this sheet. */
  readonly invite: ActionState;
}

export interface FormView {
  /** Share sends now. */
  readonly canSend: boolean;
  /** The field is held while an invite is out, so it sends to the person shown. */
  readonly locked: boolean;
  readonly refused: boolean;
}

export const formOf = ({ account, handle, invite }: FormInput): FormView => ({
  canSend: account === "shown" && handle && invite !== "pending",
  locked: invite === "pending",
  refused: invite === "failed",
});
