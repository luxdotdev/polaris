/**
 * Regression tests for the agent projection choke point (ADR 0146, ENG-1416):
 * V-366 (non-pair Merge stored gate + fold guard), V-367 (importOutcome projected books),
 * V-372 (uncounted holding-book budget refusals), V-361/V-370 (Lead dismiss projected answer),
 * V-371 (Lead that is also a running pair), and the <= 1 history replay per call budget.
 */
import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AgentSession,
  DomainEvent,
  SessionId,
  SweepId,
  TurnId,
  VULNERABILITY_VIEW_META,
  VulnerabilityCheckout,
  Workspace,
} from "@polaris/protocol";
import { Effect, Layer, Schema } from "effect";
import { loopedReview } from "../constellation/sweeps/loop.testing.ts";
import { ONE, TWO } from "../constellation/sweeps/testing.ts";
import { CID, LEAD, WS } from "../engine/constellation.testing.ts";
import { unavailableSessions } from "../mcp/sessions/index.ts";
import { sessionVulnerabilityTools } from "../mcp/sessions/vulnerabilities.ts";
import { idempotency } from "../mcp/tools/idempotency.ts";
import { vulnerabilityTools } from "../mcp/tools/vulnerabilities.ts";
import { leadDismissTool } from "../mcp/tools/vulnerabilityDismiss.ts";
import { tempDir } from "../platform/tempDir.testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { foldVulnerabilityEvent } from "../store/vulnerabilities.ts";
import { VulnerabilityCommand } from "./commands.ts";
import { draft, v } from "./decider.testing.ts";
import { fingerprintsOf } from "./fingerprint.ts";
import { VulnerabilitiesLive } from "./layer.ts";
import { LIST_BUDGET_BYTES, measureList } from "./listSize.ts";
import { commit, pairSession, run, seeded } from "./runningRound.testing.ts";
import { as, AT, ballast, finish, fix, fixtureSession, record, start } from "./service.testing.ts";
import { Vulnerabilities } from "./service.ts";

const OUTSIDER = SessionId.make("outsider");

const ORPHAN = SessionId.make("orphan-subagent");

const textOf = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ text: Schema.String })));

const subagentOf = (id: SessionId, parent: SessionId, cwd = "/code") =>
  Schema.decodeSync(AgentSession)({
    ...Schema.encodeSync(AgentSession)(
      fixtureSession(id, WS, "claude", null, { cwd, worktreeId: null })
    ),
    subagent: {
      parentSessionId: parent,
      parentTurnId: TurnId.make("t"),
      name: id,
      background: false,
    },
  });

const toolsFor = (sessionId: SessionId) =>
  Effect.map(Vulnerabilities.use(Effect.succeed), (service) => {
    const sessions = {
      ...unavailableSessions,
      vulnerabilities: sessionVulnerabilityTools(service, () => Effect.void),
    };

    const caller = { sessionId, ids: idempotency() };
    const tools = [...vulnerabilityTools(caller, sessions), leadDismissTool(caller, sessions)];

    return (name: string, input: Readonly<Record<string, Schema.Json>>) =>
      Effect.promise(async () => {
        const result = await tools.find((tool) => tool.name === name)!.call(input);

        return {
          isError: result.isError === true,
          text: textOf(result.content)
            .map((part) => part.text)
            .join("\n"),
          view: result._meta?.[VULNERABILITY_VIEW_META],
          raw: result,
        };
      });
  });

const minimalSarif = (ruleId: string, message: string, uri: string, line: number) =>
  JSON.stringify({
    version: "2.1.0",
    runs: [
      {
        tool: { driver: { name: "Semgrep", version: "1.0" } },
        results: [
          {
            ruleId,
            level: "error",
            message: { text: message },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri },
                  region: { startLine: line },
                },
              },
            ],
            partialFingerprints: { primaryLocationLineHash: `${ruleId}:${uri}:${line}` },
          },
        ],
      },
    ],
  });

const heavyRecord = (n: number, length: number) => {
  const payload = "\u0001".repeat(length);

  const d = {
    ...draft(`Heavy ${n}`, "low", `src/heavy-${n}.ts`),
    description: payload,
    attackScenario: payload,
    suggestedFix: payload,
  };

  return VulnerabilityCommand.Record({
    draft: d,
    fingerprints: fingerprintsOf(d, null),
    known: null,
  });
};

