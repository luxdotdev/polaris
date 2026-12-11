/**
 * Model-based Tear test of `watchSelectedBooks` (ADR 0143, ADR 0146): interleaved commits across
 * Workspace and Worktrees (Sweeps, records, dismissals, reopens, Worktree removal/recreation)
 * under a tight byte budget so multi-part snapshots and Changed updates both exercise. A Loop
 * library led from the Worktree loses its Sweeps when the Worktree is removed, and big records
 * make a Changed over budget, so both fall back to a snapshot.
 */
import {
  Actor,
  CommandId,
  Constellation,
  ConstellationId,
  ConstellationSettings,
  CountSource,
  DomainEvent,
  ExitCondition,
  HostId,
  Loop,
  type LoopBookSummary,
  SessionId,
  type Sweep,
  Task,
  TaskId,
  type SweepId,
  type Vulnerability,
  type VulnerabilityBookSummary,
  VulnerabilityBooks,
  VulnerabilityCheckout,
  VulnerabilityFeedItem,
  type VulnerabilityId,
  type VulnerabilityPlacement,
  Worktree,
} from "@polaris/protocol";
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { EffectStepScheduler, labelTask } from "@polaris/protocol/tear-effect";
import { Context, Effect, Exit, Fiber, Layer, Result, Schema, Scope, Stream } from "effect";
import { worktreeIdFor } from "../engine/decider.ts";
import { EventStore } from "../store/EventStore.ts";
import { listed } from "../store/vulnerabilities.ts";
import { bookKeyString, sameBooksListing, samePlacement } from "./books.ts";
import { VulnerabilityCaller, VulnerabilityCommand } from "./commands.ts";
import { draft } from "./decider.testing.ts";
import { fingerprintsOf } from "./fingerprint.ts";
import { VulnerabilitiesLive } from "./layer.ts";
import { Vulnerabilities } from "./service.ts";
import { AT, FINDER, fixtureSession, HOME, seed } from "./service.testing.ts";
import { watchSelectedBooks } from "./watchSelected.ts";

const EPOCH_MS = 1_700_000_000_000;

/** Small enough to force multi-part Snapshots after just a few records (~1.5 KB each). */
const TIGHT_BUDGET = 4_500;

const WT_PATH = "/code/ws-home.worktrees/tear-wt";

const WT_ID = worktreeIdFor(WT_PATH);

const WT_S1 = SessionId.make("s-tear-wt-1");

const WT_S2 = SessionId.make("s-tear-wt-2");

const encodeFeedItem = Schema.encodeSync(VulnerabilityFeedItem);

const LOOP_C = ConstellationId.make("c-tear-loop");

const LOOP_T = TaskId.make("L1");

const LOOP = VulnerabilityCheckout.cases.Loop.make({ constellationId: LOOP_C, taskId: LOOP_T });

const UNTIL = ExitCondition.cases.Count.make({
  of: CountSource.cases.OpenVulnerabilities.make({ severity: "medium" }),
  atMost: 0,
});

/** A running Loop whose Lead works in the tear Worktree, so its library is that checkout's. */
const loopStarted = DomainEvent.cases.ConstellationStarted.make({
  constellationId: LOOP_C,
  revision: 1,
  constellation: new Constellation({
    id: LOOP_C,
    workspaceId: HOME,
    hostId: HostId.make("host-local"),
    leadSessionId: FINDER,
    leadCheckout: WT_PATH,
    name: "Tear loop",
    state: "running",
    revision: 1,
    settings: new ConstellationSettings({}),
    tasks: [
      new Task({
        id: LOOP_T,
        title: "Sweep until clean",
        kind: "task",
        deps: [],
        area: ["src"],
        brief: "",
        criteria: [],
        parent: null,
        loop: { until: UNTIL, cap: 3 },
        sweep: null,
        revision: 1,
        canceled: false,
        round: null,
      }),
    ],
    attempts: [],
    pendingNotifications: [],
    loops: [
      new Loop({
        taskId: LOOP_T,
        until: UNTIL,
        cap: 3,
        round: 1,
        status: "running",
        rounds: [],
        endedBy: null,
        endedReason: null,
        handedUpAt: null,
        handedUpReason: null,
      }),
    ],
    createdAt: AT,
    updatedAt: AT,
  }),
});

