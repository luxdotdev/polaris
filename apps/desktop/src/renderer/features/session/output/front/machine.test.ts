import { describe, expect, test } from "bun:test";
import { type ActorLogic, initialTransition, transition } from "xstate";
import { adjacencyMapToArray, getAdjacencyMap } from "xstate/graph";
import {
  type AgentTool,
  FRONT_TABS,
  type FrontEvent,
  frontMachine,
  type FrontSnapshot,
  shownTab,
} from "./machine.ts";

const TOOLS: ReadonlyArray<AgentTool> = ["browser", "simulator"];

const EVENTS: ReadonlyArray<FrontEvent> = [
  ...FRONT_TABS.map((tab): FrontEvent => ({ type: "pick", tab })),
  { type: "subagent.show", id: "s1", follow: true, report: false },
  { type: "subagent.show", id: "s2", follow: false, report: true },
  { type: "subagent.close" },
  { type: "subagent.preview", id: "s3" },
  { type: "subagent.preview", id: null },
  { type: "subagent.reportShown" },
  ...TOOLS.flatMap((tool) =>
    [false, true].flatMap((panelOpen) =>
      [false, true].map((heldClosed): FrontEvent => ({
        type: "agent.opened",
        tool,
        panelOpen,
        heldClosed,
      }))
    )
  ),
];

const serialize = (s: FrontSnapshot) => JSON.stringify([s.value, s.context]);

/** Every reachable snapshot and what every event does to it: the whole machine. */
const INITIAL = initialTransition(frontMachine)[0];

/** The machine as plain logic for `xstate/graph`, stepping through `transition`. */
const logic: ActorLogic<FrontSnapshot, FrontEvent> = {
  transition: (snapshot, event) => [transition(frontMachine, snapshot, event)[0], []],
  initialTransition: () => [INITIAL, []],
  getInitialSnapshot: () => INITIAL,
  getPersistedSnapshot: (snapshot) => snapshot,
};

const edges = adjacencyMapToArray(
  getAdjacencyMap(logic, { events: [...EVENTS], serializeState: serialize })
);

const effects = (snapshot: FrontSnapshot, event: FrontEvent) =>
  transition(frontMachine, snapshot, event)[1].flatMap((a) =>
    a.kind === "emit" ? [a.event.type] : []
  );

describe("Output's front-tab machine, over every reachable state", () => {
  test("it reaches every tab, each with and without a Subagent over it", () => {
    const states = new Set(edges.map((e) => serialize(e.nextState)));
    const tabs = new Set(edges.map((e) => e.nextState.value));

    expect([tabs.size, states.size >= FRONT_TABS.length * 2]).toEqual([FRONT_TABS.length, true]);
  });

  test("a pick shows that tab alone: it closes a Subagent over it", () => {
    for (const { event, nextState } of edges.filter((e) => e.event.type === "pick"))
      expect([nextState.value, nextState.context.subagent, nextState.context.preview]).toEqual([
        event.type === "pick" ? event.tab : null,
        null,
        null,
      ]);
  });

  test("a Subagent opens and closes over the tab without changing it", () => {
    for (const { state, event, nextState } of edges.filter((e) =>
      e.event.type.startsWith("subagent.")
    )) {
      expect(nextState.value).toBe(state.value);

      if (event.type === "subagent.close") expect(nextState.context.subagent).toBeNull();

      if (event.type === "subagent.show") expect(nextState.context.preview).toBeNull();

      if (event.type === "subagent.preview") expect(nextState.context.preview).toBe(event.id);
    }
  });

  test("an agent's tool: shown stays, Output elsewhere or held closed dots, closed opens it", () => {
    for (const { state, event, nextState } of edges.filter(
      (e) => e.event.type === "agent.opened"
    )) {
      if (event.type !== "agent.opened") continue;

      const shown =
        state.value === event.tool &&
        state.context.subagent === null &&
        state.context.preview === null;

      const expected =
        event.panelOpen && shown
          ? { value: state.value, effects: [] }
          : event.panelOpen || event.heldClosed
            ? { value: state.value, effects: ["dot"] }
            : { value: event.tool, effects: ["offer"] };

      expect({ value: nextState.value, effects: effects(state, event) }).toEqual(expected);
    }
  });
});

describe("the tab on screen", () => {
  const all = { lead: true, data: true, traces: true, simulator: true };
  const none = { lead: false, data: false, traces: false, simulator: false };

  test("home is a Lead's Constellation, and Changes for any other session", () => {
    expect([shownTab("home", all), shownTab("home", none)]).toEqual(["constellation", "changes"]);
  });

  test("a tab that can't show now falls back to home, and returns once it can", () => {
    const pickedData = transition(frontMachine, INITIAL, {
      type: "pick",
      tab: "data",
    })[0];

    expect([shownTab(pickedData.value, none), shownTab(pickedData.value, all)]).toEqual([
      "changes",
      "data",
    ]);
  });

  test("a Lead's tabs never show for another session", () => {
    expect([shownTab("constellation", none), shownTab("logbook", none)]).toEqual([
      "changes",
      "changes",
    ]);
  });
});
