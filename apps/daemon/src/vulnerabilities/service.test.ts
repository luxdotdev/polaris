/**
 * Vulnerabilities over a real store (ADR 0123): what a restart loads, what removing a
 * Workspace drops, what the Host stream leaves out, Risk Finding links, and the user's RPCs.
 */
import { tempDir } from "../platform/tempDir.testing.ts";
import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import {
  Actor,
  CommandId,
  DomainEvent,
  LayerRun,
  LineRange,
  NotFound,
  RiskFinding,
  RiskFindingId,
  RiskSummary,
  RiskSummaryId,
  RiskSummaryKey,
  RiskSummaryLayers,
  RiskSummaryRef,
  ReviewSubject,
  VULNERABILITY_EVENT_TAGS,
  VulnerabilityLink,
  VulnerabilityList,
  VulnerabilityRpcs,
  type WorkspaceId,
} from "@polaris/protocol";
import { Deferred, Effect, Fiber, Layer, Result, Schema, type Scope, Stream } from "effect";
import { RpcTest } from "effect/rpc";
import { EventStore } from "../store/EventStore.ts";
import { VulnerabilityCaller } from "./commands.ts";
import { v } from "./decider.testing.ts";
import { VulnerabilityRpcsLive } from "./rpc.ts";
import { listOf, Vulnerabilities } from "./service.ts";
import {
  AT,
  AWAY,
  finish,
  FINDER,
  fix,
  FIXER,
  HOME,
  layerAt,
  OUTSIDER,
  record,
  seed,
  start,
  VERIFIER,
} from "./service.testing.ts";

const storeFile = () => join(tempDir("polaris-vulns-"), "state.sqlite");

const run = <A, E>(file: string, program: Effect.Effect<A, E, EventStore | Vulnerabilities>) =>
  Effect.runPromise(program.pipe(Effect.provide(layerAt(file))));

const encoded = Schema.encodeSync(VulnerabilityList);

const listIn = (workspaceId: WorkspaceId) =>
  Effect.flatMap(Vulnerabilities, (vulnerabilities) =>
    Effect.map(vulnerabilities.book(workspaceId), (book) => encoded(listOf(book)))
  );

/** V-1 found, fixed and confirmed Fixed by another Harness; V-2 Open; one Open in AWAY. */
const history = Effect.gen(function* () {
  yield* seed;
  yield* start(FINDER);
  yield* record(FINDER, "SQL injection in the search route");
  yield* record(FINDER, "Session cookie without Secure", "src/api/session.ts");
  yield* finish(FINDER);
  yield* fix(FIXER, v(1));
  yield* start(VERIFIER);
  yield* finish(VERIFIER, [v(1)]);
  yield* start(OUTSIDER);
  yield* record(OUTSIDER, "Open redirect after sign-in", "src/auth/redirect.ts");
});

const rowsOf = (file: string, table: "vulnerabilities" | "sweeps") => {
  const db = new Database(file, { readonly: true });

  try {
    return db
      .query<{ workspace_id: string; id: string }, []>(
        `SELECT workspace_id, id FROM ${table} ORDER BY workspace_id, number`
      )
      .all()
      .map((row) => `${row.workspace_id}/${row.id}`);
  } finally {
    db.close();
  }
};

test("a restart loads each Workspace's Vulnerabilities and Sweeps as they stood", async () => {
  const file = storeFile();
  const live = await run(file, Effect.andThen(history, Effect.all([listIn(HOME), listIn(AWAY)])));
  const reloaded = await run(file, Effect.all([listIn(HOME), listIn(AWAY)]));

  expect(live[0].vulnerabilities.map((one) => [one.id, one.status])).toEqual([
    ["V-1", "fixed"],
    ["V-2", "open"],
  ]);
  expect(live[0].sweeps.map((sweep) => [sweep.id, sweep.fixed])).toEqual([
    ["S-1", []],
    ["S-2", ["V-1"]],
  ]);
  // Ids are per Workspace: the other Workspace's first is V-1 too.
  expect(live[1].vulnerabilities.map((one) => one.id)).toEqual(["V-1"]);
  expect(reloaded).toEqual(live);
});

