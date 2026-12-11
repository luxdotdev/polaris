/**
 * Explicit view state (ADR 0145) for a Claim's review flow: Approve, Accept, Send back and the
 * row-level Approve share one XState machine keyed by Attempt outside any component, so Cancel
 * closes default-open forms, double clicks are ignored while in flight, and an accepted verdict
 * stays closed until the event folds.
 */
import type { AttemptState } from "@polaris/protocol";
import { createMachineStore, type MachineStore } from "@polaris/view-state";
import { Data, Option } from "effect";
import { useSyncExternalStore } from "react";
import { createMachine, types } from "xstate";
import type { AttemptData, RefusalCopy } from "../model/index.ts";
import type { ReviewMode } from "../state.ts";

export const CLAIM_REVIEW_STATES = [
  "idle",
  "dismissed",
  "submitting",
  "approved",
  "refused",
  "settled",
] as const;

export type ClaimReviewState = (typeof CLAIM_REVIEW_STATES)[number];

export interface ClaimRefusalState {
  readonly head: string;
  readonly copy: RefusalCopy;
}

export interface ClaimReviewContext {
  /** Monotonic request id in its store; a reply counts only for the request it answers. */
  readonly token: number;
  /** The review action currently in flight; null outside `submitting`. */
  readonly pendingKind: ReviewMode | null;
  /** The Claim head the Daemon accepted Approve for (covers the gap before ClaimApproved folds). */
  readonly approvedHead: string | null;
  /** Inline Accept refusal, tagged with the Claim head it belongs to. */
  readonly refusal: ClaimRefusalState | null;
}

export type ClaimReviewEvent =
  | {
      readonly type: "submit";
      readonly token: number;
      readonly kind: ReviewMode;
      readonly head: string;
    }
  | {
      readonly type: "succeed";
      readonly token: number;
      readonly kind: ReviewMode;
      readonly head: string;
    }
  | {
      readonly type: "fail";
      readonly token: number;
      readonly refusal: ClaimRefusalState | null;
    }
  | { readonly type: "cancel" }
  | { readonly type: "clearRefusal" };

const INITIAL_CONTEXT: ClaimReviewContext = {
  token: 0,
  pendingKind: null,
  approvedHead: null,
  refusal: null,
};

const startSubmit = ({
  context,
  event,
}: {
  readonly context: ClaimReviewContext;
  readonly event: { readonly token: number; readonly kind: ReviewMode; readonly head: string };
}) => {
  if (event.kind === "approve" && context.approvedHead === event.head) return undefined;

  return {
    target: "submitting" as const,
    context: {
      token: event.token,
      pendingKind: event.kind,
      approvedHead: context.approvedHead,
      refusal: null,
    },
  };
};

const dismissForm = ({ context }: { readonly context: ClaimReviewContext }) => ({
  target: "dismissed" as const,
  context: { ...context, refusal: null },
});

export const claimReviewMachine = createMachine({
  id: "claimReview",
  schemas: {
    context: types<ClaimReviewContext>(),
    events: {
      submit: types<{
        readonly token: number;
        readonly kind: ReviewMode;
        readonly head: string;
      }>(),
      succeed: types<{
        readonly token: number;
        readonly kind: ReviewMode;
        readonly head: string;
      }>(),
      fail: types<{ readonly token: number; readonly refusal: ClaimRefusalState | null }>(),
      cancel: types<Record<string, never>>(),
      clearRefusal: types<Record<string, never>>(),
    },
  },
  context: INITIAL_CONTEXT,
  initial: "idle",
  states: {
    idle: { on: { submit: startSubmit, cancel: dismissForm } },
    dismissed: { on: { submit: startSubmit } },
    submitting: {
      on: {
        succeed: ({ context, event }) => {
          if (event.token !== context.token) return undefined;

          if (event.kind === "approve")
            return {
              target: "approved" as const,
              context: {
                token: context.token,
                pendingKind: null,
                approvedHead: event.head,
                refusal: null,
              },
            };

          return {
            target: "settled" as const,
            context: {
              token: context.token,
              pendingKind: null,
              approvedHead: context.approvedHead,
              refusal: null,
            },
          };
        },
        fail: ({ context, event }) =>
          event.token !== context.token
            ? undefined
            : {
                target: "refused" as const,
                context: {
                  token: context.token,
                  pendingKind: null,
                  approvedHead: context.approvedHead,
                  refusal: event.refusal,
                },
              },
      },
    },
    approved: { on: { submit: startSubmit, cancel: dismissForm } },
    refused: {
      on: {
        submit: startSubmit,
        cancel: dismissForm,
        clearRefusal: ({ context }) => {
          if (context.approvedHead !== null)
            return { target: "approved" as const, context: { ...context, refusal: null } };

          return { target: "idle" as const, context: { ...context, refusal: null } };
        },
      },
    },
    settled: {},
  },
});

export type ClaimReviewSnapshot = ReturnType<typeof claimReviewMachine.resolveState>;

export interface ClaimReviewStore extends Pick<
  MachineStore<ClaimReviewSnapshot, ClaimReviewEvent>,
  "get" | "subscribe" | "forget" | "forgetWhere" | "clear"
