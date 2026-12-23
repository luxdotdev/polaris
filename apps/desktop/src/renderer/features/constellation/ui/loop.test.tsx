import "../../../test/dom.testing.ts";
import { ConstellationId, constellationSummaryOf, VulnerabilityId } from "@polaris/protocol";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { asPlain } from "../../../store/plain.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import {
  buildRail,
  type ConstellationRecord,
  DEFAULT_RAIL,
  type ParentRow,
  plainFacts,
  type RailRow,
} from "../model/index.ts";
import { c1Record } from "../preview/graph.ts";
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
        leftOut: { bySeverity: [{ severity: "low" as const, count: 11 }], unknown: 0 },
      },
    },
  };
};

/** The exited Loop's row in an app that knows these Constellations by name. */
const mountExited = (names: ReadonlyArray<readonly [id: string, name: string]>) =>
  mountListed(listedOf(names)).block;

const listedOf = (names: ReadonlyArray<readonly [id: string, name: string]>) => {
  const records = names.map(([id, name]) => c1Record({ id: ConstellationId.make(id), name }));

  return new Map(records.map((r) => [r.constellation.id, constellationSummaryOf(r.constellation)]));
};

type Listed = AppState["constellations"][string]["listed"];

const mountListed = (listed: Listed) => {
  const store = createStore<AppState>(() => ({
    ...initialState,
    constellations: {
      local: {
        listed,
        byId: new Map(),
      },
    },
  }));

  render(
    <AppProvider
      value={{
        connection: {
          store,
          openSession: () => () => undefined,
          setDensity: () => undefined,
          setAppearance: () => undefined,
        },
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <Harness record={loopExitedRecord()} ended={[]} />
    </AppProvider>
  );

  return { store, block: screen.getByTestId("loop-lead-dismissed") };
};

test("a dismissal by another Constellation's lead says whose, and a cut list its Severities (ENG-1641)", () => {
  const block = mountExited([["c-billing", "Billing audit"]]);

  expect(block.textContent).toContain("Dismissed by leads · 10");
  expect(screen.getAllByText(/by the lead of/).map((e) => e.textContent)).toEqual([
    "· by the lead of Billing audit",
  ]);
  expect(screen.getByTestId("loop-lead-dismissed-more").textContent).toBe(
    "and 7 more3 Medium4 Low· the full list is in Vulnerabilities"
  );
});

test("a dismissal by a Constellation this Client doesn't list still isn't the lead's own", () => {
  expect(mountExited([]).textContent).toContain("by another constellation's lead");
});

/** A listing that counts every walk over it; a lookup by id isn't one. */
class CountedMap<K, V> extends Map<K, V> {
  walks = 0;

  override values() {
    this.walks += 1;

    return super.values();
  }

  override entries() {
    this.walks += 1;

    return super.entries();
  }

  override [Symbol.iterator]() {
    return this.entries();
  }
}

test("naming whose dismissal it is walks no listing, on mount or on an app store update (ENG-1641)", () => {
  const listed = new CountedMap(listedOf([["c-billing", "Billing audit"]]));
  const { store, block } = mountListed(listed);

  act(() => store.setState({ hostsListed: true }));

  expect(block.textContent).toContain("by the lead of Billing audit");
  expect(listed.walks).toBe(0);
});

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