test("removing a Workspace drops its Vulnerabilities and Sweeps, and keeps another Workspace's", async () => {
  const file = storeFile();

  await run(
    file,
    Effect.gen(function* () {
      yield* history;
      const store = yield* EventStore;
      yield* store.commit({
        commandId: CommandId.make("remove"),
        decide: () =>
          Effect.succeed([DomainEvent.cases.WorkspaceRemoved.make({ workspaceId: HOME })]),
      });

      expect((yield* store.model).vulnerabilities?.has(HOME)).toBe(false);
    })
  );

  expect(rowsOf(file, "vulnerabilities")).toEqual(["ws-away/V-1"]);
  expect(rowsOf(file, "sweeps")).toEqual(["ws-away/S-1"]);

  const reloaded = await run(file, listIn(AWAY));

  expect(reloaded.vulnerabilities.map((one) => one.title)).toEqual(["Open redirect after sign-in"]);
});

test("the Host stream carries no Vulnerability event", async () => {
  const host = await run(
    storeFile(),
    Effect.gen(function* () {
      yield* history;
      const store = yield* EventStore;
      const upTo = (yield* store.model).sequence;

      return (yield* store.readEvents({ after: 0, upTo, sessionId: null })).map(
        (envelope) => envelope.event._tag
      );
    })
  );

  expect(host).toContain("WorkspaceRegistered");
  expect(host.filter((tag) => VULNERABILITY_EVENT_TAGS.some((one) => one === tag))).toEqual([]);
});

const SUMMARY = RiskSummaryId.make("sum-1");

const FINDING = RiskFindingId.make("f-1");

/** A Risk Summary of HOME with one Low Finding on the change that fixes V-1. */
const reviewed = Effect.flatMap(EventStore, (store) =>
  store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.RiskSummaryStarted.make({
          summary: new RiskSummary({
            id: SUMMARY,
            key: new RiskSummaryKey({
              repo: "github.com/acme/app",
              mergeBase: "m",
              head: "h",
              since: null,
            }),
            workspaceId: HOME,
            subject: ReviewSubject.cases.SessionTurns.make({
              sessionId: FIXER,
              firstTurnId: null,
              lastTurnId: null,
            }),
            checkoutId: null,
            status: "running",
            layers: new RiskSummaryLayers({
              rules: new LayerRun({ status: "running", note: null }),
              agent: new LayerRun({ status: "pending", note: null }),
            }),
            reviewer: null,
            cost: null,
            note: null,
            findings: [],
            startedAt: AT,
            endedAt: null,
          }),
        }),
        DomainEvent.cases.RiskFindingsRecorded.make({
          summaryId: SUMMARY,
          findings: [
            new RiskFinding({
              id: FINDING,
              identity: "id-1",
              source: "agent",
              ruleId: null,
              path: "src/api/search.ts",
              lines: new LineRange({ start: 10, end: 14, side: "new" }),
              severity: "low",
              confidence: 0.6,
              title: "Query now parameterised",
              reason: "The search term is bound, not concatenated.",
              suggestion: null,
              status: "open",
              resolution: null,
            }),
          ],
        }),
      ]),
  })
);

/** The Reviewer's link, as the Daemon makes it for a Workspace. */
const link = (
  workspaceId: WorkspaceId,
  caller: VulnerabilityCaller = VulnerabilityCaller.Daemon()
) =>
  Effect.flatMap(Vulnerabilities, (vulnerabilities) =>
    vulnerabilities.linkFinding({
      workspaceId,
      caller,
      commandId: null,
      vulnerabilityId: v(1),
      summaryId: SUMMARY,
      findingId: FINDING,
    })
  );

const findingNow = Effect.flatMap(EventStore, (store) =>
  Effect.map(
    store.review.riskSummary(RiskSummaryRef.cases.ById.make({ summaryId: SUMMARY })),
    (summary) => summary?.findings[0]
  )
);

test("a Risk Finding linked to a Vulnerability takes its Severity and keeps its resolution", async () => {
  const [finding, links] = await run(
    storeFile(),
    Effect.gen(function* () {
      yield* history;
      yield* reviewed;
      const store = yield* EventStore;
      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            DomainEvent.cases.RiskFindingResolved.make({
              summaryId: SUMMARY,
              findingId: FINDING,
              resolution: "fixed",
              note: null,
            }),
          ]),
      });
      const book = yield* link(HOME);

      return [yield* findingNow, book.vulnerabilities.get(v(1))?.links] as const;
    })
  );

  expect(finding).toMatchObject({
    id: FINDING,
    severity: "high",
    vulnerabilityId: "V-1",
    status: "resolved",
    resolution: "fixed",
  });
  expect(links).toContainEqual(
    VulnerabilityLink.cases.RiskFinding.make({ summaryId: SUMMARY, findingId: FINDING })
  );
});

