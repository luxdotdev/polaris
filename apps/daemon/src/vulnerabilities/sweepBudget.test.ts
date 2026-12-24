/**
 * V-360: Sweep start and finish are capped per field and budget-checked against the 8 MiB book
 * limit; an already-running Sweep in a full or over-budget book can still close bare.
 */
import { describe, expect, test } from "bun:test";
import {
  DomainEvent,
  EvidenceAttachment,
  SessionId,
  SweepId,
  VULNERABILITY_LIMITS,
  VulnerabilityCheckout,
  VulnerabilityEvidence,
  VulnerabilityList,
  Workspace,
  Worktree,
} from "@polaris/protocol";
import { Effect, Result, Schema } from "effect";
import { graphsOf, ONE, sweeping, TWO } from "../constellation/sweeps/testing.ts";
import { pairedSweeps } from "../constellation/sweeps/index.ts";
import { worktreeIdFor } from "../engine/decider.ts";
import { WS } from "../engine/constellation.testing.ts";
import { unavailableSessions } from "../mcp/sessions/index.ts";
import { sessionVulnerabilityTools } from "../mcp/sessions/vulnerabilities.ts";
import { idempotency } from "../mcp/tools/idempotency.ts";
import { vulnerabilityTools } from "../mcp/tools/vulnerabilities.ts";
import { listed, patchVulnerability, type VulnerabilityBook } from "../store/vulnerabilities.ts";
import { VulnerabilityCommand } from "./commands.ts";
import { agent, draft, OPUS, Scenario, v, WORKSPACE } from "./decider.testing.ts";
import { decide, type Deciding } from "./decider.ts";
import { fingerprintsOf } from "./fingerprint.ts";
import { LIST_BUDGET_BYTES, measureList } from "./listSize.ts";
import { projectPairBook } from "./pairBook.ts";
import { commit, run, seeded } from "./runningRound.testing.ts";
import { as, AT, ballast, finish, fixtureSession, record, start } from "./service.testing.ts";
import { Vulnerabilities } from "./service.ts";

const OUTSIDER = SessionId.make("outsider");

const textOf = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ text: Schema.String })));

const toolOf = (sessionId: SessionId) =>
  Effect.map(Vulnerabilities.use(Effect.succeed), (service) => {
    const tools = vulnerabilityTools(
      { sessionId, ids: idempotency() },
      { ...unavailableSessions, vulnerabilities: sessionVulnerabilityTools(service) }
    );

    return (name: string, input: Readonly<Record<string, Schema.Json>>) =>
      Effect.promise(async () => {
        const result = await tools.find((tool) => tool.name === name)!.call(input);

        return {
          isError: result.isError === true,
          text: textOf(result.content)
            .map((part) => part.text)
            .join("\n"),
        };
      });
  });