type Act =
  | { op: "start"; target: "root" | "wt" }
  | { op: "record"; target: "root" | "wt"; big?: true }
  | { op: "dismiss" }
  | { op: "reopen" }
  | { op: "removeWt" }
  | { op: "recreateWt" };

type Reply = { readonly op: Act["op"]; readonly ok: boolean };

interface ClientMirror {
  vulnerabilities: Map<VulnerabilityId, Vulnerability>;
  sweeps: Map<SweepId, Sweep>;
  placements: Map<VulnerabilityId, VulnerabilityPlacement>;
  booksByKey: Map<string, VulnerabilityBookSummary>;
  loopsByKey: Map<string, LoopBookSummary>;
  booksTotal: number | null;
  loopsTotal: number | null;
  expectedPartIndex: number | null;
  badPartOrder: number;
  missingPart0Books: number;
  unexpectedLaterBooks: number;
  unexpectedDeltaNext: number;
  emptyChanged: number;
  oversizedItems: Array<number>;
  receivedCount: number;
}

const emptyMirror = (): ClientMirror => ({
  vulnerabilities: new Map(),
  sweeps: new Map(),
  placements: new Map(),
  booksByKey: new Map(),
  loopsByKey: new Map(),
  booksTotal: null,
  loopsTotal: null,
  expectedPartIndex: null,
  badPartOrder: 0,
  missingPart0Books: 0,
  unexpectedLaterBooks: 0,
  unexpectedDeltaNext: 0,
  emptyChanged: 0,
  oversizedItems: [],
  receivedCount: 0,
});

const loopIdOf = (loop: LoopBookSummary) => `${loop.constellationId}:${loop.taskId}`;

const setBooksFromSnapshot = (mirror: ClientMirror, listing: VulnerabilityBooks | undefined) => {
  mirror.booksByKey = new Map();
  mirror.loopsByKey = new Map();

  if (listing === undefined) {
    mirror.booksTotal = null;
    mirror.loopsTotal = null;

    return;
  }

  for (const book of listing.books) mirror.booksByKey.set(bookKeyString(book.key), book);

  for (const loop of listing.loops) mirror.loopsByKey.set(loopIdOf(loop), loop);
  mirror.booksTotal = listing.booksTotal ?? listing.books.length;
  mirror.loopsTotal = listing.loopsTotal ?? listing.loops.length;
};

const applyBooksDelta = (mirror: ClientMirror, delta: VulnerabilityBooks) => {
  if (delta.next !== undefined) mirror.unexpectedDeltaNext += 1;

  for (const book of delta.books) mirror.booksByKey.set(bookKeyString(book.key), book);

  for (const loop of delta.loops) mirror.loopsByKey.set(loopIdOf(loop), loop);

  if (delta.booksTotal !== undefined) mirror.booksTotal = delta.booksTotal;

  if (delta.loopsTotal !== undefined) mirror.loopsTotal = delta.loopsTotal;
};

const beginSnapshot = (
  mirror: ClientMirror,
  item: Extract<VulnerabilityFeedItem, { readonly _tag: "Snapshot" }>
) => {
  if (mirror.expectedPartIndex !== null && mirror.expectedPartIndex !== 0) mirror.badPartOrder += 1;

  if (item.books === undefined) mirror.missingPart0Books += 1;
  mirror.vulnerabilities = new Map();
  mirror.sweeps = new Map();
  mirror.placements = new Map();
  setBooksFromSnapshot(mirror, item.books);
};