> {
  /**
   * Submits a review command for `attemptId`. Returns `None` if a command is already in flight,
   * the Claim is already settled/approved for this head, or the key was forgotten mid-flight.
   */
  readonly submit: (
    attemptId: string,
    kind: ReviewMode,
    head: string,
    task: () => Promise<RefusalCopy | null>
  ) => Promise<Option.Option<RefusalCopy | null>>;
  readonly cancel: (attemptId: string) => boolean;
  readonly clearRefusal: (attemptId: string) => boolean;
}

const defectRefusal = (cause: unknown): RefusalCopy => ({
  message: cause instanceof Error ? cause.message : String(cause),
  offerApprove: false,
});

export const createClaimReviewStore = (): ClaimReviewStore => {
  const store = createMachineStore(claimReviewMachine);
  let tokens = 0;

  const settle = async (task: () => Promise<RefusalCopy | null>): Promise<RefusalCopy | null> => {
    try {
      return await task();
    } catch (cause) {
      return defectRefusal(cause);
    }
  };

  const submit = async (
    attemptId: string,
    kind: ReviewMode,
    head: string,
    task: () => Promise<RefusalCopy | null>
  ): Promise<Option.Option<RefusalCopy | null>> => {
    const token = ++tokens;

    if (!store.send(attemptId, { type: "submit", token, kind, head })) return Option.none();
    const refusal = await settle(task);

    const kept = store.send(
      attemptId,
      refusal === null
        ? { type: "succeed", token, kind, head }
        : { type: "fail", token, refusal: kind === "accept" ? { head, copy: refusal } : null }
    );

    return kept ? Option.some(refusal) : Option.none();
  };

  const cancel = (attemptId: string) => store.send(attemptId, { type: "cancel" });

  const clearRefusal = (attemptId: string) => store.send(attemptId, { type: "clearRefusal" });

  const { get, subscribe, forget, forgetWhere, clear } = store;

  return { get, subscribe, submit, cancel, clearRefusal, forget, forgetWhere, clear };
};

export const claimReviews = createClaimReviewStore();

const IDLE_SNAPSHOT = claimReviews.get("");

export const useClaimReview = (attemptId: string | null): ClaimReviewSnapshot =>
  useSyncExternalStore(claimReviews.subscribe, () =>
    attemptId === null ? IDLE_SNAPSHOT : claimReviews.get(attemptId)
  );

export interface ClaimCardViewInput {
  readonly attemptState: AttemptState;
  readonly claimHead: string;
  readonly approvedByUser: boolean;
  readonly handed: boolean;
  readonly paused: boolean;
  readonly requestedMode: ReviewMode | null;
}

export type ClaimCardView = Data.TaggedEnum<{
  Reading: { readonly approved: boolean };
  ReviewForm: {
    readonly mode: ReviewMode;
    readonly submitting: boolean;
    readonly approved: boolean;
    readonly refusal: RefusalCopy | null;
  };
}>;

export const ClaimCardView = Data.taggedEnum<ClaimCardView>();

export type ClaimReviewForm = Extract<ClaimCardView, { readonly _tag: "ReviewForm" }>;

const submittingMode = (
  snapshot: ClaimReviewSnapshot,
  input: ClaimCardViewInput,
  approved: boolean
): ReviewMode | null => {
  if (input.requestedMode !== null) return input.requestedMode;

  if (snapshot.context.pendingKind === "approve")
    return input.handed && !approved ? "approve" : null;

  return snapshot.context.pendingKind;
};

const defaultMode = (
  snapshot: ClaimReviewSnapshot,
  input: ClaimCardViewInput,
  approved: boolean
): ReviewMode | null => {
  if (input.requestedMode !== null) return input.requestedMode;

  if (snapshot.value === "dismissed" || approved) return null;

  if (input.handed) return "approve";

  return input.paused ? "send-back" : null;
};

/** Resolves the Claim card's view from the Attempt's review machine and current inputs. */
export const claimCardViewOf = (
  snapshot: ClaimReviewSnapshot,
  input: ClaimCardViewInput
): ClaimCardView => {
  const approved = input.approvedByUser || snapshot.context.approvedHead === input.claimHead;

  if (input.attemptState !== "review" || snapshot.value === "settled")
    return ClaimCardView.Reading({ approved });

  if (snapshot.value === "submitting") {
    const mode = submittingMode(snapshot, input, approved);

    return mode === null
      ? ClaimCardView.Reading({ approved })
      : ClaimCardView.ReviewForm({ mode, submitting: true, approved, refusal: null });
  }

  const mode = defaultMode(snapshot, input, approved);

  if (mode === null) return ClaimCardView.Reading({ approved });
  const kept = snapshot.context.refusal;
  const refusal = kept !== null && kept.head === input.claimHead ? kept.copy : null;

  return ClaimCardView.ReviewForm({ mode, submitting: false, approved, refusal });
};

export interface RowApproveState {
  readonly disabled: boolean;
  readonly approved: boolean;
  readonly submitting: boolean;
}

export const rowApproveStateOf = (
  snapshot: ClaimReviewSnapshot,
  attempt: {
    readonly approvedByUserAt?: AttemptData["approvedByUserAt"];
    readonly claim?: { readonly head: string } | null;
  } | null
): RowApproveState => {
  const head = attempt?.claim?.head ?? null;

  const approved =
    attempt?.approvedByUserAt != null || (head !== null && snapshot.context.approvedHead === head);

  const submitting = snapshot.value === "submitting";
  const settled = snapshot.value === "settled";

  return { disabled: submitting || approved || settled, approved, submitting };
};
