import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { C1 } from "../../sessions/preview/fixtures.ts";
import type { Focus } from "../state.ts";
import {
  focusedRowKey,
  focusedTaskId,
  focusOnShown,
  FocusView,
  focusViewOf,
  missingLine,
} from "./focusView.ts";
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
      const task = ours && focus.kind === "task";
      const found = task && input.task !== null && input.setup === null;

      expect(FocusView.$is("NotInGraph")(view)).toBe(task && input.task === null);
      expect(FocusView.$is("NotStarted")(view)).toBe(found && input.attempt === null);
      expect(FocusView.$is("HostUnknown")(view)).toBe(
        found && input.attempt !== null && input.workerHost === null
      );
      expect(FocusView.$is("Handover")(view)).toBe(
        ours && focus.kind === "handover" && input.handover !== null
      );
      expect(FocusView.$is("HandoverMissing")(view)).toBe(
        ours && focus.kind === "handover" && input.handover === null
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

const B1 = { kind: "task", taskId: "B1", constellationId: "c1" } as const;

const H3 = { kind: "handover", revision: 3, constellationId: "c1" } as const;

const NONE = { task: null, attempt: null, setup: null, workerHost: null, handover: null };

test.each<[string, Parameters<typeof focusViewOf>[0], FocusView, string | null]>([
  [
    "a Task not in the graph",
    { ...NONE, focus: B1, shownId: "c1" },
    FocusView.NotInGraph({ taskId: "B1" }),
    "B1 isn't in this constellation",
  ],
  [
    "a Task no worker started",
    { ...NONE, focus: B1, shownId: "c1", task: TASK },
    FocusView.NotStarted({ taskId: "B1" }),
    "No worker has started this task yet",
  ],
  [
    "a worker on a Host this app doesn't know",
    { ...NONE, focus: B1, shownId: "c1", task: TASK, attempt: ATTEMPT },
    FocusView.HostUnknown({ taskId: "B1" }),
    "B1's worker runs on a host this app isn't connected to",
  ],
  [
    "a worker on a known Host",
    { ...NONE, focus: B1, shownId: "c1", task: TASK, attempt: ATTEMPT, workerHost: "studio" },
    FocusView.Worker({ task: TASK, attempt: ATTEMPT, workerHost: "studio" }),
    null,
  ],
  [
    "a setup newer than the Attempt",
    { ...NONE, focus: B1, shownId: "c1", task: TASK, attempt: ATTEMPT, setup: SETUP },
    FocusView.Setup({ task: TASK, setup: SETUP }),
    null,
  ],
  [
    "a handover not in the record",
    { ...NONE, focus: H3, shownId: "c1" },
    FocusView.HandoverMissing(),
    "This handover isn't in the constellation's record",
  ],
  [
    "a handover in the record",
    { ...NONE, focus: H3, shownId: "c1", handover: HANDOVER },
    FocusView.Handover({ handover: HANDOVER }),
    null,
  ],
  [
    "another Constellation's Task",
    { ...NONE, focus: B1, shownId: "c2", task: TASK },
    FocusView.Lead(),
    null,
  ],
])("%s: its view and the line it reads (02-5)", (_, input, view, line) => {
  const shown = focusViewOf(input);

  expect([shown, missingLine(shown)]).toEqual([view, line]);
});

test("a focus counts for the Constellation shown, or any while none shows yet (02-5)", () => {
  const anyOne = { kind: "task", taskId: "B1" } as const;

  const rows = [B1, H3, anyOne].flatMap((focus) =>
    ["c1", "c2", null].map((shown) => [
      focusOnShown(focus, shown) === focus,
      focusedRowKey(focus, shown),
      focusedTaskId(focus, shown),
    ])
  );

  expect(rows).toEqual([
    [true, "task:B1", "B1"],
    [false, null, null],
    [true, "task:B1", "B1"],
    [true, "handover:3", null],
    [false, null, null],
    [true, "handover:3", null],
    [true, "task:B1", "B1"],
    [true, "task:B1", "B1"],
    [true, "task:B1", "B1"],
  ]);
  expect(focusOnShown(null, "c1")).toBeNull();
});
