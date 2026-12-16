/**
 * Submit review's popover (01-7) as a pure decider: closed, form, submitting, discarding. A
 * submit or discard can't be called back once sent, so the popover stays open until it answers,
 * and a refusal of either shows in the form.
 */
import { Data } from "effect";
import { createMachine, type EventFromLogic, types } from "xstate";
import type { PullDetailView, ReviewEvent } from "../../../../shared/github.ts";

export interface SubmitContext {
  /** The review event chosen in the form; Comment each time it opens. */
  readonly event: ReviewEvent;
  /** The last submit's or discard's refusal, cleared when the form opens or sends again. */
  readonly error: string | null;
}

const FRESH: SubmitContext = { event: "comment", error: null };

const CLOSED = { target: "closed" as const, context: FRESH };

const refused = ({ context, event }: { context: SubmitContext; event: { message: string } }) => ({
  target: "form" as const,
  context: { ...context, error: event.message },
});

export const submitMachine = createMachine({
  id: "submitReview",
  schemas: {
    context: types<SubmitContext>(),
    events: {
      open: types<Record<string, never>>(),
      close: types<Record<string, never>>(),
      choose: types<{ readonly event: ReviewEvent }>(),
      submit: types<Record<string, never>>(),
      discard: types<Record<string, never>>(),
      succeed: types<Record<string, never>>(),
      fail: types<{ readonly message: string }>(),
    },
  },
  context: FRESH,
  initial: "closed",
  states: {
    closed: { on: { open: () => ({ target: "form" as const, context: FRESH }) } },
    form: {
      on: {
        close: () => CLOSED,
        choose: ({ context, event }) => ({
          target: "form" as const,
          context: { ...context, event: event.event },
        }),
        submit: ({ context }) => ({
          target: "submitting" as const,
          context: { ...context, error: null },
        }),
        discard: ({ context }) => ({
          target: "discarding" as const,
          context: { ...context, error: null },
        }),
      },
    },
    submitting: { on: { succeed: () => CLOSED, fail: refused } },
    discarding: { on: { succeed: () => CLOSED, fail: refused } },
  },
});

export type SubmitSnapshot = ReturnType<typeof submitMachine.resolveState>;

export type SubmitEvent = EventFromLogic<typeof submitMachine>;

export type SubmitPhase = "closed" | "form" | "submitting" | "discarding";

/** The pull request as the trigger sees it: GitHub's answer, and its state once loaded. */
export type PullPhase = "loading" | "failed" | PullDetailView["state"];

export const pullPhaseOf = (detail: PullDetailView | null, settled: boolean): PullPhase =>
  detail === null ? (settled ? "failed" : "loading") : detail.state;

const UNAVAILABLE: Readonly<Record<Exclude<PullPhase, "open">, string>> = {
  loading: "Loading the pull request",
  failed: "The pull request didn’t load",
  merged: "This pull request is merged",
  closed: "This pull request is closed",
};

export type SubmitView = Data.TaggedEnum<{
  /** The trigger is disabled with `reason` as its title; nothing is open. */
  Unavailable: { readonly reason: string };
  /** The trigger is ready and the popover closed. */
  Ready: Record<never, never>;
  /** The popover is open on a pull request that can't take a review now. */
  Gone: { readonly reason: string };
  /** The form; `blocked` says why Submit can't go, `busy` what is in flight. */
  Form: {
    readonly busy: "submitting" | "discarding" | null;
    readonly blocked: string | null;
  };
}>;

export const SubmitView = Data.taggedEnum<SubmitView>();

export interface SubmitInput {
  readonly phase: SubmitPhase;
  readonly pull: PullPhase;
  /** Why the chosen event can't be sent (GitHub's rules or the summary), or null. */
  readonly problem: string | null;
}

/** One decision for the trigger, the popover and the submit button. */
export const submitViewOf = ({ phase, pull, problem }: SubmitInput): SubmitView => {
  const busy = phase === "submitting" || phase === "discarding" ? phase : null;

  // A request in flight keeps its form: the pull request's own answer comes after it.
  if (busy !== null) return SubmitView.Form({ busy, blocked: "Sending to GitHub" });

  if (pull !== "open") {
    return phase === "closed"
      ? SubmitView.Unavailable({ reason: UNAVAILABLE[pull] })
      : SubmitView.Gone({ reason: UNAVAILABLE[pull] });
  }

  return phase === "closed"
    ? SubmitView.Ready()
    : SubmitView.Form({ busy: null, blocked: problem });
};
