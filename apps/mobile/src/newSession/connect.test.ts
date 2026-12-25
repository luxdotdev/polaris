import { expect, test } from "bun:test";
import type { Capability } from "@polaris/protocol";
import type { HostConnection } from "../runtime/hostConnection.ts";
import { sheetHost } from "./connect.ts";

const connected = (capabilities: ReadonlyArray<Capability>) => {
  const host: Partial<HostConnection> = {
    hostId: "attic",
    name: "attic-rpi",
    teammate: null,
    status: () => ({
      state: "connected",
      failure: null,
      attempt: 0,
      nextAttemptAt: null,
      host: null,
      capabilities,
      epoch: 1,
      latencyMs: 4,
      lastSeenAt: null,
      frontAt: null,
    }),
  };

  // SAFETY: sheetHost reads only the fields above.
  return host as HostConnection;
};

test("Fork a turn is offered only where the Host lets a Linked Device fork", () => {
  const forkable = (...capabilities: ReadonlyArray<Capability>) =>
    sheetHost(connected(capabilities), null).forkable;

  // v0.15.0 forks, and refuses a Linked Device's ForkSession.
  expect(forkable("session.fork")).toBeNull();
  expect(forkable("session.fork", "linked-devices.fork")).toEqual([]);
});
