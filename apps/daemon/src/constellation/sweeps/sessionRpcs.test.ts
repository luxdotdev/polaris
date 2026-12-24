/** V-421: the Daemon's session RPCs apply paired-Sweep confinement to agent callers. */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  AgentSession,
  DomainEvent,
  type HostStreamItem,
  NotFound,
  Sequence,
  SessionId,
  TurnId,
  UsageBucket,
  UsageReport,
  UsageStreamItem,
} from "@polaris/protocol";
import { Deferred, Effect, Fiber, Layer, Predicate, Schema, type Scope, Stream } from "effect";
import { Headers } from "effect/http";
import { Rpc, RpcMessage } from "effect/rpc";
import { session } from "../delivery/testing.ts";
import { LEAD } from "../../engine/constellation.testing.ts";
import { Engine } from "../../engine/Engine.ts";
import { ClientCapabilities, hostFeed, sessionFeed, turnPage } from "../../engine/rpc.ts";
import { engineLayer, makeFakes, tempDir } from "../../engine/testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { sessionOf } from "../../store/eventStreams.ts";
import { type Actor, ConnectionActor } from "../../transport/actor.ts";
import { type SessionLink, UsageSessions } from "../../usage/sessions.ts";
import { claudeLine, fixtureHost } from "../../usage/testing.ts";
import { UsageIndexLive } from "../../usage/UsageIndex.ts";
import { UsageIndex } from "../../usage/service.ts";
import { UsageRpcs, UsageRpcsLive } from "../../usage/UsageRpcs.ts";
import { ConnectionUserAccess } from "../../userAccess/connection.ts";
import { ONE, sweepingEvents, TWO } from "./testing.ts";

const SUB = SessionId.make("pair-one-subagent");

const STRANGER = SessionId.make("stranger");

const subagent = (id: SessionId, parent: SessionId) =>
  Schema.decodeSync(AgentSession)({
    ...Schema.encodeSync(AgentSession)(session(id)),
    subagent: {
      parentSessionId: parent,
      parentTurnId: TurnId.make("t"),
      name: id,
      background: false,
    },
  });

const commit = (events: ReadonlyArray<DomainEvent>) =>
  Effect.flatMap(EventStore, (store) =>
    store.commit({ commandId: null, decide: () => Effect.succeed(events) })
  );

const sessionsCreated = [
  ...[LEAD, ONE, TWO, STRANGER].map((id) =>
    DomainEvent.cases.SessionCreated.make({ session: session(id) })
  ),
  DomainEvent.cases.SessionCreated.make({ session: subagent(SUB, ONE) }),
];

const seed = commit([...sessionsCreated, ...sweepingEvents()]);

const client = (actor: Actor | null) =>
  actor === null
    ? new Rpc.ServerClient(1)
    : new Rpc.ServerClient(1).annotate(ConnectionActor, actor);

const READERS = {
  user: client(null),
  pair: client({ kind: "agentSession", sessionId: ONE }),
  "pair's Subagent": client({ kind: "agentSession", sessionId: SUB }),
  "session outside the review": client({ kind: "agentSession", sessionId: STRANGER }),
  unattributed: client({ kind: "agentUnattributed", harnessServer: "codex" }),
  "user announcing Constellations": client(null).annotate(ClientCapabilities, ["constellation"]),
  "pair announcing Constellations": client({ kind: "agentSession", sessionId: ONE }).annotate(
    ClientCapabilities,
    ["constellation"]
  ),
} as const;

type Reader = keyof typeof READERS;

const run = <A, E>(
  program: Effect.Effect<A, E, Engine | EventStore | Scope.Scope>,
  seeded: Effect.Effect<unknown, unknown, EventStore> = seed
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seeded;

        return yield* program;
      })
    ).pipe(
      Effect.provide(
        engineLayer({ filename: join(tempDir(), "state.sqlite"), fakes: makeFakes(), drivers: [] })
      )
    )
  );

const hostItems = (who: Reader, after: Sequence | null) =>
  Effect.gen(function* () {
    const engine = yield* Engine;
    const store = yield* EventStore;

    return yield* hostFeed(engine, READERS[who], store.model, after).pipe(
      Stream.takeUntil((item) => Predicate.isTagged(item, "Synchronized")),
      Stream.runCollect
    );
  });

