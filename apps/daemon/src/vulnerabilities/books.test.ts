/**
 * ADR 0146 client RPCs, book listing, checkout selectors, removed Worktrees, Loops,
 * V-106 non-regression, cross-book write validation, and confinement over a real store.
 */
import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  Actor,
  Attempt,
  AttemptCause,
  AttemptId,
  CommandId,
  Constellation,
  ConstellationId,
  ConstellationSettings,
  CountSource,
  Dismissal,
  DomainEvent,
  ExitCondition,
  HostId,
  LabelAgreement,
  LeadActor,
  LeadDismissal,
  Loop,
  type LoopDefinition,
  SessionId,
  Sweep,
  SweepId,
  Task,
  TaskId,
  type TaskSweep,
  VulnerabilityBookKey,
  VulnerabilityCheckout,
  VulnerabilityRpcs,
  Worktree,
  type WorktreeId,
  checkoutOfBook,
} from "@polaris/protocol";
import { Effect, Layer, Result } from "effect";
import { RpcTest } from "effect/rpc";
import { worktreeIdFor } from "../engine/decider.ts";
import { tempDir } from "../platform/tempDir.testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { patchVulnerability } from "../store/vulnerabilities.ts";
import { v } from "./decider.testing.ts";
import { VulnerabilityRpcsLive } from "./rpc.ts";
import {
  AT,
  FINDER,
  finish,
  fixtureSession,
  HOME,
  layerAt,
  record,
  seed,
  start,
} from "./service.testing.ts";

const served = (file = ":memory:") => Layer.provideMerge(VulnerabilityRpcsLive, layerAt(file));

const rpcClient = RpcTest.makeClient(VulnerabilityRpcs);

const commit = (...events: ReadonlyArray<DomainEvent>) =>
  EventStore.use((store) =>
    store.commit({ commandId: null, decide: () => Effect.succeed(events) })
  );

const WT_PATH = "/code/ws-home.worktrees/fix-login";

const WT_ID = worktreeIdFor(WT_PATH);

const WT_SESSION = SessionId.make("s-wt");

const WT_REPLACEMENT = SessionId.make("s-wt-2");

const detectWorktree = (
  id: WorktreeId,
  path: string,
  branch: string,
  sessionId: SessionId,
  cwd: string = path
) =>
  commit(
    DomainEvent.cases.WorktreeDetected.make({
      worktree: new Worktree({
        id,
        workspaceId: HOME,
        path,
        branch,
        head: "0123456789012345678901234567890123456789",
        createdBySessionId: sessionId,
        isMain: false,
      }),
    }),
    DomainEvent.cases.SessionCreated.make({
      session: fixtureSession(sessionId, HOME, "claude", "claude-opus-5-5", {
        cwd,
        worktreeId: id,
      }),
    })
  );

const makeConstellation = (
  id: ConstellationId,
  name: string,
  tasks: ReadonlyArray<Task>,
  attempts: ReadonlyArray<Attempt>,
  loops: ReadonlyArray<Loop> = []
) =>
  new Constellation({
    id,
    workspaceId: HOME,
    hostId: HostId.make("host-local"),
    leadSessionId: FINDER,
    name,
    state: "running",
    revision: 1,
    settings: new ConstellationSettings({}),
    tasks: [...tasks],
    attempts: [...attempts],
    pendingNotifications: [],
    loops: [...loops],
    createdAt: AT,
    updatedAt: AT,
  });

const taskOf = (
  id: string,
  title: string,
  parent: string | null = null,
  loop: LoopDefinition | null = null,
  sweep: TaskSweep | null = null
) =>
  new Task({
    id: TaskId.make(id),
    title,
    kind: "task",
    deps: [],
    area: ["src"],
    brief: title,
    criteria: [],
    parent: parent === null ? null : TaskId.make(parent),
    loop,
    sweep,
    revision: 1,
    canceled: false,
    round: null,
  });

const attemptOf = (
  id: string,
  taskId: string,
  sessionId: SessionId,
  worktree: string,
  branch: string,
  startedAt: string,
  dispatchedInLoop: { readonly taskId: TaskId; readonly round: number } | null = null
) =>
  new Attempt({
    id: AttemptId.make(id),
    taskId: TaskId.make(taskId),
    revision: 1,
    cause: AttemptCause.cases.Initial.make({}),
    by: FINDER,
    sessionId,
    hostId: HostId.make("host-local"),
    worktree,
    branch,
    base: "main",
    round: dispatchedInLoop?.round ?? null,
    dispatchedInLoop,
    state: "working",
    claimedAt: null,
    approvedByUserAt: null,
    handedUpAt: null,
    handedUpReason: null,
    nudgedAt: null,
    startedAt,
  });