describe("V-366: non-pair Merge is gated against stored runningReviews and status", () => {
  test("sweep reproduction: non-pair Merge mid-Round cannot forge agreement or absorb Open into Fixed", () =>
    run(
      Effect.gen(function* () {
        const { setup, rest } = seeded(2, true);

        yield* setup;
        yield* commit([
          DomainEvent.cases.SessionCreated.make({
            session: fixtureSession(OUTSIDER, WS, "codex", "gpt-6.2-sol", {
              cwd: "/code",
              worktreeId: null,
            }),
          }),
        ]);
        // Round 1 publishes V-1, V-2 and V-3 in /code; a fix stands on V-1.
        yield* start(ONE);
        yield* record(ONE, "Flaw A", "src/a.ts");
        yield* record(ONE, "Flaw B", "src/b.ts");
        yield* record(ONE, "Flaw C", "src/c.ts");
        yield* finish(ONE);
        yield* rest;
        yield* fix(OUTSIDER, v(1));

        // Round 2 running: ONE confirms V-1 Fixed and re-finds V-2; TWO re-finds V-3.
        yield* start(ONE);
        yield* record(ONE, "Flaw B", "src/b.ts");
        yield* finish(ONE, [v(1)]);
        yield* start(TWO);
        yield* record(TWO, "Flaw C", "src/c.ts");

        const lead = yield* toolsFor(LEAD);

        const agreement = yield* lead("vulnerability_record", { id: "V-2", duplicateOf: "V-3" });
        const intoFixed = yield* lead("vulnerability_record", { id: "V-3", duplicateOf: "V-1" });
        const fromFixed = yield* lead("vulnerability_record", { id: "V-1", duplicateOf: "V-3" });

        for (const refused of [agreement, intoFixed, fromFixed]) {
          expect(refused.isError).toBe(true);
          expect(refused.text).toStartWith("E-WRITE-UNAVAILABLE");
          expect(refused.text).not.toContain("SR");
          expect(refused.text).not.toContain("Fixed");
        }

        const stored = (yield* (yield* Vulnerabilities).selected(
          WS,
          VulnerabilityCheckout.cases.All.make({})
        )).book.vulnerabilities;

        expect(stored.get(v(1))).toMatchObject({ status: "fixed", fixedBy: SweepId.make("S-2") });
        expect(stored.get(v(1))?.merged).toEqual([]);
        expect(stored.get(v(2))).toMatchObject({ status: "open", mergedInto: null });
        expect(stored.get(v(3))).toMatchObject({ status: "open", mergedInto: null });
      })
    ));

  test("store fold refuses an agent VulnerabilitiesMerged that would absorb Open into Fixed", () =>
    run(
      Effect.gen(function* () {
        const { setup, rest } = seeded(2, true);

        yield* setup;
        yield* commit([
          DomainEvent.cases.SessionCreated.make({
            session: fixtureSession(OUTSIDER, WS, "codex", "gpt-6.2-sol", {
              cwd: "/code",
              worktreeId: null,
            }),
          }),
        ]);
        yield* start(ONE);
        yield* record(ONE, "Flaw A", "src/a.ts");
        yield* record(ONE, "Flaw B", "src/b.ts");
        yield* finish(ONE);
        yield* rest;
        yield* fix(OUTSIDER, v(1));
        yield* start(ONE);
        yield* finish(ONE, [v(1)]);

        const book = yield* (yield* Vulnerabilities).book(WS);

        expect(book.vulnerabilities.get(v(1))?.status).toBe("fixed");
        expect(book.vulnerabilities.get(v(2))?.status).toBe("open");

        const after = foldVulnerabilityEvent(
          book,
          DomainEvent.cases.VulnerabilitiesMerged.make({
            workspaceId: WS,
            from: v(2),
            into: v(1),
            reopens: false,
            sessionId: LEAD,
            pairing: null,
          }),
          AT
        );

        expect(after.vulnerabilities.get(v(1))?.merged).toEqual([]);
        expect(after.vulnerabilities.get(v(2))?.mergedInto).toBeNull();
      })
    ));
});

