/**
 * The Origins card's lifecycle per editor (05-4, ADR 0145): idle, a hover waiting to open it, open
 * by hover, open by ⌥B, and the grace before a hover card closes. The machine decides; timers and
 * dispatches are the effects it emits. A card opened from the keys ignores the pointer.
 */
import type { EditorView } from "@codemirror/view";
import { createMachineStore } from "@polaris/view-state";
import { Match, Schema } from "effect";
import { createMachine, types } from "xstate";
import { type CardSpec, closeCard, openCard } from "./cardState.ts";

/** Hovering the annotation this long opens the card. */
export const HOVER_MS = 300;

/** The pointer has this long to cross from the annotation to the card. */
export const GRACE_MS = 200;

interface CardContext {
  /** An annotation is on screen to open the card from. */
  readonly shown: boolean;
}

const none = {};

const CardEffect = Schema.Union([
  Schema.Struct({ type: Schema.Literal("open"), focus: Schema.Boolean }),
  Schema.Struct({ type: Schema.Literal("close") }),
  Schema.Struct({ type: Schema.Literal("wait"), timer: Schema.Literals(["hover", "grace"]) }),
  Schema.Struct({ type: Schema.Literal("cancel") }),
]);

type CardEffect = typeof CardEffect.Type;

/** `step`'s emitted events come back untyped; each is read through this. */
const isCardEffect = Schema.is(CardEffect);

type Emit = { readonly emit: (effect: CardEffect) => void };

/** The annotation went (another line, HEAD moved, inline blame off, a diagnostic over it). */
const hidden = (closes: boolean) => (_: { readonly context: CardContext }, enq: Emit) => {
  enq.emit({ type: "cancel" });

  if (closes) enq.emit({ type: "close" });

  return { target: "idle" as const, context: { shown: false } };
};

/** ⌥B: open with focus inside, from any step, while an annotation shows. */
const keys = ({ context }: { readonly context: CardContext }, enq: Emit) => {
  if (!context.shown) return undefined;
  enq.emit({ type: "cancel" });
  enq.emit({ type: "open", focus: true });

  return { target: ".openKeys" as const };
};

const shownAgain = () => ({ context: { shown: true } });

/** Esc, the card's own close, an edit or a cursor move closed the card outside the machine. */
const closedElsewhere = (_: { readonly context: CardContext }, enq: Emit) => {
  enq.emit({ type: "cancel" });

  return { target: "idle" as const };
};

export const originsCardMachine = createMachine({
  id: "originsCard",
  schemas: {
    context: types<CardContext>(),
    events: {
      show: types<Record<string, never>>(),
      hide: types<Record<string, never>>(),
      keys: types<Record<string, never>>(),
      hoverStart: types<Record<string, never>>(),
      hoverEnd: types<Record<string, never>>(),
      hoverFired: types<Record<string, never>>(),
      cardEnter: types<Record<string, never>>(),
      cardLeave: types<Record<string, never>>(),
      graceFired: types<Record<string, never>>(),
      closed: types<Record<string, never>>(),
    },
    emitted: {
      open: types<{ readonly focus: boolean }>(),
      close: types<Record<string, never>>(),
      wait: types<{ readonly timer: "hover" | "grace" }>(),
      cancel: types<Record<string, never>>(),
    },
  },
  context: { shown: false },
  initial: "idle",
  on: { show: shownAgain, keys },
  states: {
    idle: {
      on: {
        hide: hidden(false),
        hoverStart: ({ context }, enq) => {
          if (!context.shown) return undefined;
          enq.emit({ type: "wait", timer: "hover" });

          return { target: "hoverPending" };
        },
      },
    },
    hoverPending: {
      on: {
        hide: hidden(false),
        hoverEnd: (_, enq) => {
          enq.emit({ type: "cancel" });

          return { target: "idle" };
        },
        hoverFired: (_, enq) => {
          enq.emit({ type: "open", focus: false });

          return { target: "openHover" };
        },
      },
    },
    openHover: {
      on: {
        hide: hidden(true),
        closed: closedElsewhere,
        hoverEnd: (_, enq) => {
          enq.emit({ type: "wait", timer: "grace" });

          return { target: "closing" };
        },
        cardLeave: (_, enq) => {
          enq.emit({ type: "wait", timer: "grace" });

          return { target: "closing" };
        },
        hoverStart: () => none,
        cardEnter: () => none,
      },
    },
    openKeys: { on: { hide: hidden(true), closed: closedElsewhere } },
    closing: {
      on: {
        hide: hidden(true),
        closed: closedElsewhere,
        hoverStart: (_, enq) => {
          enq.emit({ type: "cancel" });

          return { target: "openHover" };
        },
        cardEnter: (_, enq) => {
          enq.emit({ type: "cancel" });

          return { target: "openHover" };
        },
        graceFired: (_, enq) => {
          enq.emit({ type: "close" });

          return { target: "idle" };
        },
      },
    },
  },
});

