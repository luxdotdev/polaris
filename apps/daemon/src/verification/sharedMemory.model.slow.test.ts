import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  AgentSession,
  Constellation,
  ConstellationId,
  ConstellationSettings,
  DomainEvent,
  HostId,
  PersonId,
  SessionId,
  Share,
  ShareId,
  SharePerson,
  SHARE_ROLE_GRANTS,
  ShareTarget,
  Starter,
  TurnId,
  WorkspaceId,
} from "@polaris/protocol";
import { Effect, Exit } from "effect";
import fc from "fast-check";
import { tempDir } from "../engine/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { pbtAssert, pbtRuns, pbtSeed, pbtTimeout } from "./pbt.ts";

const PARENT = SessionId.make("parent");

const CHILD = SessionId.make("child");

const LEAD = SessionId.make("separate-lead");

const GRAPH = ConstellationId.make("graph");

const WS = WorkspaceId.make("ws");

const AT = "2026-12-07T00:00:00.000Z";

const targetOf = (sessionId: SessionId) => ShareTarget.cases.Session.make({ sessionId });

const graphTarget = ShareTarget.cases.Constellation.make({ constellationId: GRAPH });

type Ancestry = "Parent" | "Starter";

const created = (id: SessionId, ancestor: SessionId | null = null, via: Ancestry = "Parent") => {
  const parent = via === "Parent" ? ancestor : null;

  return DomainEvent.cases.SessionCreated.make({
    starter:
      via === "Starter" && ancestor !== null
        ? Starter.cases.AgentSession.make({ sessionId: ancestor })
        : Starter.cases.User.make({}),
    session: new AgentSession({
      id,
      workspaceId: WS,
      harness: "codex",
      title: id,
      cwd: "/code",
      worktreeId: null,
      state: "dormant",
      permissionMode: "supervised",
      model: null,
      effort: null,
      celestial: null,
      parentSessionId: parent,
      forkedFromTurnId: parent === null ? null : TurnId.make(`${parent}-turn`),
      harnessCursor: null,
      turnCount: 0,
      contextUsage: null,
      lastError: null,
      createdAt: AT,
      updatedAt: AT,
    }),
  });
};

const direct = (target: ShareTarget, revokedAt: string | null = null) =>
  new Share({
    id: ShareId.make("share-one"),
    target,
    issuer: "https://example.com",
    person: new SharePerson({
      id: PersonId.make("teammate"),
      login: "teammate",
      name: "Teammate",
      avatarUrl: null,
      commitEmail: null,
    }),
    role: "commenter",
    grant: SHARE_ROLE_GRANTS.commenter,
    createdAt: AT,
    expiresAt: "2099-01-01T00:00:00.000Z",
    revokedAt,
  });

const commit = (store: EventStore["Service"], ...events: ReadonlyArray<DomainEvent>) =>
  store.commit({ commandId: null, decide: () => Effect.succeed(events) });

const expose = ({ memoryPrivacy }: EventStore["Service"], id: SessionId) =>
  memoryPrivacy.serialize(memoryPrivacy.recordExposure(id));

const attach = (sessionId: SessionId) =>
  DomainEvent.cases.NavigatorAttached.make({
    constellationId: GRAPH,
    revision: 1,
    sessionId,
  });

const seedGraph = DomainEvent.cases.ConstellationStarted.make({
  constellationId: GRAPH,
  revision: 0,
  constellation: new Constellation({
    id: GRAPH,
    workspaceId: WS,
    hostId: HostId.make("host"),
    leadSessionId: LEAD,
    name: "Graph",
    state: "running",
    revision: 0,
    settings: ConstellationSettings.make({}),
    tasks: [],
    attempts: [],
    pendingNotifications: [],
    createdAt: AT,
    updatedAt: AT,
  }),
});

const variants = ["expose", "createChild", "shareChild", "attach", "exposeChild"] as const;

type Step = (typeof variants)[number];

interface Model {
  parentExposure: boolean;
  child: "absent" | "private" | "exposed" | "shared";
  parentShared: boolean;
}

const apply = (state: Model, step: Step, via: Ancestry): boolean => {
  switch (step) {
    case "expose":
      if (state.parentShared) return false;
      state.parentExposure = true;

      return true;
    case "createChild":
      if (state.child !== "absent") return false;
      state.child = state.parentExposure && via === "Parent" ? "exposed" : "private";

      return true;
    case "shareChild":
      if (state.child === "absent" || state.child === "exposed") return false;
      state.child = "shared";

      return true;
    case "attach":
      if (state.parentExposure || state.child === "exposed") return false;
      state.parentShared = true;

      return true;
    case "exposeChild":
      if (state.child === "absent" || state.child === "shared" || state.parentShared) return false;
      state.child = "exposed";

      return true;
  }
};

