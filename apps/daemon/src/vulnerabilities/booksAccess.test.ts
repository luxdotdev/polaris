/**
 * Cross-book access, Review/unidentified checkout refusals, watch delta books, books paging,
 * and `alsoIn` write-budget enforcement (ADR 0146).
 */
import { expect, test } from "bun:test";
import {
  BOOKS_PAGE_MAX,
  CommandId,
  ConstellationId,
  DomainEvent,
  ReviewCheckout,
  ReviewCheckoutId,
  ReviewSubject,
  SessionId,
  Sweep,
  SweepId,
  TaskId,
  VulnerabilityCheckout,
  VulnerabilityEvidence,
  VulnerabilityFeedItem,
  VulnerabilityLink,
  VulnerabilityLocation,
  VulnerabilityRpcs,
  Worktree,
  WorktreeId,
} from "@polaris/protocol";
import { Deferred, Effect, Fiber, Layer, Result, Stream } from "effect";
import { RpcTest } from "effect/rpc";
import { worktreeIdFor } from "../engine/decider.ts";
import { EventStore } from "../store/EventStore.ts";
import { crossBookWrite } from "./books.ts";
import { VulnerabilityCommand } from "./commands.ts";
import { v } from "./decider.testing.ts";
import { VulnerabilityRpcsLive } from "./rpc.ts";
import { Vulnerabilities } from "./service.ts";
import {
  ballast,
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

const served = () => Layer.provideMerge(VulnerabilityRpcsLive, layerAt(":memory:"));

const rpcClient = RpcTest.makeClient(VulnerabilityRpcs);

const commit = (...events: ReadonlyArray<DomainEvent>) =>
  EventStore.use((store) =>
    store.commit({ commandId: null, decide: () => Effect.succeed(events) })
  );

const WT_PATH = "/code/ws-home.worktrees/fix-login";

const WT_ID = worktreeIdFor(WT_PATH);

const WT_SESSION = SessionId.make("s-wt");

const detectWorktree = (id: WorktreeId, path: string, branch: string, sessionId: SessionId) =>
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
        cwd: path,
        worktreeId: id,
      }),
    })
  );

