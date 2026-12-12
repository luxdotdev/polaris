import { afterEach, describe, expect, test } from "bun:test";
import { forEveryCombination, walkMachine } from "@polaris/view-state/testing";
import { type CardEvent, cardMachine, cards, CardView, cardViewOf } from "./card.ts";

const EVENTS: ReadonlyArray<CardEvent> = [
  { type: "expand" },
  { type: "close" },
  { type: "stop" },
  { type: "openRevision" },
  { type: "closeRevision" },
  { type: "revise" },
];

const walk = walkMachine(cardMachine, { events: EVENTS });

/** The walk's edge actions are emits of this machine; only `flush` is emitted. */
const flushes = (actions: ReadonlyArray<{ readonly kind: string }>) =>
  actions.some((a) => a.kind === "emit");

const MAX = 260;

describe("a Visualization card's machine (20-7)", () => {
  afterEach(() => cards.clear());

  test("revised while its sheet is open: the sheet closes, and opening the title line doesn't reopen it", () => {
    const flushed = [
      cards.step("viz-1", { type: "expand" }),
      cards.step("viz-1", { type: "revise" }),
    ].flatMap((step) => step.emitted);

    const view = (revised: boolean) =>
      cardViewOf({
        drawing: false,
        revised,
        live: true,
        height: 400,
        card: cards.get("viz-1"),
        max: MAX,
      });

    expect(flushed).toEqual([{ type: "flush" }]);
    expect(view(true)).toEqual(CardView.Revised({ sheet: "closed" }));

    cards.step("viz-1", { type: "openRevision" });
    expect(view(true)).toEqual(
      CardView.Shown({ revised: true, frame: true, height: MAX, overflows: true, sheet: "closed" })
    );
  });

  test("the frame's state is flushed exactly when the sheet closes back to the inline frame", () => {
    for (const edge of walk.edges)
      expect(flushes(edge.actions)).toBe(
        edge.state.value === "expanded" && edge.nextState.value === "inline"
      );
  });

  test("a revise never leaves the sheet open", () => {
    for (const edge of walk.edges.filter((e) => e.event.type === "revise"))
      expect(edge.nextState.value).not.toBe("expanded");
  });
});

describe("a Visualization card's view (20-7)", () => {
  const DOMAINS = {
    drawing: [false, true],
    revised: [false, true],
    live: [false, true],
    height: [null, 120, 400],
    card: walk.states,
  } as const;

  test("drawing, stopped and shown each exactly when their state holds, and a stopped card never mounts its frame", () => {
    forEveryCombination(DOMAINS, (c) => {
      const view = cardViewOf({ ...c, max: MAX });
      const folded = c.revised && !c.card.context.revisionOpen;
      const stopped = !c.drawing && !folded && c.card.value === "stopped";

      expect(CardView.$is("Drawing")(view)).toBe(c.drawing);
      expect(CardView.$is("Stopped")(view)).toBe(stopped);
      expect(CardView.$is("Shown")(view)).toBe(!c.drawing && !folded && !stopped);
    });
  });

  test("folded to its title line exactly when revised and not tapped open", () => {
    forEveryCombination(DOMAINS, (c) => {
      const view = cardViewOf({ ...c, max: MAX });

      expect(CardView.$is("Revised")(view)).toBe(
        !c.drawing && c.revised && !c.card.context.revisionOpen
      );
    });
  });

  test("the sheet is open exactly when expanded and shown, and never beside an inline frame", () => {
    forEveryCombination(DOMAINS, (c) => {
      const view = cardViewOf({ ...c, max: MAX });
      const open = CardView.$is("Shown")(view) && view.sheet === "open";
      const folded = c.revised && !c.card.context.revisionOpen;

      expect(open).toBe(!c.drawing && !folded && c.card.value === "expanded");

      if (CardView.$is("Shown")(view)) {
        expect(view.frame).toBe(c.live && c.card.value !== "expanded");
        expect(view.frame && view.sheet === "open").toBe(false);
      }
    });
  });

  test("an off-screen card keeps its place: the last height, or the cap before one came", () => {
    forEveryCombination(DOMAINS, (c) => {
      const view = cardViewOf({ ...c, max: MAX });

      if (CardView.$is("Shown")(view))
        expect(view.height).toBe(c.height === null ? MAX : Math.min(c.height, MAX));
    });
  });
});
