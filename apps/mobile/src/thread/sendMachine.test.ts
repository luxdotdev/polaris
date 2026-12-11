import { describe, expect, test } from "bun:test";
import { CommandId } from "@polaris/protocol";
import { renderEach, walkMachine } from "@polaris/view-state/testing";
import { type SendEvent, sendMachine } from "./sendMachine.ts";
import { sendStatusOf } from "./sends.ts";

const COUNTS = [0, 1, 2];

const FIRST = CommandId.make("c-1");

const FRESH = CommandId.make("c-2");

const EVENTS: ReadonlyArray<SendEvent> = [
  ...COUNTS.flatMap((baseline) => [
    { type: "send" as const, baseline, away: false, commandId: FIRST },
    { type: "send" as const, baseline, away: true, commandId: FIRST },
  ]),
  { type: "away" },
  { type: "back" },
  { type: "answered" },
  { type: "refused", error: "the session is archived" },
  { type: "lost", error: "lost the connection" },
  // One count past the highest baseline, so every send can see a Turn past it.
  ...[...COUNTS, 3].flatMap((count) => [
    { type: "turns" as const, count, own: true },
    { type: "turns" as const, count, own: false },
  ]),
  ...COUNTS.flatMap((turnCount) => [
    { type: "again" as const, turnCount, away: false, commandId: FRESH },
    { type: "again" as const, turnCount, away: true, commandId: FRESH },
  ]),
];

const walk = walkMachine(sendMachine, { events: EVENTS });

const key = (s: { readonly value: unknown; readonly context: unknown }) =>
  JSON.stringify([s.value, s.context]);

/** The steps the machine took: an event it ignored leaves the snapshot as it was. */
const moves = walk.edges.filter((edge) => key(edge.nextState) !== key(edge.state));

describe("a sent Turn's machine (20-6)", () => {
  test("every reachable send can still land: none stays on its way for good", () => {
    const landing = new Set(walk.states.filter((s) => s.value === "landed").map(key));
    let grew = true;

    while (grew) {
      grew = false;

      for (const edge of moves)
        if (landing.has(key(edge.nextState)) && !landing.has(key(edge.state))) {
          landing.add(key(edge.state));
          grew = true;
        }
    }

    const stuck = walk.states.filter((s) => s.value !== "draft" && !landing.has(key(s)));
    expect(stuck.map((s) => s.value)).toEqual([]);
  });

  test("a send whose Turn the thread shows is never shown again as a bubble", () => {
    const shownTwice = renderEach(walk, sendStatusOf).filter(
      ({ snapshot, rendered }) => snapshot.context.shown && rendered !== null
    );

    expect(shownTwice).toEqual([]);
  });

  test("an answer, or a lost one, after the Turn showed lands the send in either order", () => {
    const late = moves.filter(
      (edge) =>
        edge.state.context.shown && (edge.event.type === "answered" || edge.event.type === "lost")
    );

    expect(late.length).toBeGreaterThan(0);
    expect(late.filter((edge) => edge.nextState.value !== "landed")).toEqual([]);
  });

  test("any Turn past the baseline lands a sent send; only its own lands a lost one", () => {
    const lands = (value: string, own: boolean, past: boolean) =>
      walk.edges
        .filter(
          (e) =>
            e.state.value === value &&
            e.event.type === "turns" &&
            e.event.own === own &&
            e.event.count > e.state.context.baseline === past
        )
        .map((e) => e.nextState.value === "landed");

    expect(lands("sent", false, true)).not.toContain(false);
    expect(lands("sent", false, false)).not.toContain(true);
    expect(lands("lost", true, false)).not.toContain(false);
    expect(lands("lost", false, true)).not.toContain(true);
    expect(lands("lost", false, true).length).toBeGreaterThan(0);
    expect(lands("refused", true, true)).not.toContain(true);
  });

  test("Send again keeps a lost send's baseline, and takes the Turn count for a refused one", () => {
    const again = moves.filter((edge) => edge.event.type === "again");

    for (const edge of again) {
      if (edge.event.type !== "again") continue;
      const baseline = edge.nextState.context.baseline;

      if (edge.state.value === "lost") expect(baseline).toBe(edge.state.context.baseline);

      if (edge.state.value === "refused") expect(baseline).toBe(edge.event.turnCount);
    }

    expect(new Set(again.map((edge) => edge.state.value))).toEqual(new Set(["refused", "lost"]));
  });

  test("once an answer is lost, no step gives the send another id: a refused retry keeps it", () => {
    const held = moves.filter((edge) => edge.state.context.held);
    const refusedRetries = held.filter((edge) => edge.event.type === "refused");

    expect(refusedRetries.length).toBeGreaterThan(0);
    expect(refusedRetries.map((edge) => edge.nextState.value)).not.toContain("refused");

    const renamed = held.filter(
      (edge) => edge.nextState.context.commandId !== edge.state.context.commandId
    );

    expect(renamed.map((edge) => [edge.state.value, edge.event.type])).toEqual([]);
    expect(held.filter((edge) => !edge.nextState.context.held)).toEqual([]);
  });

  test("Send again after a refusal the Host never applied takes a fresh id", () => {
    const retries = moves.filter(
      (edge) => edge.state.value === "refused" && edge.event.type === "again"
    );

    expect(retries.length).toBeGreaterThan(0);
    expect(retries.filter((edge) => edge.nextState.context.commandId !== FRESH)).toEqual([]);
  });
});
