import { SessionState, TurnStatus } from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { ComposerEscape, escapeOf } from "./composerKeys.ts";

test("11-2: esc stops only a working Turn of a working session, never one waiting on you", () => {
  forEveryCombination(
    { lastTurn: [null, ...TurnStatus.literals], state: SessionState.literals },
    (input) => {
      const stops = ComposerEscape.$is("Stop")(escapeOf(input));

      if (input.lastTurn !== "working") expect(stops).toBe(false);

      if (input.state !== "working") expect(stops).toBe(false);

      if (input.lastTurn === "working" && input.state === "working") expect(stops).toBe(true);
    }
  );
});