test("empty live Worktrees are absent from books until their first Sweep", async () => {
  const result = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed;
        yield* detectWorktree(WT_ID, WT_PATH, "fix/login", WT_SESSION);
        const rpc = yield* rpcClient;
        const before = yield* rpc["vulnerabilities.books"]({ workspaceId: HOME });

        yield* start(WT_SESSION, "auth routes");
        const after = yield* rpc["vulnerabilities.books"]({ workspaceId: HOME });

        return { before, after };
      })
    ).pipe(Effect.provide(served()))
  );

  expect(result.before.books.map((b) => [b.handle, b.state, b.sweeps])).toEqual([
    ["workspace", "live", 0],
  ]);
  expect(result.after.books.map((b) => [b.handle, b.state, b.branch, b.sweeps])).toEqual([
    ["workspace", "live", null, 0],
    ["S-1", "live", "fix/login", 1],
  ]);
});

test("a removed Worktree book stays listed under its Constellation and branch, and can be read, dismissed and reopened", async () => {
  const cId = ConstellationId.make("c-books");
  const t1 = TaskId.make("W1");

  const result = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed;
        yield* detectWorktree(WT_ID, WT_PATH, "fix/login", WT_SESSION);

        const constellation = makeConstellation(
          cId,
          "Auth hardening",
          [taskOf("W1", "Fix login")],
          [attemptOf("att-1", "W1", WT_SESSION, WT_PATH, "fix/login", "2026-12-04T09:00:00.000Z")]
        );

        yield* commit(
          DomainEvent.cases.ConstellationStarted.make({
            constellationId: cId,
            revision: 1,
            constellation,
          })
        );

        // One record in Workspace root, one in the Worktree.
        yield* start(FINDER, "root");
        yield* record(FINDER, "Root flaw", "src/root.ts");
        yield* finish(FINDER);

        yield* start(WT_SESSION, "login");
        yield* record(WT_SESSION, "Auth bypass", "src/login.ts");
        yield* finish(WT_SESSION);

        // Remove the Worktree; legacy worktreeId read returns NotFound, new books & selectors still read it.
        yield* commit(
          DomainEvent.cases.WorktreeRemoved.make({ workspaceId: HOME, worktreeId: WT_ID })
        );

        const rpc = yield* rpcClient;

        const legacyRemoved = yield* Effect.result(
          rpc["vulnerabilities.list"]({ workspaceId: HOME, worktreeId: WT_ID })
        );

        const books = yield* rpc["vulnerabilities.books"]({ workspaceId: HOME });
        const removedSummary = books.books.find((b) => b.state === "removed")!;

        const listedAll = yield* rpc["vulnerabilities.list"]({
          workspaceId: HOME,
          checkout: VulnerabilityCheckout.cases.All.make({}),
        });

        const listedRemoved = yield* rpc["vulnerabilities.list"]({
          workspaceId: HOME,
          checkout: checkoutOfBook(removedSummary.key),
        });

        const readRemoved = yield* rpc["vulnerabilities.read"]({
          workspaceId: HOME,
          checkout: checkoutOfBook(removedSummary.key),
          vulnerabilityId: v(2),
        });

        const dismissed = yield* rpc["vulnerabilities.dismiss"]({
          commandId: CommandId.make("dismiss-removed"),
          workspaceId: HOME,
          book: removedSummary.key,
          vulnerabilityId: v(2),
          reason: "wont-fix",
          note: "Old branch superseded",
        });

        const booksAfterDismiss = yield* rpc["vulnerabilities.books"]({ workspaceId: HOME });

        const reopened = yield* rpc["vulnerabilities.reopen"]({
          commandId: CommandId.make("reopen-removed"),
          workspaceId: HOME,
          book: removedSummary.key,
          vulnerabilityId: v(2),
        });

        const rootOnly = yield* rpc["vulnerabilities.list"]({ workspaceId: HOME });

        return {
          legacyRemoved,
          removedSummary,
          books,
          listedAll,
          listedRemoved,
          readRemoved,
          dismissed,
          booksAfterDismiss,
          reopened,
          rootOnly,
        };
      })
    ).pipe(Effect.provide(served()))
  );

  expect(Result.isFailure(result.legacyRemoved) ? result.legacyRemoved.failure._tag : null).toBe(
    "NotFound"
  );
  expect(result.removedSummary).toMatchObject({
    handle: "S-2",
    state: "removed",
    path: WT_PATH,
    branch: "fix/login",
    origin: { constellationId: cId, constellation: "Auth hardening", taskId: t1 },
    open: { critical: 0, high: 1, medium: 0, low: 0 },
    records: 1,
    sweeps: 1,
  });
  expect(result.removedSummary.removedAt).not.toBeNull();
  // Never folded into Workspace directory.
  expect(result.rootOnly.vulnerabilities.map((x) => String(x.id))).toEqual(["V-1"]);
  expect(result.rootOnly.placements).toBeUndefined();
  expect(result.rootOnly.next).toBeUndefined();
  // All checkouts includes both with their placements.
  expect(result.listedAll.vulnerabilities.map((x) => String(x.id))).toEqual(["V-1", "V-2"]);
  expect(result.listedAll.placements?.map((p) => [String(p.vulnerabilityId), p.home._tag])).toEqual(
    [
      ["V-1", "Workspace"],
      ["V-2", "Worktree"],
    ]
  );
  expect(result.listedAll.next).toBeNull();
  expect(result.listedRemoved.vulnerabilities.map((x) => String(x.id))).toEqual(["V-2"]);
  expect(result.readRemoved.title).toBe("Auth bypass");
  expect(result.readRemoved.placement).toEqual({
    vulnerabilityId: v(2),
    home: result.removedSummary.key,
    alsoIn: [],
  });
  expect(result.dismissed.status).toBe("dismissed");
  expect(result.booksAfterDismiss.books.find((b) => b.handle === "S-2")?.open.high).toBe(0);
  expect(result.reopened.status).toBe("open");
});

