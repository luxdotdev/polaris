import "../../../../test/dom.testing.ts";
import { TooltipProvider } from "@polaris/ui";
import { cleanup, createEvent, fireEvent, render, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import type { WellPart } from "../../../constellation/model/index.ts";
import type { RowHandlers } from "../../../constellation/ui/rows.tsx";
import { drillIn } from "../../constellation/index.ts";
import {
  fixtureLoop,
  fixtureRecord,
  fixtureSessions,
  LOOP_GROUP,
} from "../../constellation/fixture.ts";
import { drillIds } from "./drill.ts";
import { DrillFooter, DrillList } from "./DrillList.tsx";
import type { DrillView } from "./hooks.ts";

const screen = () => within(document.body);

afterEach(cleanup);

const noop = () => {};

const handlers: RowHandlers = {
  onToggleGroup: noop,
  onRound: noop,
  onLoop: noop,
  endConfirm: null,
  onConfirmEnd: noop,
  onFocus: noop,
  onReview: noop,
  onApprove: noop,
  onRetrySetup: noop,
  onStartWorker: noop,
  onProposal: noop,
  onHandover: noop,
  menu: () => null,
};

/** The 120-Task fixture with its Security sweep open and its Loop at its cap. */
const view = (): DrillView => {
  const record = fixtureRecord({ loops: [fixtureLoop({ status: "capped" })] });
  const tree = drillIn(record, fixtureSessions(), { folds: new Map([[LOOP_GROUP, true]]) });

  return { ...tree, focusIds: drillIds(tree.rows) };
};

const show = (drill: DrillView, focusedId: string | null = null) =>
  render(
    <TooltipProvider>
      <DrillList
        drill={drill}
        focusedId={focusedId}
        numbered={false}
        handlers={handlers}
        onHover={noop}
        onPick={noop}
        onPointerMove={noop}
        onScroll={noop}
      />
    </TooltipProvider>
  );

const rowOf = (key: string) => {
  const found = document.querySelector(`[data-row-id="${key}"]`);

  if (!(found instanceof HTMLElement)) throw new Error(`no row ${key}`);

  return found;
};

describe("the drill-in's list", () => {
  test("sets the id lane, so C9 and C10 start their titles at one place", () => {
    show(view());

    // The fixture's longest ids are three characters.
    expect(screen().getByRole("listbox").style.getPropertyValue("--id-lane")).toBe("3ch");
  });

  test("pressing a waiting line, or a row that takes no focus, keeps focus in the prompt", () => {
    const drill = view();
    const note = drill.rows.find((r) => r.kind === "note");

    if (note === undefined) throw new Error("fixture changed");
    show(drill);

    const pressed = [
      screen().getByRole("button", { name: /waiting · C1/ }),
      rowOf(note.key).firstElementChild,
    ].map((target) => {
      if (target === null) throw new Error("no row content");
      const press = createEvent.mouseDown(target, { button: 0 });

      fireEvent(target, press);

      return press.defaultPrevented;
    });

    expect(pressed).toEqual([true, true]);
  });

  test("a row in a Loop's well that takes no focus still draws the well", () => {
    const drill = view();
    const note = drill.rows.find((r) => r.kind === "note");
    const part = [...drill.wells.values()][0];

    if (note === undefined || part === undefined) throw new Error("fixture changed");
    const wells = new Map<string, WellPart>([...drill.wells, [note.key, part]]);

    show({ ...drill, wells });

    expect(rowOf(note.key).querySelector("[data-well]")).not.toBeNull();
  });

  test("a focused row in a Loop takes the tab's translucent fill, so its well shows through", () => {
    show(view(), "parent:L1");

    expect(rowOf("parent:L1").className).toContain("bg-fill-selected/60");
  });

  test("a capped Loop shows no End loop or Raise cap: they act only in the tab", () => {
    show(view());

    const names = screen()
      .getAllByRole("button")
      .map((b) => b.textContent);

    // Names, not nodes: a failure on a node prints the whole tree and hangs the run.
    expect(names).not.toContain("End loop");
    expect(names).not.toContain("Raise cap");
  });

  test("the footer inside a Lead drops the prefix hints, which don't apply there", () => {
    render(<DrillFooter kind="lead" />);

    expect(document.body.textContent).not.toContain("workspace");
    expect(document.body.textContent).toContain("back");
  });
});
