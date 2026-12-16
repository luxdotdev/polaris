/**
 * What follows an update this window sent (08-7, ADR 0145): remove the checkout once a discard
 * settles it, or start a run stopped for the update again. A pure decider per checkout: only a
 * fold showing the Host ran the update (ready, a new head, or after fetching) settles it.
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
  readonly head: string | null;
  /** The step a block applies to (`blocked.during`), null unless blocked. */
  readonly during: string | null;
  readonly updatedAt: string;
}

export interface FollowUpContext {
  readonly after: After | null;
  /** The newest update's token: an older update's reply changes nothing. */
  readonly token: number;
  /** The checkout when the update was sent. */
  readonly since: Seen;
  /** A fold showed the Host fetching for it. */
  readonly fetched: boolean;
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

const NOTHING: Seen = { state: "ready", head: null, during: null, updatedAt: "" };

const IDLE: FollowUpContext = { after: null, token: 0, since: NOTHING, fetched: false, seen: null };

/** A removal wins over a restart: removing stops the run anyway. */
const merge = (before: After | null, next: After): After =>
  before?.kind === "remove" ? before : next;

type Enqueue = { readonly emit: (effect: FollowUpEffect) => void };

const emitAfter = (after: After | null, enq: Enqueue) => {
  if (after?.kind === "remove") enq.emit({ type: "remove" });
  else if (after?.kind === "restart") enq.emit({ type: "restart", command: after.command });
};

/**
 * What a fold means: settled, cancelled, or not yet. A Reported head or a review bumps
 * `updatedAt` without the update having run, so only a sign of the update itself counts.
 */
const outcome = (context: FollowUpContext, seen: Seen) => {
  if (seen.updatedAt === context.since.updatedAt || seen.state === "fetching") return "pending";

  const ran = context.fetched || seen.head !== context.since.head;

  if (seen.state === "ready") return "settled";

  if (seen.state === "stale") return ran ? "settled" : "pending";

  const moved = seen.state !== context.since.state || seen.during !== context.since.during;

  return ran || moved ? "cancelled" : "pending";
};

const settle = (context: FollowUpContext, seen: Seen, enq: Enqueue) => {
  const result = outcome(context, seen);

  if (result === "pending") return undefined;

  if (result === "settled") emitAfter(context.after, enq);

  return { target: "idle" as const, context: IDLE };
};

/** Folds the Host made after the command: fetching marks that the update ran. */
const observe = (context: FollowUpContext, seen: Seen): FollowUpContext =>
  seen.state === "fetching" && seen.updatedAt !== context.since.updatedAt
    ? { ...context, fetched: true }
    : context;

interface Begin {
  readonly after: After;
  readonly since: Seen;
  readonly token: number;
}

/** Another update before this one settled: the newest command is the one to wait for. */
const begin = ({
  context,
  event,
}: {
  readonly context: FollowUpContext;
  readonly event: Begin;
}) => ({
  target: "sending" as const,
  context: {
    after: merge(context.after, event.after),
    token: event.token,
    since: event.since,
    fetched: false,
    seen: null,
  },
});

export const followUpMachine = createMachine({
  id: "checkoutFollowUp",
  schemas: {
    context: types<FollowUpContext>(),
    events: {
      begin: types<Begin>(),
      sent: types<{ readonly ok: boolean; readonly token: number }>(),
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
          context: { ...observe(context, event), seen: event },
        }),
        sent: ({ context, event }, enq) => {
          // An older update's reply: the newest one decides.
          if (event.token !== context.token) return undefined;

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
      on: {
        begin,
        seen: ({ context, event }, enq) =>
          settle(context, event, enq) ?? { context: observe(context, event) },
      },
    },
  },
});
