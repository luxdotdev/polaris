import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  Actor,
  AgentSession,
  DomainEvent,
  InviteId,
  isShareLive,
  PersonId,
  SessionId,
  ShareRefused,
  ShareTarget,
  Starter,
  TurnId,
  Workspace,
} from "@polaris/protocol";
import { Clock, Effect, Fiber, Layer, Redacted } from "effect";
import { AT, CID, draft, LEAD, planned, WS } from "../engine/constellation.testing.ts";
import { tempDir } from "../platform/tempDir.testing.ts";
import { HostSecrets } from "../secrets/index.ts";
import { ServiceError } from "../services.ts";
import { EventStore } from "../store/EventStore.ts";
import { lazyShares } from "../transport/lazyShares.ts";
import { TeammateConnections } from "./connection.ts";
import { ShareBook } from "./identities.ts";
import { type FakeIssuer, startFakeIssuer } from "./issuer.testing.ts";
import { Shares } from "./service.ts";
import { type Fetch } from "./statement.ts";
import { ShareTargetsLive } from "./targets.ts";

const PRIVATE = SessionId.make("private");

const OTHER = SessionId.make("unrelated");

const OWNER = Actor.cases.Client.make({});

const INVITE = InviteId.make("inv_privacy");

const CAPABILITY = "cap_privacy";

const GRAPH = ShareTarget.cases.Constellation.make({ constellationId: CID });

const direct = (sessionId: SessionId) => ShareTarget.cases.Session.make({ sessionId });

const session = (id: SessionId, starterId?: SessionId, parentSessionId: SessionId | null = null) =>
  DomainEvent.cases.SessionCreated.make({
    starter:
      starterId === undefined
        ? Starter.cases.User.make({})
        : Starter.cases.AgentSession.make({ sessionId: starterId }),
    session: new AgentSession({
      id,
      workspaceId: WS,
      harness: "claude",
      title: id,
      cwd: "/repo",
      worktreeId: null,
      state: "starting",
      permissionMode: "supervised",
      model: null,
      effort: null,
      parentSessionId,
      forkedFromTurnId: parentSessionId === null ? null : TurnId.make(`${parentSessionId}-turn`),
      harnessCursor: null,
      turnCount: 0,
      contextUsage: null,
      lastError: null,
      createdAt: AT,
      updatedAt: AT,
    }),
  });

const commit = (store: EventStore["Service"], ...events: ReadonlyArray<DomainEvent>) =>
  store.commit({ commandId: null, decide: () => Effect.succeed(events) });

const seed = (store: EventStore["Service"]) =>
  commit(
    store,
    DomainEvent.cases.WorkspaceRegistered.make({
      workspace: new Workspace({
        id: WS,
        path: "/repo",
        name: "repo",
        isGitRepo: false,
        worktreeRoot: "/repo.worktrees",
        hidden: false,
        registeredAt: AT,
      }),
    }),
    session(LEAD),
    session(PRIVATE),
    session(OTHER),
    DomainEvent.cases.ConstellationStarted.make({
      constellationId: CID,
      revision: 0,
      constellation: planned().graph,
    })
  );

const addWorker = (id = PRIVATE, attemptId = "a-private") =>
  DomainEvent.cases.AttemptStarted.make({
    constellationId: CID,
    revision: 5,
    attempt: draft(undefined, attemptId, id),
  });

const addLead = () =>
  DomainEvent.cases.LeadChanged.make({
    constellationId: CID,
    revision: 5,
    from: LEAD,
    to: PRIVATE,
    summary: "Transfer to the existing Agent Session.",
  });

const addNavigator = () =>
  DomainEvent.cases.NavigatorAttached.make({
    constellationId: CID,
    revision: 5,
    sessionId: PRIVATE,
  });

const addInspector = (worker: ReturnType<typeof addWorker>) =>
  DomainEvent.cases.InspectionStarted.make({
    constellationId: CID,
    revision: 6,
    attemptId: worker.attempt.id,
    attemptRevision: 1,
    inspectionId: "i1",
    sessionId: PRIVATE,
    head: "abc",
    accept: false,
    at: AT,
  });

const fence = (store: EventStore["Service"], id = PRIVATE) =>
  store.memoryPrivacy.serialize(store.memoryPrivacy.recordExposure(id));

