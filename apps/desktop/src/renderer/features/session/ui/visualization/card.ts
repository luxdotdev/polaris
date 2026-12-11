/**
 * A shown Visualization's card (12-4) as an XState statechart used as a pure decider: inline,
 * expanded, revised below, or stopped, with the link it asks to open. Leaving a state closes
 * what belongs to it: a revised or stopped card is never expanded and never asks about a link.
 */
import { type LinkConfirms, linkConfirms } from "@polaris/visualization";
import { createMachineStore } from "@polaris/view-state";
import { Predicate } from "effect";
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

/** A frame asking again and again gets one confirm at a time, then none (ENG-634). */
const confirmsById = new Map<string, LinkConfirms>();

const confirmsFor = (id: string) => {
  const kept = confirmsById.get(id) ?? linkConfirms();

  confirmsById.set(id, kept);

  return kept;
};

/** Steps the card, handing a closed link question to `linkConfirms`. */
export const sendCard = (id: string, event: CardEvent) => {
  // The machine emits only `linkSettled`, each with whether the link was opened.
  for (const { opened } of cards.step(id, event).emitted)
    if (Predicate.isBoolean(opened)) confirmsFor(id).settled(opened);
};

/** The frame asks to open `url`: asked only when the card, as it is now, can ask. */
export const askCardLink = (id: string, url: string) => {
  const event = { type: "askLink", url } as const;

  if (cards.get(id).can(event) && confirmsFor(id).request()) sendCard(id, event);
};

/** Test teardown: every card and its link confirms forgotten. */
export const clearCards = () => {
  cards.clear();
  confirmsById.clear();
};
