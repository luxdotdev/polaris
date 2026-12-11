/**
 * The offline indicator's hover card (16-1) as an XState pure decider: hidden while there is
 * nothing to say, then closed, waiting to open on hover, open by hover, closing, or pinned by a
 * click or the keyboard. Timers are the component's: the machine emits `wait` and `stop`.
 */
import { Schema } from "effect";
import { createMachineStore } from "@polaris/view-state";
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

/** The timers the card waits on; a test or a model passes a virtual one. */
export interface CardClock {
  /** Runs `run` after `ms`; the function it returns cancels that. */
  readonly set: (run: () => void, ms: number) => () => void;
}

const realClock: CardClock = {
  set: (run, ms) => {
    const handle = setTimeout(run, ms);

    return () => clearTimeout(handle);
  },
};

const CARD = "title-bar";

/** One card and its one timer: a `wait` replaces the pending timer, a `stop` cancels it. */
export const createCardDriver = (clock: CardClock = realClock) => {
  const cards = createMachineStore(offlineCardMachine);
  let cancel = () => {};

  const stop = () => {
    cancel();
    cancel = () => {};
  };

  const send = (event: CardEvent) => {
    for (const effect of cards.step(CARD, event).emitted) {
      stop();

      if (effect.type === "wait") cancel = clock.set(() => send({ type: "elapsed" }), effect.ms);
    }
  };

  return {
    send,
    get: (): CardState => cards.get(CARD).value,
    subscribe: cards.subscribe,
    /** Back to hidden with no timer: for tests, which share the window's one card. */
    reset: () => {
      stop();
      cards.forget(CARD);
    },
  };
};

export type CardDriver = ReturnType<typeof createCardDriver>;
