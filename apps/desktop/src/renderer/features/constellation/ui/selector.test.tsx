import "../../../test/dom.testing.ts";
import { ConstellationId, constellationSummaryOf } from "@polaris/protocol";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { useLeadConstellation, useLedConstellations } from "../hooks.ts";
import type { ConstellationRecord } from "../model/index.ts";
import { c1Record, LEAD } from "../preview/graph.ts";
import {
  type Focus,
  leadKey,
  leadUi,
  patchLeadUi,
  showConstellation,
  useViewConstellation,
  viewConstellation,
} from "../state.ts";

const HOST = "local";

const KEY = leadKey(HOST, LEAD);

const record = (id: string, state: "running" | "completed", createdAt: string) =>
  c1Record({ id: ConstellationId.make(id), name: id, state, createdAt });

const listOf = (records: ReadonlyArray<ConstellationRecord>) => ({
  listed: new Map(
    records.map((r) => [r.constellation.id, constellationSummaryOf(r.constellation)])
  ),
  byId: new Map(records.map((r) => [r.constellation.id, r])),
});

/** The Lead's view as the tab wires it: the shown record, the view state kept with it, the pick. */
const Lead = () => {
  const shown = useLeadConstellation(HOST, LEAD);
  const led = useLedConstellations(HOST, LEAD);
  const id = shown?.constellation.id ?? "none";

  useViewConstellation(KEY, id);

  return (
    <>
      <span data-testid="shown">{id}</span>
      {led.map((c) => (
        <button
          key={c.id}
          data-testid={`pick-${c.id}`}
          aria-label={c.name}
          onClick={() =>
            showConstellation(
              KEY,
              c.id,
              led.map((l) => l.id)
            )
          }
        />
      ))}
    </>
  );
};

const mount = (records: ReadonlyArray<ConstellationRecord>) => {
  const store = createStore<AppState>(() => ({
    ...initialState,
    constellations: { [HOST]: listOf(records) },
  }));

  const view = render(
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
      <Lead />
    </AppProvider>
  );

  return {
    shown: () => view.getByTestId("shown").textContent,
    pick: (id: string) => {
      act(() => {
        fireEvent.click(view.getByTestId(`pick-${id}`));
      });
    },
    start: (next: ConstellationRecord) => {
      act(() => {
        store.setState({ constellations: { [HOST]: listOf([...records, next]) } });
      });
    },
  };
};

afterEach(() => {
  cleanup();
  patchLeadUi(KEY, () => ({
    shown: null,
    viewing: null,
    focus: null,
    selected: null,
    filter: "all",
    query: "",
  }));
});

const older = record("older", "completed", "2026-12-01T09:00:00.000Z");

const newer = record("newer", "running", "2026-12-05T09:00:00.000Z");

test("after a newer one takes over, picking the older one shows it again (ENG-1159)", () => {
  const lead = mount([older, record("first", "completed", "2026-11-01T09:00:00.000Z")]);

  lead.pick("first");
  expect(lead.shown()).toBe("first");

  lead.start(newer);
  expect(lead.shown()).toBe("newer");

  lead.pick("first");
  expect(lead.shown()).toBe("first");
});

test("whatever switches the tab, the focus and filter stay with the one they were set on", () => {
  const lead = mount([older]);

  act(() =>
    patchLeadUi(KEY, () => ({
      focus: { kind: "task", taskId: "B1" },
      filter: "needs-you",
      query: "gate",
    }))
  );

  lead.start(newer);
  expect(lead.shown()).toBe("newer");
  expect(leadUi(KEY)).toMatchObject({ focus: null, filter: "all", query: "" });
});

test.each<[string, Focus, Focus | null]>([
  [
    "one set on it",
    { kind: "task", taskId: "B1", constellationId: "first" },
    { kind: "task", taskId: "B1", constellationId: "first" },
  ],
  ["one set for whichever shows", { kind: "task", taskId: "B1" }, { kind: "task", taskId: "B1" }],
  ["not one set on another", { kind: "task", taskId: "B1", constellationId: "other" }, null],
])("the first Constellation seen keeps %s (02-5)", (_, focus, kept) => {
  patchLeadUi(KEY, () => ({ viewing: null, focus, selected: "task:B1" }));
  viewConstellation(KEY, "first");

  expect([leadUi(KEY).viewing, leadUi(KEY).focus, leadUi(KEY).selected]).toEqual([
    "first",
    kept,
    kept === null ? null : "task:B1",
  ]);
});