test("unknown checkouts, Review Checkouts, unidentified checkouts and crossBookWrite refusals", async () => {
  const reviewSession = SessionId.make("s-review");
  const reviewPath = "/code/ws-home.review/pr-1";
  const unknownSession = SessionId.make("s-unknown-cwd");

  const result = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed;
        yield* commit(
          DomainEvent.cases.ReviewCheckoutOpened.make({
            checkout: new ReviewCheckout({
              id: ReviewCheckoutId.make("rc-1"),
              workspaceId: HOME,
              subject: ReviewSubject.cases.SessionTurns.make({
                sessionId: FINDER,
                firstTurnId: null,
                lastTurnId: null,
              }),
              path: reviewPath,
              state: "ready",
              blocked: null,
              head: "0123456789012345678901234567890123456789",
              mergeBase: "0123456789012345678901234567890123456789",
              latestHead: "0123456789012345678901234567890123456789",
              latestBase: "0123456789012345678901234567890123456789",
              reviewedHead: null,
              reviewedMergeBase: null,
              openedAt: AT,
              updatedAt: AT,
            }),
          }),
          DomainEvent.cases.SessionCreated.make({
            session: fixtureSession(reviewSession, HOME, "claude", "claude-opus-5-5", {
              cwd: reviewPath,
              worktreeId: null,
            }),
          }),
          DomainEvent.cases.SessionCreated.make({
            session: fixtureSession(unknownSession, HOME, "claude", "claude-opus-5-5", {
              cwd: "/tmp/not-a-worktree",
              worktreeId: null,
            }),
          })
        );

        const rpc = yield* rpcClient;
        const service = yield* Vulnerabilities;

        const unknownWt = yield* Effect.result(
          rpc["vulnerabilities.list"]({
            workspaceId: HOME,
            checkout: VulnerabilityCheckout.cases.Worktree.make({
              worktreeId: WorktreeId.make("wt-none"),
            }),
          })
        );

        const unknownLoop = yield* Effect.result(
          rpc["vulnerabilities.list"]({
            workspaceId: HOME,
            checkout: VulnerabilityCheckout.cases.Loop.make({
              constellationId: ConstellationId.make("c-missing"),
              taskId: TaskId.make("L1"),
            }),
          })
        );

        const reviewSeenIn = yield* Effect.result(
          service.seenIn(reviewSession, HOME, VulnerabilityCheckout.cases.All.make({}))
        );

        const unidentifiedSeenIn = yield* Effect.result(
          service.seenIn(unknownSession, HOME, VulnerabilityCheckout.cases.All.make({}))
        );

        const fixCommand = VulnerabilityCommand.Update({
          vulnerabilityId: v(1),
          evidence: null,
          suggestedFix: null,
          fix: { commit: "abc1234", note: "fix" },
          proposeDismissal: null,
          links: [],
        });

        const reviewHomeWrite = yield* Effect.result(
          service.command({
            workspaceId: HOME,
            caller: (yield* service.agent(reviewSession)).caller,
            commandId: CommandId.make("rc-write"),
            home: v(1),
            command: fixCommand,
          })
        );

        const unidentifiedHomeWrite = yield* Effect.result(
          service.command({
            workspaceId: HOME,
            caller: (yield* service.agent(unknownSession)).caller,
            commandId: CommandId.make("unk-write"),
            home: v(1),
            command: fixCommand,
          })
        );

        // Open session outside any running pair reads across books via seenIn.
        const openSeen = yield* service.seenIn(
          FINDER,
          HOME,
          VulnerabilityCheckout.cases.All.make({})
        );

        return {
          unknownWt,
          unknownLoop,
          reviewSeenIn,
          unidentifiedSeenIn,
          reviewHomeWrite,
          unidentifiedHomeWrite,
          openSeen,
        };
      })
    ).pipe(Effect.provide(served()))
  );

  expect(Result.isFailure(result.unknownWt) ? result.unknownWt.failure : null).toMatchObject({
    code: "E-CHECKOUT-UNKNOWN",
  });
  expect(Result.isFailure(result.unknownLoop) ? result.unknownLoop.failure : null).toMatchObject({
    code: "E-CHECKOUT-UNKNOWN",
  });
  expect(Result.isFailure(result.reviewSeenIn) ? result.reviewSeenIn.failure : null).toMatchObject({
    code: "E-CHECKOUT-UNSUPPORTED",
  });
  expect(
    Result.isFailure(result.unidentifiedSeenIn) ? result.unidentifiedSeenIn.failure : null
  ).toMatchObject({ code: "E-CHECKOUT-UNSUPPORTED" });
  expect(
    Result.isFailure(result.reviewHomeWrite) ? result.reviewHomeWrite.failure : null
  ).toMatchObject({ code: "E-CHECKOUT-UNSUPPORTED" });
  expect(
    Result.isFailure(result.unidentifiedHomeWrite) ? result.unidentifiedHomeWrite.failure : null
  ).toMatchObject({ code: "E-CHECKOUT-UNSUPPORTED" });
  expect(result.openSeen.book.vulnerabilities.size).toBe(0);
  expect(result.openSeen.books.books.map((b) => b.handle)).toEqual(["workspace"]);

  // crossBookWrite accepts fix or proposeDismissal alone, refuses everything else.
  const fixOnly = VulnerabilityCommand.Update({
    vulnerabilityId: v(1),
    evidence: null,
    suggestedFix: null,
    fix: { commit: "abc1234", note: null },
    proposeDismissal: null,
    links: [],
  });

  const withEvidence = VulnerabilityCommand.Update({
    vulnerabilityId: v(1),
    evidence: VulnerabilityEvidence.cases.Reasoned.make({}),
    suggestedFix: null,
    fix: { commit: "abc1234", note: null },
    proposeDismissal: null,
    links: [],
  });

  const withCommits = VulnerabilityCommand.Update({
    vulnerabilityId: v(1),
    evidence: null,
    suggestedFix: null,
    fix: null,
    proposeDismissal: { reason: "wont-fix", note: "n/a" },
    links: [VulnerabilityLink.cases.Commit.make({ sha: "abc1234" })],
  });

  expect(Result.isSuccess(Effect.runSync(Effect.result(crossBookWrite(fixOnly))))).toBe(true);
  expect(Result.isFailure(Effect.runSync(Effect.result(crossBookWrite(withEvidence))))).toBe(true);
  expect(Result.isFailure(Effect.runSync(Effect.result(crossBookWrite(withCommits))))).toBe(true);
  expect(
    Result.isFailure(
      Effect.runSync(
        Effect.result(crossBookWrite(VulnerabilityCommand.Merge({ from: v(1), into: v(2) })))
      )
    )
  ).toBe(true);
});