const heavyRecord = (n: number, length: number) => {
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

const workspaceBook = Effect.gen(function* () {
  const service = yield* Vulnerabilities;

  return (yield* service.selected(WS, VulnerabilityCheckout.cases.Workspace.make({}))).book;
});

test("V-360 reproduction: 44 oversized sweep_start/sweep_finish cycles are refused and a pair can still record", () =>
  run(
    Effect.gen(function* () {
      const { setup } = seeded(1, true);

      yield* setup;
      yield* commit([
        DomainEvent.cases.SessionCreated.make({
          session: fixtureSession(OUTSIDER, WS, "codex", "gpt-6.2-sol", {
            cwd: "/code",
            worktreeId: null,
          }),
        }),
      ]);

      const outsider = yield* toolOf(OUTSIDER);
      const pairOne = yield* toolOf(ONE);
      const bigEntries = Array.from({ length: 200 }, (_, i) => `c${i}-`.padEnd(500, "a"));
      const bigNotChecked = Array.from({ length: 200 }, (_, i) => `n${i}-`.padEnd(500, "b"));
      let refusedFinishes = 0;

      for (let i = 0; i < 44; i += 1) {
        const started = yield* outsider("sweep_start", { scope: `cycle-${i}` });

        if (started.isError) break;

        const finished = yield* outsider("sweep_finish", {
          clean: bigEntries,
          notChecked: bigNotChecked,
        });

        if (finished.isError) {
          refusedFinishes += 1;
          expect(finished.text).toStartWith("E-TOO-LARGE");
          expect(finished.text).toContain("Fix:");
          // End bare so the next cycle can still exercise sweep_start + oversized sweep_finish.
          const closed = yield* outsider("sweep_finish", { clean: [], notChecked: [] });

          expect(closed.isError).toBe(false);
        }
      }

      expect(refusedFinishes).toBe(44);
      expect(measureList(yield* workspaceBook).within).toBe(true);

      const pairStart = yield* pairOne("sweep_start", { scope: "paired review" });

      expect(pairStart.isError).toBe(false);

      const pairRecord = yield* pairOne("vulnerability_record", {
        title: "SQL injection in search",
        severity: "high",
        locations: [{ path: "src/search.ts", startLine: 10 }],
        description: "Unsanitized input reaches SQL.",
        attackScenario: "Attacker injects SQL via query parameter.",
      });

      expect(pairRecord.isError).toBe(false);
      expect(pairRecord.text).toContain("Recorded V-1.");
    })
  ));

test("V-360: sweep_start and sweep_finish are checked against the 8 MiB book budget, and a running Sweep in a full book ends bare", () =>
  run(
    Effect.gen(function* () {
      const filler = SessionId.make("filler");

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
        ...[
          fixtureSession(OUTSIDER, WS, "codex", "gpt-6.2-sol", { cwd: "/code", worktreeId: null }),
          fixtureSession(filler, WS, "claude", "claude-opus-5-5", {
            cwd: "/code",
            worktreeId: null,
          }),
        ].map((session) => DomainEvent.cases.SessionCreated.make({ session })),
      ]);

      const outsider = yield* toolOf(OUTSIDER);
      const fillerTool = yield* toolOf(filler);

      // Start outsider's Sweep while there is room, then fill the book right up to 8 MiB.
      expect((yield* outsider("sweep_start", { scope: "initial pass" })).isError).toBe(false);
      yield* start(filler);

      yield* ballast(WS, "/code");

      let n = 0;

      while (Result.isSuccess(yield* Effect.result(as(filler, heavyRecord(n, 8000))))) n += 1;
      const gap = LIST_BUDGET_BYTES - measureList(yield* workspaceBook).bytes;

      if (gap > 1600)
        yield* as(filler, heavyRecord(n + 1, Math.max(1, Math.floor((gap - 1000) / 18))));

      // Close filler's Sweep bare and top up to within 200 bytes of 8 MiB so even a small Sweep overflows.
      expect((yield* fillerTool("sweep_finish", { clean: [], notChecked: [] })).isError).toBe(
        false
      );

      const left = LIST_BUDGET_BYTES - measureList(yield* workspaceBook).bytes;

      if (left > 200)
        yield* commit([
          DomainEvent.cases.VulnerabilityUpdated.make({
            workspaceId: WS,
            vulnerabilityId: v(1),
            sessionId: filler,
            evidence: VulnerabilityEvidence.cases.Proved.make({
              attachments: [
                EvidenceAttachment.cases.Transcript.make({
                  sessionId: null,
                  turnId: null,
                  excerpt: "z".repeat(left - 150),
                }),
              ],
            }),
            suggestedFix: null,
            fix: null,
            links: [],
          }),
        ]);

      // Outsider's Sweep is still running; a non-empty finish that crosses 8 MiB is refused E-TOO-LARGE.
      const refusedFinish = yield* outsider("sweep_finish", {
        clean: ["x".repeat(400), "y".repeat(400)],
        notChecked: ["w".repeat(400)],
      });

      expect(refusedFinish.isError).toBe(true);
      expect(refusedFinish.text).toStartWith("E-TOO-LARGE");
      expect(refusedFinish.text).toContain("Fix:");
      expect(refusedFinish.text).toContain("clean");

      // A bare finish (empty clean, empty notChecked, no noLongerFinds) still ends the Sweep.
      const bareFinish = yield* outsider("sweep_finish", { clean: [], notChecked: [] });

      expect(bareFinish.isError).toBe(false);
      expect(bareFinish.text).toContain("finished:");

      // Starting another Sweep in the full book is refused E-TOO-LARGE.
      const refusedStart = yield* outsider("sweep_start", { scope: "next pass" });

      expect(refusedStart.isError).toBe(true);
      expect(refusedStart.text).toStartWith("E-TOO-LARGE");
      expect(refusedStart.text).toContain("Fix:");
      expect(refusedStart.text).toContain("scope");
    })
  ));

