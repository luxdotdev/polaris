/** When a finished command folds (11-7): every reachable state of the fold, and the row. */
import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { walkMachine } from "@polaris/view-state/testing";
import { afterEach, expect, test } from "bun:test";
import type { ItemView } from "../model/items.ts";
import { Command } from "./command.tsx";
import { clearFolds, type FoldEvent, foldMachine, type FoldState } from "./commandFold.ts";

afterEach(() => {
  cleanup();
  clearFolds();
});

const EVENTS: ReadonlyArray<FoldEvent> = [
  { type: "seen", done: false },
  { type: "seen", done: true },
  { type: "elapsed" },
  { type: "enter" },
  { type: "leave" },
];

const walk = walkMachine(foldMachine, { events: EVENTS });

// SAFETY: the fold machine's states are exactly FoldState's members.
const stateOf = (snapshot: { readonly value: unknown }) => snapshot.value as FoldState;

test("the fold settles only once the delay passed with the pointer away, or done when first shown", () => {
  for (const { state, event, nextState } of walk.edges) {
    const from = stateOf(state);

    if (stateOf(nextState) !== "settled" || from === "settled") continue;
    const shownDone = from === "unseen" && event.type === "seen" && event.done;
    const timedOut = from === "finishing" && event.type === "elapsed" && !state.context.hovered;
    const left = from === "held" && event.type === "leave";

    expect({ from, event, ok: shownDone || timedOut || left }).toEqual({ from, event, ok: true });
  }
});

test("the delay passing under the pointer holds the fold open, named, until the pointer leaves", () => {
  const into = walk.edges.filter(
    ({ nextState, state }) => stateOf(nextState) === "held" && stateOf(state) !== "held"
  );

  expect(into.length).toBeGreaterThan(0);

  for (const { state, event } of into) {
    expect([stateOf(state), event.type, state.context.hovered]).toEqual([
      "finishing",
      "elapsed",
      true,
    ]);
  }
});

test("every state is reached, and settled is final", () => {
  expect(new Set(walk.states.map(stateOf))).toEqual(
    new Set(["unseen", "running", "finishing", "held", "settled"])
  );

  const leaving = walk.edges.filter(
    ({ state, nextState }) => stateOf(state) === "settled" && stateOf(nextState) !== "settled"
  );

  expect(leaving).toEqual([]);
});

const item = (patch: Partial<Extract<ItemView, { kind: "command" }>>) => ({
  kind: "command" as const,
  id: "cmd-fold",
  live: false,
  command: "bun test",
  output: "1 pass",
  exitCode: 0,
  status: "completed" as const,
  ...patch,
});

test("a command done when first shown is folded; one seen finishing stays open", () => {
  const view = render(<Command item={item({ id: "cmd-done" })} hue="codex" />);

  expect(screen.getByTestId("command").dataset.folded).toBe("");
  view.unmount();

  const live = render(
    <Command
      item={item({ id: "cmd-live", live: true, exitCode: null, status: "running" })}
      hue="codex"
    />
  );

  live.rerender(<Command item={item({ id: "cmd-live" })} hue="codex" />);
  expect(screen.getByTestId("command").dataset.folded).toBeUndefined();
  act(() => {
    fireEvent.pointerEnter(screen.getByTestId("command"));
  });
  expect(screen.queryByTestId("command-output")).not.toBeNull();
});