describe("V-367: sweep_start { importPath } uses projected books in importOutcome", () => {
  // An agent's import is refused on a Windows Host (import/read.ts), so there is nothing to project.
  test.skipIf(process.platform === "win32")(
    "sweep reproduction: a sibling pair and the Lead do not see a running Round's imported Sweep id or digest",
    () =>
      run(
        Effect.gen(function* () {
          const dir = tempDir("polaris-v367-");
          const sarif = join(dir, "scan.sarif");

          writeFileSync(sarif, minimalSarif("sql-inj", "SQL injection in query", "src/db.ts", 10));
          const { events, firstDispatch } = loopedReview(1);

          yield* commit([
            DomainEvent.cases.WorkspaceRegistered.make({
              workspace: new Workspace({
                id: WS,
                path: dir,
                name: "Repo",
                isGitRepo: false,
                worktreeRoot: "/tmp",
                hidden: false,
                registeredAt: AT,
              }),
            }),
            DomainEvent.cases.SessionCreated.make({
              session: fixtureSession(LEAD, WS, "codex", null, { cwd: dir, worktreeId: null }),
            }),
            DomainEvent.cases.SessionCreated.make({
              session: fixtureSession(ONE, WS, "claude", "claude-mythos-5-2", {
                cwd: dir,
                worktreeId: null,
              }),
            }),
            DomainEvent.cases.SessionCreated.make({
              session: fixtureSession(TWO, WS, "claude", "claude-mythos-5-2", {
                cwd: dir,
                worktreeId: null,
              }),
            }),
            ...events.slice(0, firstDispatch),
          ]);

          const one = yield* toolsFor(ONE);
          const two = yield* toolsFor(TWO);
          const lead = yield* toolsFor(LEAD);

          const oneImport = yield* one("sweep_start", { importPath: "scan.sarif" });
          const twoImport = yield* two("sweep_start", { importPath: "scan.sarif" });
          const leadImport = yield* lead("sweep_start", { importPath: "scan.sarif" });
          const leadAgain = yield* lead("sweep_start", { importPath: "scan.sarif" });

          expect(oneImport.text).toContain("Imported as Sweep S-1");
          expect(oneImport.text).toContain("1 new, 0 found again");
          expect(twoImport.text).toContain("Imported as Sweep S-2");
          expect(twoImport.text).not.toContain("already");
          expect(twoImport.text).not.toContain("S-1");
          expect(leadImport.text).toContain("Imported as Sweep S-3");
          expect(leadImport.text).not.toContain("already");
          expect(leadImport.text).not.toContain("S-1");
          expect(leadImport.text).not.toContain("S-2");
          expect(leadAgain.text).toContain("This report was imported before as Sweep S-3");
        })
      )
  );
});

describe("V-372: checkHoldingBookBudgets never prints counted byte totals during a running Round", () => {
  test("non-pair Lead dismiss, cross-book fix, and unfollowable Subagent alsoIn write omit 'counted past'", () =>
    run(
      Effect.gen(function* () {
        const { setup, rest } = seeded(2, false);

        yield* setup;
        yield* commit([
          DomainEvent.cases.SessionCreated.make({
            session: subagentOf(ORPHAN, SessionId.make("missing-parent"), "/tmp/w1"),
          }),
        ]);
        // V-1 lives in w1 (home); Round 2 pads w1 to 8 MiB with hidden records.
        yield* start(ONE);
        yield* record(ONE, "Shared flaw", "src/shared.ts");
        yield* finish(ONE);
        yield* rest;
        yield* ballast(WS, "/tmp/w1");
        // Round 2 pads w1 to ~8 MiB with hidden records while V-1 is visible to Lead and ORPHAN.
        yield* start(ONE);

        for (let i = 1; i <= 100; i += 1) {
          const w1 = (yield* (yield* Vulnerabilities).selected(
            WS,
            VulnerabilityCheckout.cases.All.make({})
          )).book;

          const size = measureList(w1).bytes;

          if (size >= LIST_BUDGET_BYTES - 1500) break;
          const remaining = LIST_BUDGET_BYTES - size;
          const chars = Math.min(8_000, Math.max(10, Math.floor((remaining - 900) / 18)));

          yield* as(ONE, heavyRecord(i, chars));
        }

        const lead = yield* toolsFor(LEAD);
        const orphan = yield* toolsFor(ORPHAN);
        const bigNote = "x".repeat(3_000);

        const crossFix = yield* lead("vulnerability_record", {
          id: "V-1",
          fix: { note: bigNote },
        });

        const dismiss = yield* lead("vulnerability_dismiss", {
          id: "V-1",
          reason: "wont-fix",
          note: bigNote,
        });

        const orphanUpdate = yield* orphan("vulnerability_record", {
          id: "V-1",
          suggestedFix: bigNote,
        });

        for (const refused of [crossFix, dismiss, orphanUpdate]) {
          expect(refused.isError).toBe(true);
          expect(refused.text).toStartWith("E-TOO-LARGE");
          expect(refused.text).not.toContain("counted past");
        }
      })
    ));
});

