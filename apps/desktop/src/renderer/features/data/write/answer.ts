/**
 * A write approval's answer (Run or Deny), one per request: held outside any card so a remounted
 * card still shows it sending, and decided with the Daemon's outcome into one card view (04-1).
 */
import type { ApprovalDecision, ApprovalRequest } from "@polaris/protocol";
import { type ActionState, createActionStore } from "@polaris/view-state";
import { Data, Option } from "effect";
import { useSyncExternalStore } from "react";
import type { WriteOutcome } from "../../../store/sessionModel.ts";
import { decide } from "../../needs-you/respond.ts";

/** Why an answer didn't reach the Daemon: it refused (already toasted) or the send threw. */
export type AnswerError = "refused" | "rejected";

export const answers = createActionStore<WriteOutcome, AnswerError>({ defect: () => "rejected" });

/** Sends `decision` unless an answer for `key` is in flight; `as` is what the card shows once sent. */
export const answerWrite = (
  key: string,
  target: { readonly hostKey: string; readonly request: ApprovalRequest },
  decision: ApprovalDecision,
  as: WriteOutcome
) =>
  answers.run(key, async () =>
    (await decide({ ...target, sessionId: target.request.sessionId }, decision))
      ? { ok: true as const, value: as }
      : { ok: false as const, error: "refused" as const }
  );

export const useAnswer = (key: string) =>
  useSyncExternalStore(answers.subscribe, () => answers.get(key));

export type CardView = Data.TaggedEnum<{
  /** The Daemon's outcome, or this device's answer it accepted. */
  Settled: { readonly outcome: WriteOutcome };
  /** Run and Deny; `sending` while an answer is in flight, when neither may be sent again. */
  Asking: { readonly sending: boolean; readonly denyOpen: boolean };
}>;

export const CardView = Data.taggedEnum<CardView>();

export interface CardInput {
  /** The Daemon's word; null while the request is open. */
  readonly outcome: WriteOutcome | null;
  readonly answer: ActionState;
  /** The accepted answer, set only once `answer` is done. */
  readonly sent: WriteOutcome | null;
  readonly denyOpen: boolean;
}

export const cardViewOf = ({ outcome, answer, sent, denyOpen }: CardInput): CardView => {
  if (outcome !== null) return CardView.Settled({ outcome });

  if (answer === "done" && sent !== null) return CardView.Settled({ outcome: sent });

  return CardView.Asking({ sending: answer === "pending", denyOpen });
};

export const sentOf = (snapshot: ReturnType<typeof answers.get>): WriteOutcome | null =>
  snapshot.value === "done" ? Option.getOrNull(snapshot.context.value) : null;
