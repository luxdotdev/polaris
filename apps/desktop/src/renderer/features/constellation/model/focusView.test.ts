import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { C1 } from "../../sessions/preview/fixtures.ts";
import type { Focus } from "../state.ts";
import { FocusView, focusViewOf, missingLine } from "./focusView.ts";
import type { SetupFact } from "./setup.ts";
import type { AttemptData, Handover, TaskData } from "./types.ts";

// SAFETY: C1 is a full Constellation fixture with Tasks and Attempts.
const TASK = C1.constellation.tasks[0] as TaskData;

// SAFETY: as above.
const ATTEMPT = C1.constellation.attempts[0] as AttemptData;

// SAFETY: focusViewOf only carries a setup or handover through, never reads it.
const SETUP = { failed: true } as SetupFact;

// SAFETY: as above.
const HANDOVER = { revision: 3 } as Handover;

const FOCI: ReadonlyArray<Focus | null> = [
  null,
  { kind: "task", taskId: "B1" },
  { kind: "task", taskId: "B1", constellationId: "c1" },
  { kind: "task", taskId: "B1", constellationId: "c2" },
  { kind: "handover", revision: 3, constellationId: "c1" },
  { kind: "handover", revision: 3, constellationId: "c2" },
];

test("each focus the Intent can't show says what is missing, and another Constellation's never lands (02-5)", () => {
  forEveryCombination(
    {
      focus: FOCI,
      task: [null, TASK],
      attempt: [null, ATTEMPT],
      setup: [null, SETUP],
      workerHost: [null, "studio"],
      handover: [null, HANDOVER],
    },
    (input) => {
      const view = focusViewOf({ ...input, shownId: "c1" });
      const focus = input.focus;
      const ours = focus !== null && (focus.constellationId ?? "c1") === "c1";

      expect(FocusView.$is("Lead")(view)).toBe(!ours);
      // A setup shows exactly for a found Task's focus with a newer setup.
      expect(FocusView.$is("Setup")(view)).toBe(
        ours && focus.kind === "task" && input.task !== null && input.setup !== null
      );
      expect(FocusView.$is("Worker")(view)).toBe(
        ours &&
          focus.kind === "task" &&
          input.task !== null &&
          input.setup === null &&
          input.attempt !== null &&
          input.workerHost !== null
      );
      // A missing focus always has its own line; a shown one never does.
      expect(missingLine(view) !== null).toBe(
        ours &&
          !FocusView.$is("Setup")(view) &&
          !FocusView.$is("Worker")(view) &&
          !FocusView.$is("Handover")(view)
      );
    }
  );
});
