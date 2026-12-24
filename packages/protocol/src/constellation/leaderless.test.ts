import { expect, test } from "bun:test";
import { Schema } from "effect";
import { isLeaderless } from "./domain.ts";
import { ConstellationResult } from "./rpc.ts";

test.each([
  ["running", "archived", true],
  ["paused", "archived", true],
  ["planning", "archived", true],
  ["completed", "archived", false],
  ["archived", "archived", false],
  ["running", "idle", false],
  // A Lead this Client or Host doesn't know isn't known to be archived.
  ["running", undefined, false],
] as const)("a %s Constellation whose Lead is %s: leaderless %p", (state, lead, leaderless) => {
  expect(isLeaderless({ state }, lead)).toBe(leaderless);
});

test("a result from a Daemon without the flag decodes as led", () => {
  const older = { summary: "", next: "", revision: 1, sequence: null };

  expect(Schema.decodeUnknownSync(ConstellationResult)(older).leaderless).toBe(false);
});
