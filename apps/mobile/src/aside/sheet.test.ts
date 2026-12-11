import { describe, expect, test } from "bun:test";
import {
  Aside,
  AsideAnswerer,
  AsideEntry,
  AsideEntryId,
  AsideId,
  SessionId,
  Timestamp,
} from "@polaris/protocol";
import { forEveryCombination, walkMachine } from "@polaris/view-state/testing";
import { askFromComposer, openAsides } from "./controller.ts";
import { asideView } from "./model.ts";
import { type SheetEvent, sheetMachine } from "./sheetMachine.ts";
import { asideSheetOf, SheetBody, SheetNotice } from "./sheetView.ts";
import { AsideFailure } from "./source.ts";

const AT = Timestamp.make("2026-12-11T10:00:00.000Z");

const entry = (id: string, question: string, status: AsideEntry["status"]) =>
  new AsideEntry({
    id: AsideEntryId.make(id),
    question,
    answer: status === "answering" ? "" : "An answer.",
    answeredBy: new AsideAnswerer({ harness: "claude", model: null }),
    status,
    error: null,
    askedAt: AT,
    endedAt: status === "answering" ? null : AT,
  });

const aside = (entries: ReadonlyArray<AsideEntry>) =>
  new Aside({
    id: AsideId.make("a-1"),
    sessionId: SessionId.make("s-1"),
    openedAt: AT,
    clearedAt: null,
    entries: [...entries],
  });

const ENTRIES = {
  none: [],
  answered: [entry("e-1", "first?", "answered")],
  "answering e-2": [entry("e-1", "first?", "answered"), entry("e-2", "second?", "answering")],
  "answering the question asked": [entry("e-3", "why?", "answering")],
} as const;

const refused = new AsideFailure({ message: "refused", refused: "answering", unsupported: false });

const FAILURES = {
  none: null,
  "with nothing answering": { reason: refused, during: null },
  "while e-2 answered": { reason: refused, during: AsideEntryId.make("e-2") },
} as const;

const DOMAINS = {
  entries: ["none", "answered", "answering e-2", "answering the question asked"],
  asking: [null, "why?"],
  failure: ["none", "with nothing answering", "while e-2 answered"],
  draft: ["", "  ", "next?"],
  away: [false, true],
} as const;

const inputOf = (c: {
  readonly entries: keyof typeof ENTRIES;
  readonly asking: string | null;
  readonly failure: keyof typeof FAILURES;
  readonly draft: string;
  readonly away: boolean;
}) => {
  const list = ENTRIES[c.entries];
  const view = asideView(list.length === 0 ? [] : [aside(list)]);

  return { view, asking: c.asking, failure: FAILURES[c.failure], draft: c.draft, away: c.away };
};

describe("the Aside sheet's view (17-3)", () => {
  test("the hint shows exactly when nothing is asked and nothing is on its way", () => {
    forEveryCombination(DOMAINS, (c) => {
      const sheet = asideSheetOf(inputOf(c));

      expect(SheetBody.$is("Hint")(sheet.body)).toBe(c.entries === "none" && c.asking === null);
    });
  });

  test("a question on its way shows until the fold shows it answering", () => {
    forEveryCombination(DOMAINS, (c) => {
      const { body } = asideSheetOf(inputOf(c));
      const pending = SheetBody.$is("Exchanges")(body) ? body.pending : null;
      const folded = c.entries === "answering the question asked";

      expect(pending).toBe(c.asking !== null && !folded ? c.asking : null);
    });
  });

  test("the failure line shows exactly while the Host is here and the same entry answers as when it failed", () => {
    forEveryCombination(DOMAINS, (c) => {
      const input = inputOf(c);
      const { notice } = asideSheetOf(input);
      const answering = input.view.answering?.id ?? null;
      const current = input.failure !== null && input.failure.during === answering;

      expect(SheetNotice.$is("Away")(notice)).toBe(c.away);
      expect(SheetNotice.$is("Failed")(notice)).toBe(!c.away && current);
    });
  });

  test("the field takes a question only with the Host here, nothing answering and nothing on its way", () => {
    forEveryCombination(DOMAINS, (c) => {
      const input = inputOf(c);
      const sheet = asideSheetOf(input);
      const answering = input.view.answering !== null;
      const editable = !c.away && !answering && c.asking === null;

      expect(sheet.editable).toBe(editable);
      expect(sheet.stop !== null).toBe(answering);
      expect(sheet.pressable).toBe(!c.away && (answering || (editable && c.draft.trim() !== "")));
      expect(sheet.clear === null).toBe(c.entries === "none");
      expect(sheet.clear?.disabled ?? c.away).toBe(c.away);
    });
  });
});

const EVENTS: ReadonlyArray<SheetEvent> = [
  { type: "open" },
  { type: "close" },
  { type: "earlier" },
  { type: "cleared" },
];

const walk = walkMachine(sheetMachine, { events: EVENTS });

describe("the Aside sheet's latch (17-3)", () => {
  test("a closed sheet never keeps Earlier open, so the next open starts folded", () => {
    const closed = walk.states.filter((s) => s.value === "closed");

    expect(closed.map((s) => s.context.earlier)).toEqual([false]);

    for (const edge of walk.edges.filter((e) => e.event.type === "open"))
      if (edge.state.value === "closed") expect(edge.nextState.context.earlier).toBe(false);
  });

  test("Earlier opens and folds on a tap while the sheet is open", () => {
    expect(walk.states.some((s) => s.value === "open" && s.context.earlier)).toBe(true);

    for (const edge of walk.edges.filter((e) => e.event.type === "earlier"))
      if (edge.state.value === "open")
        expect(edge.nextState.context.earlier).toBe(!edge.state.context.earlier);
  });

  test("Clear folds Earlier away and leaves the sheet open", () => {
    for (const edge of walk.edges.filter((e) => e.event.type === "cleared"))
      expect([edge.nextState.value, edge.nextState.context.earlier]).toEqual([
        edge.state.value,
        false,
      ]);
  });

  test("only open opens it, and close always closes it", () => {
    for (const edge of walk.edges) {
      if (edge.state.value === "closed" && edge.nextState.value === "open")
        expect(edge.event.type).toBe("open");

      if (edge.event.type === "close") expect(edge.nextState.value).toBe("closed");
    }
  });

  test("another session's controller starts closed, and its first /btw opens it", () => {
    const first = openAsides(null, SessionId.make("s-1"));
    const second = openAsides(null, SessionId.make("s-2"));

    first.sheet({ type: "open" });
    first.sheet({ type: "earlier" });
    expect(second.get().sheet.value).toBe("closed");

    let text = "/btw";
    askFromComposer({ text: () => text, type: (t) => void (text = t) }, second, false);
    expect([second.get().sheet.value, second.get().sheet.context.earlier]).toEqual(["open", false]);
  });

  test("the Host going away drops a failure, so it doesn't come back with the Host", async () => {
    const asides = openAsides(null, SessionId.make("s-1"));

    expect(await asides.ask("why?")).toBe(false);
    expect(asides.get().failure?.reason.unsupported).toBe(true);
    asides.dismiss();
    expect(asides.get().failure).toBeNull();
  });
});
