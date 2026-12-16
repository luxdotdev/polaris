/**
 * Allow, deny and revoke on one Host; a refusal toasts with the Daemon's reason. A request is
 * answered once (15-10): from the toast or the host page, whichever is first, until it fails.
 */
import { createActionStore } from "@polaris/view-state";
import { Option } from "effect";
import { useSyncExternalStore } from "react";
import type { IpcError } from "../../../shared/api.ts";
import type { EnrolledAppView, UserAccessRequestView } from "../../../shared/userAccessContract.ts";
import { polaris } from "../bridge.ts";
import { showRefusal } from "../session/dispatch.ts";

export type Answer = "allow" | "deny";

/** Each request's answer, by Host and request id; a request gone from the feed is forgotten. */
export const answers = createActionStore<Answer, IpcError>({
  defect: (cause) => ({ code: "Unknown", message: String(cause) }),
});

export const answerKey = (hostKey: string, id: string) => `${hostKey}\u0000${id}`;

/** Pending or answered: neither button may send again. A failure offers both again. */
export const isAnswered = (hostKey: string, id: string) => {
  const { value } = answers.get(answerKey(hostKey, id));

  return value === "pending" || value === "done";
};

export const useAnswered = (hostKey: string, id: string) =>
  useSyncExternalStore(answers.subscribe, () => isAnswered(hostKey, id));

const answer = async (hostKey: string, request: UserAccessRequestView, kind: Answer) => {
  if (isAnswered(hostKey, request.id)) return;

  const outcome = await answers.run(answerKey(hostKey, request.id), async () => {
    const input = { hostKey, id: request.id };

    const result = await polaris().request(
      kind === "allow" ? "userAccess.allow" : "userAccess.deny",
      input
    );

    return result.ok ? { ok: true, value: kind } : result;
  });

  const refused = Option.flatMap(outcome, (o) => (o.ok ? Option.none() : Option.some(o.error)));

  if (Option.isSome(refused)) showRefusal(`Couldn't ${kind} ${request.label}`, refused.value);
};

export const allowRequest = (hostKey: string, request: UserAccessRequestView) =>
  answer(hostKey, request, "allow");

export const denyRequest = (hostKey: string, request: UserAccessRequestView) =>
  answer(hostKey, request, "deny");

export const revokeApp = async (hostKey: string, app: EnrolledAppView) => {
  const result = await polaris().request("userAccess.revoke", { hostKey, id: app.id });

  if (!result.ok) showRefusal(`Couldn't revoke ${app.label}`, result.error);
};
