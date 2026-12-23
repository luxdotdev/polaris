/**
 * An index pass leaves the Daemon's thread free: writes commit in slices with a turn of the
 * event loop between them, and a pass in progress holds up neither a session stream nor
 * `usage.query`. `nonBlocking.nightly.test.ts` measures the stalls themselves.
 */
import { afterEach, expect, spyOn, test } from "bun:test";
import { join } from "node:path";
import { Command, SessionId, SessionPlacement } from "@polaris/protocol";
import { Deferred, Effect, Fiber, Layer, Predicate, Stream } from "effect";
import { Engine } from "../engine/Engine.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
} from "../engine/testing.ts";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { openUsageDb } from "./db.ts";
import { queryBuckets } from "./query.ts";
import { inProcessRunner } from "./runner.ts";
import { UsageIndex } from "./service.ts";
import { UsageSessions } from "./sessions.ts";
import {
  claudeLine,
  codexMeta,
  codexTokenCount,
  codexTurnContext,
  type FixtureHost,
  fixtureHost,
  usageUserClient,
} from "./testing.ts";
import { UsageIndexLive } from "./UsageIndex.ts";
import { UsageRpcsLive } from "./UsageRpcs.ts";
import { writerOver } from "./writer.ts";

const hosts: Array<FixtureHost> = [];

afterEach(() => {
  for (const host of hosts.splice(0)) host.cleanup();
});

const RESPONSES = 200;

/** One Claude transcript and one Codex rollout, each with `RESPONSES` responses of one output token. */
const twoLogs = () => {
  const host = fixtureHost();
  hosts.push(host);
  const start = Date.parse("2026-09-01T00:00:00Z");
  const at = (i: number) => new Date(start + i * 1000).toISOString();

  host.append(
    join(host.claudeProjects, "claude-long.jsonl"),
    ...Array.from({ length: RESPONSES }, (_, i) =>
      claudeLine({ session: "claude-long", ts: at(i), msg: `m-${i}`, output: 1 })
    )
  );
  host.append(
    join(host.codexSessions, "rollout-2026-09-01-long.jsonl"),
    codexMeta("codex-long", at(0)),
    codexTurnContext(at(0), "gpt-5.5"),
    ...Array.from({ length: RESPONSES }, (_, i) =>
      codexTokenCount(at(i), { input: (i + 1) * 100, output: i + 1 })
    )
  );

  return host;
};

test("index writes commit a few milliseconds at a time, with a turn of the event loop between", async () => {
  const host = twoLogs();
  using db = openUsageDb(":memory:");
  const writer = writerOver(db);
  // Each reading of the clock is a millisecond later, so a slice's length is a count of rows.
  let clockMs = 0;
  let rows = 0;
  let loopTurned = true;
  const slices: Array<{ rows: number; afterTurn: boolean }> = [];

  const runner = inProcessRunner({
    db,
    writer: {
      ...writer,
      insertClaude: (entry, key) => {
        rows++;
        writer.insertClaude(entry, key);
      },
      insertUsage: (row, key) => {
        rows++;
        writer.insertUsage(row, key);
      },
      transaction: (body) => {
        rows = 0;
        const afterTurn = loopTurned;
        writer.transaction(body);

        if (rows === 0) return;
        slices.push({ rows, afterTurn });
        loopTurned = false;
        // Queued before the pass can queue its own continuation, so it runs first.
        setImmediate(() => {
          loopTurned = true;
        });
      },
    },
    env: host.env,
    gcEveryBytes: Infinity,
  });

  const now = spyOn(performance, "now").mockImplementation(() => clockMs++);

  try {
    await runner.run({ op: "pass", harnesses: ["claude", "codex"], links: [], backfill: false });
  } finally {
    now.mockRestore();
  }

  expect(slices.reduce((sum, slice) => sum + slice.rows, 0)).toBe(RESPONSES * 2);
  expect(Math.max(...slices.map((slice) => slice.rows))).toBeLessThanOrEqual(4);
  expect(slices.filter((slice) => !slice.afterTurn)).toEqual([]);

  const buckets = queryBuckets(db, { harness: null, sessionId: null, from: 0, to: 4e12 });
  expect(buckets.reduce((sum, bucket) => sum + bucket.tokens.output, 0)).toBe(RESPONSES * 2);
});

