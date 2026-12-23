import { expect, test } from "bun:test";
import { RiskSummaryId } from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import { createElement } from "react";
import { expand, mockNative, press, texts } from "../../settings/telemetry/render.testing.ts";
import { ReviewShown, type ReviewShownInput, reviewShownOf } from "./reviewShown.ts";

mockNative();

const { ReviewGate } = await import("./ReviewGate.tsx");

const summaryId = RiskSummaryId.make("rs-1");

const held = { summaryId };

test("the Review tab shows each state exactly when its inputs say so (ENG-1680)", () => {
  forEveryCombination(
    {
      folded: [true, false],
      turnId: ["t-1", null],
      read: ["pending", "none", held],
      started: ["t-1", "t-0", null],
      connection: ["connected", "reconnecting", "offline", "needs-attention"],
    },
    (input) => {
      const shown = reviewShownOf({ ...input, hostName: "vega-studio" });
      const startedHere = input.turnId !== null && input.started === input.turnId;
      const found = input.turnId !== null && !startedHere && input.read === held;
      const open = startedHere || found;
      const away = input.connection !== "connected";
      const noTurn = input.folded && input.turnId === null;

      expect(ReviewShown.$is("Review")(shown)).toBe(open);
      expect(ReviewShown.$is("NoTurn")(shown)).toBe(noTurn);
      expect(ReviewShown.$is("Away")(shown)).toBe(!open && !noTurn && away);
      expect(ReviewShown.$is("Unreviewed")(shown)).toBe(
        !open && !away && input.folded && input.turnId !== null && input.read === "none"
      );

      // Only a review the user started here may run one; any other follows the Host's.
      if (ReviewShown.$is("Review")(shown))
        expect(shown.summaryId).toBe(startedHere ? null : summaryId);
    }
  );
});

const rendered = (input: Partial<ReviewShownInput>, started: Array<string> = []) =>
  expand(
    createElement(ReviewGate, {
      folded: true,
      turnId: "t-1",
      read: "none",
      started: null,
      connection: "connected",
      hostName: "vega-studio",
      ...input,
      onStart: (turnId) => started.push(turnId),
      review: () => createElement("Text", null, "the review"),
    })
  );

test("a turn already reviewed shows its review in the pane; another waits for Review turn", () => {
  expect(texts(rendered({ read: { summaryId } }))).toEqual(["the review"]);

  const started: Array<string> = [];
  const unreviewed = rendered({}, started);
  expect(texts(unreviewed)).not.toContain("the review");
  press(unreviewed, "Review turn");
  expect(started).toEqual(["t-1"]);
  expect(texts(rendered({ started: "t-1" }))).toEqual(["the review"]);
});
