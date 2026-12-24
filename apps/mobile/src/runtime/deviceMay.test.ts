import { expect, test } from "bun:test";
import type { Capability } from "@polaris/protocol";
import { forkOffer, mayStopSubagents } from "./deviceMay.ts";

/** What v0.15.0 announces of these; it refuses both commands from a Linked Device. */
const V0_15_0: ReadonlyArray<Capability> = [
  "linked-devices",
  "linked-devices.presence",
  "linked-devices.relay-url",
  "session.fork",
  "session.stop-subagent",
];

test("a v0.15.0 Host, which refuses a phone's fork and Stop, is offered neither", () => {
  expect([forkOffer(V0_15_0), mayStopSubagents(V0_15_0)]).toEqual(["desktop-only", false]);
});

test("a Host that takes them from a Linked Device is offered both", () => {
  const current: ReadonlyArray<Capability> = [
    ...V0_15_0,
    "linked-devices.fork",
    "linked-devices.stop-subagent",
  ];

  expect([forkOffer(current), mayStopSubagents(current)]).toEqual(["here", true]);
});