const sorted = (ids: ReadonlyArray<SessionId | null>) =>
  [...ids].sort((a, b) => String(a).localeCompare(String(b)));

const snapshotSessions = (items: ReadonlyArray<HostStreamItem>) =>
  items.flatMap((item) =>
    Predicate.isTagged(item, "Snapshot") ? item.sessions.map((row) => row.session.id) : []
  );

const eventSessions = (items: ReadonlyArray<HostStreamItem>) =>
  items.flatMap((item) =>
    Predicate.isTagged(item, "Event") ? [sessionOf(item.envelope.event)] : []
  );

const answered = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onFailure: (error) => error._tag, onSuccess: () => "read" });

/** What a direct read of `target` answers `who`: the feed's first item's tag or the failure's. */
const reads = (who: Reader, target: SessionId) =>
  Effect.gen(function* () {
    const engine = yield* Engine;
    const store = yield* EventStore;

    const feed = yield* sessionFeed(
      engine,
      READERS[who],
      { sessionId: target, afterSequence: null, turnLimit: null },
      store.model
    ).pipe(Stream.runHead, answered);

    const page = yield* turnPage(
      engine,
      READERS[who],
      { sessionId: target, beforeIndex: 0, limit: 10 },
      store.model
    ).pipe(answered);

    return { subscribeSession: feed, "session.turns": page };
  });

describe("subscribeHost while SR's pairs sweep", () => {
  test.each([
    ["user", [LEAD, ONE, TWO, STRANGER, SUB]],
    ["pair", [ONE]],
    ["pair's Subagent", [ONE]],
    ["session outside the review", [LEAD, ONE, TWO, STRANGER]],
    ["unattributed", []],
  ] as const)("the %s's snapshot lists %p", async (who, expected) => {
    const items = await run(hostItems(who, null));

    expect(sorted(snapshotSessions(items))).toEqual(sorted(expected));
  });

  test("a confined reader's snapshot lists no Constellation, even when it announced them", async () => {
    const constellations = (who: Reader) =>
      Effect.map(hostItems(who, null), (items) =>
        items.flatMap((item) =>
          Predicate.isTagged(item, "Snapshot") ? (item.constellations ?? []).map((c) => c.id) : []
        )
      );

    expect(await run(constellations("user announcing Constellations"))).toHaveLength(1);
    expect(await run(constellations("pair announcing Constellations"))).toEqual([]);
  });

  test("a confined reader's replay holds only its own pair's events; the user's holds the sibling's", async () => {
    const pair = await run(hostItems("pair", Sequence.make(0)));
    const user = await run(hostItems("user", Sequence.make(0)));

    expect(new Set(eventSessions(pair))).toEqual(new Set([ONE]));
    expect(eventSessions(user)).toContain(TWO);
  });
});

test("a pair's live Host feed passes its own session's events and drops the sibling's", async () => {
  const renamed = await run(
    Effect.gen(function* () {
      const engine = yield* Engine;
      const store = yield* EventStore;
      const synchronized = yield* Deferred.make<void>();

      const live = yield* hostFeed(engine, READERS.pair, store.model, null).pipe(
        Stream.tap((item) =>
          Predicate.isTagged(item, "Synchronized")
            ? Deferred.succeed(synchronized, undefined)
            : Effect.void
        ),
        Stream.takeUntil(
          (item) =>
            Predicate.isTagged(item, "Event") &&
            Predicate.isTagged(item.envelope.event, "SessionRenamed") &&
            item.envelope.event.sessionId === ONE &&
            item.envelope.event.title === "Mine"
        ),
        Stream.runCollect,
        Effect.forkScoped
      );

      yield* Deferred.await(synchronized);

      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            DomainEvent.cases.SessionRenamed.make({ sessionId: TWO, title: "SECRET finding" }),
            DomainEvent.cases.SessionRenamed.make({ sessionId: ONE, title: "Mine" }),
          ]),
      });

      return yield* Fiber.join(live);
    })
  );

  expect(eventSessions(renamed)).toEqual([ONE]);
});