const exercise = (steps: ReadonlyArray<Step>, via: Ancestry) =>
  Effect.gen(function* () {
    const store = yield* EventStore;
    const { memoryPrivacy } = store;
    yield* commit(store, created(PARENT), created(LEAD), seedGraph);
    const shares = [direct(graphTarget)];
    memoryPrivacy.bindShares(Effect.sync(() => shares));
    const model: Model = { parentExposure: false, child: "absent", parentShared: false };

    const actions = {
      expose: Effect.exit(expose(store, PARENT)).pipe(Effect.map(Exit.isSuccess)),
      exposeChild: Effect.exit(expose(store, CHILD)).pipe(Effect.map(Exit.isSuccess)),
      createChild: store
        .commit({
          commandId: null,
          decide: (current) =>
            Effect.succeed(current.sessions.has(CHILD) ? [] : [created(CHILD, PARENT, via)]),
        })
        .pipe(Effect.map((result) => "envelopes" in result && result.envelopes.length > 0)),
      attach: Effect.exit(commit(store, attach(PARENT))).pipe(Effect.map(Exit.isSuccess)),
      shareChild: memoryPrivacy.serialize(
        Effect.gen(function* () {
          const now = yield* store.model;
          const target = targetOf(CHILD);

          if (!now.sessions.has(CHILD) || !memoryPrivacy.allowsTarget(now, target)) return false;
          shares.push(direct(target));

          return true;
        })
      ),
    };

    for (const step of steps) {
      expect(yield* actions[step]).toBe(apply(model, step, via));
      expect(memoryPrivacy.exposed(PARENT)).toBe(model.parentExposure);
      expect(memoryPrivacy.exposed(CHILD)).toBe(model.child === "exposed");
      expect(
        (yield* store.model).constellations.get(GRAPH)?.graph.navigatorSessionId === PARENT
      ).toBe(model.parentShared);
    }
  });

test.each(["Starter", "Parent"] as const)(
  "the store agrees with the Share and exposure ordering model for %s ancestry",
  async (via) => {
    await pbtAssert(
      import.meta.path,
      fc.asyncProperty(
        fc.shuffledSubarray([...variants], { minLength: variants.length }),
        (steps) =>
          Effect.runPromise(
            exercise(steps, via).pipe(Effect.provide(EventStore.layerSqlite(":memory:")))
          )
      ),
      { numRuns: pbtRuns(35), ...pbtSeed() }
    );
  },
  pbtTimeout(pbtRuns(35), 200)
);

test("content-free fences survive repair and reopening with no pilot services", async () => {
  const file = join(tempDir(), "state.sqlite");
  const grandchild = SessionId.make("grandchild");
  const layer = EventStore.layerSqlite(file);

  await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;
      store.memoryPrivacy.bindShares(Effect.succeed([]));
      yield* commit(store, created(PARENT));
      yield* expose(store, PARENT);
      yield* commit(store, created(CHILD, PARENT));
      yield* commit(store, created(grandchild, CHILD));
    }).pipe(Effect.provide(layer))
  );

  // Repairing a migration ledger can rerun DDL; it must not recreate the authoritative metadata.
  {
    using db = new Database(file);
    expect(db.run("DELETE FROM effect_sql_migrations WHERE name = 'private_memory'").changes).toBe(
      1
    );
  }

  await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;
      const model = yield* store.model;

      for (const id of [PARENT, CHILD, grandchild]) {
        expect(model.sessions.has(id)).toBe(true);
        expect(store.memoryPrivacy.allowsTarget(model, targetOf(id))).toBe(false);
      }
    }).pipe(Effect.provide(layer))
  );
});

test.each(["Starter", "Parent"] as const)(
  "direct Share history on %s ancestry blocks exposure, even after revocation",
  async (via) => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        const { memoryPrivacy } = store;
        yield* commit(store, created(PARENT), created(CHILD, PARENT, via), created(LEAD));

        for (const revokedAt of [null, AT]) {
          memoryPrivacy.bindShares(Effect.succeed([direct(targetOf(PARENT), revokedAt)]));
          expect(yield* memoryPrivacy.isPrivate(CHILD)).toBe(false);
          expect(Exit.isFailure(yield* Effect.exit(expose(store, CHILD)))).toBe(true);
          expect(memoryPrivacy.exposed(CHILD)).toBe(false);
        }

        yield* expose(store, LEAD);
        expect(memoryPrivacy.exposed(LEAD)).toBe(true);
      }).pipe(Effect.provide(EventStore.layerSqlite(":memory:")))
    );
  }
);

