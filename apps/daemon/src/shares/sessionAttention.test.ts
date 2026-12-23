import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  type Capability,
  Constellation,
  ConstellationId,
  ConstellationSettings,
  DomainEvent,
  PersonId,
  Sequence,
  SessionId,
  SessionStreamItem,
} from "@polaris/protocol";
import { RelayAddress } from "@polaris/protocol/relay";
import { Effect, Option, Predicate, Stream } from "effect";
import { Rpc } from "effect/rpc";
import { session } from "../constellation/delivery/testing.ts";
import { AT, CID, HOST, LEAD, WS } from "../engine/constellation.testing.ts";
import { Engine } from "../engine/Engine.ts";
import { ClientCapabilities, sessionFeed } from "../engine/rpc.ts";
import { engineLayer, makeFakes, tempDir } from "../engine/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { ConnectionTeammate } from "./connection.ts";

const NAV = SessionId.make("private-navigator");

const OTHER = SessionId.make("private-lead");

const SIDE = ConstellationId.make("private-graph");

const graph = (id: ConstellationId, leadSessionId: SessionId) =>
  DomainEvent.cases.ConstellationStarted.make({
    constellationId: id,
    revision: 1,
    constellation: new Constellation({
      id,
      workspaceId: WS,
      hostId: HOST,
      leadSessionId,
      name: "Private launch",
      state: "running",
      settings: new ConstellationSettings({ navigator: true }),
      revision: 1,
      tasks: [],
      attempts: [],
      pendingNotifications: [],
      createdAt: AT,
      updatedAt: AT,
    }),
  });

const attach = (constellationId: ConstellationId, revision: number) =>
  DomainEvent.cases.NavigatorAttached.make({ constellationId, revision, sessionId: NAV });

const commit = (events: ReadonlyArray<DomainEvent>) =>
  Effect.flatMap(EventStore, (store) =>
    store.commit({ commandId: null, decide: () => Effect.succeed(events) })
  );

const announce = (caps: ReadonlyArray<Capability> = []) =>
  new Rpc.ServerClient(1).annotate(ClientCapabilities, caps);

const teammate = (client: Rpc.ServerClient) =>
  client.annotate(ConnectionTeammate, {
    issuer: "https://accounts.example",
    personId: PersonId.make("contributor"),
    noiseKey: "C".repeat(43),
    relayAddress: RelayAddress.make("A".repeat(22)),
  });

test("a Teammate session feed sends only its own ordered attention changes and refreshes on resume", async () => {
  const layer = engineLayer({
    filename: join(tempDir(), "state.sqlite"),
    fakes: makeFakes(),
    drivers: [],
  });

  await Effect.runPromise(
    Effect.gen(function* () {
      yield* commit([
        ...[LEAD, NAV, OTHER].map((id) =>
          DomainEvent.cases.SessionCreated.make({ session: session(id) })
        ),
        graph(CID, LEAD),
        graph(SIDE, OTHER),
        attach(CID, 2),
      ]);
      const engine = yield* Engine;
      const { model } = yield* EventStore;

      const withAttention = (afterSequence: Sequence | null) =>
        sessionFeed(
          engine,
          teammate(announce(["shares.session-attention"])),
          {
            sessionId: LEAD,
            afterSequence,
            turnLimit: 20,
          },
          model
        );

      const withoutAttention = (client: Rpc.ServerClient) =>
        sessionFeed(
          engine,
          client,
          { sessionId: LEAD, afterSequence: null, turnLimit: 20 },
          model
        ).pipe(Stream.runHead, Effect.map(Option.getOrThrow));

      expect(yield* withoutAttention(teammate(announce()))).not.toHaveProperty("quietLead");
      expect(yield* withoutAttention(announce(["shares.session-attention"]))).not.toHaveProperty(
        "quietLead"
      );

      const marker = DomainEvent.cases.SessionRenamed.make({
        sessionId: LEAD,
        title: "Shared lead after the batch",
      });

      const events = yield* withAttention(null).pipe(
        Stream.tap((item) =>
          Predicate.isTagged(item, "Synchronized")
            ? commit([
                DomainEvent.cases.NavigatorReleased.make({
                  constellationId: CID,
                  revision: 3,
                  sessionId: NAV,
                  reason: "canceled",
                }),
                attach(SIDE, 2),
                DomainEvent.cases.SessionRenamed.make({ sessionId: OTHER, title: "Private" }),
                DomainEvent.cases.SessionRenamed.make({ sessionId: LEAD, title: "Shared lead" }),
                attach(CID, 4),
                marker,
              ])
            : Effect.void
        ),
        Stream.takeUntil(
          (item) =>
            Predicate.isTagged(item, "Event") &&
            Predicate.isTagged(item.envelope.event, "SessionRenamed") &&
            item.envelope.event.sessionId === marker.sessionId &&
            item.envelope.event.title === marker.title
        ),
        Stream.runCollect
      );

      expect(
        events.map(
          SessionStreamItem.matchOrElse<ReadonlyArray<unknown>>(
            {
              Snapshot: ({ session, quietLead }) => ["snapshot", session.id, quietLead],
              SessionAttention: ({ sessionId, quietLead }) => ["attention", sessionId, quietLead],
              Event: ({ envelope }) => ["event", envelope.event],
              Synchronized: () => ["synchronized"],
            },
            () => []
          )
        )
      ).toEqual([
        ["snapshot", LEAD, true],
        ["synchronized"],
        ["attention", LEAD, false],
        ["event", DomainEvent.cases.SessionRenamed.make({ sessionId: LEAD, title: "Shared lead" })],
        ["attention", LEAD, true],
        ["event", marker],
      ]);
      expect(JSON.stringify(events)).not.toContain(NAV);
      expect(JSON.stringify(events)).not.toContain(SIDE);

      const resumed = yield* withAttention(Sequence.make(1)).pipe(
        Stream.runHead,
        Effect.map(Option.getOrThrow)
      );

      if (!Predicate.isTagged(resumed, "Snapshot")) throw new Error("expected a fresh Snapshot");

      expect([resumed.session.id, resumed.session.title, resumed.quietLead]).toEqual([
        LEAD,
        marker.title,
        true,
      ]);
    }).pipe(
      Effect.provide(layer),
      Effect.timeoutOrElse({
        duration: "10 seconds",
        orElse: () => Effect.die(new Error("the Agent Session feed did not finish")),
      })
    )
  );
}, 60_000);