const applySnapshot = (
  mirror: ClientMirror,
  item: Extract<VulnerabilityFeedItem, { readonly _tag: "Snapshot" }>
) => {
  const part = item.part;

  if (part === undefined) {
    mirror.badPartOrder += 1;

    return;
  }

  if (part.index === 0) {
    beginSnapshot(mirror, item);
  } else {
    if (mirror.expectedPartIndex !== part.index) mirror.badPartOrder += 1;

    if (item.books !== undefined) mirror.unexpectedLaterBooks += 1;
  }

  for (const s of item.list.sweeps) mirror.sweeps.set(s.id, s);

  for (const v of item.list.vulnerabilities) mirror.vulnerabilities.set(v.id, v);

  for (const p of item.list.placements ?? []) mirror.placements.set(p.vulnerabilityId, p);
  mirror.expectedPartIndex = part.remaining === 0 ? 0 : part.index + 1;
};

const applyChanged = (
  mirror: ClientMirror,
  item: Extract<VulnerabilityFeedItem, { readonly _tag: "Changed" }>
) => {
  if (mirror.expectedPartIndex !== null && mirror.expectedPartIndex !== 0) mirror.badPartOrder += 1;

  if (
    item.vulnerabilities.length === 0 &&
    item.sweeps.length === 0 &&
    (item.placements?.length ?? 0) === 0 &&
    item.books === undefined
  )
    mirror.emptyChanged += 1;

  for (const s of item.sweeps) mirror.sweeps.set(s.id, s);

  for (const v of item.vulnerabilities) {
    if (v.mergedInto !== null) {
      mirror.vulnerabilities.delete(v.id);
      mirror.placements.delete(v.id);
    } else {
      mirror.vulnerabilities.set(v.id, v);
    }
  }

  for (const p of item.placements ?? []) mirror.placements.set(p.vulnerabilityId, p);

  if (item.books !== undefined) applyBooksDelta(mirror, item.books);
};

const applyFeedItem = (mirror: ClientMirror, item: VulnerabilityFeedItem) => {
  mirror.receivedCount += 1;
  const wireBytes = Buffer.byteLength(JSON.stringify(encodeFeedItem(item)));

  if (wireBytes > TIGHT_BUDGET) mirror.oversizedItems.push(wireBytes);

  VulnerabilityFeedItem.match(item, {
    Snapshot: (snap) => applySnapshot(mirror, snap),
    Changed: (change) => applyChanged(mirror, change),
  });
};

interface App {
  readonly sched: EffectStepScheduler;
  readonly scope: Scope.Closeable;
  readonly store: EventStore["Service"];
  readonly service: Vulnerabilities["Service"];
  readonly allMirror: ClientMirror;
  readonly liveMirror: ClientMirror;
  readonly loopMirror: ClientMirror;
  readonly allFiber: Fiber.Fiber<void, unknown>;
  readonly liveFiber: Fiber.Fiber<void, unknown>;
  readonly loopFiber: Fiber.Fiber<void, unknown>;
  wtLive: boolean;
  wtGen: number;
  seq: number;
}

interface MirrorSnap {
  readonly badPartOrder: number;
  readonly missingPart0Books: number;
  readonly unexpectedLaterBooks: number;
  readonly unexpectedDeltaNext: number;
  readonly emptyChanged: number;
  readonly oversizedItems: ReadonlyArray<number>;
  readonly inCompleteSnapshot: boolean;
  readonly vulnIds: ReadonlyArray<string>;
  readonly sweepIds: ReadonlyArray<string>;
  readonly placementsMatch: boolean;
  readonly booksMatch: boolean;
}

interface Snap {
  readonly wtLive: boolean;
  readonly all: MirrorSnap;
  readonly live: MirrorSnap;
  readonly loop: MirrorSnap;
  readonly expectedLoopVulns: ReadonlyArray<string>;
  readonly expectedLoopSweeps: ReadonlyArray<string>;
  readonly expectedAllVulns: ReadonlyArray<string>;
  readonly expectedAllSweeps: ReadonlyArray<string>;
  readonly expectedLiveVulns: ReadonlyArray<string>;
  readonly expectedLiveSweeps: ReadonlyArray<string>;
}

