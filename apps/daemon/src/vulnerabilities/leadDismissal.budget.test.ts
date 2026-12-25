/**
 * R3 finding 2: a Lead's dismissal is measured against every book holding the record, its own
 * checkout's included when that is only where the record is also found (ADR 0146).
 */
import { expect, test } from "bun:test";
import {
  DomainEvent,
  SweepId,
  SessionId,
  VulnerabilityCheckout,
  Workspace,
  Worktree,
} from "@polaris/protocol";
import { Effect, Result, Schema } from "effect";
import { graphData } from "../constellation/data.ts";
import { dispatched, LEAD, WS } from "../engine/constellation.testing.ts";
import { worktreeIdFor } from "../engine/decider.ts";
import { unavailableSessions } from "../mcp/sessions/index.ts";
import { sessionVulnerabilityTools } from "../mcp/sessions/vulnerabilities.ts";
import { idempotency } from "../mcp/tools/idempotency.ts";
import { leadDismissTool } from "../mcp/tools/vulnerabilityDismiss.ts";
import { Constellation } from "@polaris/protocol";
import { VulnerabilityCommand } from "./commands.ts";
import { draft, v } from "./decider.testing.ts";
import { fingerprintsOf } from "./fingerprint.ts";
import { LIST_BUDGET_BYTES, measureList } from "./listSize.ts";
import { commit, run } from "./runningRound.testing.ts";
import { as, AT, ballast, finish, fixtureSession, record, start } from "./service.testing.ts";
import { Vulnerabilities } from "./service.ts";

/** `dispatched()`'s worker, in Worktree wt-1: its Attempt covers its Sweeps. */
const WORKER = SessionId.make("worker");

/** A session in the Workspace directory, outside every Constellation. */
const FILLER = SessionId.make("filler");

const WT1 = "/code.worktrees/wt-1";

const textOf = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ text: Schema.String })));

/** A record of `length` escaped characters per text: about six bytes each as Clients receive it. */
const heavy = (n: number, length: number) => {
  const text = "\u0001".repeat(length);

  const recorded = {
    ...draft(`Heavy ${n}`, "low", `src/heavy-${n}.ts`),
    description: text,
    attackScenario: text,
    suggestedFix: text,
  };

  return VulnerabilityCommand.Record({
    draft: recorded,
    fingerprints: fingerprintsOf(recorded, null),
    known: null,
  });
};

const workspaceBytes = Effect.gen(function* () {
  const service = yield* Vulnerabilities;
  const book = yield* service.selected(WS, VulnerabilityCheckout.cases.Workspace.make({}));

  return measureList(book.book).bytes;
});

/**
 * V-1 at home in wt-1 and, with `alsoInWorkspace`, also found in the Workspace directory, whose
 * book is about 2 KiB under budget.
 */
const crowded = (alsoInWorkspace: boolean) =>
  Effect.gen(function* () {
    yield* commit([
      DomainEvent.cases.WorkspaceRegistered.make({
        workspace: new Workspace({
          id: WS,
          path: "/code",
          name: "ws",
          isGitRepo: false,
          worktreeRoot: "/code.worktrees",
          hidden: false,
          registeredAt: AT,
        }),
      }),
      DomainEvent.cases.WorktreeDetected.make({
        worktree: new Worktree({
          id: worktreeIdFor(WT1),
          workspaceId: WS,
          path: WT1,
          branch: "wt-1",
          head: "base",
          createdBySessionId: WORKER,
          isMain: false,
        }),
      }),
      ...[
        fixtureSession(LEAD, WS, "claude", "claude-opus-5-5", { cwd: "/code", worktreeId: null }),
        fixtureSession(WORKER, WS, "claude", "claude-opus-5-5", { cwd: WT1, worktreeId: null }),
        fixtureSession(FILLER, WS, "codex", "gpt-6.2-sol", { cwd: "/code", worktreeId: null }),
      ].map((session) => DomainEvent.cases.SessionCreated.make({ session })),
      DomainEvent.cases.ConstellationStarted.make({
        constellationId: dispatched().graph.id,
        revision: dispatched().graph.revision,
        constellation: new Constellation(graphData(dispatched().graph)),
      }),
    ]);
    yield* start(WORKER);
    yield* record(WORKER, "SQL injection in the search route");
    // wt-1's own records: with the Workspace book's, more than the budget in total.
    yield* as(WORKER, heavy(-1, 8000));
    yield* finish(WORKER);
    yield* start(FILLER);

    // The Workspace directory's Sweep finds V-1 too: home stays wt-1, alsoIn the Workspace.
    if (alsoInWorkspace)
      yield* commit([
        DomainEvent.cases.VulnerabilityFound.make({
          workspaceId: WS,
          vulnerabilityId: v(1),
          sweepId: SweepId.make("S-2"),
          reopens: false,
          severity: "high",
          locations: [],
          evidence: null,
          fingerprints: [],
        }),
      ]);

    yield* ballast(WS, "/code");

    let n = 0;

    // Whole heavy records while they fit, then one sized to leave about 2 KiB.
    while (Result.isSuccess(yield* Effect.result(as(FILLER, heavy(n, 8000))))) n += 1;
    const gap = LIST_BUDGET_BYTES - (yield* workspaceBytes) - 2048;

    yield* as(FILLER, heavy(n + 1, Math.max(1, Math.floor((gap - 1500) / 18))));
    yield* finish(FILLER);
  });

const leadDismisses = (note: string) =>
  Effect.gen(function* () {
    const service = yield* Vulnerabilities;

    const tool = leadDismissTool(
      { sessionId: LEAD, ids: idempotency() },
      {
        ...unavailableSessions,
        vulnerabilities: sessionVulnerabilityTools(service, () => Effect.void),
      }
    );

    const result = yield* Effect.promise(() => tool.call({ id: "V-1", reason: "wont-fix", note }));

    const all = yield* service.selected(WS, VulnerabilityCheckout.cases.All.make({}));

    return {
      text: textOf(result.content)
        .map((part) => part.text)
        .join("\n"),
      status: all.book.vulnerabilities.get(v(1))?.status,
    };
  });

test("R3's input: the Lead's own Workspace book, where V-1 is only also found, refuses a note that takes it past the budget", () =>
  run(
    Effect.gen(function* () {
      yield* crowded(true);
      const left = LIST_BUDGET_BYTES - (yield* workspaceBytes);

      expect(left).toBeGreaterThan(0);
      expect(left).toBeLessThan(4096);

      const refused = yield* leadDismisses("x".repeat(4096));

      expect(refused.text).toStartWith("E-TOO-LARGE");
      expect(refused.status).toBe("open");

      // The same dismissal with a short note fits: it is the note that would pass the budget.
      expect((yield* leadDismisses("Accepted by design.")).status).toBe("dismissed");
    })
  ));

test("a Workspace past the budget in total takes the note when no book holding V-1 would pass it", () =>
  run(
    Effect.gen(function* () {
      yield* crowded(false);

      const all = yield* (yield* Vulnerabilities).selected(
        WS,
        VulnerabilityCheckout.cases.All.make({})
      );

      expect(measureList(all.book).within).toBe(false);
      expect((yield* leadDismisses("x".repeat(4096))).status).toBe("dismissed");
    })
  ));
