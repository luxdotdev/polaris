/**
 * The Share sheet's form (19-8): the share kept outside the sheet and keyed by the session, so
 * closing the sheet mid-share loses nothing, and one view for its button, warning and outcome.
 */
import type { HarnessKind, ShareRole } from "@polaris/protocol";
import { type ActionSnapshot, type ActionState, createActionStore } from "@polaris/view-state";
import { Data, Option } from "effect";
import { useSyncExternalStore } from "react";
import { type HarnessLogin, loginWarning } from "./login.ts";

/** The invited line, or why the invite wasn't sent. */
const shares = createActionStore<string, string>({
  defect: (cause) => (cause instanceof Error ? cause.message : "The invite wasn't sent"),
});

export const shareKeyOf = (hostId: string, sessionId: string) => `${hostId}/${sessionId}`;

/** Shares once at a time per session; `task` answers with the invited line, or throws why not. */
export const runShare = (key: string, task: () => Promise<string>) =>
  shares.run(key, async () => {
    try {
      return { ok: true, value: await task() };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : "The invite wasn't sent",
      };
    }
  });

/** The login or role changed: the last outcome was about another invite, so it goes. */
export const editedShare = (key: string) => void shares.reset(key);

export const shareOf = (key: string) => shares.get(key);

export const useShare = (key: string) =>
  useSyncExternalStore(shares.subscribe, () => shares.get(key));

/** A test's teardown. */
export const clearShares = () => shares.clear();

export type ShareStatus = Data.TaggedEnum<{
  Editing: { readonly ready: boolean };
  Sharing: Record<never, never>;
  Invited: { readonly line: string; readonly ready: boolean };
  Failed: { readonly message: string; readonly ready: boolean };
}>;

export const ShareStatus = Data.taggedEnum<ShareStatus>();

export interface ShareFormInput {
  /** A login is typed. */
  readonly named: boolean;
  readonly role: ShareRole;
  /** The owner's Harness login from the Host's Plan Limits; null while they are on their way. */
  readonly login: HarnessLogin | null;
  readonly harness: HarnessKind;
  readonly share: ActionState;
  readonly invited: string | null;
  readonly failure: string | null;
}

export interface ShareFormView {
  readonly status: ShareStatus;
  /** A Contributor's warning, once the Plan Limits say which login it runs on. */
  readonly warning: string | null;
}

const statusOf = (
  share: ActionState,
  ready: boolean,
  invited: string | null,
  failure: string | null
): ShareStatus => {
  if (share === "pending") return ShareStatus.Sharing();

  if (share === "done" && invited !== null) return ShareStatus.Invited({ line: invited, ready });

  if (share === "failed" && failure !== null)
    return ShareStatus.Failed({ message: failure, ready });

  return ShareStatus.Editing({ ready });
};

export const shareFormOf = (input: ShareFormInput): ShareFormView => {
  const { named, role, login, share } = input;
  const warning = login === null ? null : loginWarning(role, login, input.harness);
  // A Contributor isn't shared before the warning about its login could show.
  const ready = named && !(role === "contributor" && login === null);

  return { status: statusOf(share, ready, input.invited, input.failure), warning };
};

export const shareInputOf = (
  form: Pick<ShareFormInput, "named" | "role" | "login" | "harness">,
  share: ActionSnapshot<string, string>
): ShareFormInput => ({
  ...form,
  share: share.value,
  invited: Option.getOrNull(share.context.value),
  failure: Option.getOrNull(share.context.error),
});
