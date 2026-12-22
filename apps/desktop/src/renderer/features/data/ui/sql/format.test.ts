import { walkMachine } from "@polaris/view-state/testing";
import { afterEach, describe, expect, test } from "bun:test";
import { FORMAT_STATES, type FormatEvent, formatMachine, formats, formatTab } from "./format.ts";

afterEach(() => formats.clear());

const OK = { ok: true, text: "select\n  1" } as const;

const BAD = { ok: false, message: "Parse error" } as const;

/** Two runs and two texts, so stale results and results over typed text are tried everywhere. */
const EVENTS: ReadonlyArray<FormatEvent> = [
  { type: "format", attempt: 1, text: "select 1" },
  { type: "format", attempt: 2, text: "select 2" },
  ...[1, 2].flatMap((attempt) =>
    ["select 1", "select 2"].flatMap((current) => [
      { type: "done" as const, attempt, current, result: OK },
      { type: "done" as const, attempt, current, result: BAD },
    ])
  ),
  { type: "edit", text: "select 1" },
  { type: "edit", text: "select 2" },
];

const walk = walkMachine(formatMachine, { events: EVENTS });

describe("formatMachine graph walk (03-9)", () => {
  test("reaches idle, formatting and failed", () => {
    expect(new Set(walk.states.map((s) => s.value))).toEqual(new Set(FORMAT_STATES));
  });

  test("a result is applied exactly when it's its own run's, ok, and the text is still the one sent", () => {
    for (const edge of walk.edges) {
      const applied = edge.actions.length > 0;
      const { event, state } = edge;

      const own =
        state.value === "formatting" &&
        event.type === "done" &&
        event.attempt === state.context.attempt &&
        event.current === state.context.from &&
        event.result.ok;

      expect(applied).toBe(own);
    }
  });

  test("a problem shows exactly after its own run failed on unchanged text, until the text changes", () => {
    for (const edge of walk.edges.filter((e) => e.nextState.value === "failed")) {
      const { event, state } = edge;

      if (state.value === "failed") {
        expect(event.type === "edit" ? event.text : state.context.from).toBe(state.context.from);
        continue;
      }

      expect(
        event.type === "done" && !event.result.ok && event.current === state.context.from
      ).toBe(true);
    }

    for (const { event, state, nextState } of walk.edges)
      if (state.value === "failed" && event.type === "edit")
        expect(nextState.value).toBe(event.text === state.context.from ? "failed" : "idle");
  });

  test("a second Format while one runs is ignored", () => {
    for (const edge of walk.edges.filter(
      (e) => e.state.value === "formatting" && e.event.type === "format"
    ))
      expect(edge.nextState).toBe(edge.state);
  });
});

test("a formatter that throws leaves the tab saying why, never formatting for good (03-9)", async () => {
  const applied: Array<string> = [];

  await formatTab(
    "k-throws",
    "select )",
    () => Promise.reject(new Error("the formatter crashed")),
    () => "select )",
    (text) => applied.push(text)
  );

  const snapshot = formats.get("k-throws");

  expect(snapshot.value).toBe("failed");
  expect(snapshot.context.problem).toContain("the formatter crashed");
  expect(applied).toEqual([]);
});