describe("subscribeSession and session.turns while SR's pairs sweep", () => {
  test.each([
    ["user", "read"],
    ["pair", "NotFound"],
    ["pair's Subagent", "NotFound"],
    ["session outside the review", "NotFound"],
    ["unattributed", "NotFound"],
  ] as const)("the %s reading the sibling pair: %s", async (who, answer) => {
    expect(await run(reads(who, TWO))).toEqual({
      subscribeSession: answer,
      "session.turns": answer,
    });
  });

  test("a hidden session answers as one that doesn't exist", async () => {
    const missing = SessionId.make("no-such-session");

    expect(await run(reads("pair", missing))).toEqual(await run(reads("pair", TWO)));
    expect(await run(reads("user", missing))).toEqual({
      subscribeSession: "NotFound",
      "session.turns": "NotFound",
    });
  });

  test("the pair still reads its own session", async () => {
    expect(await run(reads("pair", ONE))).toEqual({
      subscribeSession: "read",
      "session.turns": "read",
    });
  });
});

describe("usage.query while SR's pairs sweep", () => {
  const usageOf = async (who: Reader) => {
    const host = fixtureHost();
    const transcript = (name: string) => join(host.claudeProjects, "-code-app", `${name}.jsonl`);

    for (const [native, msg] of [
      ["one-native", "a"],
      ["two-native", "b"],
      // No session is linked to it: a sibling's own Subagent, say (V-426).
      ["loose-native", "c"],
    ] as const)
      host.append(
        transcript(native),
        claudeLine({ session: native, ts: "2026-09-01T10:10:00Z", msg })
      );

    const links: ReadonlyArray<SessionLink> = [
      { harness: "claude", native: "one-native", sessionId: ONE },
      { harness: "claude", native: "two-native", sessionId: TWO },
    ];

    const usage = UsageRpcsLive.pipe(
      Layer.provideMerge(
        UsageIndexLive({ env: host.env, dbPath: join(host.root, "usage.sqlite") })
      ),
      Layer.provide(
        Layer.succeed(UsageSessions, {
          current: Effect.succeed(links),
          history: Effect.succeed(links),
          activity: Stream.empty,
        })
      )
    );

    try {
      return await run(
        Effect.gen(function* () {
          const query = yield* UsageRpcs.accessHandler("usage.query");

          const day = {
            from: "2026-09-01T00:00:00Z",
            to: "2026-09-02T00:00:00Z",
            harness: null,
            sessionId: null,
          };

          const ask = (from: Rpc.ServerClient) =>
            query(day, {
              client: from,
              requestId: RpcMessage.RequestId(1),
              headers: Headers.empty,
            }).pipe(Effect.map(Schema.decodeUnknownSync(UsageReport)));

          // The user's own query indexes the logs; then `who` asks.
          yield* ask(
            READERS.user.annotate(ConnectionUserAccess, { holds: () => true, refused: () => false })
          );
          const report = yield* ask(READERS[who]);

          return report.buckets.map((bucket) => bucket.sessionId);
        }).pipe(Effect.provide(usage))
      );
    } finally {
      host.cleanup();
    }
  };

  test.each([
    ["user", [ONE, TWO, null]],
    ["pair", [ONE]],
    ["session outside the review", [ONE, TWO, null]],
    ["pair's Subagent", [ONE]],
    ["unattributed", []],
  ] as const)("the %s is shown the buckets of %p", async (who, expected) => {
    expect(sorted(await usageOf(who))).toEqual(sorted(expected));
  });
});

describe("usage.watch while SR's pairs sweep", () => {
  const changed = (sessions: ReadonlyArray<SessionId | null>, indexing = false) =>
    UsageStreamItem.cases.UsageChanged.make({
      indexedAt: "2026-09-01T10:10:00Z",
      indexing,
      buckets: sessions.map((sessionId) =>
        Schema.decodeSync(UsageBucket)({
          hour: "2026-09-01T10:00:00Z",
          harness: "claude",
          model: "claude-mythos-5-2",
          sessionId,
          tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
          reportedCost: null,
        })
      ),
    });

  const items = [changed([TWO]), changed([null]), changed([], true), changed([ONE, TWO, null])];

  const index = Layer.mock(UsageIndex)({ changes: () => Stream.fromIterable(items) });

  const watched = (who: Reader) =>
    run(
      Effect.gen(function* () {
        const watch = yield* UsageRpcs.accessHandler("usage.watch");

        const stream = watch(
          {},
          { client: READERS[who], requestId: RpcMessage.RequestId(1), headers: Headers.empty }
        );

        if (!Stream.isStream(stream)) throw new Error("Expected usage.watch to return a Stream");

        return yield* Stream.runCollect(stream);
      }).pipe(Effect.provide(UsageRpcsLive.pipe(Layer.provide(index))))
    );

  test("a pair isn't told that a hidden session used tokens, and still hears indexing", async () => {
    expect(await watched("pair")).toEqual([changed([], true), changed([ONE])]);
    expect(await watched("user")).toEqual(items);
  });
});

