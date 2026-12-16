import { EventStore } from "../store/EventStore.ts";
import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  type Capability,
  DomainEvent,
  LinkedDevice,
  LinkedDeviceId,
  Pairing,
  PairingId,
  PersonId,
  Sequence,
  type SessionStreamItem,
} from "@polaris/protocol";
import { RelayAddress } from "@polaris/protocol/relay";
import { Effect, Predicate, Stream } from "effect";
import { Rpc } from "effect/rpc";
import { Engine } from "../engine/Engine.ts";
import { ClientCapabilities, sessionFeed } from "../engine/rpc.ts";
import { tempDir, waitUntil } from "../engine/testing.ts";
import { ConnectionPairing } from "../extensions/connection.ts";
import { ConnectionDevice } from "../linkedDevices/connection.ts";
import { ConnectionTeammate } from "../shares/connection.ts";
import { sessionId } from "../suggestedReply/testing.ts";
import { ConnectionActor } from "../transport/actor.ts";
import { AsideAnswering } from "./answering.ts";
import { Asides } from "./service.ts";
import { commitAll, eventually, run, scripted, seed, statuses } from "./testing.ts";

const ANNOUNCED: ReadonlyArray<Capability> = ["session.asides", "session.live-items"];

let ids = 0;

/** A connection that announced `session.asides`, as `hello` and the transport annotate it. */
const client = () => new Rpc.ServerClient(++ids).annotate(ClientCapabilities, ANNOUNCED);

const address = RelayAddress.make("A".repeat(22));

const CLIENTS = {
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
  "an Extension": () =>
    client().annotate(
      ConnectionPairing,
      new Pairing({
        id: PairingId.make("pair_1"),
        name: "Raycast",
        grant: ["read", "turn"],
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
  "an agent": () => client().annotate(ConnectionActor, { kind: "agentSession", sessionId }),
};

/** Everything of an Aside in what a feed sent: Snapshot Asides, events and deltas. */
const asideParts = (seen: ReadonlyArray<SessionStreamItem>) =>
  seen.flatMap((item) => {
    if (Predicate.isTagged(item, "Snapshot")) return (item.asides ?? []).map(() => "snapshot");

    if (Predicate.isTagged(item, "AsideDelta")) return ["delta"];

    return Predicate.isTagged(item, "Event") && item.envelope.event._tag.startsWith("Aside")
      ? [item.envelope.event._tag]
      : [];
  });

/**
 * One answered question, then a second being answered: a feed opened now gets a Snapshot (or,
 * resuming from `after`, the replayed events), the text so far, then the live deltas and the end.
 */
const read = (who: keyof typeof CLIENTS, after: "snapshot" | "replay") => {
  const first = scripted({ chunks: ["One"] });

  return run(
    { runner: first.runner, filename: join(tempDir(), "state.sqlite") },
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed();
        const asides = yield* Asides;
        const live = yield* AsideAnswering;
        const engine = yield* Engine;
        const seen: Array<SessionStreamItem> = [];

        yield* asides.ask(sessionId, "First?");
        yield* waitUntil(() => live.current(sessionId)?.text === "One");

        yield* sessionFeed(
          engine,
          CLIENTS[who](),
          {
            sessionId,
            afterSequence: after === "snapshot" ? null : Sequence.make(0),
            turnLimit: null,
          },
          (yield* EventStore).model
        ).pipe(
          Stream.runForEach((item) => Effect.sync(() => seen.push(item))),
          Effect.forkScoped
        );
        yield* waitUntil(() => seen.some((item) => Predicate.isTagged(item, "Synchronized")));
        yield* first.release;
        yield* eventually(statuses, (s) => s[0] === "answered");
        yield* asides.clear(sessionId);
        // Every feed carries a rename: once it arrives, the Aside's events are behind it.
        yield* commitAll([DomainEvent.cases.SessionRenamed.make({ sessionId, title: "after" })]);
        yield* waitUntil(() =>
          seen.some(
            (item) =>
              Predicate.isTagged(item, "Event") &&
              Predicate.isTagged(item.envelope.event, "SessionRenamed")
          )
        );

        return asideParts(seen);
      })
    )
  );
};

test.each(["the Desktop App", "a Linked Device"] as const)(
  "%s, the user's own, is sent the session's Asides",
  async (who) => {
    expect(await read(who, "snapshot")).toEqual([
      "snapshot",
      "delta",
      "AsideAnswered",
      "AsideCleared",
    ]);
    expect(await read(who, "replay")).toEqual([
      "AsideAsked",
      "delta",
      "AsideAnswered",
      "AsideCleared",
    ]);
  }
);

test.each(["an Extension", "a Teammate", "an agent"] as const)(
  "%s is sent nothing of the owner's Asides, though it announced the capability",
  async (who) => {
    expect(await read(who, "snapshot")).toEqual([]);
    expect(await read(who, "replay")).toEqual([]);
  }
);
