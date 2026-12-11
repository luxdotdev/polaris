/**
 * A shown Visualization's card (12-4) as an XState statechart used as a pure decider: inline,
 * expanded, revised below, or stopped, with the link it asks to open. Leaving a state closes
 * what belongs to it: a revised or stopped card is never expanded and never asks about a link.
 */
import { createMachineStore } from "@polaris/view-state";
import { createMachine, types } from "xstate";

export type CardEvent =
  | { readonly type: "expand" }
  | { readonly type: "close" }
  /** A later Visualization replaced this one. */
  | { readonly type: "revise" }
  /** The user opened the revised one again from its Revised below line. */
  | { readonly type: "reopen" }
  /** Its frame loaded a second page and was removed. */
  | { readonly type: "stop" }
  | { readonly type: "askLink"; readonly url: string }
  | { readonly type: "linkClosed"; readonly opened: boolean };

export interface CardContext {
  /** The link Open this link? asks about; null while it is closed. */
  readonly link: string | null;
  /** Opened again after it was revised: it stays open. */
  readonly reopened: boolean;
  readonly stopped: boolean;
}

/** The link question ended, answered or not: `linkConfirms` hears how. */
export interface LinkSettled {
  readonly type: "linkSettled";
  readonly opened: boolean;
}

type Enqueue = { readonly emit: (event: LinkSettled) => void };

/** Closes Open this link? if it is up, telling `linkConfirms` it wasn't opened. */
const dropLink = (context: CardContext, enq: Enqueue): CardContext => {
  if (context.link !== null) enq.emit({ type: "linkSettled", opened: false });

  return { ...context, link: null };
};

const link = {
  askLink: ({ context, event }: { context: CardContext; event: { url: string } }) =>
    context.link === null ? { context: { ...context, link: event.url } } : undefined,
  linkClosed: (
    { context, event }: { context: CardContext; event: { opened: boolean } },
    enq: Enqueue
  ) => {
    if (context.link === null) return undefined;
    enq.emit({ type: "linkSettled", opened: event.opened });

    return { context: { ...context, link: null } };
  },
};

const revise = ({ context }: { context: CardContext }, enq: Enqueue) =>
  context.reopened ? undefined : { target: "revised", context: dropLink(context, enq) };

const stop = ({ context }: { context: CardContext }, enq: Enqueue) => ({
  target: "stopped",
  context: { ...dropLink(context, enq), stopped: true },
});

export const cardMachine = createMachine({
  id: "visualizationCard",
  schemas: {
    context: types<CardContext>(),
    events: {
      expand: types<Record<string, never>>(),
      close: types<Record<string, never>>(),
      revise: types<Record<string, never>>(),
      reopen: types<Record<string, never>>(),
      stop: types<Record<string, never>>(),
      askLink: types<{ readonly url: string }>(),
      linkClosed: types<{ readonly opened: boolean }>(),
    },
    emitted: { linkSettled: types<{ readonly opened: boolean }>() },
  },
  context: { link: null, reopened: false, stopped: false },
  initial: "inline",
  states: {
    inline: { on: { ...link, expand: () => ({ target: "expanded" }), revise, stop } },
    expanded: { on: { ...link, close: () => ({ target: "inline" }), revise, stop } },
    revised: {
      on: {
        reopen: ({ context }) => ({
          target: context.stopped ? "stopped" : "inline",
          context: { ...context, reopened: true },
        }),
      },
    },
    stopped: { on: { revise } },
  },
});

export type CardState = "inline" | "expanded" | "revised" | "stopped";

export const cards = createMachineStore(cardMachine);
