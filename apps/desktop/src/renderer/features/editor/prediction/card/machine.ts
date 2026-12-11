/**
 * The Tab completion card and the one action it runs (05-5, ADR 0145): closed, open, running
 * while open, running while closed. Focus moves in only for the opening a click asked for, and an
 * action's line counts only in the opening it ran in. Snapshots live outside the item, per Host.
 */
import { createMachineStore } from "@polaris/view-state";
import { useSyncExternalStore } from "react";
import { createMachine, types } from "xstate";
import type { CardActionId } from "./model.ts";

/** A card row, or choosing a model from its list. */
export type CardRunId = CardActionId | "choose-model";

export interface CardLine {
  readonly text: string;
  readonly failed: boolean;
}

export interface CardContext {
  /** Rises on every opening, so a reply from an earlier one leaves no line in this one. */
  readonly opening: number;
  /** This opening was a click or ↵: focus moves into the card. */
  readonly focusIn: boolean;
  readonly running: { readonly id: CardRunId; readonly opening: number } | null;
  readonly line: CardLine | null;
}

const INITIAL: CardContext = { opening: 0, focusIn: false, running: null, line: null };

type Ctx = { readonly context: CardContext };

const opened = ({ context, event }: Ctx & { readonly event: { readonly focus: boolean } }) => ({
  context: { ...context, opening: context.opening + 1, focusIn: event.focus, line: null },
});

/** A click on a card open by hover moves focus in; it is the same opening. */
const focused = ({ context, event }: Ctx & { readonly event: { readonly focus: boolean } }) =>
  event.focus && !context.focusIn ? { context: { ...context, focusIn: true } } : undefined;

const shut = ({ context }: Ctx) => ({ ...context, focusIn: false, line: null });

export const cardMachine = createMachine({
  id: "completionCard",
  schemas: {
    context: types<CardContext>(),
    events: {
      open: types<{ readonly focus: boolean }>(),
      close: types<Record<string, never>>(),
      /** Focus left the card: closes it unless an action is running. */
      blur: types<Record<string, never>>(),
      run: types<{ readonly id: CardRunId }>(),
      settled: types<{ readonly line: CardLine | null }>(),
    },
  },
  context: INITIAL,
  initial: "closed",
  states: {
    closed: { on: { open: (args) => ({ target: "open", ...opened(args) }) } },
    open: {
      on: {
        open: focused,
        close: (args) => ({ target: "closed", context: shut(args) }),
        blur: (args) => ({ target: "closed", context: shut(args) }),
        run: ({ context, event }) => ({
          target: "running",
          context: { ...context, line: null, running: { id: event.id, opening: context.opening } },
        }),
      },
    },
    running: {
      on: {
        open: focused,
        close: (args) => ({ target: "closedRunning", context: shut(args) }),
        settled: ({ context, event }) => {
          const own = context.running?.opening === context.opening;

          return {
            target: "open",
            context: { ...context, running: null, line: own ? event.line : null },
          };
        },
      },
    },
    closedRunning: {
      on: {
        open: (args) => ({ target: "running", ...opened(args) }),
        settled: ({ context }) => ({ target: "closed", context: { ...context, running: null } }),
      },
    },
  },
});

export type CardSnapshot = ReturnType<typeof cardMachine.resolveState>;

export const isCardOpen = (s: CardSnapshot) => s.value === "open" || s.value === "running";

const cards = createMachineStore(cardMachine);

export const sendCard = (hostKey: string, event: Parameters<typeof cards.send>[1]) =>
  cards.send(hostKey, event);

export const useCompletionCard = (hostKey: string) =>
  useSyncExternalStore(cards.subscribe, () => cards.get(hostKey));

/**
 * The item went away (another Host, the editor closed): the card closes, a running action carries
 * on closed, and a Host with nothing left to do is forgotten, so coming back never reopens it.
 */
export const leaveCompletionCard = (hostKey: string) => {
  cards.send(hostKey, { type: "close" });
  cards.forgetSettled(
    (k) => k === hostKey,
    (s) => s.value === "closed"
  );
};

/** Test teardown. */
export const clearCompletionCards = () => cards.clear();