test("an unresolved ancestor refuses new exposure without fencing the receiver", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;
      yield* commit(store, created(CHILD, PARENT, "Starter"));
      store.memoryPrivacy.bindShares(Effect.succeed([]));

      expect(Exit.isFailure(yield* Effect.exit(expose(store, CHILD)))).toBe(true);
      expect(store.memoryPrivacy.exposed(CHILD)).toBe(false);
    }).pipe(Effect.provide(EventStore.layerSqlite(":memory:")))
  );
});

test("legacy coverage blocks new exposure, not unrelated graph changes", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;
      const other = SessionId.make("unrelated-navigator");
      yield* commit(
        store,
        created(PARENT),
        created(CHILD, PARENT, "Starter"),
        created(LEAD),
        created(other),
        seedGraph
      );
      store.memoryPrivacy.bindShares(Effect.succeed([]));
      yield* expose(store, CHILD);

      store.memoryPrivacy.bindShares(
        Effect.succeed([direct(targetOf(PARENT)), direct(graphTarget)])
      );
      expect(Exit.isFailure(yield* Effect.exit(expose(store, CHILD)))).toBe(true);
      yield* commit(store, attach(other));
      expect((yield* store.model).constellations.get(GRAPH)?.graph.navigatorSessionId).toBe(other);
    }).pipe(Effect.provide(EventStore.layerSqlite(":memory:")))
  );
});

test("a departed Navigator's previously authorized graph feed still excludes its lineage", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;
      const grandchild = SessionId.make("grandchild");
      yield* commit(
        store,
        created(PARENT),
        created(LEAD),
        created(CHILD, PARENT, "Starter"),
        created(grandchild, CHILD),
        seedGraph,
        attach(PARENT)
      );
      store.memoryPrivacy.bindShares(Effect.succeed([direct(graphTarget, AT)]));
      yield* commit(
        store,
        DomainEvent.cases.NavigatorReleased.make({
          constellationId: GRAPH,
          revision: 2,
          sessionId: PARENT,
          reason: "completed",
        })
      );
      expect((yield* store.model).constellations.get(GRAPH)?.graph.navigatorSessionId).toBeNull();

      for (const id of [PARENT, CHILD, grandchild])
        expect(Exit.isFailure(yield* Effect.exit(expose(store, id)))).toBe(true);
    }).pipe(Effect.provide(EventStore.layerSqlite(":memory:")))
  );
});

test("before Shares are bound, an exposed session joins no graph and hands nothing on; other writes commit", async () => {
  const file = join(tempDir(), "state.sqlite");
  const layer = EventStore.layerSqlite(file);
  const other = SessionId.make("unrelated-navigator");
  const fork = SessionId.make("fork");

  await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;
      yield* commit(store, created(PARENT), created(LEAD), created(other), seedGraph);
      store.memoryPrivacy.bindShares(Effect.succeed([]));
      yield* expose(store, PARENT);
    }).pipe(Effect.provide(layer))
  );

  // A restarted Daemon loads the fences before `ShareTargetsLive` binds the Shares.
  await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;

      const refused = (event: DomainEvent) =>
        Effect.map(Effect.exit(commit(store, event)), Exit.isFailure);

      expect(yield* refused(attach(PARENT))).toBe(true);
      expect(yield* refused(created(fork, PARENT))).toBe(true);
      expect((yield* store.model).sessions.has(fork)).toBe(false);

      yield* commit(store, created(CHILD));
      yield* commit(store, attach(other));
      expect((yield* store.model).constellations.get(GRAPH)?.graph.navigatorSessionId).toBe(other);

      store.memoryPrivacy.bindShares(Effect.succeed([]));
      yield* commit(store, created(fork, PARENT));
      expect(store.memoryPrivacy.exposed(fork)).toBe(true);
      yield* commit(store, attach(PARENT));
      expect((yield* store.model).constellations.get(GRAPH)?.graph.navigatorSessionId).toBe(PARENT);
    }).pipe(Effect.provide(layer))
  );
});
