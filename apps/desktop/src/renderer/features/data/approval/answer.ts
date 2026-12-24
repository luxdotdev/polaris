/**
 * Explicit view state (ADR 0145) for answering a Data Source Approval (03-10): one machine per
 * request, outside any card, so every view shows the same answer, says Approving until the Host
 * accepts it, and an answer sent for the user is tried once, never again on its own.
 */
import { createMachineStore } from "@polaris/view-state";
import { Data } from "effect";
import { useSyncExternalStore } from "react";
import { createMachine, types } from "xstate";

/** `once` lets this request go on and leaves no rule on the Host. */
export type Answer = "approved" | "once" | "denied";

export const APPROVAL_ANSWER_STATES = ["open", "sending", "accepted", "refused"] as const;

export interface ApprovalAnswerContext {
  /** The last answer sent; null until one is. */
  readonly answer: Answer | null;
  /** It was sent for the user, because the target is approved already. */
  readonly auto: boolean;
}

export type ApprovalAnswerEvent =
  | { readonly type: "send"; readonly answer: Answer; readonly auto: boolean }
  | { readonly type: "accept" }
  | { readonly type: "refuse" };

export const approvalAnswerMachine = createMachine({
  id: "dataApprovalAnswer",
  schemas: {
    context: types<ApprovalAnswerContext>(),
    events: {
      send: types<{ readonly answer: Answer; readonly auto: boolean }>(),
      accept: types<Record<string, never>>(),
      refuse: types<Record<string, never>>(),
    },
  },
  context: { answer: null, auto: false },
  initial: "open",
  states: {
    open: {
      on: {
        send: ({ event }) => ({
          target: "sending" as const,
          context: { answer: event.answer, auto: event.auto },
        }),
      },
    },
    sending: {
      on: {
        accept: { target: "accepted" },
        refuse: { target: "refused" },
      },
    },
    accepted: { type: "final" },
    // Only the user answers again: an answer sent for them is never retried on its own.
    refused: {
      on: {
        send: ({ event }) =>
          event.auto
            ? undefined
            : { target: "sending" as const, context: { answer: event.answer, auto: false } },
      },
    },
  },
});

export type ApprovalAnswerSnapshot = ReturnType<typeof approvalAnswerMachine.resolveState>;

export const approvalAnswers = createMachineStore(approvalAnswerMachine);

export const useApprovalAnswer = (key: string): ApprovalAnswerSnapshot =>
  useSyncExternalStore(approvalAnswers.subscribe, () => approvalAnswers.get(key));

export type ApprovalCardView = Data.TaggedEnum<{
  /** Deny and Approve, with why the last answer didn't go through. */
  Asking: { readonly problem: string | null };
  /** An answer is in flight, or about to be sent for the user: nothing more may be sent. */
  Sending: { readonly line: string };
  /** The Host took the answer; the line agrees with the Data Sources list. */
  Settled: { readonly line: string };
}>;

export const ApprovalCardView = Data.taggedEnum<ApprovalCardView>();

export const APPROVED = "Approved. Agents can read it now.";

export const APPROVED_ONCE = "Allowed once. The next read asks again.";

export const DENIED = "Denied. No agent can reach it.";

export const APPROVED_ALREADY = "Approved already. Agents can read it now.";

export const LETTING_GO_ON = "Approved already. Letting the agent go on…";

export const AUTO_REFUSED =
  "Approved already, but the answer didn't reach the host. Approve to let the agent go on.";

const SENDING: Record<Answer, string> = {
  approved: "Approving…",
  once: "Approving…",
  denied: "Denying…",
};

const REFUSED: Record<Answer, string> = {
  approved: "Couldn't approve it. Try again.",
  once: "Couldn't approve it. Try again.",
  denied: "Couldn't deny it. Try again.",
};

export interface ApprovalCardInput {
  readonly state: (typeof APPROVAL_ANSWER_STATES)[number];
  readonly answer: Answer | null;
  readonly auto: boolean;
  /** The Data Sources list says the target is approved. */
  readonly alreadyApproved: boolean;
  /** The card may answer for the user on that list: the Host lets a revoke it lags win. */
  readonly forUser: boolean;
}

const settledLine = (answer: Answer | null, alreadyApproved: boolean) => {
  if (answer === "denied") return alreadyApproved ? APPROVED_ALREADY : DENIED;

  return answer === "once" && !alreadyApproved ? APPROVED_ONCE : APPROVED;
};

const refusedProblem = ({ answer, auto }: ApprovalCardInput) =>
  auto || answer === null ? AUTO_REFUSED : REFUSED[answer];

/** What the card shows for its answer's state and the Data Sources list. */
export const approvalCardViewOf = (input: ApprovalCardInput): ApprovalCardView => {
  const { state, answer, auto, alreadyApproved, forUser } = input;

  if (state === "accepted")
    return ApprovalCardView.Settled({ line: settledLine(answer, alreadyApproved) });

  if (state === "sending")
    return ApprovalCardView.Sending({
      line: auto || answer === null ? LETTING_GO_ON : SENDING[answer],
    });

  if (state === "refused") return ApprovalCardView.Asking({ problem: refusedProblem(input) });

  return forUser
    ? ApprovalCardView.Sending({ line: LETTING_GO_ON })
    : ApprovalCardView.Asking({ problem: null });
};

/** The snapshot as the view reads it. */
export const approvalCardInput = (
  snapshot: ApprovalAnswerSnapshot,
  { alreadyApproved, forUser }: Pick<ApprovalCardInput, "alreadyApproved" | "forUser">
): ApprovalCardInput => ({
  // SAFETY: the machine's states are exactly APPROVAL_ANSWER_STATES.
  state: snapshot.value,
  answer: snapshot.context.answer,
  auto: snapshot.context.auto,
  alreadyApproved,
  forUser,
});