describe("a Round that starts after the subscription", () => {
  const renamed = (sessionId: SessionId) =>
    DomainEvent.cases.SessionRenamed.make({
      sessionId,
      title: `After the Round started: ${sessionId}`,
    });

  test("cuts the pair's live feed of its sibling's session with NotFound", async () => {
    const answer = await run(
      Effect.gen(function* () {
        const engine = yield* Engine;
        const store = yield* EventStore;
        const synchronized = yield* Deferred.make<void>();

        const feed = yield* sessionFeed(
          engine,
          READERS.pair,
          { sessionId: TWO, afterSequence: null, turnLimit: null },
          store.model
        ).pipe(
          Stream.tap((item) =>
            Predicate.isTagged(item, "Synchronized")
              ? Deferred.succeed(synchronized, undefined)
              : Effect.void
          ),
          Stream.takeUntil(
            (item) =>
              Predicate.isTagged(item, "Event") &&
              Predicate.isTagged(item.envelope.event, "SessionRenamed")
          ),
          Stream.runDrain,
          Effect.match({ onFailure: (error) => error, onSuccess: () => null }),
          Effect.forkScoped
        );

        yield* Effect.raceFirst(
          Deferred.await(synchronized),
          Fiber.join(feed).pipe(
            Effect.andThen(Effect.die("Session feed ended before Synchronized"))
          )
        );

        yield* commit(sweepingEvents());
        yield* commit([renamed(TWO)]);

        return yield* Fiber.join(feed);
      }),
      commit(sessionsCreated)
    );

    expect(answer).toEqual(new NotFound({ id: TWO, what: "session" }));
  });

  test("leaves the sibling out of the pair's Host feed from then on: no live event, no row on resubscribe", async () => {
    const { before, live, resubscribed } = await run(
      Effect.gen(function* () {
        const engine = yield* Engine;
        const store = yield* EventStore;
        const synchronized = yield* Deferred.make<void>();

        const feed = yield* hostFeed(engine, READERS.pair, store.model, null).pipe(
          Stream.tap((item) =>
            Predicate.isTagged(item, "Synchronized")
              ? Deferred.succeed(synchronized, undefined)
              : Effect.void
          ),
          Stream.takeUntil(
            (item) =>
              Predicate.isTagged(item, "Event") &&
              Predicate.isTagged(item.envelope.event, "SessionRenamed") &&
              item.envelope.event.title === renamed(ONE).title
          ),
          Stream.runCollect,
          Effect.forkScoped
        );

        yield* Deferred.await(synchronized);

        yield* commit(sweepingEvents());
        yield* commit([renamed(TWO), renamed(ONE)]);
        const items = yield* Fiber.join(feed);

        return {
          before: snapshotSessions(items),
          live: items.flatMap((item) =>
            Predicate.isTagged(item, "Event") &&
            Predicate.isTagged(item.envelope.event, "SessionRenamed")
              ? [sessionOf(item.envelope.event)]
              : []
          ),
          resubscribed: snapshotSessions(yield* hostItems("pair", null)),
        };
      }),
      commit(sessionsCreated)
    );

    expect(before).toContain(TWO);
    expect(live).toEqual([ONE]);
    expect(resubscribed).toEqual([ONE]);
  });

  test("before it starts, the pair's feed of that session is open", async () => {
    const tag = await run(
      Effect.gen(function* () {
        const engine = yield* Engine;
        const store = yield* EventStore;

        return yield* sessionFeed(
          engine,
          READERS.pair,
          { sessionId: TWO, afterSequence: null, turnLimit: null },
          store.model
        ).pipe(
          Stream.runHead,
          Effect.match({ onFailure: (error) => error._tag, onSuccess: () => "read" })
        );
      }),
      commit(sessionsCreated)
    );

    expect(tag).toBe("read");
  });
});
