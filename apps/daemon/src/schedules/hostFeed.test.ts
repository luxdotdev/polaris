import { expect, test } from "bun:test";
import {
  GRANT_KINDS,
  LinkedDevice,
  LinkedDeviceId,
  Pairing,
  PairingId,
  PAIRING_REFUSED_GRANTS,
  PersonId,
  SCHEDULES_CAPABILITY,
  SessionId,
} from "@polaris/protocol";
import { RelayAddress } from "@polaris/protocol/relay";
import { Rpc } from "effect/rpc";
import { ClientCapabilities, hostFeedCapabilities } from "../engine/rpc.ts";
import { ConnectionPairing } from "../extensions/connection.ts";
import { ConnectionDevice } from "../linkedDevices/connection.ts";
import { ConnectionTeammate } from "../shares/connection.ts";
import { ConnectionActor } from "../transport/actor.ts";

let ids = 0;

/** A connection that announced `schedules`, as `hello` and the transport annotate it. */
const client = () =>
  new Rpc.ServerClient(++ids).annotate(ClientCapabilities, [SCHEDULES_CAPABILITY, "voice"]);

const address = RelayAddress.make("A".repeat(22));

const USERS = {
  "the Desktop App": client,
  "a Linked Device": () =>
    client().annotate(
      ConnectionDevice,
      new LinkedDevice({
        id: LinkedDeviceId.make("dev_1"),
        name: "Phone",
        relayAddress: address,
        noiseKey: "B".repeat(43),
        createdAt: "2026-10-28T00:00:00Z",
        lastUsedAt: null,
        unlinkedAt: null,
      })
    ),
};

const OTHERS = {
  "an Extension with every Grant it may hold": () =>
    client().annotate(
      ConnectionPairing,
      new Pairing({
        id: PairingId.make("pair_1"),
        name: "Raycast",
        grant: GRANT_KINDS.filter((kind) => !PAIRING_REFUSED_GRANTS.includes(kind)),
        createdAt: "2026-10-23T00:00:00Z",
        lastUsedAt: null,
        revokedAt: null,
      })
    ),
  "a Teammate": () =>
    client().annotate(ConnectionTeammate, {
      issuer: "https://accounts.example",
      personId: PersonId.make("person-ana"),
      noiseKey: "C".repeat(43),
      relayAddress: address,
    }),
  "an agent": () =>
    client().annotate(ConnectionActor, {
      kind: "agentSession",
      sessionId: SessionId.make("s-agent"),
    }),
  "an unattributed agent": () =>
    client().annotate(ConnectionActor, { kind: "agentUnattributed", harnessServer: "codex" }),
};

test.each(Object.entries(USERS))("%s is sent Schedules on the Host stream", (_, connect) => {
  expect(hostFeedCapabilities(connect())).toEqual([SCHEDULES_CAPABILITY, "voice"]);
});

test.each(Object.entries(OTHERS))(
  "%s is sent no Schedule snapshot or events on the Host stream",
  (_, connect) => {
    expect(hostFeedCapabilities(connect())).toEqual(["voice"]);
  }
);
