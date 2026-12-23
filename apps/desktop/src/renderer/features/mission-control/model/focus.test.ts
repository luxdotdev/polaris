import { describe, expect, test } from "bun:test";
import { type FocusEvent, INITIAL_FOCUS, nextFocus } from "./focus.ts";

const run = (...events: Array<FocusEvent>) => events.reduce(nextFocus, INITIAL_FOCUS);

describe("pointer-moved focus rule", () => {
  test("a row opening under a still pointer does not take focus", () => {
    expect(
      run({ type: "items-changed", ids: ["a", "b"] }, { type: "hover", id: "b" }).focusedId
    ).toBe("a");

    // The pointer moved once and stopped; then rows update under it.
    const updated = run(
      { type: "items-changed", ids: ["a", "b"] },
      { type: "pointer-move" },
      { type: "items-changed", ids: ["a", "c"] },
      { type: "hover", id: "c" }
    );

    expect(updated.focusedId).toBe("a");
  });

  test("hover takes focus once the pointer moves", () => {
    const state = run(
      { type: "items-changed", ids: ["a", "b"] },
      { type: "pointer-move" },
      { type: "hover", id: "b" }
    );

    expect(state.focusedId).toBe("b");
  });

  test("after the keys move focus, the list scrolling under the pointer does not steal it", () => {
    const state = run(
      { type: "items-changed", ids: ["a", "b", "c"] },
      { type: "pointer-move" },
      { type: "key", id: "c" },
      { type: "scroll" },
      { type: "hover", id: "a" }
    );

    expect(state.focusedId).toBe("c");
  });

  test("the wheel scrolling rows under a hovering pointer needs a fresh move", () => {
    const state = run(
      { type: "items-changed", ids: ["a", "b"] },
      { type: "pointer-move" },
      { type: "hover", id: "a" },
      { type: "scroll" },
      { type: "hover", id: "b" }
    );

    expect(state.focusedId).toBe("a");
  });

  test("new results keep focus on a row still present, else move to the first", () => {
    const kept = run(
      { type: "items-changed", ids: ["a", "b"] },
      { type: "key", id: "b" },
      { type: "items-changed", ids: ["c", "b"] }
    );

    expect(kept.focusedId).toBe("b");
    expect(nextFocus(kept, { type: "items-changed", ids: ["x", "y"] }).focusedId).toBe("x");
    expect(nextFocus(kept, { type: "items-changed", ids: [] }).focusedId).toBeNull();
  });
});