const activeWtSession = (app: App) => (app.wtGen === 0 ? WT_S1 : WT_S2);

const runAction = (app: App, action: Act): Effect.Effect<Reply> => {
  const id = () => CommandId.make(`tear-${++app.seq}`);

  switch (action.op) {
    case "start": {
      const sessionId = action.target === "root" ? FINDER : activeWtSession(app);

      return labelTask(
        "vuln.start",
        Effect.gen(function* () {
          const { workspaceId, caller } = yield* app.service.agent(sessionId);

          const res = yield* Effect.result(
            app.service.command({
              workspaceId,
              caller,
              commandId: id(),
              command: VulnerabilityCommand.StartSweep({ scope: `scope-${app.seq}` }),
            })
          );

          return { op: "start" as const, ok: Result.isSuccess(res) };
        }).pipe(Effect.orDie)
      );
    }

    case "record": {
      const sessionId = action.target === "root" ? FINDER : activeWtSession(app);

      return labelTask(
        "vuln.record",
        Effect.gen(function* () {
          const { workspaceId, caller } = yield* app.service.agent(sessionId);
          const n = ++app.seq;

          const item = {
            ...draft(`Flaw ${n}`, "high", `src/file-${n}.ts`),
            description: "D".repeat(action.big === true ? 1_400 : 400),
            attackScenario: "A".repeat(action.big === true ? 1_400 : 400),
          };

          const res = yield* Effect.result(
            app.service.command({
              workspaceId,
              caller,
              commandId: id(),
              command: VulnerabilityCommand.Record({
                draft: item,
                fingerprints: fingerprintsOf(item, null),
                known: null,
              }),
            })
          );

          return { op: "record" as const, ok: Result.isSuccess(res) };
        }).pipe(Effect.orDie)
      );
    }

    case "dismiss":
      return labelTask(
        "vuln.dismiss",
        Effect.gen(function* () {
          const all = yield* app.service.selected(HOME, VulnerabilityCheckout.cases.All.make({}));
          const open = listed(all.book).find((v) => v.status === "open");

          if (open === undefined) return { op: "dismiss" as const, ok: false };
          const placement = all.placements.find((p) => p.vulnerabilityId === open.id);

          if (placement === undefined) return { op: "dismiss" as const, ok: false };

          const res = yield* Effect.result(
            app.service.command({
              workspaceId: HOME,
              book: placement.home,
              caller: VulnerabilityCaller.User({ actor: Actor.cases.Client.make({}) }),
              commandId: id(),
              command: VulnerabilityCommand.Dismiss({
                vulnerabilityId: open.id,
                reason: "wont-fix",
                note: "Tear dismiss",
              }),
            })
          );

          return { op: "dismiss" as const, ok: Result.isSuccess(res) };
        }).pipe(Effect.orDie)
      );
    case "reopen":
      return labelTask(
        "vuln.reopen",
        Effect.gen(function* () {
          const all = yield* app.service.selected(HOME, VulnerabilityCheckout.cases.All.make({}));
          const dismissed = listed(all.book).find((v) => v.status === "dismissed");

          if (dismissed === undefined) return { op: "reopen" as const, ok: false };
          const placement = all.placements.find((p) => p.vulnerabilityId === dismissed.id);

          if (placement === undefined) return { op: "reopen" as const, ok: false };

          const res = yield* Effect.result(
            app.service.command({
              workspaceId: HOME,
              book: placement.home,
              caller: VulnerabilityCaller.User({ actor: Actor.cases.Client.make({}) }),
              commandId: id(),
              command: VulnerabilityCommand.Reopen({ vulnerabilityId: dismissed.id }),
            })
          );

          return { op: "reopen" as const, ok: Result.isSuccess(res) };
        }).pipe(Effect.orDie)
      );
    case "removeWt":
      return labelTask(
        "wt.remove",
        Effect.gen(function* () {
          if (!app.wtLive) return { op: "removeWt" as const, ok: false };

          yield* app.store.commit({
            commandId: null,
            decide: () =>
              Effect.succeed([
                DomainEvent.cases.WorktreeRemoved.make({ workspaceId: HOME, worktreeId: WT_ID }),
              ]),
          });
          app.wtLive = false;

          return { op: "removeWt" as const, ok: true };
        }).pipe(Effect.orDie)
      );
    case "recreateWt":
      return labelTask(
        "wt.recreate",
        Effect.gen(function* () {
          if (app.wtLive) return { op: "recreateWt" as const, ok: false };
          app.wtGen += 1;

          yield* app.store.commit({
            commandId: null,
            decide: () =>
              Effect.succeed([
                DomainEvent.cases.WorktreeDetected.make({
                  worktree: new Worktree({
                    id: WT_ID,
                    workspaceId: HOME,
                    path: WT_PATH,
                    branch: `gen-${app.wtGen}`,
                    head: "0123456789012345678901234567890123456789",
                    createdBySessionId: activeWtSession(app),
                    isMain: false,
                  }),
                }),
              ]),
          });
          app.wtLive = true;

          return { op: "recreateWt" as const, ok: true };
        }).pipe(Effect.orDie)
      );
  }
};

