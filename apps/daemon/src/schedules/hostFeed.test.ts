import { expect, test } from "bun:test";
import { SCHEDULES_CAPABILITY, SessionId } from "@polaris/protocol";
import { Rpc } from "effect/rpc";
import { ClientCapabilities, hostFeedCapabilities } from "../engine/rpc.ts";
import { type Actor, ConnectionActor, userActor } from "../transport/actor.ts";

const connection = (actor: Actor) =>
  new Rpc.ServerClient(1)
    .annotate(ClientCapabilities, [SCHEDULES_CAPABILITY, "voice"])
    .annotate(ConnectionActor, actor);

test("only the user's own Clients are sent Schedules on the Host stream", () => {
  const agent: Actor = { kind: "agentSession", sessionId: SessionId.make("s-agent") };

  expect(hostFeedCapabilities(connection(userActor))).toEqual([SCHEDULES_CAPABILITY, "voice"]);
  expect(hostFeedCapabilities(connection(agent))).toEqual(["voice"]);
  expect(
    hostFeedCapabilities(connection({ kind: "agentUnattributed", harnessServer: "codex" }))
  ).toEqual(["voice"]);
});