test("recreated Worktree generations list separately as replaced and live, and standalone metadata survives restart", async () => {
  const db = join(tempDir("polaris-books-restart-"), "state.sqlite");

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed;
        yield* detectWorktree(WT_ID, WT_PATH, "branch-one", WT_SESSION);
        yield* start(WT_SESSION, "pass 1");
        yield* record(WT_SESSION, "First gen flaw", "src/a.ts");
        yield* finish(WT_SESSION);

        yield* commit(
          DomainEvent.cases.WorktreeRemoved.make({ workspaceId: HOME, worktreeId: WT_ID })
        );
      })
    ).pipe(Effect.provide(served(db)))
  );

  // Restart onto SQLite: standalone removed Worktree recovers path and branch via lastKnownWorktree.
  const afterRestart = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const rpc = yield* rpcClient;
        const removedBooks = yield* rpc["vulnerabilities.books"]({ workspaceId: HOME });

        // Recreate Worktree at the same path on a second generation.
        yield* detectWorktree(WT_ID, WT_PATH, "branch-two", WT_REPLACEMENT);
        yield* start(WT_REPLACEMENT, "pass 2");
        yield* record(WT_REPLACEMENT, "Second gen flaw", "src/b.ts");
        yield* finish(WT_REPLACEMENT);

        const bothBooks = yield* rpc["vulnerabilities.books"]({ workspaceId: HOME });

        return { removedBooks, bothBooks };
      })
    ).pipe(Effect.provide(served(db)))
  );

  expect(afterRestart.removedBooks.books[1]).toMatchObject({
    handle: "S-1",
    state: "removed",
    path: WT_PATH,
    branch: "branch-one",
    origin: null,
  });

  const worktrees = afterRestart.bothBooks.books.filter((b) =>
    VulnerabilityBookKey.guards.Worktree(b.key)
  );

  // R1 finding 7: the replaced book keeps the branch it last had, not the new generation's.
  expect(worktrees.map((b) => [b.handle, b.state, b.records, b.branch])).toEqual([
    ["S-2", "live", 1, "branch-two"],
    ["S-1", "replaced", 1, "branch-one"],
  ]);
});