const snapshotMirror = (
  mirror: ClientMirror,
  expectedPlacements: ReadonlyArray<VulnerabilityPlacement>,
  expectedBooks: VulnerabilityBooks
): MirrorSnap => {
  const expectedMap = new Map(expectedPlacements.map((p) => [p.vulnerabilityId, p]));

  const placementsMatch =
    mirror.placements.size === expectedMap.size &&
    [...expectedMap].every(([id, expected]) => {
      const actual = mirror.placements.get(id);

      return actual !== undefined && samePlacement(actual, expected);
    });

  const orderedBooks = expectedBooks.books.flatMap((book) => {
    const actual = mirror.booksByKey.get(bookKeyString(book.key));

    return actual === undefined ? [] : [actual];
  });

  const orderedLoops = expectedBooks.loops.flatMap((loop) => {
    const actual = mirror.loopsByKey.get(loopIdOf(loop));

    return actual === undefined ? [] : [actual];
  });

  const booksMatch =
    mirror.booksTotal === expectedBooks.booksTotal &&
    mirror.loopsTotal === expectedBooks.loopsTotal &&
    mirror.booksByKey.size === expectedBooks.books.length &&
    mirror.loopsByKey.size === expectedBooks.loops.length &&
    sameBooksListing(
      new VulnerabilityBooks({
        books: orderedBooks,
        loops: orderedLoops,
        booksTotal: expectedBooks.booksTotal,
        loopsTotal: expectedBooks.loopsTotal,
      }),
      expectedBooks
    );

  return {
    badPartOrder: mirror.badPartOrder,
    missingPart0Books: mirror.missingPart0Books,
    unexpectedLaterBooks: mirror.unexpectedLaterBooks,
    unexpectedDeltaNext: mirror.unexpectedDeltaNext,
    emptyChanged: mirror.emptyChanged,
    oversizedItems: [...mirror.oversizedItems],
    inCompleteSnapshot: mirror.expectedPartIndex === 0,
    vulnIds: [...mirror.vulnerabilities.keys()].map(String).toSorted(),
    sweepIds: [...mirror.sweeps.keys()].map(String).toSorted(),
    placementsMatch,
    booksMatch,
  };
};

