import { describe, expect, test } from "bun:test";
import { forEveryCombination, walkMachine } from "@polaris/view-state/testing";
import { initialTransition, transition } from "xstate";
import { commandApproval } from "../home/fixtures.testing.ts";
import { type ListEvent, listMachine, permissionFoldOf, stripViewOf } from "./pendingStrip.ts";

const REQUESTS = [
  commandApproval("s-1", "r1", "cargo build"),
  commandApproval("s-1", "r2", "cargo test"),
  commandApproval("s-1", "r3", "rm -rf target"),
];

const viewOf = (count: number, list: "one" | "all", workingSince: string | null = null) =>
  stripViewOf({
    requests: REQUESTS.slice(0, count),
    workingSince,
    queue: false,
    harness: "Claude",
    subagents: [],
    settled: null,
    list,
  });

const EVENTS: ReadonlyArray<ListEvent> = [
  { type: "toggle" },
  { type: "requests", more: 0 },
  { type: "requests", more: 1 },
  { type: "requests", more: 2 },
];

const walk = walkMachine(listMachine, { events: EVENTS });

describe("the '+n' list (20-2)", () => {
  test("once nothing is left to list it closes, so it never reopens unasked", () => {
    for (const edge of walk.edges)
      if (edge.event.type === "requests" && edge.event.more === 0)
        expect(edge.nextState.value).toBe("one");
  });

  test("a tap flips it both ways, and the open list is reachable", () => {
    expect(walk.states.some((snapshot) => snapshot.value === "all")).toBe(true);

    for (const edge of walk.edges.filter((e) => e.event.type === "toggle"))
      expect(edge.nextState.value).toBe(edge.state.value === "one" ? "all" : "one");
  });

  test("only a tap opens it", () => {
    for (const edge of walk.edges)
      if (edge.state.value === "one" && edge.nextState.value === "all")
        expect(edge.event.type).toBe("toggle");
  });

  test("open '+1', answer both, then two arrive: the strip shows one, not the list", () => {
    const steps: ReadonlyArray<ListEvent> = [
      { type: "requests", more: 1 },
      { type: "toggle" },
      { type: "requests", more: 0 },
      { type: "requests", more: 1 },
    ];

    let list = initialTransition(listMachine)[0];
    const lists = [list];

    for (const e of steps) {
      list = transition(listMachine, list, e)[0];
      lists.push(list);
    }

    expect(lists.map((each) => viewOf(2, each.value)?.opened)).toEqual([
      false,
      false,
      true,
      false,
      false,
    ]);
  });

  test("the list is open exactly when opened with more than one request", () => {
    forEveryCombination({ count: [0, 1, 2, 3], list: ["one", "all"] }, ({ count, list }) => {
      const view = viewOf(count, list);

      expect(view?.opened ?? false).toBe(list === "all" && count > 1);
      expect(view?.more ?? null).toBe(count > 1 ? count - 1 : null);
    });
  });
});

describe("Working in the strip (20-2)", () => {
  test("shows exactly when a Turn works and nothing is asked, with when it started", () => {
    forEveryCombination(
      { count: [0, 1, 2], list: ["one", "all"], since: [null, "2026-12-11T10:00:00.000Z"] },
      ({ count, list, since }) => {
        const working = (viewOf(count, list, since)?.notices ?? []).filter(
          (n) => n.kind === "working"
        );

        expect(working.map((n) => (n.kind === "working" ? n.since : null))).toEqual(
          since !== null && count === 0 ? [since] : []
        );
      }
    );
  });
});

describe("a permission's shape (20-2)", () => {
  test("a tap on the request is offered exactly when it changes what shows", () => {
    forEveryCombination(
      { compact: [false, true], wraps: [false, true], roomy: [false, true], open: [false, true] },
      (input) => {
        const fold = permissionFoldOf(input);
        const tapped = permissionFoldOf({ ...input, open: !input.open });

        expect(fold !== "whole").toBe(fold !== tapped);
        expect(fold === "compact").toBe(
          input.compact && !input.wraps && input.roomy && !input.open
        );
      }
    );
  });
});