test("watch with checkout: All emits part 0 with books, then Changed with delta books on Worktree removal", async () => {
  const items = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed;
        yield* detectWorktree(WT_ID, WT_PATH, "fix/watch", WT_SESSION);
        yield* start(WT_SESSION, "watch pass");
        yield* record(WT_SESSION, "Watched flaw", "src/w.ts");
        yield* finish(WT_SESSION);

        const rpc = yield* rpcClient;
        const opened = yield* Deferred.make<void>();

        const feed = yield* rpc["vulnerabilities.watch"]({
          workspaceId: HOME,
          checkout: VulnerabilityCheckout.cases.All.make({}),
        }).pipe(
          Stream.tap(() => Deferred.succeed(opened, undefined)),
          Stream.take(2),
          Stream.runCollect,
          Effect.forkScoped
        );

        // The removal must follow the opening Snapshot, however slow the Host is.
        yield* Deferred.await(opened);
        yield* commit(
          DomainEvent.cases.WorktreeRemoved.make({ workspaceId: HOME, worktreeId: WT_ID })
        );

        return yield* Fiber.join(feed);
      })
    ).pipe(Effect.provide(served()))
  );

  expect(items.map((i) => i._tag)).toEqual(["Snapshot", "Changed"]);
  const first = items[0]!;
  const second = items[1]!;

  expect(VulnerabilityFeedItem.guards.Snapshot(first)).toBe(true);

  if (VulnerabilityFeedItem.guards.Snapshot(first)) {
    expect(first.part).toEqual({ index: 0, remaining: 0 });
    expect(first.books?.books.find((b) => b.handle === "S-1")?.state).toBe("live");
    expect(first.list.placements?.map((p) => String(p.vulnerabilityId))).toEqual(["V-1"]);
  }

  expect(VulnerabilityFeedItem.guards.Changed(second)).toBe(true);

  if (VulnerabilityFeedItem.guards.Changed(second)) {
    expect(second.vulnerabilities).toEqual([]);
    expect(second.books?.books.map((b) => [b.handle, b.state])).toEqual([["S-1", "removed"]]);
    expect(second.books?.booksTotal).toBe(2);
    expect(second.books?.next).toBeUndefined();
  }
});