const watchHost = host<App, Act, Reply, Snap>({
  async open() {
    const sched = new EffectStepScheduler({ epochMs: EPOCH_MS });
    const scope = Effect.runSync(Scope.make());
    const allMirror = emptyMirror();
    const liveMirror = emptyMirror();
    const loopMirror = emptyMirror();

    const built = await sched.runNow(
      Effect.gen(function* () {
        const ctx = yield* Layer.buildWithScope(
          Layer.provideMerge(VulnerabilitiesLive, EventStore.layerSqlite(":memory:")),
          scope
        );

        const store = Context.get(ctx, EventStore);
        const service = Context.get(ctx, Vulnerabilities);

        yield* seed.pipe(Effect.provide(ctx));
        yield* store.commit({
          commandId: null,
          decide: () =>
            Effect.succeed([
              DomainEvent.cases.WorktreeDetected.make({
                worktree: new Worktree({
                  id: WT_ID,
                  workspaceId: HOME,
                  path: WT_PATH,
                  branch: "gen-0",
                  head: "0123456789012345678901234567890123456789",
                  createdBySessionId: WT_S1,
                  isMain: false,
                }),
              }),
              loopStarted,
              DomainEvent.cases.SessionCreated.make({
                session: fixtureSession(WT_S1, HOME, "claude", "claude-opus-5-5", {
                  cwd: WT_PATH,
                  worktreeId: WT_ID,
                }),
              }),
              DomainEvent.cases.SessionCreated.make({
                session: fixtureSession(WT_S2, HOME, "claude", "claude-opus-5-5", {
                  cwd: WT_PATH,
                  worktreeId: WT_ID,
                }),
              }),
            ]),
        });

        const allFiber = yield* watchSelectedBooks(
          store,
          HOME,
          VulnerabilityCheckout.cases.All.make({}),
          TIGHT_BUDGET
        ).pipe(
          Stream.runForEach((item) => Effect.sync(() => applyFeedItem(allMirror, item))),
          Effect.forkIn(scope)
        );

        const liveFiber = yield* watchSelectedBooks(
          store,
          HOME,
          VulnerabilityCheckout.cases.Worktree.make({ worktreeId: WT_ID }),
          TIGHT_BUDGET
        ).pipe(
          Stream.runForEach((item) => Effect.sync(() => applyFeedItem(liveMirror, item))),
          Effect.forkIn(scope)
        );

        const loopFiber = yield* watchSelectedBooks(store, HOME, LOOP, TIGHT_BUDGET).pipe(
          Stream.runForEach((item) => Effect.sync(() => applyFeedItem(loopMirror, item))),
          Effect.forkIn(scope)
        );

        return { store, service, allFiber, liveFiber, loopFiber };
      })
    );

    return {
      sched,
      scope,
      store: built.store,
      service: built.service,
      allMirror,
      liveMirror,
      loopMirror,
      allFiber: built.allFiber,
      liveFiber: built.liveFiber,
      loopFiber: built.loopFiber,
      wtLive: true,
      wtGen: 0,
      seq: 0,
    };
  },
  scheduler: (app) => app.sched,
  async settle(app) {
    await app.sched.settleOrThrow(() => {
      const mirrors = [app.allMirror, app.liveMirror, app.loopMirror];

      return mirrors.every((m) => m.receivedCount > 0 && m.expectedPartIndex === 0);
    });
  },
  act: (app, action) => app.sched.runNow(runAction(app, action)),
  round: (app, actions) =>
    app.sched.runNow(
      Effect.forEach(actions, (a) => runAction(app, a), { concurrency: "unbounded" })
    ),
  async observe(app) {
    const { books, allSel, liveSel, loopSel } = await app.sched.run(
      Effect.gen(function* () {
        const books = yield* app.service.books(HOME);
        const allSel = yield* app.service.selected(HOME, VulnerabilityCheckout.cases.All.make({}));
        const loopSel = yield* app.service.selected(HOME, LOOP);

        const liveRes = yield* Effect.result(
          app.service.selected(
            HOME,
            VulnerabilityCheckout.cases.Worktree.make({ worktreeId: WT_ID })
          )
        );

        return {
          books,
          allSel,
          liveSel: Result.isSuccess(liveRes) ? liveRes.success : null,
          loopSel,
        };
      })
    );

    return {
      wtLive: app.wtLive,
      all: snapshotMirror(app.allMirror, allSel.placements, books),
      live: snapshotMirror(app.liveMirror, liveSel?.placements ?? [], books),
      loop: snapshotMirror(app.loopMirror, loopSel.placements, books),
      expectedLoopVulns: listed(loopSel.book)
        .map((v) => String(v.id))
        .toSorted(),
      expectedLoopSweeps: [...loopSel.book.sweeps.keys()].map(String).toSorted(),
      expectedAllVulns: listed(allSel.book)
        .map((v) => String(v.id))
        .toSorted(),
      expectedAllSweeps: [...allSel.book.sweeps.keys()].map(String).toSorted(),
      expectedLiveVulns:
        liveSel === null
          ? []
          : listed(liveSel.book)
              .map((v) => String(v.id))
              .toSorted(),
      expectedLiveSweeps:
        liveSel === null ? [] : [...liveSel.book.sweeps.keys()].map(String).toSorted(),
    };
  },
  async close(app) {
    await app.sched
      .runNow(Scope.close(app.scope, Exit.void))
      .catch(function ignoreCloseFailure() {});
    app.sched.teardown();
  },
});

