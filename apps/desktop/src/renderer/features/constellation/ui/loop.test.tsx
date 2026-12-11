import "../../../test/dom.testing.ts";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { asPlain } from "../../../store/plain.ts";
import { buildRail, type ConstellationRecord, plainFacts, type RailRow } from "../model/index.ts";
import { loopCappedRecord } from "../preview/loops.ts";
import { patchLeadUi, useLeadUi } from "../state.ts";
import { type LoopHandlers, LoopRowView } from "./loop.tsx";

const KEY = "loop-test";

afterEach(() => {
  cleanup();
  patchLeadUi(KEY, () => ({ endConfirm: null }));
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