test("vulnerabilities.books orders Workspace, live, then removed/replaced and pages past BOOKS_PAGE_MAX", async () => {
  const result = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed;
        const liveId = worktreeIdFor("/code/ws-home.worktrees/live-wt");

        yield* detectWorktree(liveId, "/code/ws-home.worktrees/live-wt", "live-branch", WT_SESSION);

        const sweeps: Array<DomainEvent> = [
          DomainEvent.cases.SweepStarted.make({
            sweep: new Sweep({
              id: SweepId.make("S-1"),
              workspaceId: HOME,
              worktreeId: liveId,
              checkoutGeneration: 0,
              sessionId: WT_SESSION,
              harness: "claude",
              model: null,
              source: null,
              scope: "live",
              coverage: null,
              found: [],
              noLongerFound: [],
              fixed: [],
              startedAt: "2026-12-01T00:00:00.000Z",
              endedAt: null,
              pairing: null,
              loopOrigin: null,
            }),
          }),
        ];

        for (let i = 0; i < BOOKS_PAGE_MAX + 3; i += 1) {
          sweeps.push(
            DomainEvent.cases.SweepStarted.make({
              sweep: new Sweep({
                id: SweepId.make(`S-${i + 2}`),
                workspaceId: HOME,
                worktreeId: WorktreeId.make(`wt-removed-${i}`),
                checkoutGeneration: 0,
                sessionId: null,
                harness: null,
                model: null,
                source: null,
                scope: `removed-${i}`,
                coverage: null,
                found: [],
                noLongerFound: [],
                fixed: [],
                startedAt: `2026-12-05T00:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`,
                endedAt: null,
                pairing: null,
                loopOrigin: null,
              }),
            })
          );
        }

        yield* commit(...sweeps);
        const rpc = yield* rpcClient;
        const page1 = yield* rpc["vulnerabilities.books"]({ workspaceId: HOME });

        const page2 = yield* rpc["vulnerabilities.books"]({
          workspaceId: HOME,
          cursor: page1.next!,
        });

        const legacyRead = yield* rpc["vulnerabilities.list"]({ workspaceId: HOME });

        return { page1, page2, legacyRead };
      })
    ).pipe(Effect.provide(served()))
  );

  expect(result.page1.books).toHaveLength(BOOKS_PAGE_MAX);
  expect(result.page1.booksTotal).toBe(BOOKS_PAGE_MAX + 5);
  expect(result.page1.next).toBe(`b:${BOOKS_PAGE_MAX}:l:0`);
  expect(result.page1.books.slice(0, 3).map((b) => [b.handle, b.state])).toEqual([
    ["workspace", "live"],
    ["S-1", "live"],
    [`S-${BOOKS_PAGE_MAX + 4}`, "removed"],
  ]);
  expect(result.page2.books).toHaveLength(5);
  expect(result.page2.next).toBeNull();
  expect(result.legacyRead.placements).toBeUndefined();
});

test("a write that would push an alsoIn book past 8 MiB is refused E-TOO-LARGE", async () => {
  const escaped = "\u0001".repeat(8000);

  const outcome = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed;
        yield* detectWorktree(WT_ID, WT_PATH, "fix/budget", WT_SESSION);

        // Record V-1 in WT (home = WT, almost empty), then also credit V-1 in Workspace root.
        yield* start(WT_SESSION, "wt");
        yield* record(WT_SESSION, "Shared record", "src/shared.ts");

        yield* start(FINDER, "root");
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

        yield* ballast(HOME, `/code/${HOME}`);

        const service = yield* Vulnerabilities;
        const { caller } = yield* service.agent(FINDER);

        for (const [prefix, attackScenario, suggestedFix] of [
          ["pad", escaped, escaped],
          ["pad-small", "a", null],
        ] as const) {
          for (let i = 0; i < 60; i += 1) {
            const heavy = {
              title: `${prefix} ${i}`,
              severity: "high" as const,
              locations: [
                VulnerabilityLocation.cases.Code.make({
                  path: `src/${prefix}-${i}.ts`,
                  lines: { start: 1, end: 1 },
                }),
              ] as const,
              description: escaped,
              attackScenario,
              suggestedFix,
              evidence: VulnerabilityEvidence.cases.Reasoned.make({}),
              cwe: null,
            };

            const res = yield* Effect.result(
              service.command({
                workspaceId: HOME,
                caller,
                commandId: CommandId.make(`${prefix}-${i}`),
                command: VulnerabilityCommand.Record({
                  draft: heavy,
                  fingerprints: [`${prefix}-${i}`],
                  known: null,
                }),
              })
            );

            if (Result.isFailure(res)) break;
          }
        }

        const wtCaller = (yield* service.agent(WT_SESSION)).caller;

        return yield* Effect.result(
          service.command({
            workspaceId: HOME,
            caller: wtCaller,
            commandId: CommandId.make("grow-alsoin"),
            command: VulnerabilityCommand.Update({
              vulnerabilityId: v(1),
              evidence: null,
              suggestedFix: escaped,
              fix: null,
              proposeDismissal: null,
              links: [],
            }),
          })
        );
      })
    ).pipe(Effect.provide(served()))
  );

  expect(Result.isFailure(outcome) ? outcome.failure : null).toMatchObject({
    code: "E-TOO-LARGE",
  });
});