test("Loops list with open counts excluding pre-existing and leadDismissed counts, and Loop checkout selects its library", async () => {
  const cId = ConstellationId.make("c-loop");
  const loopId = TaskId.make("L1");

  const result = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed;
        yield* detectWorktree(WT_ID, WT_PATH, "loop/worker", WT_SESSION);

        const loopDef: LoopDefinition = {
          until: ExitCondition.cases.Count.make({
            of: CountSource.cases.OpenVulnerabilities.make({ severity: "medium" }),
            atMost: 0,
          }),
          cap: 3,
        };

        const loop = new Loop({
          taskId: loopId,
          until: loopDef.until,
          cap: 3,
          round: 1,
          status: "running",
          rounds: [],
          endedBy: null,
          endedReason: null,
          handedUpAt: null,
          handedUpReason: null,
        });

        const constellation = makeConstellation(
          cId,
          "Security loop",
          [taskOf("L1", "Security audit", null, loopDef), taskOf("W1", "Sweep", "L1")],
          [
            attemptOf("att-loop", "W1", WT_SESSION, WT_PATH, "loop/worker", AT, {
              taskId: loopId,
              round: 1,
            }),
          ],
          [loop]
        );

        yield* commit(
          DomainEvent.cases.ConstellationStarted.make({
            constellationId: cId,
            revision: 1,
            constellation,
          })
        );

        yield* start(WT_SESSION, "loop pass");
        yield* record(WT_SESSION, "Real flaw", "src/a.ts");
        yield* record(WT_SESSION, "Lead dismissed flaw", "src/b.ts");
        yield* finish(WT_SESSION);

        // V-3: open and labelled pre-existing, in the library.
        const found = (yield* EventStore.use((store) => store.model)).vulnerabilities!.get(HOME)!;

        yield* commit(
          DomainEvent.cases.VulnerabilityRecorded.make({
            vulnerability: patchVulnerability(found.vulnerabilities.get(v(1))!, {
              id: v(3),
              title: "Pre-existing flaw",
              preExisting: true,
            }),
          })
        );

        const rpc = yield* rpcClient;
        const booksUnagreed = yield* rpc["vulnerabilities.books"]({ workspaceId: HOME });

        // The label leaves the open count once this Constellation's Lead agrees with it (ADR 0129).
        yield* commit(
          DomainEvent.cases.VulnerabilityUpdated.make({
            workspaceId: HOME,
            vulnerabilityId: v(3),
            sessionId: FINDER,
            pairing: null,
            evidence: null,
            suggestedFix: null,
            fix: null,
            links: [],
            labelAgreement: new LabelAgreement({
              lead: new LeadActor({
                constellationId: cId,
                sessionId: FINDER,
                harness: "claude",
                model: null,
              }),
              note: "Older than this work",
              at: AT,
            }),
          })
        );

        // Record a Lead dismissal directly in the event log to verify LoopBookSummary.leadDismissed.
        yield* commit(
          DomainEvent.cases.VulnerabilityDismissed.make({
            workspaceId: HOME,
            vulnerabilityId: v(2),
            dismissal: new Dismissal({
              reason: "false-positive",
              note: "Guarded upstream",
              by: Actor.cases.Client.make({}),
              at: AT,
              imported: null,
              lead: new LeadDismissal({
                lead: new LeadActor({
                  constellationId: cId,
                  sessionId: FINDER,
                  harness: "claude",
                  model: null,
                }),
                proposedBy: null,
              }),
            }),
          })
        );

        const books = yield* rpc["vulnerabilities.books"]({ workspaceId: HOME });

        const loopList = yield* rpc["vulnerabilities.list"]({
          workspaceId: HOME,
          checkout: VulnerabilityCheckout.cases.Loop.make({ constellationId: cId, taskId: loopId }),
        });

        // Reopen V-2 as user: leadDismissed drops to 0 and open increases to 2.
        const homeKey = loopList.placements!.find((p) => p.vulnerabilityId === v(2))!.home;

        yield* rpc["vulnerabilities.reopen"]({
          commandId: CommandId.make("reopen-lead"),
          workspaceId: HOME,
          book: homeKey,
          vulnerabilityId: v(2),
        });

        const booksAfterReopen = yield* rpc["vulnerabilities.books"]({ workspaceId: HOME });

        return { booksUnagreed, books, loopList, booksAfterReopen };
      })
    ).pipe(Effect.provide(served()))
  );

  // V-1, V-2 and the labelled V-3 nobody agreed with.
  expect(result.booksUnagreed.loops[0]?.open.high).toBe(3);
  expect(result.books.loops).toHaveLength(1);
  expect(result.books.loops[0]).toMatchObject({
    constellationId: cId,
    constellation: "Security loop",
    taskId: loopId,
    title: "Security audit",
    round: 1,
    open: { critical: 0, high: 1, medium: 0, low: 0 },
    leadDismissed: 1,
  });
  expect(result.loopList.vulnerabilities.map((x) => String(x.id))).toEqual(["V-1", "V-2", "V-3"]);
  expect(result.booksAfterReopen.loops[0]).toMatchObject({
    open: { critical: 0, high: 2, medium: 0, low: 0 },
    leadDismissed: 0,
  });
});

