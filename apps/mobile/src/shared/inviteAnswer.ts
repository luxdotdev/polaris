/**
 * Answering an Invite on Home (19-9): opening or declining, then answered for good, kept outside
 * the card and keyed by the Invite, so an answered card never offers Open or Decline again.
 */
import { createMachineStore, settle } from "@polaris/view-state";
import { Data } from "effect";
import { useSyncExternalStore } from "react";
import { createMachine, type EventFromLogic, types } from "xstate";

export interface InviteAnswerContext {
  /** Why the last answer failed; set only in `failed`. */
  readonly failure: string | null;
}

const answering = (target: "opening" | "declining") => ({
  target,
  context: { failure: null },
});

export const inviteAnswerMachine = createMachine({
  id: "inviteAnswer",
  schemas: {
    context: types<InviteAnswerContext>(),
    events: {
      open: types<Record<string, never>>(),
      decline: types<Record<string, never>>(),
      answered: types<Record<string, never>>(),
      refused: types<{ readonly failure: string }>(),
    },
  },
  context: { failure: null },
  initial: "unanswered",
  states: {
    unanswered: { on: { open: answering("opening"), decline: answering("declining") } },
    opening: {
      on: {
        answered: { target: "accepted" },
        refused: ({ event }) => ({ target: "failed", context: { failure: event.failure } }),
      },
    },
    declining: {
      on: {
        answered: { target: "declined" },
        refused: ({ event }) => ({ target: "failed", context: { failure: event.failure } }),
      },
    },
    failed: { on: { open: answering("opening"), decline: answering("declining") } },
    accepted: { type: "final" },
    declined: { type: "final" },
  },
});

export type InviteAnswerSnapshot = ReturnType<typeof inviteAnswerMachine.resolveState>;

export type InviteAnswerEvent = EventFromLogic<typeof inviteAnswerMachine>;

const answers = createMachineStore(inviteAnswerMachine);

/** Accepting answers with the shared Host's key; either way, a refusal says why. */
type Answer<A> = A | { readonly failure: string };

/**
 * Opens or declines `key`'s Invite once: null without calling `task` while it is being answered
 * or was answered already, else `task`'s answer.
 */
export const answerInvite = async <A extends object>(
  key: string,
  verb: "open" | "decline",
  task: () => Promise<Answer<A>>
): Promise<Answer<A> | null> => {
  if (!answers.send(key, { type: verb })) return null;

  const answer = await settle<Answer<A>>(task, (cause) => ({
    failure: cause instanceof Error ? cause.message : "The Account Server didn't answer",
  }));

  answers.send(
    key,
    "failure" in answer ? { type: "refused", failure: answer.failure } : { type: "answered" }
  );

  return answer;
};

export const inviteAnswerOf = (key: string): InviteAnswerSnapshot => answers.get(key);

export const useInviteAnswer = (key: string): InviteAnswerSnapshot =>
  useSyncExternalStore(answers.subscribe, () => answers.get(key));

let version = 0;

answers.subscribe(() => {
  version += 1;
});

/** Re-renders when any Invite's answer changes: Shared with you drops an answered card at once. */
export const useInviteAnswers = (): number =>
  useSyncExternalStore(answers.subscribe, () => version);

/** A test's teardown. */
export const clearInviteAnswers = () => answers.clear();

export type InviteView = Data.TaggedEnum<{
  Unanswered: Record<never, never>;
  Opening: Record<never, never>;
  Declining: Record<never, never>;
  /** Accepted or declined: the card is gone, though the Invites list may not know yet. */
  Answered: Record<never, never>;
  Failed: { readonly failure: string };
}>;

export const InviteView = Data.taggedEnum<InviteView>();

export const inviteViewOf = (snapshot: InviteAnswerSnapshot): InviteView => {
  switch (snapshot.value) {
    case "opening":
      return InviteView.Opening();
    case "declining":
      return InviteView.Declining();
    case "accepted":
    case "declined":
      return InviteView.Answered();
    case "failed":
      return InviteView.Failed({ failure: snapshot.context.failure ?? "" });
    default:
      return InviteView.Unanswered();
  }
};

/** Open and Decline take a tap only while nothing is on its way and nothing was answered. */
export const inviteAnswerable = (view: InviteView) =>
  InviteView.$match(view, {
    Unanswered: () => true,
    Failed: () => true,
    Opening: () => false,
    Declining: () => false,
    Answered: () => false,
  });
