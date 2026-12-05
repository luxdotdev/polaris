import { describe, expect, test } from "bun:test";
import { fanOut, type FanOutInput } from "./fanout.ts";

const base: FanOutInput = {
  turn: { id: "t1", subagents: 3 },
  inConstellation: false,
  available: true,
  dismissedTurn: null,
};

describe("the fan-out suggestion (ENG-1138)", () => {
  test("three subagents in the latest Turn suggest a constellation", () => {
    expect(fanOut(base)).toEqual({ turnId: "t1", subagents: 3 });
    expect(fanOut({ ...base, turn: { id: "t1", subagents: 2 } })).toBeNull();
  });

  test.each([
    ["a session in a constellation", { inConstellation: true }],
    ["a Host without constellations", { available: false }],
    ["a Turn whose suggestion was closed", { dismissedTurn: "t1" }],
    ["a session with no Turn", { turn: null }],
    ["a draft that already asks for one", { planning: true }],
  ] as const)("none for %s", (_, patch) => {
    expect(fanOut({ ...base, ...patch })).toBeNull();
  });

  test("closing it holds for that Turn only", () => {
    expect(fanOut({ ...base, turn: { id: "t2", subagents: 5 }, dismissedTurn: "t1" })).toEqual({
      turnId: "t2",
      subagents: 5,
    });
  });
});