test("home stays on the oldest credited Sweep, alsoIn lists later books, and V-106 post-removal Sweeps keep no Loop stamp", async () => {
  const result = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed;
        yield* detectWorktree(WT_ID, WT_PATH, "feat/x", WT_SESSION);
        // The first generation's Attempt: it names S-1's book, never the post-removal one.
        yield* commit(
          DomainEvent.cases.ConstellationStarted.make({
            constellationId: ConstellationId.make("c-gen0"),
            revision: 1,
            constellation: makeConstellation(
              ConstellationId.make("c-gen0"),
              "First generation",
              [taskOf("F1", "Fix login")],
              [attemptOf("att-gen0", "F1", WT_SESSION, WT_PATH, "feat/x", AT)]
            ),
          })
        );
        yield* start(WT_SESSION, "wt sweep");
        yield* record(WT_SESSION, "Shared flaw", "src/shared.ts");
        yield* finish(WT_SESSION);

        // Credit the same record from the Workspace directory's Sweep: home stays Worktree, alsoIn includes Workspace.
        yield* start(FINDER, "root sweep");
        yield* commit(
          DomainEvent.cases.VulnerabilityFound.make({
            workspaceId: HOME,
            vulnerabilityId: v(1),
            sweepId: SweepId.make("S-2"),
            reopens: false,
            severity: "high",
            locations: [],
            evidence: null,
            fingerprints: [],
          })
        );
        yield* finish(FINDER);

        // Remove Worktree, then log a post-removal Sweep (V-106) at the new generation.
        yield* commit(
          DomainEvent.cases.WorktreeRemoved.make({ workspaceId: HOME, worktreeId: WT_ID })
        );
        const store = yield* EventStore;

        const removalSeq = (yield* store.model)
          .worktreeGenerations!.get(HOME)!
          .get(WT_ID)![0]!.sequence;

        yield* commit(
          DomainEvent.cases.SweepStarted.make({
            sweep: new Sweep({
              id: SweepId.make("S-3"),
              workspaceId: HOME,
              worktreeId: WT_ID,
              checkoutGeneration: removalSeq,
              sessionId: WT_SESSION,
              harness: "claude",
              model: null,
              source: null,
              scope: "post-removal",
              coverage: null,
              found: [],
              noLongerFound: [],
              fixed: [],
              startedAt: "2026-12-04T12:00:00.000Z",
              endedAt: null,
              pairing: null,
              loopOrigin: null,
            }),
          })
        );

        const rpc = yield* rpcClient;
        const books = yield* rpc["vulnerabilities.books"]({ workspaceId: HOME });

        const all = yield* rpc["vulnerabilities.list"]({
          workspaceId: HOME,
          checkout: VulnerabilityCheckout.cases.All.make({}),
        });

        return { books, all, removalSeq };
      })
    ).pipe(Effect.provide(served()))
  );

  // V-1 is counted once, in its home book (S-1), not in Workspace (0 records).
  const rootBook = result.books.books[0]!;
  const origBook = result.books.books.find((b) => b.handle === "S-1")!;
  const v106Book = result.books.books.find((b) => b.handle === "S-3")!;

  expect(rootBook.records).toBe(0);
  expect(origBook.records).toBe(1);
  expect(origBook.origin).toMatchObject({ constellation: "First generation" });
  expect(v106Book).toMatchObject({
    state: "removed",
    removedAt: null,
    origin: null,
    records: 0,
    sweeps: 1,
  });

  expect(result.all.placements).toEqual([
    {
      vulnerabilityId: v(1),
      home: origBook.key,
      alsoIn: [VulnerabilityBookKey.cases.Workspace.make({})],
    },
  ]);
});
