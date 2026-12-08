import { expect, test } from "bun:test";
import { join } from "node:path";
import { DomainEvent, SessionId, VulnerabilityFeedItem, Worktree } from "@polaris/protocol";
import { Effect, Stream } from "effect";
import { worktreeIdFor } from "../engine/decider.ts";
import { tempDir } from "../platform/tempDir.testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { Vulnerabilities } from "./service.ts";
import {
  finish,
  FINDER,
  fixtureSession,
  HOME,
  layerAt,
  record,
  seed,
  start,
} from "./service.testing.ts";

const cwd = "/code/ws-home.worktrees/feature";

const worktreeId = worktreeIdFor(cwd);

const replacement = SessionId.make("s-replacement");

const commit = (...events: ReadonlyArray<DomainEvent>) =>
  EventStore.use((store) =>
    store.commit({ commandId: null, decide: () => Effect.succeed(events) })
  );

const detect = (sessionId: SessionId) =>
  commit(
    DomainEvent.cases.WorktreeDetected.make({
      worktree: new Worktree({
        id: worktreeId,
        workspaceId: HOME,
        path: cwd,
        branch: "feature",
        head: "0123456789012345678901234567890123456789",
        createdBySessionId: sessionId,
        isMain: false,
      }),
    }),
    DomainEvent.cases.SessionCreated.make({
      session: fixtureSession(
        sessionId,
        HOME,
        "claude",
        null,
        sessionId === replacement
          ? { cwd: join(cwd, "src"), worktreeId: null }
          : { cwd, worktreeId }
      ),
    })
  );

const book = Vulnerabilities.use((service) => service.book(HOME, worktreeId));

const removed = DomainEvent.cases.WorktreeRemoved.make({ workspaceId: HOME, worktreeId });

test("re-creating a Worktree at the same path and HEAD starts an empty book after restart", async () => {
  const db = join(tempDir("polaris-checkout-book-"), "state.sqlite");
  const finding = "The same finding in both checkouts";

  await Effect.runPromise(
    Effect.gen(function* () {
      yield* seed;
      yield* detect(FINDER);
      yield* start(FINDER);
      yield* record(FINDER, finding);
      yield* finish(FINDER);
      expect([...(yield* book).vulnerabilities.keys()].map(String)).toEqual(["V-1"]);

      yield* commit(removed);
      yield* detect(replacement);
    }).pipe(Effect.provide(layerAt(db)))
  );

  await Effect.runPromise(
    Effect.gen(function* () {
      const empty = yield* book;
      expect([...empty.sweeps.keys()]).toEqual([]);
      expect([...empty.vulnerabilities.keys()]).toEqual([]);

      yield* start(replacement);
      yield* record(replacement, finding);
      const fresh = yield* book;
      expect([...fresh.sweeps.keys()].map(String)).toEqual(["S-2"]);
      expect([...fresh.vulnerabilities.keys()].map(String)).toEqual(["V-2"]);
    }).pipe(Effect.provide(layerAt(db)))
  );
});

test("a live Worktree watch resets when that checkout is removed", async () => {
  const items = await Effect.runPromise(
    Effect.gen(function* () {
      yield* seed;
      yield* detect(FINDER);
      yield* start(FINDER);
      yield* record(FINDER, "Before removal");
      const service = yield* Vulnerabilities;

      return yield* service.watch(HOME, worktreeId).pipe(
        Stream.take(2),
        Stream.zipWithIndex,
        Stream.tap(([, index]) => (index === 0 ? commit(removed) : Effect.void)),
        Stream.map(([item]) => item),
        Stream.runCollect
      );
    }).pipe(Effect.provide(layerAt(":memory:")))
  );

  expect(items.filter(VulnerabilityFeedItem.guards.Snapshot).map(({ list }) => list)).toMatchObject(
    [
      { sweeps: [{ id: "S-1" }], vulnerabilities: [{ id: "V-1" }] },
      { sweeps: [], vulnerabilities: [] },
    ]
  );
});
