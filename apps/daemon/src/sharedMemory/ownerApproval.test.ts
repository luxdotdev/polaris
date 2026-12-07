import { expect, test } from "bun:test";
import { SessionId } from "@polaris/protocol";
import { Context } from "effect";
import { ConnectionActor, userActor } from "../transport/actor.ts";
import { ConnectionUserAccess } from "../userAccess/connection.ts";
import { hasMemoryOwnerAuthority } from "./ownerApproval.ts";

test("Shared Memory approvals require live user access, not admission to a delegated gate", () => {
  let enrolled = false;

  const annotations = Context.make(ConnectionActor, userActor).pipe(
    Context.add(ConnectionUserAccess, { holds: () => enrolled, refused: () => false })
  );

  expect(hasMemoryOwnerAuthority(annotations)).toBe(false);
  enrolled = true;
  expect(hasMemoryOwnerAuthority(annotations)).toBe(true);
  enrolled = false;
  expect(hasMemoryOwnerAuthority(annotations)).toBe(false);
});

test("a live user key does not let an Agent Session grant its own memory approval", () => {
  const annotations = Context.make(ConnectionActor, {
    kind: "agentSession",
    sessionId: SessionId.make("agent"),
  }).pipe(Context.add(ConnectionUserAccess, { holds: () => true, refused: () => false }));

  expect(hasMemoryOwnerAuthority(annotations)).toBe(false);
  expect(hasMemoryOwnerAuthority(Context.empty())).toBe(false);
});