export default test<Act, Record<string, never>, { watch: typeof watchHost }>({
  id: "vulnerabilities-watch-selected",
  maxSteps: 14,
  concurrency: 2,
  hosts: { watch: watchHost },
  state: () => ({}),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.watch;

    return [
      choice<Act>({ op: "start", target: "root" }, 2),
      choice<Act>({ op: "record", target: "root" }, 3),
      ...(snap.wtLive
        ? [
            choice<Act>({ op: "start", target: "wt" }, 2),
            choice<Act>({ op: "record", target: "wt" }, 3),
            choice<Act>({ op: "record", target: "wt", big: true }, 2),
            choice<Act>({ op: "removeWt" }, 2),
          ]
        : [choice<Act>({ op: "recreateWt" }, 2)]),
      choice<Act>({ op: "dismiss" }, 2),
      choice<Act>({ op: "reopen" }, 1),
    ];
  },
  act(w, a) {
    w.hosts.watch.send(a);
  },
  check(w) {
    const snap = w.snapshots.watch;

    for (const [label, mirror, expVulns, expSweeps] of [
      ["all", snap.all, snap.expectedAllVulns, snap.expectedAllSweeps],
      ["live", snap.live, snap.expectedLiveVulns, snap.expectedLiveSweeps],
      ["loop", snap.loop, snap.expectedLoopVulns, snap.expectedLoopSweeps],
    ] as const) {
      assert(
        mirror.oversizedItems.length === 0,
        `${label}-within-budget`,
        `${label} emitted oversized items: ${mirror.oversizedItems.join(", ")}`
      );
      assert(
        mirror.badPartOrder === 0,
        `${label}-part-order`,
        `${label} badPartOrder=${mirror.badPartOrder}`
      );
      assert(
        mirror.missingPart0Books === 0,
        `${label}-part0-carries-books`,
        `${label} missingPart0Books=${mirror.missingPart0Books}`
      );
      assert(
        mirror.unexpectedLaterBooks === 0,
        `${label}-later-parts-omit-books`,
        `${label} unexpectedLaterBooks=${mirror.unexpectedLaterBooks}`
      );
      assert(
        mirror.unexpectedDeltaNext === 0,
        `${label}-changed-books-delta-omits-next`,
        `${label} unexpectedDeltaNext=${mirror.unexpectedDeltaNext}`
      );
      assert(
        mirror.emptyChanged === 0,
        `${label}-no-empty-changed`,
        `${label} emptyChanged=${mirror.emptyChanged}`
      );
      assert(
        mirror.inCompleteSnapshot,
        `${label}-snapshot-completed`,
        `${label} stuck mid-snapshot`
      );
      expect(mirror.vulnIds, `${label}-vulns-converge`).toEqual(expVulns);
      expect(mirror.sweepIds, `${label}-sweeps-converge`).toEqual(expSweeps);
      assert(mirror.placementsMatch, `${label}-placements-converge`, `${label} placements drifted`);
      assert(mirror.booksMatch, `${label}-books-converge`, `${label} books listing drifted`);
    }
  },
});
