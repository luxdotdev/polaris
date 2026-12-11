import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { ComposerSend, composerSendOf, SelectionStep, selectionStepOf } from "./composer.ts";

const SELECTION = {
  phase: ["closed", "writing", "sending"] as const,
  empty: [false, true],
  selection: ["none", "same", "other"] as const,
};

test("a new selection moves the composer exactly while it writes or is closed", () => {
  forEveryCombination(SELECTION, (input) =>
    expect(SelectionStep.$is("Open")(selectionStepOf(input))).toBe(
      input.selection === "other" && input.phase !== "sending"
    )
  );
});

test("letting go of the lines closes exactly an empty composer that isn't sending", () => {
  forEveryCombination(SELECTION, (input) =>
    expect(SelectionStep.$is("Close")(selectionStepOf(input))).toBe(
      input.selection === "none" && input.phase === "writing" && input.empty
    )
  );
});

test("an open composer whose lines the diff let go or moved off always gets them back, unless it closes or follows", () => {
  forEveryCombination(SELECTION, (input) => {
    const step = selectionStepOf(input);

    expect(SelectionStep.$is("Retint")(step)).toBe(
      input.phase !== "closed" &&
        input.selection !== "same" &&
        !SelectionStep.$is("Open")(step) &&
        !SelectionStep.$is("Close")(step)
    );
  });
});

test("a comment can go exactly when it has text, isn't sending, and a pull request's detail is in", () => {
  forEveryCombination(
    {
      kind: ["pull", "session"] as const,
      pull: ["loading", "failed", "ready"] as const,
      sending: [false, true],
      empty: [false, true],
    },
    (input) => {
      const send = composerSendOf(input);

      expect(ComposerSend.$is("Ready")(send)).toBe(
        !input.empty && !input.sending && (input.kind === "session" || input.pull === "ready")
      );
      expect(ComposerSend.$is("Unavailable")(send)).toBe(
        !input.sending && input.kind === "pull" && input.pull !== "ready"
      );
    }
  );
});