describe("V-361 / V-370 and V-371: Lead dismiss projects both decision and answer", () => {
  test("V-361/V-370: vulnerability_dismiss and retries answer from the projected row, hiding running-Round proof", () =>
    run(
      Effect.gen(function* () {
        const { setup, rest } = seeded(2, false);

        yield* setup;
        yield* start(ONE);
        yield* record(ONE, "Reasoned flaw", "src/r.ts");
        yield* finish(ONE);
        yield* rest;

        // Running Round 2 adds Proved evidence to V-1 (hidden from the Lead).
        const one = yield* toolsFor(ONE);

        expect(
          (yield* one("vulnerability_record", {
            id: "V-1",
            proof: [{ command: "secret", output: "pwned" }],
          })).isError
        ).toBe(false);

        const lead = yield* toolsFor(LEAD);

        const dismissed = yield* lead("vulnerability_dismiss", {
          requestId: "lead-v370",
          id: "V-1",
          reason: "wont-fix",
          note: "Checked code.",
        });

        const retried = yield* lead("vulnerability_dismiss", {
          requestId: "lead-v370",
          id: "V-1",
          reason: "wont-fix",
          note: "Checked code.",
        });

        for (const answer of [dismissed, retried]) {
          expect(answer.isError).toBe(false);
          expect(answer.text).toContain("Reasoned");
          expect(answer.text).not.toContain("Proved");
          expect(answer.view).toMatchObject({ vulnerability: { evidence: "reasoned" } });
        }
      })
    ));

  test("V-371/V-405: a Lead that is also a running pair is refused vulnerability_dismiss with the fixed confined answer", () =>
    run(
      Effect.gen(function* () {
        const { setup, rest } = seeded(2, true);

        yield* setup;
        yield* start(TWO);
        yield* record(TWO, "Shared flaw", "src/s.ts");
        yield* finish(TWO);
        yield* rest;

        // Hand over the Lead seat to ONE while ONE is still a running pair of SR.
        const rev = (yield* EventStore.use((s) => s.model)).constellations.get(CID)!.graph.revision;

        yield* commit([
          DomainEvent.cases.LeadChanged.make({
            constellationId: CID,
            revision: rev + 1,
            from: LEAD,
            to: ONE,
            summary: "Handover to pair one.",
            requestId: null,
          }),
        ]);

        // Sibling TWO proposes dismissing V-1 and adds proof in running Round 2.
        const two = yield* toolsFor(TWO);

        expect(
          (yield* two("vulnerability_record", {
            id: "V-1",
            proof: [{ command: "two-proof", output: "secret" }],
            proposeDismissal: { reason: "false-positive", note: "two secret proposal" },
          })).isError
        ).toBe(false);

        const one = yield* toolsFor(ONE);

        const dismissed = yield* one("vulnerability_dismiss", {
          id: "V-1",
          reason: "wont-fix",
          note: "Dismissing as lead and pair.",
        });

        // V-405: a confined Lead's dismiss is refused with one fixed answer naming nothing.
        expect(dismissed.isError).toBe(true);
        expect(dismissed.text).toStartWith("E-SWEEP-INDEPENDENT");
        expect(dismissed.text).not.toContain("on the proposal of session");
        expect(dismissed.text).not.toContain("Proved");
        expect(dismissed.text).not.toContain("V-1");

        const stored = (yield* (yield* Vulnerabilities).book(WS)).vulnerabilities.get(v(1));

        expect(stored?.status).toBe("open");
      })
    ));

  test("V-374 (repro 2B)/V-405: a Lead that is also a running pair gets the fixed confined answer, not E-NOT-OPEN Fixed, when its sibling confirms V-1 Fixed", () =>
    run(
      Effect.gen(function* () {
        const { setup, rest } = seeded(2, true);

        yield* setup;
        yield* commit([
          DomainEvent.cases.SessionCreated.make({
            session: fixtureSession(OUTSIDER, WS, "codex", "gpt-6.2-sol", {
              cwd: "/code",
              worktreeId: null,
            }),
          }),
        ]);
        yield* start(TWO);
        yield* record(TWO, "Shared flaw", "src/s.ts");
        yield* finish(TWO);
        yield* rest;
        yield* fix(OUTSIDER, v(1));

        // Hand over the Lead seat to ONE while ONE is still a running pair of SR.
        const rev = (yield* EventStore.use((s) => s.model)).constellations.get(CID)!.graph.revision;

        yield* commit([
          DomainEvent.cases.LeadChanged.make({
            constellationId: CID,
            revision: rev + 1,
            from: LEAD,
            to: ONE,
            summary: "Handover to pair one.",
            requestId: null,
          }),
        ]);

        // Sibling TWO confirms V-1 Fixed in running Round 2.
        yield* start(TWO);
        yield* finish(TWO, [v(1)]);

        const one = yield* toolsFor(ONE);

        const refused = yield* one("vulnerability_dismiss", {
          id: "V-1",
          reason: "wont-fix",
          note: "Dismissing as lead and pair.",
        });

        // V-405: the same fixed answer as for any record, never E-NOT-OPEN or E-WRITE-UNAVAILABLE.
        expect(refused.isError).toBe(true);
        expect(refused.text).toStartWith("E-SWEEP-INDEPENDENT");
        expect(refused.text).not.toContain("E-NOT-OPEN");
        expect(refused.text).not.toContain("Fixed");

        const stored = (yield* (yield* Vulnerabilities).book(WS)).vulnerabilities.get(v(1));

        expect(stored?.status).toBe("fixed");
      })
    ));
});

