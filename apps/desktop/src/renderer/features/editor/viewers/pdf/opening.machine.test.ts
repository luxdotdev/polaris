import { walkMachine } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { EventFromLogic } from "xstate";
import { OpeningView, openingViewOf, pdfOpenMachine } from "./opening.tsx";

type OpenEvent = EventFromLogic<typeof pdfOpenMachine>;

const EVENTS: ReadonlyArray<OpenEvent> = [
  { type: "password", incorrect: false },
  { type: "password", incorrect: true },
  { type: "submit" },
  { type: "opened" },
  { type: "failed", reason: "Couldn't reach fixture." },
];

const walk = walkMachine(pdfOpenMachine, { events: EVENTS });

// SAFETY: the view only carries the document; no test reads it.
const PDF = {} as PDFDocumentProxy;

describe("opening a PDF, over every reachable state", () => {
  test("it reaches every step", () => {
    expect(new Set(walk.states.map((s) => s.value))).toEqual(
      new Set(["opening", "password", "checking", "open", "failed"])
    );
  });

  test("a failure from any step ends the try, and nothing moves it after", () => {
    for (const { state, event, nextState } of walk.edges) {
      if (state.value === "failed") expect(nextState).toBe(state);
      else if (event.type === "failed") expect(nextState.value).toBe("failed");
    }
  });

  test("a password is taken only while the prompt is up", () => {
    for (const { state, event, nextState } of walk.edges)
      if (event.type === "submit")
        expect(nextState.value).toBe(state.value === "password" ? "checking" : state.value);
  });

  test("the document shows exactly when this try opened it, and a failure never shows a form", () => {
    for (const state of walk.states)
      for (const pdf of [null, PDF]) {
        const shown = OpeningView.$match(openingViewOf(state, pdf), {
          Opening: () => "opening",
          Password: () => "password",
          Checking: () => "checking",
          Open: () => "open",
          Failed: () => "failed",
        });

        // Opened but not yet handed this try's document still reads Opening.
        expect(shown).toBe(state.value === "open" && pdf === null ? "opening" : state.value);
      }
  });
});
