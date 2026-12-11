import "../../../test/dom.testing.ts";
import { VulnerabilityId } from "@polaris/protocol";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { buildRail, DEFAULT_RAIL, plainFacts, type ParentRow } from "../model/index.ts";
import { loopExitedRecord } from "../preview/loops.ts";
import { LoopRowView } from "./loop.tsx";

afterEach(cleanup);

const noop = () => undefined;

const exitedRow = () => {
  const row = buildRail(loopExitedRecord(), plainFacts(), DEFAULT_RAIL).rows.find(
    (r): r is ParentRow => r.kind === "parent" && r.loop != null
  );

  if (row?.loop == null) throw new Error("the fixture has a Loop row");

  return {
    ...row,
    loop: {
      ...row.loop,
      leadDismissed: {
        entries: [
          {
            id: VulnerabilityId.make("V-13"),
            severity: "medium" as const,
            reason: "False positive",
            note: "The refresh handler logs only the token's hash.",
            reopened: false,
          },
        ],
        more: 11,
      },
    },
  };
};

/** The lane a header line starts in: its row's first child, the spacer under the Task id. */
const laneOf = (el: Element) => {
  const row = el.parentElement?.parentElement;

  return row?.firstElementChild;
};

test("the lead's dismissals sit in the reading's lane, with tabular counts", () => {
  render(
    <LoopRowView
      row={exitedRow()}
      on={{ onToggleGroup: noop, onRound: noop, onLoop: noop }}
      step={0}
      tally={null}
    />
  );

  const block = screen.getByTestId("loop-lead-dismissed");
  const reading = screen.getByTestId("loop-reading");

  // Same lane spacer as the reading's line, not flush left under the Task id column.
  expect(block.parentElement?.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
  expect(block.parentElement?.firstElementChild?.className).toBe(laneOf(reading)?.className);
  expect(screen.getByTestId("loop-lead-dismissed-count").textContent).toBe("12");
  expect(screen.getByTestId("loop-lead-dismissed-count").classList.contains("tabular")).toBe(true);
});