test("a session keeps streaming and usage.query answers while the first index pass is held", async () => {
  const host = twoLogs();
  const codex = makeFakeDriver("codex");

  const engine = engineLayer({
    filename: join(tempDir(), "state.sqlite"),
    fakes: makeFakes(),
    drivers: [codex],
  });

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const passStarted = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();

        // The first pass asks for every session's cursors before it reads a log.
        const heldSessions = Layer.effect(
          UsageSessions,
          Effect.map(UsageSessions, (sessions) =>
            UsageSessions.of({
              ...sessions,
              history: Deferred.succeed(passStarted, undefined).pipe(
                Effect.andThen(Deferred.await(release)),
                Effect.andThen(sessions.history)
              ),
            })
          )
        ).pipe(Layer.provide(UsageSessions.layer));

        const usage = UsageRpcsLive.pipe(
          Layer.provideMerge(
            UsageIndexLive({ env: host.env, dbPath: join(host.root, "usage.sqlite") })
          ),
          Layer.provide(heldSessions)
        );

        yield* Effect.gen(function* () {
          const engineService = yield* Engine;

          const dispatch = (command: Command) =>
            engineService.dispatch({ commandId: cid(), command, deviceLabel: "test" });

          yield* dispatch(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }));
          const model = yield* waitFor((m) => m.workspaces.size > 0);
          const workspace = [...model.workspaces.values()][0]!;
          const sessionId = SessionId.make("streaming");

          yield* dispatch(
            Command.cases.StartSession.make({
              sessionId,
              workspaceId: workspace.id,
              harness: "codex",
              placement: SessionPlacement.cases.InPlace.make({}),
              permissionMode: "supervised",
              model: null,
              effort: null,
              prompt: "stream",
              attachments: [],
            })
          );
          yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "working");
          const harness = codex.latest(sessionId)!;
          const turnId = harness.turns[0]!.turnId;

          const client = yield* usageUserClient;

          const all = {
            from: "2026-01-01T00:00:00Z",
            to: "2027-01-01T00:00:00Z",
            harness: null,
            sessionId: null,
          };

          const early = yield* client["usage.query"](all);
          yield* Deferred.await(passStarted);
          expect(early).toMatchObject({ indexing: true, buckets: [] });

          const subscribed = yield* Deferred.make<void>();

          const delta = yield* engineService
            .subscribeSession({ sessionId, afterSequence: null, turnLimit: 1 })
            .pipe(
              Stream.tap(() => Deferred.succeed(subscribed, undefined)),
              Stream.filter((item) => Predicate.isTagged(item, "Delta")),
              Stream.runHead,
              Effect.forkChild
            );

          yield* Deferred.await(subscribed);
          harness.emit(
            HarnessEvent.ItemDelta({ turnId, itemId: "m1", field: "text", text: "during" })
          );
          expect(yield* Effect.flatMap(Fiber.join(delta), Effect.fromOption)).toMatchObject({
            text: "during",
          });
          expect(yield* Deferred.isDone(release)).toBe(false);

          yield* Deferred.succeed(release, undefined);
          yield* Effect.flatMap(UsageIndex, (index) => index.refresh());
          const final = yield* client["usage.query"](all);
          expect(final.buckets.reduce((sum, b) => sum + b.tokens.output, 0)).toBe(RESPONSES * 2);
        }).pipe(Effect.provide(Layer.merge(usage, engine).pipe(Layer.provideMerge(engine))));
      })
    )
  );
}, 60_000);