describe("Performance: at most one Vulnerability history replay per agent tool call", () => {
  test("every agent read and write replays readVulnerabilityEvents at most once per call", async () => {
    let reads = 0;

    const baseStore = EventStore.layerSqlite(":memory:");

    const countedStore = Layer.effect(
      EventStore,
      Effect.map(EventStore, (store) => ({
        ...store,
        readVulnerabilityEvents: (workspaceId, upTo) => {
          reads += 1;

          return store.readVulnerabilityEvents(workspaceId, upTo);
        },
      }))
    ).pipe(Layer.provide(baseStore));

    const testLayer = Layer.provideMerge(VulnerabilitiesLive, countedStore);
    const dir = tempDir("polaris-replay-count-");
    const sarif = join(dir, "scan.sarif");

    writeFileSync(sarif, minimalSarif("r1", "Imported flaw", "src/imp.ts", 5));

    await Effect.runPromise(
      Effect.gen(function* () {
        const { events, firstDispatch } = loopedReview(2);

        yield* commit([
          DomainEvent.cases.WorkspaceRegistered.make({
            workspace: new Workspace({
              id: WS,
              path: dir,
              name: "Repo",
              isGitRepo: false,
              worktreeRoot: "/tmp",
              hidden: false,
              registeredAt: AT,
            }),
          }),
          DomainEvent.cases.SessionCreated.make({
            session: fixtureSession(LEAD, WS, "codex", "gpt-6.2-sol", {
              cwd: dir,
              worktreeId: null,
            }),
          }),
          ...pairSession(ONE, "/tmp/w1"),
          ...pairSession(TWO, "/tmp/w2"),
          ...events.slice(0, firstDispatch),
        ]);

        // Round 1 publishes V-1 in w1; Round 2 is running with hidden activity.
        yield* start(ONE);
        yield* record(ONE, "Published flaw", "src/pub.ts");
        yield* finish(ONE);
        yield* commit(events.slice(firstDispatch));
        yield* start(TWO);
        yield* record(TWO, "Hidden flaw", "src/hidden.ts");

        const lead = yield* toolsFor(LEAD);

        const checkOne = (name: string, input: Readonly<Record<string, Schema.Json>>) =>
          Effect.gen(function* () {
            reads = 0;
            const res = yield* lead(name, input);

            expect(reads, `${name}(${JSON.stringify(input)})`).toBeLessThanOrEqual(1);

            return res;
          });

        // Reads (including cross-book all and handle)
        yield* checkOne("vulnerabilities", {});
        yield* checkOne("vulnerabilities", { id: "V-1" });
        yield* checkOne("vulnerabilities", { checkout: "all" });
        yield* checkOne("vulnerabilities", { checkout: "S-1" });
        // Cross-book fix
        yield* checkOne("vulnerability_record", { id: "V-1", fix: { note: "Fixed" } });
        // Own-checkout sweep start, record, update, finish
        yield* checkOne("sweep_start", { scope: "src" });
        yield* checkOne("vulnerability_record", {
          title: "Own flaw",
          severity: "medium",
          locations: [{ path: "src/own.ts", startLine: 1 }],
          description: "Desc",
          attackScenario: "Attack",
        });
        yield* checkOne("vulnerability_record", { id: "V-3", suggestedFix: "Patch it" });
        yield* checkOne("sweep_finish", { clean: ["src"], notChecked: [] });
        // Import
        yield* checkOne("sweep_start", { importPath: "scan.sarif" });
        // Lead dismiss
        yield* checkOne("vulnerability_dismiss", {
          id: "V-1",
          reason: "wont-fix",
          note: "Checked code.",
        });
      }).pipe(Effect.provide(testLayer))
    );
  });
});