test("an agent can't link a Risk Finding, and another Workspace's is not found", async () => {
  const [byAgent, elsewhere, finding] = await run(
    storeFile(),
    Effect.gen(function* () {
      yield* history;
      yield* reviewed;
      const { caller } = yield* Effect.flatMap(Vulnerabilities, (one) => one.agent(FIXER));
      const refused = yield* Effect.result(link(HOME, caller));
      // AWAY has a V-1 of its own; the summary is HOME's.
      const missing = yield* Effect.result(link(AWAY));

      return [refused, missing, yield* findingNow] as const;
    })
  );

  expect(Result.isFailure(byAgent) ? byAgent.failure : null).toMatchObject({
    code: "E-REVIEWER-ONLY",
  });
  expect(Result.isFailure(elsewhere) ? elsewhere.failure : null).toBeInstanceOf(NotFound);
  expect(finding).toMatchObject({ severity: "low" });
  expect(finding?.vulnerabilityId ?? null).toBeNull();
});

const served = () => Layer.provideMerge(VulnerabilityRpcsLive, layerAt(":memory:"));

/** `program` against the RPC handlers over a store that holds `history`. */
const withClient = <A, E>(
  program: Effect.Effect<A, E, Layer.Success<ReturnType<typeof served>> | Scope.Scope>
) =>
  Effect.runPromise(Effect.scoped(Effect.andThen(history, program)).pipe(Effect.provide(served())));

const rpcClient = RpcTest.makeClient(VulnerabilityRpcs);

test("the user dismisses with a reason and reopens over the RPCs; the list follows", async () => {
  const seen = await withClient(
    Effect.gen(function* () {
      const rpc = yield* rpcClient;

      const dismissed = yield* rpc["vulnerabilities.dismiss"]({
        commandId: CommandId.make("dismiss-1"),
        workspaceId: HOME,
        vulnerabilityId: v(2),
        reason: "used-in-tests",
        note: "Only the fixture server sets it.",
      });

      const listed = yield* rpc["vulnerabilities.list"]({ workspaceId: HOME });

      const reopened = yield* rpc["vulnerabilities.reopen"]({
        commandId: CommandId.make("reopen-1"),
        workspaceId: HOME,
        vulnerabilityId: v(2),
      });

      // A Fixed one reopens only when a Sweep finds it again, never by hand.
      const fixed = yield* Effect.result(
        rpc["vulnerabilities.reopen"]({
          commandId: CommandId.make("reopen-2"),
          workspaceId: HOME,
          vulnerabilityId: v(1),
        })
      );

      return { dismissed, listed, reopened, fixed };
    })
  );

  expect(seen.dismissed).toMatchObject({
    status: "dismissed",
    dismissal: { reason: "used-in-tests", by: Actor.cases.Client.make({}) },
  });
  expect(seen.listed.vulnerabilities.map((one) => [String(one.id), one.status])).toEqual([
    ["V-1", "fixed"],
    ["V-2", "dismissed"],
  ]);
  expect(seen.reopened).toMatchObject({ status: "open", dismissal: null });
  expect(Result.isFailure(seen.fixed) ? seen.fixed.failure : null).toMatchObject({
    code: "E-FIXED",
  });
});

test("reading a Vulnerability the Workspace doesn't hold is NotFound", async () => {
  const missing = await withClient(
    Effect.flatMap(rpcClient, (rpc) =>
      Effect.result(rpc["vulnerabilities.read"]({ workspaceId: AWAY, vulnerabilityId: v(2) }))
    )
  );

  expect(Result.isFailure(missing) ? missing.failure._tag : "found").toBe("NotFound");
});

test("watch serves the list, then only the records each change touched", async () => {
  const items = await withClient(
    Effect.gen(function* () {
      const rpc = yield* rpcClient;

      const listed = yield* Deferred.make<void>();

      const feed = yield* rpc["vulnerabilities.watch"]({ workspaceId: HOME }).pipe(
        Stream.tap(() => Deferred.succeed(listed, undefined)),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkScoped
      );

      // Subscribed once it has listed; another Workspace's change must not reach it.
      yield* Deferred.await(listed);
      yield* record(OUTSIDER, "Verbose errors leak stack traces", "src/errors.ts");
      yield* start(FINDER, "the jobs");

      return yield* Fiber.join(feed);
    })
  );

  expect(items.map((item) => item._tag)).toEqual(["Snapshot", "Changed"]);
  expect(items[1]).toMatchObject({
    vulnerabilities: [],
    sweeps: [{ id: "S-3", workspaceId: HOME, scope: "the jobs", endedAt: null }],
  });
});
