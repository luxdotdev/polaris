import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { CommitNote, commitViewOf } from "./commitBox.ts";
import type { Suggestion } from "./suggest.ts";

const SUGGESTIONS: ReadonlyArray<Suggestion> = [
  { kind: "idle" },
  { kind: "writing", startedAt: 1, before: "", model: "m" },
  { kind: "replaced", before: "old" },
  { kind: "failed", reason: "unavailable", message: "no model" },
];

test("the Commit box's parts agree, and one note shows at a time (04-8)", () => {
  forEveryCombination(
    {
      message: ["", "Fix"],
      staged: [0, 2],
      unstaged: [0, 1],
      run: ["idle", "running", "failed"],
      suggestion: SUGGESTIONS,
      unsaved: [false, true],
    },
    (input) => {
      const view = commitViewOf(input);
      const running = input.run === "running";
      const writing = input.suggestion.kind === "writing";

      expect(view.clean).toBe(input.staged === 0 && input.unstaged === 0 && !running);
      expect(view.canCommit).toBe(input.staged > 0 && input.message !== "" && !running && !writing);

      // Write a message waits on the same run the Commit button does.
      if (running) expect(view.writeBlocked).not.toBeNull();

      expect(CommitNote.$is("CommitFailed")(view.note)).toBe(input.run === "failed");
      expect(CommitNote.$is("WriteFailed")(view.note)).toBe(
        input.run === "idle" && input.suggestion.kind === "failed"
      );
      expect(CommitNote.$is("Unsaved")(view.note)).toBe(
        input.run === "idle" && input.suggestion.kind !== "failed" && input.unsaved
      );
    }
  );
});
