import { describe, expect, test } from "bun:test";
import { walkMachine } from "@polaris/view-state/testing";
import { ARRIVING, type ArrivalEvent, arrivalMachine, liveTurn, stepArrival } from "./arrival.ts";

const LATEST = [
  null,
  { id: "t1", working: true },
  { id: "t1", working: false },
  { id: "t2", working: true },
  { id: "t2", working: false },
] as const;

const EVENTS: ReadonlyArray<ArrivalEvent> = [false, true].flatMap((synchronized) =>
  LATEST.map((latest): ArrivalEvent => ({ type: "seen", synchronized, latest }))
);

const walk = walkMachine(arrivalMachine, { events: EVENTS });

describe("the rail's arrival machine, over every reachable state", () => {
  test("it reaches watching both with a baseline and without one", () => {
    const watching = walk.states.filter((s) => s.value === "watching");

    expect(watching.some((s) => s.context.baseline === null)).toBe(true);
    expect(watching.some((s) => s.context.baseline !== null)).toBe(true);
  });

  test("once watching, nothing moves the baseline: not a reconnect, not a new Turn", () => {
    for (const { state, nextState } of walk.edges)
      if (state.value === "watching") expect(nextState).toBe(state);
  });

  test("no Turn is live before the baseline is fixed, and the baseline itself is never live", () => {
    for (const s of walk.states) {
      for (const id of ["t1", "t2"]) {
        const live = liveTurn(s, id);

        if (s.value === "arriving") expect(live).toBeNull();
        else expect(live === null).toBe(id === s.context.baseline);
      }
    }
  });
});

type Seen = readonly [synchronized: boolean, id: string | null, working: boolean];

/** The Turn the rail watches live after the feed shows `seen`, in order, ending on `latest`. */
const liveAfter = (seen: ReadonlyArray<Seen>, latest: string) =>
  liveTurn(
    seen.reduce(
      (snapshot, [synchronized, id, working]) =>
        stepArrival(snapshot, {
          type: "seen",
          synchronized,
          latest: id === null ? null : { id, working },
        }),
      ARRIVING
    ),
    latest
  );

describe("the Turn the rail watches live, as the feed catches up", () => {
  test("a Turn already over when the rail arrives opens nothing; the next one does", () => {
    expect(liveAfter([[true, "t1", false]], "t1")).toBeNull();
    expect(liveAfter([[true, "t1", false]], "t2")).toBe("t2");
  });

  test("a Turn cached as over and still over once caught up opens nothing", () => {
    expect(
      liveAfter(
        [
          [false, "t1", false],
          [true, "t1", false],
        ],
        "t1"
      )
    ).toBeNull();
  });

  test("a Turn working when the rail arrives is live, caught up or not", () => {
    expect(liveAfter([[true, "t1", true]], "t1")).toBe("t1");
    expect(
      liveAfter(
        [
          [false, "t1", true],
          [true, "t1", false],
        ],
        "t1"
      )
    ).toBe("t1");
  });

  test("a Turn that started and ended before the feed caught up, never seen working, is live", () => {
    expect(
      liveAfter(
        [
          [false, "t1", true],
          [true, "t2", false],
        ],
        "t2"
      )
    ).toBe("t2");
  });

  test("with no Turn at arrival, the first Turn is live", () => {
    expect(
      liveAfter(
        [
          [false, null, false],
          [true, null, false],
        ],
        "t1"
      )
    ).toBe("t1");
  });
});