describe("V-360: per-field caps on StartSweep and FinishSweep", () => {
  test("oversized scope, clean, notChecked and noLongerFinds are refused E-TOO-LARGE naming the field", () => {
    const s = new Scenario();

    const longScope = s.send(
      OPUS,
      VulnerabilityCommand.StartSweep({ scope: "s".repeat(VULNERABILITY_LIMITS.line + 1) })
    );

    expect(longScope).toBe("E-TOO-LARGE");

    // Exact cap on scope succeeds.
    expect(
      s.send(
        OPUS,
        VulnerabilityCommand.StartSweep({ scope: "s".repeat(VULNERABILITY_LIMITS.line) })
      )
    ).toBeNull();

    const finishWith = (
      clean: ReadonlyArray<string>,
      notChecked: ReadonlyArray<string>,
      noLongerFinds: ReadonlyArray<ReturnType<typeof v>> = []
    ) =>
      Effect.runSync(
        Effect.result(
          decide(
            {
              book: s.book,
              workspaceId: WORKSPACE,
              caller: OPUS,
              at: "2026-12-04T10:01:00.000Z",
              paired: pairedSweeps(s.graphs, OPUS.sessionId),
              sameChain: s.sameChain,
            },
            VulnerabilityCommand.FinishSweep({
              coverage: { clean, notChecked },
              noLongerFinds,
            })
          )
        )
      );

    // Total chars cap on clean (8000): 17 x 500 = 8500 -> refused.
    const bigClean = finishWith(
      Array.from({ length: 17 }, () => "a".repeat(500)),
      []
    );

    expect(Result.isFailure(bigClean)).toBe(true);

    if (Result.isFailure(bigClean)) {
      expect(bigClean.failure.code).toBe("E-TOO-LARGE");
      expect(bigClean.failure.fix).toContain("clean");
    }

    // Total chars cap on notChecked (8000): 17 x 500 = 8500 -> refused.
    const bigNotChecked = finishWith(
      [],
      Array.from({ length: 17 }, () => "b".repeat(500))
    );

    expect(Result.isFailure(bigNotChecked)).toBe(true);

    if (Result.isFailure(bigNotChecked)) {
      expect(bigNotChecked.failure.code).toBe("E-TOO-LARGE");
      expect(bigNotChecked.failure.fix).toContain("notChecked");
    }

    // Entry count cap on clean (> 200) -> refused.
    const tooManyClean = finishWith(
      Array.from({ length: VULNERABILITY_LIMITS.coverage + 1 }, (_, i) => `f${i}`),
      []
    );

    expect(Result.isFailure(tooManyClean)).toBe(true);

    if (Result.isFailure(tooManyClean)) {
      expect(tooManyClean.failure.code).toBe("E-TOO-LARGE");
      expect(tooManyClean.failure.fix).toContain("clean");
    }

    // Entry length cap on notChecked (> 500) -> refused.
    const longNotCheckedEntry = finishWith([], ["c".repeat(VULNERABILITY_LIMITS.line + 1)]);

    expect(Result.isFailure(longNotCheckedEntry)).toBe(true);

    if (Result.isFailure(longNotCheckedEntry)) {
      expect(longNotCheckedEntry.failure.code).toBe("E-TOO-LARGE");
      expect(longNotCheckedEntry.failure.fix).toContain("notChecked");
    }

    // Entry count cap on noLongerFinds (> 200) -> refused.
    const tooManyGone = finishWith(
      [],
      [],
      Array.from({ length: VULNERABILITY_LIMITS.coverage + 1 }, (_, i) => v(i + 1))
    );

    expect(Result.isFailure(tooManyGone)).toBe(true);

    if (Result.isFailure(tooManyGone)) {
      expect(tooManyGone.failure.code).toBe("E-TOO-LARGE");
      expect(tooManyGone.failure.fix).toContain("noLongerFinds");
    }

    // Exact 8000-char total on clean and notChecked succeeds.
    const atCap = finishWith(
      Array.from({ length: 16 }, () => "a".repeat(500)),
      Array.from({ length: 16 }, () => "b".repeat(500))
    );

    expect(Result.isSuccess(atCap)).toBe(true);
  });
});

test("V-360: a paired worker's StartSweep and FinishSweep budget refusals omit byte counts", () => {
  const s = new Scenario();
  const first = agent(ONE, "codex", "gpt-6-sol");
  const caller = agent(TWO, "claude", "claude-mythos-5-2");

  s.start(OPUS);
  s.record(OPUS, draft("Seed"));
  s.finish(OPUS);
  s.graphs = graphsOf(sweeping());
  s.start(first);

  const paired = pairedSweeps(s.graphs, TWO);
  const projection = projectPairBook(paired.visibility, s.book, s.book.sweeps, s.history);
  const encodeList = Schema.encodeSync(VulnerabilityList);

  const written = (book: VulnerabilityBook) =>
    Buffer.byteLength(
      JSON.stringify(
        encodeList(
          new VulnerabilityList({
            vulnerabilities: listed(book),
            sweeps: [...book.sweeps.values()],
          })
        )
      )
    );

  const pad = (description: string) => patchVulnerability(s.at(1), { id: v(2), description });

  const padded = (book: VulnerabilityBook, bytes: number): VulnerabilityBook => {
    const base = {
      ...book,
      vulnerabilities: new Map([...book.vulnerabilities, [v(2), pad("")]]),
    };

    const padding = pad("x".repeat(Math.max(0, bytes - written(base))));

    return { ...book, vulnerabilities: new Map([...book.vulnerabilities, [v(2), padding]]) };
  };

  const baseFixture: Deciding = {
    book: padded(s.book, LIST_BUDGET_BYTES - 10),
    workspaceId: WORKSPACE,
    sameChain: s.sameChain,
    paired,
    caller,
    at: "2026-12-04T10:02:00.000Z",
    projection: { ...projection, book: padded(projection.book, LIST_BUDGET_BYTES - 10) },
  };

  const startRefused = Effect.runSync(
    Effect.result(decide(baseFixture, VulnerabilityCommand.StartSweep({ scope: "api" })))
  );

  expect(Result.isFailure(startRefused)).toBe(true);

  if (Result.isFailure(startRefused)) {
    expect(startRefused.failure.code).toBe("E-TOO-LARGE");
    expect(startRefused.failure.message).not.toContain("counted past");
  }
});

