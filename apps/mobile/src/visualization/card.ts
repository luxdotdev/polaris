/**
 * A Visualization card in the thread (20-7): its machine (inline, expanded in its sheet, stopped,
 * and whether a revised card's title line is open), kept outside the card by Visualization id,
 * and the one view the card renders from it, the props and the frame's last height.
 */
import { createMachineStore } from "@polaris/view-state";
import { Data } from "effect";
import { createMachine, type EventFromLogic, types } from "xstate";

export interface CardContext {
  /** The sheet joined the host on a first Expand and stays, so closing can animate. */
  readonly sheeted: boolean;
  /** A revised card's title line was tapped open. */
  readonly revisionOpen: boolean;
}

const HANDLED = {};

const revisionEvents = {
  openRevision: ({ context }: { readonly context: CardContext }) => ({
    context: { ...context, revisionOpen: true },
  }),
  closeRevision: ({ context }: { readonly context: CardContext }) => ({
    context: { ...context, revisionOpen: false },
  }),
};

export const cardMachine = createMachine({
  id: "visualizationCard",
  schemas: {
    context: types<CardContext>(),
    events: {
      expand: types<Record<string, never>>(),
      close: types<Record<string, never>>(),
      /** The frame tried to open another page. */
      stop: types<Record<string, never>>(),
      openRevision: types<Record<string, never>>(),
      closeRevision: types<Record<string, never>>(),
      /** A later Visualization replaced this one. */
      revise: types<Record<string, never>>(),
    },
    emitted: {
      /** The sheet closes: the frame's saved state is written before the inline frame reads it. */
      flush: types<Record<string, never>>(),
    },
  },
  context: { sheeted: false, revisionOpen: false },
  initial: "inline",
  states: {
    inline: {
      on: {
        expand: ({ context }) => ({ target: "expanded", context: { ...context, sheeted: true } }),
        stop: { target: "stopped" },
        revise: HANDLED,
        ...revisionEvents,
      },
    },
    expanded: {
      on: {
        close: (_, enq) => {
          enq.emit({ type: "flush" });

          return { target: "inline" };
        },
        stop: { target: "stopped" },
        // Folding to the title line closes the sheet, as Done would.
        revise: ({ context }, enq) => {
          enq.emit({ type: "flush" });

          return { target: "inline", context: { ...context, revisionOpen: false } };
        },
        closeRevision: ({ context }, enq) => {
          enq.emit({ type: "flush" });

          return { target: "inline", context: { ...context, revisionOpen: false } };
        },
        expand: HANDLED,
        openRevision: HANDLED,
      },
    },
    stopped: { on: { ...revisionEvents } },
  },
});

export type CardSnapshot = ReturnType<typeof cardMachine.resolveState>;

export type CardEvent = EventFromLogic<typeof cardMachine>;

/** Every card's machine, by Visualization id: a card scrolled away and back keeps its place. */
export const cards = createMachineStore(cardMachine);

/** The card's sheet: absent until a first Expand, then open or closing. */
export type CardSheet = "none" | "closed" | "open";

export type CardView = Data.TaggedEnum<{
  Drawing: Record<never, never>;
  /** Folded to its title line: a later Visualization replaces it. */
  Revised: { readonly sheet: CardSheet };
  Stopped: { readonly revised: boolean };
  Shown: {
    /** The title line is the revised one (open), not the plain one with Expand. */
    readonly revised: boolean;
    /** The inline frame is mounted: on screen, and not stepped aside for the sheet. */
    readonly frame: boolean;
    /** The body's height: the frame's last report, capped, or the cap before one came. */
    readonly height: number;
    /** Taller than the cap: the fade and Tap to expand. */
    readonly overflows: boolean;
    readonly sheet: CardSheet;
  };
}>;

export const CardView = Data.taggedEnum<CardView>();

export interface CardInput {
  readonly drawing: boolean;
  readonly revised: boolean;
  readonly live: boolean;
  readonly height: number | null;
  readonly card: CardSnapshot;
  /** The inline body's cap, in points. */
  readonly max: number;
}

const sheetOf = (card: CardSnapshot, open: boolean): CardSheet => {
  if (!card.context.sheeted) return "none";

  return open ? "open" : "closed";
};

export const cardViewOf = ({ drawing, revised, live, height, card, max }: CardInput): CardView => {
  if (drawing) return CardView.Drawing();

  const folded = revised && !card.context.revisionOpen;
  const expanded = card.value === "expanded";

  // Folded before the machine heard `revise`: the sheet is already closing.
  if (folded) return CardView.Revised({ sheet: sheetOf(card, false) });

  if (card.value === "stopped") return CardView.Stopped({ revised });

  return CardView.Shown({
    revised,
    frame: live && !expanded,
    height: Math.min(height ?? max, max),
    overflows: height !== null && height > max,
    sheet: sheetOf(card, expanded),
  });
};
