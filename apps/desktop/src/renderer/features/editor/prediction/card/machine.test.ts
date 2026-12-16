import { forEveryCombination, walkMachine } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import { BASE, SERVED } from "./fixtures.ts";
import { cardMachine, type CardSnapshot, isCardOpen } from "./machine.ts";
import { cardKind, cardTarget, completionCard } from "./model.ts";

type CardEvent = Parameters<typeof cardMachine.transition>[1];

const EVENTS: readonly CardEvent[] = [
  { type: "open", focus: false },
  { type: "open", focus: true },
  { type: "close" },
  { type: "blur" },
  { type: "run", id: "copy-command" },
  { type: "run", id: "choose-model" },
  { type: "settled", line: null },
  { type: "settled", line: { text: "Copied the llama-server command.", failed: false } },
];

// Three openings are enough for a reply to land in an opening after the one it ran in.
const walk = walkMachine(cardMachine, {
  events: EVENTS,
  eventsIn: (s) => (s.context.opening >= 3 ? EVENTS.filter((e) => e.type !== "open") : EVENTS),
});

const opens = (s: CardSnapshot) => isCardOpen(s);

describe("the Tab completion card's machine (05-5)", () => {
  test("reaches every step", () => {
    expect(new Set(walk.states.map((s) => s.value))).toEqual(
      new Set(["closed", "open", "running", "closedRunning"])
    );
  });

  test("a closed card holds no line and no focus, so the next hover never takes focus", () => {
    for (const s of walk.states)
      if (!opens(s)) expect([s.context.line, s.context.focusIn]).toEqual([null, false]);
  });

  test("focus moves in exactly when a click asked for it in this opening", () => {
    for (const { state, event, nextState } of walk.edges)
      if (event.type === "open" && !opens(state))
        expect(nextState.context.focusIn).toBe(event.focus);
  });

  test("one action at a time: a row or a model choice runs only from an idle, open card", () => {
    for (const { state, event, nextState } of walk.edges)
      if (event.type === "run")
        expect(nextState.value === "running" && state.value !== "running").toBe(
          state.value === "open"
        );
  });

  test("a running action keeps the card open when focus leaves", () => {
    for (const { state, event, nextState } of walk.edges)
      if (event.type === "blur" && state.value === "running")
        expect(nextState.value).toBe("running");
  });

  test("a reply shows its line only in the opening it ran in", () => {
    let late = 0;

    for (const { state, event, nextState } of walk.edges) {
      const run = state.context.running;

      if (event.type !== "settled" || run === null) continue;

      const own = opens(state) && run.opening === state.context.opening;

      if (!own) late++;

      expect(nextState.context.line).toEqual(own ? event.line : null);
    }

    expect(late).toBeGreaterThan(0);
  });
});

describe("the card's kind and readout", () => {
  test("before the setting is read it is never off and never offers to turn on", () => {
    forEveryCombination(
      {
        loaded: [false, true],
        enabled: [false, true],
        offer: [false, true],
        connection: ["connected", "reconnecting", "offline"],
      },
      ({ loaded, enabled, offer, connection }) => {
        const view = completionCard({ ...BASE, loaded, enabled, offer, connection });
        const away = connection !== "connected";

        expect(view.kind === "reading").toBe(!loaded && !away);

        if (!loaded) {
          expect(["off", "offer"]).not.toContain(view.kind);
          expect(view.actions.map((a) => a.id)).not.toContain("turn-on");
        }
      }
    );
  });

  test("facts and memory show exactly when the readout does, which is ready or serving", () => {
    forEveryCombination(
      {
        failure: [undefined, "", "Error: timed out"],
        result: [undefined, SERVED],
        enabled: [false, true],
      },
      ({ failure, result, enabled }) => {
        const input = { ...BASE, failure, result, enabled };
        const view = completionCard(input);
        const kind = cardKind(input, cardTarget(input));

        expect(view.readout).toBe(kind === "ready" || kind === "serving");
        expect(view.facts.length > 0 || view.memory !== null).toBe(view.readout);
      }
    );
  });
});
