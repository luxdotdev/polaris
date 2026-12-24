/**
 * The share sheet's actions (14-7, ADR 0145): an invite per sheet and a renew, revoke or new
 * role per person, each one in flight at a time and kept outside the sheet. Closing the sheet drops its
 * records, so a late reply never shows on the sheet opened again.
 */
import type { ShareId, ShareRole } from "@polaris/protocol";
import { createActionStore, type Outcome } from "@polaris/view-state";
import { Option } from "effect";
import { useSyncExternalStore } from "react";
import type { IpcError, RequestInput } from "../../../../shared/api.ts";
import type { ShareView } from "../../../../shared/sharingContract.ts";
import { polaris } from "../../bridge.ts";
import { refreshSharedSessions } from "../data/feeds.ts";

/** A role stands for changing to it. */
export type PersonAct = "renew" | "revoke" | ShareRole;

export interface PersonFailure {
  readonly act: PersonAct;
  readonly error: IpcError;
}

const unknown = (cause: unknown): IpcError => ({
  code: "Unknown",
  message: cause instanceof Error ? cause.message : String(cause),
});

const invites = createActionStore<ShareView, IpcError>({ defect: unknown });

const people = createActionStore<PersonAct, PersonFailure>({
  defect: (cause) => ({ act: "revoke", error: unknown(cause) }),
});

export const sheetKey = (hostKey: string, sessionId: string) => `${hostKey}\u0000${sessionId}`;

const personKey = (hostKey: string, shareId: string) => `${hostKey}\u0000${shareId}`;

/** Invites one person; `None` while an invite from this sheet is out, or once the sheet closed. */
export const sendInvite = (input: RequestInput<"sharing.share">) =>
  invites.run(sheetKey(input.hostKey, input.sessionId), async () => {
    const result = await polaris().request("sharing.share", input);

    if (result.ok) void refreshSharedSessions(input.hostKey);

    return result;
  });

/** Clears a refusal once the handle changes. */
export const dismissRefusal = (key: string) => invites.reset(key);

const request = (hostKey: string, shareId: ShareId, act: PersonAct) => {
  if (act === "renew")
    return polaris().request("sharing.renew", { hostKey, shareId, expiresAt: null });

  return act === "revoke"
    ? polaris().request("sharing.revoke", { hostKey, shareId })
    : polaris().request("sharing.setRole", { hostKey, shareId, role: act });
};

/** Renews or revokes one person's Share, or changes its role; a second press while one is out sends nothing. */
export const actOnPerson = (hostKey: string, shareId: ShareId, act: PersonAct) =>
  people.run(personKey(hostKey, shareId), async (): Promise<Outcome<PersonAct, PersonFailure>> => {
    const result = await request(hostKey, shareId, act);

    // A refused act changed no Share: there is nothing to read again.
    if (result.ok) void refreshSharedSessions(hostKey);

    return result.ok
      ? { ok: true, value: act }
      : { ok: false, error: { act, error: result.error } };
  });

/** The sheet closed: its invite and its people's answers go, and late replies are dropped. */
export const closeSheet = (hostKey: string, sessionId: string) => {
  invites.forget(sheetKey(hostKey, sessionId));
  people.forgetWhere((key) => key.startsWith(`${hostKey}\u0000`));
};

/** The invite's state for `key`, as `useInvite` reads it. */
export const inviteState = (key: string) => invites.get(key).value;

export const useInvite = (key: string) =>
  useSyncExternalStore(invites.subscribe, () => invites.get(key));

/** One person's act, as `usePersonAct` reads it. */
export const personState = (hostKey: string, shareId: string) =>
  people.get(personKey(hostKey, shareId)).value;

export const usePersonAct = (hostKey: string, shareId: string) =>
  useSyncExternalStore(people.subscribe, () => people.get(personKey(hostKey, shareId)));

/** Whether a press now would send: false while one is out. */
export const isOut = (snapshot: { readonly value: string }) => snapshot.value === "pending";

export const failureOf = <E>(snapshot: {
  readonly value: string;
  readonly context: { readonly error: Option.Option<E> };
}): E | null => (snapshot.value === "failed" ? Option.getOrNull(snapshot.context.error) : null);

/** Both stores, for a test's teardown. */
export const shareActions = {
  clear: () => {
    invites.clear();
    people.clear();
  },
};
