import { describe, expect, test } from "bun:test";
import { galleryConstellation, NOW, projection, source, task } from "./fixtures.testing.ts";
import { detentHeights } from "../../sheet/detents.ts";
import { leadLine, leadProgress, TASKS_SHEET_DETENTS, tasksSummary } from "./subtitle.ts";

const lead = { sessionId: "lead", hostId: "mac" };

describe("a folded Lead thread's subtitle (MR-2a)", () => {
  test("counts accepted Tasks of the ones that count, and the one claim handed to you", () => {
    // MX-W's dataset: 12 Tasks, 5 accepted, 2 working, B3's claim handed up.
    const header = galleryConstellation("header", lead, NOW);

    expect(leadProgress(header, NOW)).toMatchObject({
      name: "Polaris planning",
      progress: "5/12",
      working: 2,
      needsYou: 1,
    });
  });

  test("with nothing handed up, nothing needs you", () => {
    const quiet = source(
      [task("A1"), task("A2")],
      [projection("A1", "done", "A1-a1"), projection("A2", "waiting", null)]
    );

    expect(leadProgress(quiet, NOW)).toMatchObject({ progress: "1/2", working: 0, needsYou: 0 });
  });
});

describe("a reconnecting Lead's subtitle (MX-AV)", () => {
  const progress = leadProgress(galleryConstellation("header", lead, NOW), NOW);

  test("says and announces when the counts were last known, never Working alone", () => {
    const line = leadLine({ state: "Working", rest: "", asOf: "11:42" }, progress);

    expect(line.asOf).toBe("as of 11:42");
    expect(line.label).toBe(
      "Working, as of 11:42. Polaris planning, 5 of 12 accepted, 1 needs you. Tasks"
    );
  });

  test("live, it says the state alone", () => {
    const line = leadLine({ state: "Working", rest: "turn 3", asOf: null }, progress);

    expect(line.asOf).toBeNull();
    expect(line.label).toBe("Working. Polaris planning, 5 of 12 accepted, 1 needs you. Tasks");
  });
});

describe("the Tasks sheet's summary (MR-2b)", () => {
  test("accepted, working, then the stats chip", () => {
    const header = galleryConstellation("header", lead, NOW);

    expect(tasksSummary(leadProgress(header, NOW), "$4.82 · 1h 12m")).toBe(
      "5 of 12 accepted · 2 working · $4.82 · 1h 12m"
    );
  });

  test("leaves out working when none is", () => {
    expect(
      tasksSummary(
        { name: "x", progress: "3/3", accepted: 3, total: 3, working: 0, needsYou: 0 },
        "40m"
      )
    ).toBe("3 of 3 accepted · 40m");
  });
});

describe("the Tasks sheet's detents (MR-2b, MR-2c)", () => {
  // An iPhone Duo folded: 852pt tall with a 59pt status bar.
  const room = { height: 852, topInset: 59 };

  test("opens at medium, under the chart and first Tasks, and drags up to large", () => {
    const heights = detentHeights(TASKS_SHEET_DETENTS, room);

    // The sheet opens at the lowest detent; large stops under the status bar.
    expect(heights).toEqual([540, 783]);
  });
});
