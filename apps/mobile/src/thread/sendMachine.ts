/**
 * One Turn sent from the composer (20-6), as an XState statechart used as a pure decider: queued
 * while the Host is away, sending, sent, refused or lost, and landed once the thread shows its
 * Turn. Its Turn showing and the dispatch's answer may arrive in either order.
 */
import { CommandId } from "@polaris/protocol";
import { createMachine, type EventFromLogic, types } from "xstate";

export interface SendContext {
  /** The session's Turn count when it was sent: its Turn is the one past it. */
  readonly baseline: number;
  /** The thread already shows a Turn past `baseline`, before the answer came. */
  readonly shown: boolean;
  /** Why it failed, as the user reads it; set only in `refused` and `lost`. */
  readonly error: string | null;
  /** The id it goes under; once the Host may hold it, every retry goes under it again. */
  readonly commandId: CommandId;
  /** An answer was lost: the Host may hold it, whatever a retry is answered. */
  readonly held: boolean;
}

export const sendEvents = {
  /** The composer sent it at `baseline` under `commandId`, with the Host connected or `away`. */
  send: types<{
    readonly baseline: number;
    readonly away: boolean;
    readonly commandId: CommandId;
  }>(),
  away: types<Record<string, never>>(),
  back: types<Record<string, never>>(),
  answered: types<Record<string, never>>(),
  /** The Host refused this try; a retry is a new command unless an earlier answer was lost. */
  refused: types<{ readonly error: string }>(),
  /** The answer was lost with the connection: the Host may have applied it. */
  lost: types<{ readonly error: string }>(),
  /**
   * The session's Turn count, and whether the thread shows a Turn past the baseline with this
   * send's prompt: only that settles a send whose answer never came.
   */
  turns: types<{ readonly count: number; readonly own: boolean }>(),
  /** Send again at `turnCount` under a fresh `commandId`; a lost one keeps its baseline and id. */
  again: types<{
    readonly turnCount: number;
    readonly away: boolean;
    readonly commandId: CommandId;
  }>(),
};

const HANDLED = {};

const goes = (away: boolean) => (away ? "queued" : "sending");

interface FailedArgs {
  readonly context: SendContext;
  readonly event: { readonly error: string };
}

/** The Host may hold it: its Turn showing lands it, otherwise it fails and keeps its id. */
function lose({ context, event }: FailedArgs) {
  return context.shown
    ? { target: "landed" }
    : { target: "lost", context: { ...context, error: event.error, held: true } };
}

const answers = {
  answered: ({ context }: { readonly context: SendContext }) => ({
    target: context.shown ? "landed" : "sent",
  }),
  // A refused retry of a lost send says nothing of the first try: the Host may still hold it.
  refused: ({ context, event }: FailedArgs) =>
    context.held
      ? lose({ context, event })
      : {
          target: "refused",
          // Not applied: a Turn that showed meanwhile is someone else's.
          context: { ...context, shown: false, error: event.error },
        },
  lost: lose,
  turns: ({ context, event }: { readonly context: SendContext; readonly event: TurnsEvent }) =>
    context.shown || !event.own ? HANDLED : { context: { ...context, shown: true } },
};

interface TurnsEvent {
  readonly count: number;
  readonly own: boolean;
}

/** The Host has it: any Turn past the baseline settles it, so it never waits for good. */
const sentLands = ({
  context,
  event,
}: {
  readonly context: SendContext;
  readonly event: TurnsEvent;
}) => (event.own || event.count > context.baseline ? { target: "landed" } : HANDLED);

/** The Host may have it: only its own Turn settles it, so one it never got stays to send again. */
const lostLands = ({ event }: { readonly event: TurnsEvent }) =>
  event.own ? { target: "landed" } : HANDLED;

export const sendMachine = createMachine({
  id: "send",
  schemas: { context: types<SendContext>(), events: sendEvents },
  context: { baseline: 0, shown: false, error: null, commandId: CommandId.make(""), held: false },
  initial: "draft",
  states: {
    draft: {
      on: {
        send: ({ event }) => ({
          target: goes(event.away),
          context: {
            baseline: event.baseline,
            shown: false,
            error: null,
            commandId: event.commandId,
            held: false,
          },
        }),
      },
    },
    queued: { on: { back: { target: "sending" }, away: HANDLED, ...answers } },
    sending: { on: { away: { target: "queued" }, back: HANDLED, ...answers } },
    sent: { on: { turns: sentLands } },
    refused: {
      on: {
        again: ({ event }) => ({
          target: goes(event.away),
          context: {
            baseline: event.turnCount,
            shown: false,
            error: null,
            commandId: event.commandId,
            held: false,
          },
        }),
      },
    },
    lost: {
      on: {
        turns: lostLands,
        again: ({ context, event }) => ({
          target: goes(event.away),
          context: { ...context, error: null },
        }),
      },
    },
    landed: { type: "final" },
  },
});

export type SendSnapshot = ReturnType<typeof sendMachine.resolveState>;

export type SendEvent = EventFromLogic<typeof sendMachine>;
