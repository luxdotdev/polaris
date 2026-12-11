import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, mock, test } from "bun:test";

import { walkMachine } from "@polaris/view-state/testing";

import { SettingsConfirmRow } from "./confirm";
import { type ConfirmEvent, confirmMachine, confirmStep } from "./confirmMachine";

afterEach(cleanup);

const row = (onConfirm: () => void, disabledReason?: string) => (
  <SettingsConfirmRow
    title="Lesson one"
    caption="Saved on this host"
    action="Delete"
    consequence="Deleting removes it for every agent."
    confirm="Delete lesson"
    onConfirm={onConfirm}
    {...(disabledReason === undefined ? {} : { disabledReason })}
  />
);

describe("SettingsConfirmRow: a reason arriving while it asks (21-2)", () => {
  test("closes the confirm, shows the reason and offers no confirming button", () => {
    const onConfirm = mock(() => {});
    const { rerender } = render(row(onConfirm));

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    rerender(row(onConfirm, "Read only on this host"));

    expect(screen.queryByRole("button", { name: "Delete lesson" })).toBeNull();
    expect(screen.queryByText(/Deleting removes it/)).toBeNull();
    expect(screen.getByText("Read only on this host")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Delete" })).toHaveProperty("disabled", true);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  test("once the reason clears the row rests; it never reopens the confirm by itself", () => {
    const onConfirm = mock(() => {});
    const { rerender } = render(row(onConfirm));

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    rerender(row(onConfirm, "Read only on this host"));
    rerender(row(onConfirm));

    expect(screen.queryByRole("button", { name: "Delete lesson" })).toBeNull();
    expect(screen.getByText("Saved on this host")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Delete" })).toHaveProperty("disabled", false);
  });
});

const EVENTS: ReadonlyArray<ConfirmEvent> = [
  { type: "ask" },
  { type: "cancel" },
  { type: "confirm" },
  { type: "reason", disabled: true },
  { type: "reason", disabled: false },
];

const walk = walkMachine(confirmMachine, { events: EVENTS });

describe("confirmMachine graph walk (21-2)", () => {
  test("reaches every intended state: resting, resting disabled, asking, and back with focus", () => {
    const seen = walk.states.map(
      (s) => `${String(s.value)}/${s.context.disabled}/${s.context.returnFocus}`
    );

    for (const want of [
      "resting/false/false",
      "resting/true/false",
      "asking/false/false",
      "resting/false/true",
    ])
      expect(seen).toContain(want);
  });

  test("it asks exactly when the row has no disabled reason", () => {
    for (const s of walk.states) if (s.value === "asking") expect(s.context.disabled).toBe(false);
  });

  test("the action runs only from Confirm while asking, and never once a reason arrived", () => {
    for (const { state, event } of walk.edges) {
      const { confirmed } = confirmStep(state, event);

      expect(confirmed).toBe(state.value === "asking" && event.type === "confirm");
    }
  });

  test("focus goes back to the action exactly after Cancel or esc", () => {
    for (const { state, event, nextState } of walk.edges) {
      if (state.value !== "asking" || nextState.value !== "resting") continue;
      expect(nextState.context.returnFocus).toBe(event.type === "cancel");
    }
  });
});
