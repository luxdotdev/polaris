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

describe("SettingsConfirmRow: where focus goes (21-2)", () => {
  test("asking holds Cancel; Cancel gives focus back to the action", () => {
    render(row(() => {}));

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Delete" }));
  });

  test("esc gives focus back to the action too", () => {
    render(row(() => {}));

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.keyDown(screen.getByRole("button", { name: "Cancel" }), { key: "Escape" });

    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Delete" }));
  });

  test("Confirm doesn't pull focus back to the action", () => {
    const onConfirm = mock(() => {});
    render(row(onConfirm));

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete lesson" }));

    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(document.activeElement).not.toBe(screen.getByRole("button", { name: "Delete" }));
  });

  test("a reason that closes an open confirm doesn't pull focus to the action", () => {
    const { rerender } = render(row(() => {}));

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    rerender(row(() => {}, "Read only on this host"));
    rerender(row(() => {}));

    expect(document.activeElement).not.toBe(screen.getByRole("button", { name: "Delete" }));
  });

  test("a reason after Cancel doesn't pull focus back to the action again", () => {
    const { rerender } = render(row(() => {}));

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    screen.getByRole("button", { name: "Delete" }).blur();
    rerender(row(() => {}, "Read only on this host"));
    rerender(row(() => {}));

    expect(document.activeElement).not.toBe(screen.getByRole("button", { name: "Delete" }));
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
  test("reaches exactly resting, resting disabled, asking, and back with focus", () => {
    const seen = walk.states.map(
      (s) => `${String(s.value)}/${s.context.disabled}/${s.context.returnFocus}`
    );

    expect(seen.toSorted()).toEqual([
      "asking/false/false",
      "resting/false/false",
      "resting/false/true",
      "resting/true/false",
    ]);
  });

  test("a disabled reason from any state rests the row, disabled, with no focus to give back", () => {
    for (const state of walk.states) {
      const { snapshot } = confirmStep(state, { type: "reason", disabled: true });

      expect(`${String(snapshot.value)}/${snapshot.context.disabled}`).toBe("resting/true");
      expect(snapshot.context.returnFocus).toBe(false);
    }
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