const host = (root: string, server: FakeIssuer, fetch: Fetch = server.fetch) => {
  const { shares } = lazyShares({
    path: join(root, "shares.sqlite"),
    shares: { fetch, now: server.now, timing: { waitS: 2, pauseMs: 5, retryMs: 20 } },
  });

  const liveClock = Effect.runSync(Clock.Clock);
  const nanos = () => BigInt(server.now()) * 1_000_000n;

  const clock = Layer.succeed(Clock.Clock)({
    currentTimeMillis: Effect.sync(server.now),
    currentTimeMillisUnsafe: server.now,
    currentTimeNanos: Effect.sync(nanos),
    currentTimeNanosUnsafe: nanos,
    monotonicTimeNanos: liveClock.monotonicTimeNanos,
    monotonicTimeNanosUnsafe: () => liveClock.monotonicTimeNanosUnsafe(),
    sleep: (duration) => liveClock.sleep(duration),
  });

  return ShareTargetsLive.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        shares.pipe(
          Layer.provide(
            Layer.merge(
              HostSecrets.memory(),
              Layer.succeed(TeammateConnections)({ serve: () => Effect.void })
            )
          )
        ),
        EventStore.layerSqlite(join(root, "state.sqlite")).pipe(Layer.provide(clock)),
        ShareBook.layer
      )
    )
  );
};

const withIssuer = async (run: (server: FakeIssuer) => Promise<void>, now?: () => number) => {
  const server = await startFakeIssuer({ now });
  server.invite(INVITE, CAPABILITY);

  try {
    await run(server);
  } finally {
    server.stop();
  }
};

const invite = (server: FakeIssuer, target: ShareTarget, expiresAt: string | null = null) => ({
  target,
  personId: PersonId.make("p1"),
  inviteeLogin: "octocat",
  role: "commenter" as const,
  expiresAt,
  issuer: server.issuer,
  inviteId: INVITE,
  hostCapability: Redacted.make(CAPABILITY),
});

const refusal = <A, E extends { readonly _tag: string; readonly message: string }>(
  effect: Effect.Effect<A, E>
) =>
  effect.pipe(
    Effect.map(() => null),
    Effect.catch((error) => Effect.succeed(error))
  );

test("after restart, a fenced Agent Session blocks direct and Constellation Shares but not unrelated Shares", async () => {
  const root = tempDir("pl-share-fence-");

  await withIssuer(async (server) => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        yield* seed(store);
        yield* commit(store, addWorker());
        yield* fence(store);
      }).pipe(Effect.provide(host(root, server)))
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        const shares = yield* Shares;

        for (const target of [direct(PRIVATE), GRAPH]) {
          const rejected = yield* refusal(shares.create(invite(server, target), OWNER));

          expect(rejected).toBeInstanceOf(ShareRefused);
          expect(rejected).toMatchObject({ reason: "private-context" });
        }

        expect(yield* shares.every).toEqual([]);
        const share = yield* shares.create(invite(server, direct(OTHER)), OWNER);
        expect(share.target).toEqual(direct(OTHER));
      }).pipe(Effect.provide(host(root, server)))
    );
  });
});

test("a private Fork through a starter blocks Shares of both ancestors after archiving and reopening", async () => {
  const root = tempDir("pl-share-lineage-");
  const started = SessionId.make("started-by-lead");
  const fork = SessionId.make("private-fork");

  await withIssuer(async (server) => {
    const layer = host(root, server);

    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        yield* seed(store);
        yield* commit(
          store,
          session(started, LEAD),
          session(fork, undefined, started),
          DomainEvent.cases.SessionStateChanged.make({
            sessionId: LEAD,
            state: "archived",
            reason: null,
          })
        );
        yield* fence(store, fork);
      }).pipe(Effect.provide(layer))
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        const shares = yield* Shares;

        for (const target of [direct(started), direct(LEAD), GRAPH])
          expect(yield* refusal(shares.create(invite(server, target), OWNER))).toMatchObject({
            reason: "private-context",
          });

        expect(yield* shares.every).toEqual([]);
        expect((yield* shares.create(invite(server, direct(OTHER)), OWNER)).target).toEqual(
          direct(OTHER)
        );
      }).pipe(Effect.provide(layer))
    );
  });
});

test("Share create rechecks the fence after waiting for the issuer", async () => {
  const root = tempDir("pl-share-order-");
  const requested = Promise.withResolvers<void>();
  const response = Promise.withResolvers<void>();
  await withIssuer(async (server) => {
    const fetch: Fetch = (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);

      if (
        request.method !== "GET" ||
        url.pathname !== `/v1/shares/${INVITE}/devices` ||
        url.searchParams.get("wait") !== "0"
      )
        return server.fetch(input, init);

      requested.resolve();

      return response.promise.then(() => server.fetch(input, init));
    };

    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        const shares = yield* Shares;
        yield* seed(store);

        const creating = yield* Effect.forkChild(
          refusal(shares.create(invite(server, direct(PRIVATE)), OWNER))
        );

        try {
          const reachedIssuer = yield* Effect.raceFirst(
            Effect.promise(() => requested.promise).pipe(Effect.as(true)),
            Fiber.await(creating).pipe(Effect.as(false))
          ).pipe(Effect.timeout("10 seconds"));

          expect(reachedIssuer).toBe(true);
          yield* fence(store);
        } finally {
          response.resolve();
        }

        expect(yield* Fiber.join(creating)).toMatchObject({ reason: "private-context" });
        expect(yield* shares.every).toEqual([]);
      }).pipe(Effect.provide(host(root, server, fetch)))
    );
  });
}, 15_000);