export type OriginsCardEvent = Parameters<typeof originsCardMachine.transition>[1];

const cards = createMachineStore(originsCardMachine);

interface Attached {
  readonly id: string;
  /** What the annotation shows now, for the card to open on. */
  readonly spec: () => CardSpec | null;
  /** The plugin is inside a view update, where a dispatch must wait. */
  readonly updating: () => boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

const attached = new WeakMap<EditorView, Attached>();

let nextId = 0;

const dispatch = (at: Attached, run: () => void) => (at.updating() ? queueMicrotask(run) : run());

const cancel = (at: Attached) => {
  if (at.timer !== null) clearTimeout(at.timer);
  at.timer = null;
};

const wait = (view: EditorView, at: Attached, timer: "hover" | "grace") => {
  cancel(at);
  at.timer = setTimeout(
    () => {
      at.timer = null;
      cardEvent(view, { type: timer === "hover" ? "hoverFired" : "graceFired" });
    },
    timer === "hover" ? HOVER_MS : GRACE_MS
  );
};

const open = (view: EditorView, at: Attached, focus: boolean) => {
  const spec = at.spec();

  if (spec !== null)
    dispatch(at, () => view.dispatch({ effects: openCard.of({ ...spec, focus }) }));
};

const perform = (view: EditorView, at: Attached, effect: CardEffect) =>
  Match.value(effect).pipe(
    Match.when({ type: "cancel" }, () => cancel(at)),
    Match.when({ type: "wait" }, ({ timer }) => wait(view, at, timer)),
    Match.when({ type: "open" }, ({ focus }) => open(view, at, focus)),
    Match.when({ type: "close" }, () =>
      dispatch(at, () => view.dispatch({ effects: closeCard.of(null) }))
    ),
    Match.exhaustive
  );

/** Steps the view's card machine and carries out what it emitted; false when it wasn't taken. */
export const cardEvent = (view: EditorView, event: OriginsCardEvent): boolean => {
  const at = attached.get(view);

  if (at === undefined) return false;
  const { handled, emitted } = cards.step(at.id, event);

  for (const effect of emitted) if (isCardEffect(effect)) perform(view, at, effect);

  return handled;
};

/** The plugin's view joins the machine; the returned function leaves it, its timer with it. */
export const attachCard = (
  view: EditorView,
  spec: Attached["spec"],
  updating: Attached["updating"]
) => {
  const at: Attached = { id: String(nextId++), spec, updating, timer: null };

  attached.set(view, at);

  return () => {
    if (at.timer !== null) clearTimeout(at.timer);
    attached.delete(view);
    cards.forget(at.id);
  };
};

/** The step a view's card is in (tests and the plugin's checks). */
export const cardStep = (view: EditorView) => {
  const at = attached.get(view);

  return at === undefined ? null : cards.get(at.id).value;
};
