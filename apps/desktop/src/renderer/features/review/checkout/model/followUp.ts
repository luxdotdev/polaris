/**
 * What follows an update this window sent (08-7, ADR 0145): remove the checkout once a discard
 * settles it, or start a run stopped for the update again. A pure decider per checkout: only a
 * state the Host folded after the command (a newer `updatedAt`) settles it.
 */
import type { ReviewCheckoutState } from "@polaris/protocol";
import { Schema } from "effect";
import { createMachine, types } from "xstate";

export type After =
  | { readonly kind: "remove" }
  | { readonly kind: "restart"; readonly command: string };

/** The checkout as the Host last folded it. */
export interface Seen {
  readonly state: ReviewCheckoutState;
  readonly updatedAt: string;
}

export interface FollowUpContext {
  readonly after: After | null;
  /** The checkout's `updatedAt` when the update was sent. */
  readonly since: string;
  /** A fold that arrived while the command was still being sent. */
  readonly seen: Seen | null;
}

export const FollowUpEffect = Schema.Union([
  Schema.Struct({ type: Schema.Literal("remove") }),
  Schema.Struct({ type: Schema.Literal("restart"), command: Schema.String }),
]);

export type FollowUpEffect = typeof FollowUpEffect.Type;

/** `step`'s emitted events come back untyped; each is read through this. */
export const isFollowUpEffect = Schema.is(FollowUpEffect);

const IDLE: FollowUpContext = { after: null, since: "", seen: null };

/** A removal wins over a restart: removing stops the run anyway. */
const merge = (before: After | null, next: After): After =>
  before?.kind === "remove" ? before : next;

type Enqueue = { readonly emit: (effect: FollowUpEffect) => void };

const emitAfter = (after: After | null, enq: Enqueue) => {
  if (after?.kind === "remove") enq.emit({ type: "remove" });
  else if (after?.kind === "restart") enq.emit({ type: "restart", command: after.command });
};

/** What a fold the Host made after the command means: settled, cancelled, or not yet. */
const outcome = (context: FollowUpContext, seen: Seen) => {
  if (seen.updatedAt === context.since || seen.state === "fetching") return "pending";

  return seen.state === "ready" || seen.state === "stale" ? "settled" : "cancelled";
};

const settle = (context: FollowUpContext, seen: Seen, enq: Enqueue) => {
  const result = outcome(context, seen);

  if (result === "pending") return undefined;

  if (result === "settled") emitAfter(context.after, enq);

  return { target: "idle" as const, context: IDLE };
};

/** Another update before this one settled: the newest command is the one to wait for. */
const begin = ({
  context,
  event,
}: {
  readonly context: FollowUpContext;
  readonly event: { readonly after: After; readonly since: string };
}) => ({
  target: "sending" as const,
  context: { after: merge(context.after, event.after), since: event.since, seen: null },
});

export const followUpMachine = createMachine({
  id: "checkoutFollowUp",
  schemas: {
    context: types<FollowUpContext>(),
    events: {
      begin: types<{ readonly after: After; readonly since: string }>(),
      sent: types<{ readonly ok: boolean }>(),
      seen: types<Seen>(),
    },
    emitted: {
      remove: types<Record<string, never>>(),
      restart: types<{ readonly command: string }>(),
    },
  },
  context: IDLE,
  initial: "idle",
  states: {
    idle: { on: { begin } },
    sending: {
      on: {
        begin,
        seen: ({ context, event }) => ({
          context: { ...context, seen: { state: event.state, updatedAt: event.updatedAt } },
        }),
        sent: ({ context, event }, enq) => {
          if (!event.ok) {
            // Nothing will update: a run stopped for it starts again at once.
            if (context.after?.kind === "restart") emitAfter(context.after, enq);

            return { target: "idle" as const, context: IDLE };
          }

          const early = context.seen === null ? undefined : settle(context, context.seen, enq);

          return early ?? { target: "waiting" as const };
        },
      },
    },
    waiting: {
      on: { begin, seen: ({ context, event }, enq) => settle(context, event, enq) },
    },
  },
});