const EXISTING_WORKER = addWorker(OTHER, "a-existing");

test.each([
  ["Worker", addWorker],
  ["Lead", addLead],
  ["Navigator", addNavigator],
  ["Inspector", () => addInspector(EXISTING_WORKER)],
] as const)("a live Constellation Share refuses attaching a fenced %s", async (_role, attach) => {
  const root = tempDir("pl-share-attach-");

  await withIssuer((server) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        const shares = yield* Shares;
        yield* seed(store);
        yield* commit(store, EXISTING_WORKER);
        yield* shares.create(invite(server, GRAPH), OWNER);
        yield* fence(store);
        const previous = (yield* store.model).sequence;

        expect(yield* refusal(commit(store, attach()))).toBeInstanceOf(ServiceError);
        expect((yield* store.model).sequence).toBe(previous);
      }).pipe(Effect.provide(host(root, server)))
    )
  );
});

test("an existing Constellation Share blocks exposure to a subsequently attached Worker", async () => {
  const root = tempDir("pl-share-first-");

  await withIssuer((server) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        const shares = yield* Shares;
        yield* seed(store);
        yield* shares.create(invite(server, GRAPH), OWNER);
        yield* commit(store, addWorker());

        expect(yield* refusal(fence(store))).toMatchObject({ reason: "ineligible" });
      }).pipe(Effect.provide(host(root, server)))
    )
  );
});

test("expiry alone does not let a fenced Worker join a shared Constellation", async () => {
  const root = tempDir("pl-share-clock-");
  const beforeExpiry = Date.parse("2024-01-01T00:00:00.000Z");
  let now = beforeExpiry;
  const expiresAt = new Date(now + 1000).toISOString();

  await withIssuer(
    (server) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const store = yield* EventStore;
          const shares = yield* Shares;
          yield* seed(store);
          const share = yield* shares.create(invite(server, GRAPH, expiresAt), OWNER);
          now += 1001;
          yield* fence(store);
          expect(yield* refusal(commit(store, addWorker()))).toBeInstanceOf(ServiceError);

          yield* commit(store, addWorker(OTHER, "a-public"));
          expect((yield* shares.every).filter((entry) => isShareLive(entry, now))).toEqual([]);

          now = beforeExpiry;
          expect((yield* shares.every).filter((entry) => isShareLive(entry, now))).toEqual([share]);
          expect(
            (yield* store.model).constellations.get(CID)?.graph.attempts.map((a) => a.sessionId)
          ).toEqual([OTHER]);
          yield* shares.revoke(share.id, OWNER);
          yield* commit(store, addWorker());
          expect(
            (yield* store.model).constellations.get(CID)?.graph.attempts.map((a) => a.sessionId)
          ).toEqual([OTHER, PRIVATE]);
        }).pipe(Effect.provide(host(root, server)))
      ),
    () => now
  );
});

test("a private Lead Handover fences the successor and the Constellation", async () => {
  const root = tempDir("pl-share-handover-");

  await withIssuer((server) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        const shares = yield* Shares;
        yield* seed(store);
        yield* fence(store, LEAD);
        yield* commit(store, addLead());
        expect((yield* store.model).constellations.get(CID)?.graph.leadSessionId).toBe(PRIVATE);

        for (const target of [direct(PRIVATE), GRAPH])
          expect(yield* refusal(shares.create(invite(server, target), OWNER))).toMatchObject({
            reason: "private-context",
          });
      }).pipe(Effect.provide(host(root, server)))
    )
  );
});

test("a private Lead Handover refuses a previously shared successor, while an ordinary Handover works", async () => {
  const root = tempDir("pl-share-prior-handover-");

  await withIssuer((server) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        const shares = yield* Shares;
        yield* seed(store);
        const share = yield* shares.create(invite(server, direct(PRIVATE)), OWNER);
        yield* shares.revoke(share.id, OWNER);
        yield* fence(store, LEAD);
        expect(yield* refusal(commit(store, addLead()))).toBeInstanceOf(ServiceError);
        expect((yield* store.model).constellations.get(CID)?.graph.leadSessionId).toBe(LEAD);
      }).pipe(Effect.provide(host(root, server)))
    )
  );

  const ordinary = tempDir("pl-share-ordinary-handover-");
  await withIssuer((server) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        const shares = yield* Shares;
        yield* seed(store);
        const share = yield* shares.create(invite(server, direct(PRIVATE)), OWNER);
        yield* commit(store, addLead());
        expect((yield* store.model).constellations.get(CID)?.graph.leadSessionId).toBe(PRIVATE);
        expect(yield* shares.every).toEqual([share]);
      }).pipe(Effect.provide(host(ordinary, server)))
    )
  );
});
