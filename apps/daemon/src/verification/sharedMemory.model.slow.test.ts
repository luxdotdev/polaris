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
  TurnId,
  WorkspaceId,
} from "@polaris/protocol";
import { Effect, Exit } from "effect";
import fc from "fast-check";
import { tempDir } from "../engine/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { pbtRuns, pbtSeed, pbtTimeout } from "./pbt.ts";

const PARENT = SessionId.make("parent");

const CHILD = SessionId.make("child");

const LEAD = SessionId.make("separate-lead");

const GRAPH = ConstellationId.make("graph");

const WS = WorkspaceId.make("ws");

const AT = "2026-12-07T00:00:00.000Z";

const targetOf = (sessionId: SessionId) => ShareTarget.cases.Session.make({ sessionId });

const graphTarget = ShareTarget.cases.Constellation.make({ constellationId: GRAPH });

const created = (id: SessionId, parent: SessionId | null = null) =>
  DomainEvent.cases.SessionCreated.make({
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

const direct = (target: ShareTarget) =>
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
    revokedAt: null,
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

const variants = ["expose", "fork", "shareChild", "attach", "exposeChild"] as const;

type Step = (typeof variants)[number];

interface Model {
  parentExposure: boolean;
  child: "absent" | "private" | "exposed" | "shared";
  parentShared: boolean;
}

const apply = (state: Model, step: Step): boolean => {
  switch (step) {
    case "expose":
      if (state.parentShared) return false;
      state.parentExposure = true;

      return true;
    case "fork":
      if (state.child !== "absent") return false;
      state.child = state.parentExposure ? "exposed" : "private";

      return true;
    case "shareChild":
      if (state.child === "absent" || state.child === "exposed") return false;
      state.child = "shared";

      return true;
    case "attach":
      if (state.parentExposure) return false;
      state.parentShared = true;

      return true;
    case "exposeChild":
      if (state.child === "absent" || state.child === "shared") return false;
      state.child = "exposed";

      return true;
  }
};

const exercise = (steps: ReadonlyArray<Step>) =>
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
      fork: store
        .commit({
          commandId: null,
          decide: (current) =>
            Effect.succeed(current.sessions.has(CHILD) ? [] : [created(CHILD, PARENT)]),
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
      expect(yield* actions[step]).toBe(apply(model, step));
      expect(memoryPrivacy.exposed(PARENT)).toBe(model.parentExposure);
      expect(memoryPrivacy.exposed(CHILD)).toBe(model.child === "exposed");
      expect(
        (yield* store.model).constellations.get(GRAPH)?.graph.navigatorSessionId === PARENT
      ).toBe(model.parentShared);
    }
  });

test(
  "the store agrees with the Share, exposure and Fork ordering model",
  async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.shuffledSubarray([...variants], { minLength: variants.length }),
        (steps) =>
          Effect.runPromise(
            exercise(steps).pipe(Effect.provide(EventStore.layerSqlite(":memory:")))
          )
      ),
      { numRuns: pbtRuns(35), ...pbtSeed() }
    );
  },
  pbtTimeout(pbtRuns(35), 40)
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

test("a Navigator with a previously authorized feed cannot gain memory after leaving its graph", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;
      yield* commit(store, created(PARENT), created(LEAD), seedGraph, attach(PARENT));
      store.memoryPrivacy.bindShares(Effect.succeed([direct(graphTarget)]));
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
      expect(Exit.isFailure(yield* Effect.exit(expose(store, PARENT)))).toBe(true);
    }).pipe(Effect.provide(EventStore.layerSqlite(":memory:")))
  );
});
