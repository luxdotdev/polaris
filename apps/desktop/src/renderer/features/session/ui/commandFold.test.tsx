/** When a finished command folds (11-7): every reachable state of the fold, and the row. */
import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { walkMachine } from "@polaris/view-state/testing";
import { afterEach, expect, jest, test } from "bun:test";
import { clearCollapseChoices, COLLAPSE_DELAY_MS } from "../model/collapse.ts";
import type { ItemView } from "../model/items.ts";
import { Command } from "./command.tsx";
import { clearFolds, type FoldEvent, foldMachine, foldOf, type FoldState } from "./commandFold.ts";

afterEach(() => {
  cleanup();
  jest.useRealTimers();
  clearFolds();
  clearCollapseChoices();
});

const EVENTS: ReadonlyArray<FoldEvent> = [
  { type: "seen", done: false, at: 0 },
  { type: "seen", done: true, at: 0 },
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

test("a fold is due the delay after it was seen done, from the moment it starts finishing", () => {
  for (const { value, context } of walk.states) {
    const waiting = value === "finishing" || value === "held";
    const before = value === "unseen" || value === "running";

    if (waiting || before)
      expect([value, context.due]).toEqual([value, waiting ? COLLAPSE_DELAY_MS : null]);
  }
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

const RUNNING = { live: true, exitCode: null, status: "running" } as const;

/** A command shown running, then seen finishing at the fake clock's now. */
const finishing = (id: string) => {
  jest.useFakeTimers({ now: 1_000_000 });
  const row = render(<Command item={item({ id, ...RUNNING })} hue="codex" />);

  row.rerender(<Command item={item({ id })} hue="codex" />);

  return row;
};

const folded = () => screen.getByTestId("command").dataset.folded === "";

const wait = (ms: number) =>
  act(() => {
    jest.advanceTimersByTime(ms);
  });

test("a command seen finishing folds once the delay passes with the pointer away", () => {
  finishing("cmd-delay");
  wait(COLLAPSE_DELAY_MS - 1);
  expect(folded()).toBe(false);
  wait(1);

  expect(folded()).toBe(true);
});

test("the delay passing under the pointer keeps it open until the pointer leaves", () => {
  finishing("cmd-hover");
  fireEvent.pointerEnter(screen.getByTestId("command"));
  wait(COLLAPSE_DELAY_MS);
  expect(folded()).toBe(false);
  fireEvent.pointerLeave(screen.getByTestId("command"));

  expect(folded()).toBe(true);
});

test("a row unmounted under the pointer, shown again, folds after its delay, never held for good", () => {
  finishing("cmd-away");
  fireEvent.pointerEnter(screen.getByTestId("command"));
  cleanup();
  // The pointer can't be over a row that isn't there.
  expect(foldOf("cmd-away").hovered).toBe(false);
  render(<Command item={item({ id: "cmd-away" })} hue="codex" />);
  wait(COLLAPSE_DELAY_MS);

  expect([foldOf("cmd-away").state, folded()]).toEqual(["settled", true]);
});

test("a row scrolled out and back keeps its deadline: the delay doesn't start over", () => {
  finishing("cmd-scroll");
  wait(COLLAPSE_DELAY_MS - 500);
  cleanup();
  render(<Command item={item({ id: "cmd-scroll" })} hue="codex" />);
  wait(500);

  expect(folded()).toBe(true);
});
