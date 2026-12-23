import "../../../test/dom.testing.ts";
import { VulnerabilityId } from "@polaris/protocol";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { asPlain } from "../../../store/plain.ts";
import {
  buildRail,
  type ConstellationRecord,
  DEFAULT_RAIL,
  type ParentRow,
  plainFacts,
  type RailRow,
} from "../model/index.ts";
import { loopCappedRecord, loopExitedRecord } from "../preview/loops.ts";
import { patchLeadUi, useLeadUi } from "../state.ts";
import { type LoopHandlers, LoopRowView } from "./loop.tsx";
import { standInBridge } from "../../bridge.ts";
import { actAs, CLIENTS } from "../../../test/client.testing.ts";

const KEY = "loop-test";

afterEach(() => {
  cleanup();
  patchLeadUi(KEY, () => ({ endConfirm: null }));
  standInBridge(null);
});

const noop = () => undefined;

const loopRow = (record: ConstellationRecord, rounds = new Map<string, number>()) => {
  const row = buildRail(record, plainFacts({}), {
    folds: new Map(),
    filter: "all",
    query: "",
    rounds,
  }).rows.find(
    (r): r is Extract<RailRow, { kind: "parent" }> => r.kind === "parent" && r.loop !== null
  );

  if (row?.loop == null) throw new Error("no Loop row");

  return { ...row, loop: row.loop };
};

/** The capped Loop after the Lead raised its cap elsewhere: running again, its stop gone. */
const runningAgain = (): ConstellationRecord => {
  const record = loopCappedRecord();

  return {
    ...record,
    constellation: {
      ...record.constellation,
      loops: (record.constellation.loops ?? []).map((l) => ({
        ...asPlain(l),
        status: "running",
        cap: 6,
      })),
    },
  };
};

/** The row as the tab mounts it, the confirm kept outside the row as the tab's store keeps it. */
const Harness = ({
  record,
  rounds,
  ended,
}: {
  readonly record: ConstellationRecord;
  readonly rounds?: Map<string, number>;
  readonly ended: Array<string>;
}) => {
  const { endConfirm } = useLeadUi(KEY);

  const on: LoopHandlers = {
    onToggleGroup: noop,
    onRound: noop,
    onLoop: (taskId, action) => ended.push(`${taskId}:${action}`),
    endConfirm,
    onConfirmEnd: (confirm) => patchLeadUi(KEY, () => ({ endConfirm: confirm })),
  };

  return <LoopRowView row={loopRow(record, rounds)} on={on} step={12} tally={null} />;
};

test.each(CLIENTS)(
  "a capped Loop offers End and Raise cap only in the Desktop App (%s)",
  (client) => {
    actAs(client);
    render(<Harness record={loopCappedRecord()} ended={[]} />);

    for (const name of ["End loop", "Raise cap"])
      expect(screen.queryByRole("button", { name }) === null, name).toBe(client === "Web App");
  }
);

test("a confirm left open when the Loop runs again goes, and End can't be sent (02-7)", () => {
  const ended: Array<string> = [];
  const view = render(<Harness record={loopCappedRecord()} ended={ended} />);

  fireEvent.click(screen.getByRole("button", { name: "End loop" }));
  expect(screen.getByTestId("loop-end-confirm")).not.toBeNull();

  view.rerender(<Harness record={runningAgain()} ended={ended} />);

  expect(screen.queryByTestId("loop-end-confirm")).toBeNull();
  expect(screen.queryByRole("button", { name: "End loop" })).toBeNull();
  expect(ended).toEqual([]);
});

test("stepping to an earlier Round shows its span and Back, not the confirm (02-7)", () => {
  const ended: Array<string> = [];
  const view = render(<Harness record={loopCappedRecord()} ended={ended} />);

  fireEvent.click(screen.getByRole("button", { name: "End loop" }));
  view.rerender(
    <Harness record={loopCappedRecord()} rounds={new Map([["L1", 2]])} ended={ended} />
  );

  expect(screen.queryByTestId("loop-end-confirm")).toBeNull();
  expect(screen.getByRole("button", { name: "Back to round 5" })).not.toBeNull();
});

test("the confirm outlives its row: scrolled away and back, it still asks; End sends once (02-7)", () => {
  const ended: Array<string> = [];

  render(<Harness record={loopCappedRecord()} ended={ended} />).unmount();
  fireEvent.click(
    render(<Harness record={loopCappedRecord()} ended={ended} />).getByRole("button", {
      name: "End loop",
    })
  );
  cleanup();
  render(<Harness record={loopCappedRecord()} ended={ended} />);

  expect(screen.getByTestId("loop-end-confirm")).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "End loop" }));

  expect(ended).toEqual(["L1:end"]);
  expect(screen.queryByTestId("loop-end-confirm")).toBeNull();
});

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
      on={{
        onToggleGroup: noop,
        onRound: noop,
        onLoop: noop,
        endConfirm: null,
        onConfirmEnd: noop,
      }}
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