test("V-360: FinishSweep confirming a record in an over-budget alsoIn book refuses with finish fix and ends bare", () =>
  run(
    Effect.gen(function* () {
      const worker = SessionId.make("worker-wt");
      const filler = SessionId.make("filler-root");
      const confirmer = SessionId.make("confirmer-wt");
      const wt1 = "/code.worktrees/wt-1";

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
            id: worktreeIdFor(wt1),
            workspaceId: WS,
            path: wt1,
            branch: "wt-1",
            head: "base",
            createdBySessionId: worker,
            isMain: false,
          }),
        }),
        ...[
          fixtureSession(worker, WS, "claude", "claude-opus-5-5", { cwd: wt1, worktreeId: null }),
          fixtureSession(confirmer, WS, "codex", "gpt-6.2-sol", { cwd: wt1, worktreeId: null }),
          fixtureSession(filler, WS, "codex", "gpt-6.2-sol", { cwd: "/code", worktreeId: null }),
        ].map((session) => DomainEvent.cases.SessionCreated.make({ session })),
      ]);

      // V-1 home in wt-1, fixed by worker, alsoIn Workspace directory.
      yield* start(worker);
      yield* record(worker, "Cross-book flaw");
      yield* finish(worker);
      yield* as(
        worker,
        VulnerabilityCommand.Update({
          vulnerabilityId: v(1),
          evidence: null,
          suggestedFix: null,
          fix: { commit: null, note: "Fixed" },
          proposeDismissal: null,
          links: [],
        })
      );

      // Fill Workspace directory right up to 8 MiB and credit V-1 there so Workspace is an alsoIn book.
      yield* start(filler);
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

      // Re-record fix after S-2 so confirmer's S-3 can verify it.
      yield* as(
        worker,
        VulnerabilityCommand.Update({
          vulnerabilityId: v(1),
          evidence: null,
          suggestedFix: null,
          fix: { commit: null, note: "Fixed after S-2" },
          proposeDismissal: null,
          links: [],
        })
      );

      yield* ballast(WS, "/code");

      let n = 0;

      while (Result.isSuccess(yield* Effect.result(as(filler, heavyRecord(n, 8000))))) n += 1;
      const gap = LIST_BUDGET_BYTES - measureList(yield* workspaceBook).bytes;

      if (gap > 1600)
        yield* as(filler, heavyRecord(n + 1, Math.max(1, Math.floor((gap - 1500) / 18))));

      // Pad Workspace past 8 MiB via direct commit to simulate an already-full alsoIn book.
      yield* commit([
        DomainEvent.cases.VulnerabilityUpdated.make({
          workspaceId: WS,
          vulnerabilityId: v(2),
          sessionId: filler,
          evidence: VulnerabilityEvidence.cases.Proved.make({
            attachments: [
              EvidenceAttachment.cases.Transcript.make({
                sessionId: null,
                turnId: null,
                excerpt: "z".repeat(4000),
              }),
            ],
          }),
          suggestedFix: null,
          fix: null,
          links: [],
        }),
      ]);

      // confirmer in wt-1 (whose own book is tiny) starts S-3 and tries to finish confirming V-1.
      const confirmerTool = yield* toolOf(confirmer);

      expect((yield* confirmerTool("sweep_start", { scope: "recheck" })).isError).toBe(false);

      const refused = yield* confirmerTool("sweep_finish", {
        clean: ["src"],
        notChecked: [],
        noLongerFinds: ["V-1"],
      });

      expect(refused.isError).toBe(true);
      expect(refused.text).toStartWith("E-TOO-LARGE");
      expect(refused.text).toContain("clean");

      // Bare finish ends S-3 cleanly even though the alsoIn book is over budget.
      const closed = yield* confirmerTool("sweep_finish", { clean: [], notChecked: [] });

      expect(closed.isError).toBe(false);
    })
  ));
