import { describe, expect, test } from "bun:test";
import { forEveryCombination } from "@polaris/view-state/testing";
import { summaryCaption } from "../copy.ts";
import type { DiffFileInput } from "../diffRows.ts";
import { parsePatch } from "../patch.ts";
import { finding, group, summary, walkthrough, withWalkthrough } from "../review.testing.ts";
import {
  DiffView,
  diffOf,
  diffSectionOf,
  type OverlayState,
  overlayOf,
  SheetView,
  walkthroughRun,
} from "./body.ts";

const fileNamed = (name: string): DiffFileInput => {
  const [diff] = parsePatch(`diff --git a/${name} b/${name}
--- a/${name}
+++ b/${name}
@@ -1 +1,2 @@
 x
+y
`);

  if (diff === undefined) throw new Error("the patch has no file");

  return { diff, added: 1, removed: 0 };
};

const DIFFS = {
  working: diffOf({
    working: true,
    diff: { kind: "ready", value: { files: [fileNamed("a.ts")], others: null } },
  }),
  loading: diffOf({ working: false, diff: { kind: "loading" } }),
  failed: diffOf({ working: false, diff: { kind: "failed", message: "git broke" } }),
  empty: diffOf({ working: false, diff: { kind: "ready", value: { files: [], others: null } } }),
  both: diffOf({
    working: false,
    diff: { kind: "ready", value: { files: [fileNamed("a.ts"), fileNamed("b.ts")], others: null } },
  }),
  onlyB: diffOf({
    working: false,
    diff: { kind: "ready", value: { files: [fileNamed("b.ts")], others: null } },
  }),
};

type DiffName = keyof typeof DIFFS;

const DIFF_NAMES: ReadonlyArray<DiffName> = [
  "working",
  "loading",
  "failed",
  "empty",
  "both",
  "onlyB",
];

const loaded = (name: DiffName) => name === "empty" || name === "both" || name === "onlyB";

describe("a Review's diff (19-2)", () => {
  test("counts show exactly when the diff has loaded, and a line says why exactly when it hasn't", () => {
    forEveryCombination({ diff: DIFF_NAMES }, ({ diff }) => {
      const section = diffSectionOf(DIFFS[diff]);

      expect(section.counts !== null).toBe(loaded(diff));
      expect(section.problem !== null).toBe(!loaded(diff));
    });
  });

  test("the caption never counts the files of a diff that hasn't loaded", () => {
    forEveryCombination(
      {
        diff: DIFF_NAMES,
        summary: [null, summary("running"), summary("completed"), summary("failed")],
      },
      ({ diff, summary: s }) => {
        const caption = summaryCaption(s, diffSectionOf(DIFFS[diff]).counts?.files ?? null, 0);

        expect(/\d+ files?\b/.test(caption)).toBe(loaded(diff) && s?.status !== "failed");
      }
    );
  });
});

const f1 = finding("f-1", "high");

const RAN_AT = "2026-10-27T10:00:30.000Z";

const SUMMARIES = {
  none: null,
  ready: withWalkthrough(walkthrough("ready", [group("a")], RAN_AT), summary("completed", [f1])),
  /** The walkthrough running again: no groups for now. */
  writing: withWalkthrough(walkthrough("writing", [], RAN_AT), summary("completed", [f1])),
  /** A later run, ready again. */
  rerun: withWalkthrough(
    walkthrough("ready", [group("a")], "2026-10-27T11:00:00.000Z"),
    summary("completed")
  ),
};

type SummaryName = keyof typeof SUMMARIES;

const SUMMARY_NAMES: ReadonlyArray<SummaryName> = ["none", "ready", "writing", "rerun"];

const RUN = walkthroughRun(SUMMARIES.ready) ?? "";

const SHEETS: ReadonlyArray<OverlayState["sheet"]> = [
  { kind: "none" },
  { kind: "ask", findingId: "f-1" },
  { kind: "walkthrough", run: RUN },
];

describe("what is open over a Review (19-2)", () => {
  test("each overlay shows exactly when what it is about is loaded now", () => {
    forEveryCombination(
      {
        file: [null, "a.ts"],
        diff: DIFF_NAMES,
        sheet: SHEETS,
        summary: SUMMARY_NAMES,
        confirming: [false, true],
      },
      ({ file, diff, sheet, summary: s, confirming }) => {
        const view = overlayOf({
          state: { file, sheet },
          diff: DIFFS[diff],
          summary: SUMMARIES[s],
          confirming,
        });

        const files = DiffView.$is("Files")(DIFFS[diff]) ? DIFFS[diff].files : [];

        const loaded = file !== null && files.some((f) => f.diff.name === file);
        const covered = confirming || SheetView.$is("Walkthrough")(view.sheet);

        // One overlay at a time: only the ask sheet may stand over the file screen.
        expect(view.file !== null).toBe(loaded && !covered);

        if (view.file !== null) expect(files[view.file]?.diff.name).toBe(file ?? "");

        const hasF1 = SUMMARIES[s]?.findings.some((f) => f.id === "f-1") === true;

        expect(SheetView.$is("Ask")(view.sheet)).toBe(!confirming && sheet.kind === "ask" && hasF1);
        expect(SheetView.$is("Walkthrough")(view.sheet)).toBe(
          !confirming && sheet.kind === "walkthrough" && s === "ready"
        );
      }
    );
  });

  test("the ask sheet shows the finding as the summary has it now", () => {
    const resolved = finding("f-1", "high", { status: "resolved" });

    const view = overlayOf({
      state: { file: null, sheet: { kind: "ask", findingId: "f-1" } },
      diff: DIFFS.loading,
      summary: summary("completed", [resolved]),
      confirming: false,
    });

    expect(view.sheet).toEqual(SheetView.Ask({ finding: resolved }));
  });
});
