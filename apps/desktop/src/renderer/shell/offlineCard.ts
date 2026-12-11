/**
 * The offline indicator's hover card (16-1) as an XState pure decider: hidden while there is
 * nothing to say, then closed, waiting to open on hover, open by hover, closing, or pinned by a
 * click or the keyboard. Timers are the component's: the machine emits `wait` and `stop`.
 */
import { Schema } from "effect";
import { createMachine, types } from "xstate";

export const HOVER_OPEN_MS = 300;

export const HOVER_CLOSE_MS = 150;

const standard = Schema.toStandardSchemaV1;

const none = standard(Schema.Struct({}));

export const cardEventSchemas = {
  /** The indicator has something to say (`offlineView` is not null), or has nothing. */
  shown: none,
  hidden: none,
  /** The pointer enters or leaves the trigger or the card. */
  enter: none,
  leave: none,
  /** The timer the machine asked for ran out. */
  elapsed: none,
  /** A click on the trigger, or Enter/Space on it. */
  press: none,
  /** Escape or a click outside. */
  dismiss: none,
};

type Schemas = typeof cardEventSchemas;

export type CardEvent = { [K in keyof Schemas]: { readonly type: K } }[keyof Schemas];

export const CARD_EVENTS: ReadonlyArray<CardEvent> = Object.keys(cardEventSchemas).map(
  // SAFETY: the keys of `cardEventSchemas` are exactly CardEvent's types.
  (type) => ({ type }) as CardEvent
);

const HANDLED = {};

export const offlineCardMachine = createMachine({
  id: "offlineCard",
  schemas: {
    events: cardEventSchemas,
    emitted: {
      wait: types<{ ms: number }>(),
      stop: types<Record<string, never>>(),
    },
  },
  initial: "hidden",
  on: {
    // Nothing to say: closed at once, and a pending timer can't open it later.
    hidden: ({ value }, enq) => {
      if (value === "hidden") return HANDLED;
      enq.emit({ type: "stop" });

      return { target: "#hidden" };
    },
  },
  states: {
    hidden: {
      id: "hidden",
      on: { shown: () => ({ target: "#closed" }) },
    },
    closed: {
      id: "closed",
      on: {
        enter: (_, enq) => {
          enq.emit({ type: "wait", ms: HOVER_OPEN_MS });

          return { target: "#opening" };
        },
        press: () => ({ target: "#pinned" }),
      },
    },
    opening: {
      id: "opening",
      on: {
        elapsed: () => ({ target: "#hover" }),
        leave: (_, enq) => {
          enq.emit({ type: "stop" });

          return { target: "#closed" };
        },
        press: (_, enq) => {
          enq.emit({ type: "stop" });

          return { target: "#pinned" };
        },
      },
    },
    hover: {
      id: "hover",
      on: {
        leave: (_, enq) => {
          enq.emit({ type: "wait", ms: HOVER_CLOSE_MS });

          return { target: "#closing" };
        },
        // Clicking a card hover opened pins it instead of closing it.
        press: () => ({ target: "#pinned" }),
        dismiss: () => ({ target: "#closed" }),
      },
    },
    closing: {
      id: "closing",
      on: {
        elapsed: () => ({ target: "#closed" }),
        enter: (_, enq) => {
          enq.emit({ type: "stop" });

          return { target: "#hover" };
        },
        press: (_, enq) => {
          enq.emit({ type: "stop" });

          return { target: "#pinned" };
        },
        dismiss: (_, enq) => {
          enq.emit({ type: "stop" });

          return { target: "#closed" };
        },
      },
    },
    // Opened by a click or the keyboard: stays until Escape, a click outside or another click.
    pinned: {
      id: "pinned",
      on: {
        press: () => ({ target: "#closed" }),
        dismiss: () => ({ target: "#closed" }),
      },
    },
  },
});

export type CardSnapshot = ReturnType<typeof offlineCardMachine.resolveState>;

export type CardState = CardSnapshot["value"];

/** The card is on screen. */
export const cardOpen = (state: CardState) =>
  state === "hover" || state === "closing" || state === "pinned";

/** Opened for the keyboard: focus starts on the first Retry. */
export const cardTakesFocus = (state: CardState) => state === "pinned";
