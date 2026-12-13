/**
 * Runtime proofs and regression tests for V-353 (non-pair blind fingerprint match against a
 * running Round), V-354 (concurrent paired reviews in one Loop or one checkout), and fail-closed
 * `heldProjection` for an unfollowable Subagent chain (ADR 0146, ENG-1416).
 */
import { expect, test } from "bun:test";
import {
  AgentSession,
  Attempt,
  AttemptCause,
  CheckReceipt,
  CommandId,
  type ConstellationCommand,
  ConstellationId,
  ConstellationSettings,
  DomainEvent,
  ExitCondition,
  PlanOperation,
  SessionId,
  SweepId,
  TaskDefinition,
  TaskId,
  TaskSweep,
  TurnId,
  VulnerabilityCheckout,
  Workspace,
  Worktree,
} from "@polaris/protocol";
import { Effect, Result, Schema } from "effect";
import { C, CID, ctx, draft, foldDecision, LEAD, WS } from "../../engine/constellation.testing.ts";
import { decideConstellation } from "../../engine/constellation.ts";
import { worktreeIdFor } from "../../engine/decider.ts";
import { unavailableSessions } from "../../mcp/sessions/index.ts";
import { sessionVulnerabilityTools } from "../../mcp/sessions/vulnerabilities.ts";
import { idempotency } from "../../mcp/tools/idempotency.ts";
import { vulnerabilityTools } from "../../mcp/tools/vulnerabilities.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { EventStore } from "../../store/EventStore.ts";
import { VulnerabilityCommand } from "../../vulnerabilities/commands.ts";
import { v } from "../../vulnerabilities/decider.testing.ts";
import { heldProjection } from "../../vulnerabilities/seenBooks.ts";
import {
  AT,
  finish,
  fixtureSession,
  layerAt,
  record,
  start,
} from "../../vulnerabilities/service.testing.ts";
import { Vulnerabilities } from "../../vulnerabilities/service.ts";
import { acceptOf, claimOf } from "../loop/loop.testing.ts";
import { FAILED, L, loopedReview } from "./loop.testing.ts";
import { CLAUDE_PAIR, CODEX_PAIR, NEW, ONE, TWO } from "./testing.ts";

const ROOT = "/code";

const RA = TaskId.make("RA");

const RA1 = TaskId.make("RA-1");

const RA2 = TaskId.make("RA-2");

const RB = TaskId.make("RB");

const RB1 = TaskId.make("RB-1");

const RB2 = TaskId.make("RB-2");

const A1 = SessionId.make("pair-a1");

const A2 = SessionId.make("pair-a2");

const B1 = SessionId.make("pair-b1");

const B2 = SessionId.make("pair-b2");

const ORPHAN = SessionId.make("orphan-subagent");

const LOOP_A = SessionId.make("loop-subagent-a");

const LOOP_B = SessionId.make("loop-subagent-b");

const commit = (events: ReadonlyArray<DomainEvent>) =>
  EventStore.use((store) =>
    store.commit({ commandId: null, decide: () => Effect.succeed(events) })
  );

const run = <A, E>(program: Effect.Effect<A, E, EventStore | Vulnerabilities>) =>
  Effect.runPromise(program.pipe(Effect.provide(layerAt(":memory:"))));

const subagentOf = (id: SessionId, parent: SessionId, cwd = ROOT) =>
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

const workspaceEvent = DomainEvent.cases.WorkspaceRegistered.make({
  workspace: new Workspace({
    id: WS,
    path: ROOT,
    name: "Repo",
    isGitRepo: false,
    worktreeRoot: "/tmp",
    hidden: false,
    registeredAt: AT,
  }),
});

const pairSession = (
  id: SessionId,
  worktree: string | null,
  harness = "claude",
  model: string | null = "claude-mythos-5-2"
) => {
  const cwd = worktree ?? ROOT;

  return [
    ...(worktree === null
      ? []
      : [
          DomainEvent.cases.WorktreeDetected.make({
            worktree: new Worktree({
              id: worktreeIdFor(worktree),
              workspaceId: WS,
              path: worktree,
              branch: `branch-${id}`,
              head: "base",
              createdBySessionId: id,
              isMain: false,
            }),
          }),
        ]),
    DomainEvent.cases.SessionCreated.make({
      session: fixtureSession(id, WS, harness, model, { cwd, worktreeId: null }),
    }),
  ];
};

const toolsOf = (service: typeof Vulnerabilities.Service) => (sessionId: SessionId) => {
  const tools = vulnerabilityTools(
    { sessionId, ids: idempotency() },
    { ...unavailableSessions, vulnerabilities: sessionVulnerabilityTools(service) }
  );

  return (name: string, input: Readonly<Record<string, Schema.Json>>) =>
    Effect.promise(async () => {
      const result = await tools.find((tool) => tool.name === name)!.call(input);

      return {
        error: result.isError === true,
        text: result.content.map((part) => ("text" in part ? part.text : "")).join("\n"),
      };
    });
};

const stored = Effect.gen(function* () {
  const service = yield* Vulnerabilities;
  const all = yield* service.selected(WS, VulnerabilityCheckout.cases.All.make({}));

  return all.book;
});

/** Loop L holding two concurrent paired review Tasks RA and RB through `through` Rounds. */
const twoReviewsInLoop = (through: 1 | 2) => {
  const events: Array<DomainEvent> = [];
  let state: ConstellationRecord | undefined;

  const step = (command: ConstellationCommand, context = ctx()) => {
    const decision = decideConstellation(state, command, context);

    if (decision.rejection !== null) throw new Error(JSON.stringify(decision.rejection.findings));
    events.push(...decision.events);
    state = foldDecision(state, decision.events);

    return state;
  };

  const pairedTask = (id: TaskId, title: string) =>
    new TaskDefinition({
      id,
      title,
      brief: `Review ${id}.`,
      kind: "task",
      parent: L,
      sweep: TaskSweep.cases.Paired.make({ scope: "apps/api", pairs: [CODEX_PAIR, CLAUDE_PAIR] }),
    });

  step(
    C.Plan.make({
      constellationId: CID,
      start: {
        name: "Concurrent reviews",
        workspaceId: WS,
        leadSessionId: LEAD,
        settings: new ConstellationSettings({}),
      },
      operations: [
        new TaskDefinition({
          id: L,
          title: "Sweep until clean",
          brief: "",
          kind: "task",
          loop: { until: ExitCondition.cases.Checks.make({}), cap: 3 },
        }),
        pairedTask(RA, "Review A"),
        pairedTask(RB, "Review B"),
      ].map((task) => PlanOperation.cases.Add.make({ task })),
    })
  );

  const a1 = draft(RA1, "wa1", A1);
  const a2 = draft(RA2, "wa2", A2);
  const b1 = draft(RB1, "wb1", B1);
  const b2 = draft(RB2, "wb2", B2);

  const dispatchAll = (attempts: ReadonlyArray<Attempt>) =>
    step(
      C.Dispatch.make({
        constellationId: CID,
        tasks: [
          { taskId: RA, worker: NEW },
          { taskId: RB, worker: NEW },
        ],
      }),
      ctx({ attempts: [...attempts] })
    );

  dispatchAll([a1, a2, b1, b2]);
  const firstDispatch = events.length;

  if (through === 2) {
    for (const attempt of [a1, a2, b1, b2]) {
      const failed = CheckReceipt.cases.Reported.make({ label: FAILED, text: FAILED, exitCode: 1 });
      const claimed = step(...claimOf(attempt, attempt === b2 ? [failed] : []));

      step(...acceptOf(attempt, claimed.graph.attempts.find((a) => a.id === attempt.id)!.revision));
    }

    const followup = (previous: Attempt, label: string) =>
      draft(
        previous.taskId,
        label,
        previous.sessionId,
        AttemptCause.cases.Followup.make({ ref: previous.id })
      );

    dispatchAll([
      followup(a1, "wa1-r2"),
      followup(a2, "wa2-r2"),
      followup(b1, "wb1-r2"),
      followup(b2, "wb2-r2"),
    ]);
  }

  return { events, firstDispatch, attempts: { a1, a2, b1, b2 } };
};

/** Two separate Constellations each running a paired review in the Workspace root `/code`. */
const twoConstellationsInRoot = () => {
  const c1 = ConstellationId.make("c-review-a");
  const c2 = ConstellationId.make("c-review-b");

  const startReview = (
    cid: ConstellationId,
    reviewId: TaskId,
    w1: TaskId,
    w2: TaskId,
    s1: SessionId,
    s2: SessionId
  ) => {
    const reviewTask = new TaskDefinition({
      id: reviewId,
      title: `Review ${reviewId}`,
      brief: "Audit.",
      kind: "task",
      sweep: TaskSweep.cases.Paired.make({ scope: "apps/api", pairs: [CODEX_PAIR, CLAUDE_PAIR] }),
    });

    const plan = decideConstellation(
      undefined,
      C.Plan.make({
        constellationId: cid,
        start: {
          name: `Constellation ${reviewId}`,
          workspaceId: WS,
          leadSessionId: LEAD,
          settings: new ConstellationSettings({}),
        },
        operations: [PlanOperation.cases.Add.make({ task: reviewTask })],
      }),
      ctx()
    );

    if (plan.rejection !== null) throw new Error(JSON.stringify(plan.rejection.findings));
    const planned = foldDecision(undefined, plan.events);

    const dispatch = decideConstellation(
      planned,
      C.Dispatch.make({ constellationId: cid, tasks: [{ taskId: reviewId, worker: NEW }] }),
      ctx({ attempts: [draft(w1, `${w1}-wt`, s1), draft(w2, `${w2}-wt`, s2)] })
    );

    if (dispatch.rejection !== null) throw new Error(JSON.stringify(dispatch.rejection.findings));

    return [...plan.events, ...dispatch.events];
  };

  return [...startReview(c1, RA, RA1, RA2, A1, A2), ...startReview(c2, RB, RB1, RB2, B1, B2)];
};

test("V-353: a non-pair agent's draft never blind-matches or names a running Round's unpublished record", () =>
  run(
    Effect.gen(function* () {
      const { events, firstDispatch } = loopedReview(2);

      yield* commit([
        workspaceEvent,
        DomainEvent.cases.SessionCreated.make({
          session: fixtureSession(LEAD, WS, "claude", "claude-opus-5-5", {
            cwd: ROOT,
            worktreeId: null,
          }),
        }),
        ...pairSession(ONE, null),
        ...pairSession(TWO, null),
        ...events.slice(0, firstDispatch),
      ]);

      yield* start(ONE);
      yield* record(ONE, "Published finding", "src/published.ts");
      yield* finish(ONE);
      yield* commit(events.slice(firstDispatch));

      const as = toolsOf(yield* Vulnerabilities);
      const one = as(ONE);
      const two = as(TWO);
      const lead = as(LEAD);

      expect((yield* one("sweep_start", { scope: "apps/api" })).error).toBe(false);
      expect((yield* two("sweep_start", { scope: "apps/api" })).error).toBe(false);

      const planted = yield* two("vulnerability_record", {
        title: "Sibling's unpublished finding",
        severity: "high",
        cwe: "CWE-89",
        locations: [{ path: "src/new.ts", startLine: 10 }],
        description: "Unsanitized SQL query.",
        attackScenario: "Attacker injects SQL.",
        code: "SELECT * FROM users WHERE id = " + "input",
      });

      expect(planted.error).toBe(false);
      expect(planted.text).toContain("Recorded V-2.");

      expect((yield* lead("sweep_start", { scope: "probe" })).error).toBe(false);

      // Probe 1: normalized title + CWE + path match.
      const byTitle = yield* lead("vulnerability_record", {
        title: "sibling s unpublished FINDING",
        severity: "low",
        cwe: "CWE-89",
        locations: [{ path: "./src/new.ts", startLine: 99 }],
        description: "Probing by title.",
        attackScenario: "Probe.",
      });

      // Probe 2: different title, same quoted code + CWE + path match.
      const byCode = yield* lead("vulnerability_record", {
        title: "Completely different title",
        severity: "low",
        cwe: "CWE-89",
        locations: [{ path: "src/new.ts", startLine: 42 }],
        description: "Probing by code.",
        attackScenario: "Probe.",
        code: "SELECT * FROM users WHERE id = " + "input",
      });

      expect(byTitle.error).toBe(false);
      expect(byCode.error).toBe(false);
      expect(byTitle.text).not.toContain("V-2");
      expect(byCode.text).not.toContain("V-2");
      expect(byTitle.text).toContain("Recorded V-3.");
      expect(byTitle.text).not.toContain("Text held until");
      expect(byCode.text).not.toContain("Text held until");

      // Lead's read of V-2 is still E-UNKNOWN; reading V-3 shows its own text, never held text.
      const readHidden = yield* lead("vulnerabilities", { id: "V-2" });
      const readOwn = yield* lead("vulnerabilities", { id: "V-3" });

      expect(readHidden.text).toStartWith("E-UNKNOWN");
      expect(readOwn.text).toContain("sibling s unpublished FINDING");
      expect(readOwn.text).not.toContain("Text held until");

      // Stored V-2 carries ONLY TWO's credit (S-3), never LEAD's Sweep (S-4).
      const book = yield* stored;

      expect(book.vulnerabilities.get(v(2))?.credits.map((c) => String(c.sweepId))).toEqual([
        "S-3",
      ]);

      // Sibling pair ONE still sees nothing of V-2.
      const siblingList = yield* one("vulnerabilities", { status: "all" });

      expect(siblingList.text).not.toContain("V-2");
      expect(siblingList.text).not.toContain("Text held until");
    })
  ));

test("V-354 (same Loop): a pair sees its own work and nothing another running review has not published", () =>
  run(
    Effect.gen(function* () {
      const { events, firstDispatch, attempts } = twoReviewsInLoop(2);

      yield* commit([
        workspaceEvent,
        DomainEvent.cases.SessionCreated.make({
          session: fixtureSession(LEAD, WS, "claude", "claude-opus-5-5", {
            cwd: ROOT,
            worktreeId: null,
          }),
        }),
        ...pairSession(A1, attempts.a1.worktree, "codex", "daybreak-blue"),
        ...pairSession(A2, attempts.a2.worktree, "claude", "claude-mythos-5-2"),
        ...pairSession(B1, attempts.b1.worktree, "codex", "daybreak-blue"),
        ...pairSession(B2, attempts.b2.worktree, "claude", "claude-mythos-5-2"),
        ...events.slice(0, firstDispatch),
      ]);

      // Round 1: A1 records two flaws V-1 and V-2, published when Round 1 settles.
      yield* start(A1);
      yield* record(A1, "Published flaw one", "src/pub1.ts");
      yield* record(A1, "Published flaw two", "src/pub2.ts");
      yield* finish(A1);
      yield* commit(events.slice(firstDispatch));

      // Lead records a fix on V-2 before Round 2 Sweeps start.
      const service = yield* Vulnerabilities;
      const as = toolsOf(service);
      const lead = as(LEAD);
      const a1 = as(A1);
      const a2 = as(A2);
      const b1 = as(B1);
      const b2 = as(B2);

      expect(
        (yield* lead("vulnerability_record", { id: "V-2", fix: { note: "Patched pub2" } })).error
      ).toBe(false);

      // Round 2: both RA and RB are running concurrently under Loop L.
      for (const pair of [a1, a2, b1, b2])
        expect((yield* pair("sweep_start", { scope: "apps/api" })).error).toBe(false);

      // B1 plants V-3 (unpublished in RB), updates V-1, and confirms V-2 fixed.
      const b1Record = yield* b1("vulnerability_record", {
        title: "Review B secret finding",
        severity: "high",
        cwe: "CWE-89",
        locations: [{ path: "src/b-secret.ts", startLine: 12 }],
        description: "Secret flaw found only by RB-1.",
        attackScenario: "Secret attack.",
        code: "db.exec(userInput)",
      });

      expect(b1Record.error).toBe(false);
      expect(b1Record.text).toContain("Recorded V-3.");

      expect(
        (yield* b1("vulnerability_record", {
          id: "V-1",
          suggestedFix: "SECRET RB SUGGESTION",
          proposeDismissal: { reason: "mitigated", note: "SECRET RB PROPOSAL" },
        })).error
      ).toBe(false);

      // B1 finishes its Sweep confirming V-2 fixed (unpublished in RB Round 2).
      expect(
        (yield* b1("sweep_finish", {
          clean: ["src/pub2.ts"],
          notChecked: [],
          noLongerFinds: ["V-2"],
        })).error
      ).toBe(false);

      // Confirm V-2 really is Fixed in the stored book.
      expect((yield* stored).vulnerabilities.get(v(2))?.status).toBe("fixed");

      // A1 records its own in-flight finding V-4.
      const a1Own = yield* a1("vulnerability_record", {
        title: "Review A own finding",
        severity: "medium",
        cwe: "CWE-79",
        locations: [{ path: "src/a-own.ts", startLine: 5 }],
        description: "Found by RA-1.",
        attackScenario: "XSS.",
      });

      expect(a1Own.error).toBe(false);
      expect(a1Own.text).toContain("Recorded V-4.");

      // 1. A1 sees its own V-4 and published V-1/V-2, and NOTHING of B1's V-3, updates, or confirmation.
      const a1List = yield* a1("vulnerabilities", { status: "all" });

      expect(a1List.text).toContain("Review A own finding");
      expect(a1List.text).toContain("Published flaw one");
      expect(a1List.text).not.toContain("Review B secret finding");
      expect(a1List.text).not.toContain("V-3");

      const a1ReadV1 = yield* a1("vulnerabilities", { id: "V-1" });

      expect(a1ReadV1.text).not.toContain("SECRET RB SUGGESTION");
      expect(a1ReadV1.text).not.toContain("SECRET RB PROPOSAL");

      const a1ReadV2 = yield* a1("vulnerabilities", { id: "V-2" });

      expect(a1ReadV2.text).toContain("Open");
      expect(a1ReadV2.text).not.toContain("Fixed");

      // 2. Probing V-3 by id, sweep, known, or update answers identically to a missing id.
      const b1Sweep = (yield* stored).vulnerabilities.get(v(3))!.credits[0]!.sweepId;
      const probeV3 = yield* a1("vulnerabilities", { id: "V-3" });
      const probeMissing = yield* a1("vulnerabilities", { id: "V-77" });

      expect(probeV3.text).toStartWith("E-UNKNOWN");
      expect(probeV3.text).toBe(probeMissing.text.replaceAll("V-77", "V-3"));

      const probeSweep = yield* a1("vulnerabilities", { sweep: b1Sweep });
      const probeSweepMissing = yield* a1("vulnerabilities", { sweep: SweepId.make("S-77") });

      expect(probeSweep.text).toStartWith("E-UNKNOWN");
      expect(probeSweep.text).toBe(probeSweepMissing.text.replaceAll("S-77", String(b1Sweep)));

      const knownWrite = yield* a1("vulnerability_record", {
        title: "Re-credit attempt",
        severity: "high",
        locations: [{ path: "src/a-loc.ts" }],
        description: "Attempt.",
        attackScenario: "Attempt.",
        known: "V-3",
      });

      const knownMissing = yield* a1("vulnerability_record", {
        title: "Re-credit attempt",
        severity: "high",
        locations: [{ path: "src/a-loc.ts" }],
        description: "Attempt.",
        attackScenario: "Attempt.",
        known: "V-77",
      });

      expect(knownWrite.text).toStartWith("E-UNKNOWN");
      expect(knownWrite.text).toBe(knownMissing.text.replaceAll("V-77", "V-3"));

      // 3. A1 independently recording the same flaw as B1's V-3 gets a NEW record and never credits V-3.
      const a1SameFlaw = yield* a1("vulnerability_record", {
        title: "Review B secret finding",
        severity: "high",
        cwe: "CWE-89",
        locations: [{ path: "src/b-secret.ts", startLine: 12 }],
        description: "Independently found by RA-1.",
        attackScenario: "Attack.",
        code: "db.exec(userInput)",
      });

      expect(a1SameFlaw.error).toBe(false);
      expect(a1SameFlaw.text).not.toContain("V-3");
      expect(a1SameFlaw.text).toContain("Recorded V-5.");

      // V-3 still has ONLY B1's credit; B2 still sees nothing of V-3 or A1's records.
      const after = yield* stored;

      expect(after.vulnerabilities.get(v(3))?.credits.map((c) => String(c.sweepId))).toEqual([
        String(b1Sweep),
      ]);

      const b2List = yield* b2("vulnerabilities", { status: "all" });

      expect(b2List.text).not.toContain("V-3");
      expect(b2List.text).not.toContain("V-4");
      expect(b2List.text).not.toContain("V-5");
      expect(b2List.text).not.toContain("Text held until");

      // 4. Sibling pair A2 still independently blind-matches A1's own V-4 (same review RA).
      const a2MatchesOwnSibling = yield* a2("vulnerability_record", {
        title: "Review A own finding",
        severity: "high",
        cwe: "CWE-79",
        locations: [{ path: "src/a-own.ts", startLine: 9 }],
        description: "Found independently by RA-2.",
        attackScenario: "XSS.",
      });

      expect(a2MatchesOwnSibling.error).toBe(false);
      expect(a2MatchesOwnSibling.text).toContain("Recorded V-4.");
      expect((yield* stored).vulnerabilities.get(v(4))?.credits).toHaveLength(2);
    })
  ));

test("V-354 (same checkout, two Constellations): concurrent paired reviews stay isolated", () =>
  run(
    Effect.gen(function* () {
      yield* commit([
        workspaceEvent,
        DomainEvent.cases.SessionCreated.make({
          session: fixtureSession(LEAD, WS, "claude", "claude-opus-5-5", {
            cwd: ROOT,
            worktreeId: null,
          }),
        }),
        ...pairSession(A1, null, "codex", "daybreak-blue"),
        ...pairSession(A2, null, "claude", "claude-mythos-5-2"),
        ...pairSession(B1, null, "codex", "daybreak-blue"),
        ...pairSession(B2, null, "claude", "claude-mythos-5-2"),
        ...twoConstellationsInRoot(),
      ]);

      const as = toolsOf(yield* Vulnerabilities);
      const a1 = as(A1);
      const b1 = as(B1);
      const b2 = as(B2);

      expect((yield* a1("sweep_start", { scope: "apps/api" })).error).toBe(false);
      expect((yield* b1("sweep_start", { scope: "apps/api" })).error).toBe(false);
      expect((yield* b2("sweep_start", { scope: "apps/api" })).error).toBe(false);

      expect(
        (yield* b1("vulnerability_record", {
          title: "Constellation B secret",
          severity: "high",
          cwe: "CWE-200",
          locations: [{ path: "src/leak.ts", startLine: 1 }],
          description: "Leak.",
          attackScenario: "Read.",
        })).text
      ).toContain("Recorded V-1.");

      const a1List = yield* a1("vulnerabilities", { status: "all" });

      expect(a1List.text).toContain("No Vulnerabilities match in this checkout.");
      expect(a1List.text).not.toContain("Constellation B secret");
      expect(a1List.text).not.toContain("S-2 ·");
      expect(a1List.text).not.toContain("S-3 ·");
      expect((yield* a1("vulnerabilities", { id: "V-1" })).text).toStartWith("E-UNKNOWN");

      const a1Same = yield* a1("vulnerability_record", {
        title: "Constellation B secret",
        severity: "high",
        cwe: "CWE-200",
        locations: [{ path: "src/leak.ts", startLine: 1 }],
        description: "Independent find.",
        attackScenario: "Read.",
      });

      expect(a1Same.error).toBe(false);
      expect(a1Same.text).toContain("Recorded V-2.");
      expect((yield* stored).vulnerabilities.get(v(1))?.credits).toHaveLength(1);
      const b2List = yield* b2("vulnerabilities", { status: "all" });

      expect(b2List.text).toContain("No Vulnerabilities match in this checkout.");
      expect(b2List.text).not.toContain("Constellation B secret");
      expect(b2List.text).not.toContain("Text held until");
    })
  ));

test.each([
  ["missing parent", ORPHAN],
  ["cycle", LOOP_A],
  ["depth > 8", SessionId.make("deep-0")],
] as const)(
  "heldProjection fails closed for an unfollowable Subagent chain (%s)",
  (_, unfollowable) =>
    run(
      Effect.gen(function* () {
        const { events, firstDispatch } = loopedReview(2);
        const deep = Array.from({ length: 10 }, (_, i) => SessionId.make(`deep-${i}`));

        yield* commit([
          workspaceEvent,
          DomainEvent.cases.SessionCreated.make({
            session: fixtureSession(LEAD, WS, "claude", "claude-opus-5-5", {
              cwd: ROOT,
              worktreeId: null,
            }),
          }),
          ...pairSession(ONE, null),
          ...pairSession(TWO, null),
          DomainEvent.cases.SessionCreated.make({
            session: subagentOf(ORPHAN, SessionId.make("missing-parent")),
          }),
          DomainEvent.cases.SessionCreated.make({ session: subagentOf(LOOP_A, LOOP_B) }),
          DomainEvent.cases.SessionCreated.make({ session: subagentOf(LOOP_B, LOOP_A) }),
          ...deep.map((id, i) =>
            DomainEvent.cases.SessionCreated.make({ session: subagentOf(id, deep[i + 1] ?? LEAD) })
          ),
          ...events.slice(0, firstDispatch),
        ]);

        yield* start(ONE);
        yield* record(ONE, "Published finding", "src/published.ts");
        yield* finish(ONE);
        yield* commit(events.slice(firstDispatch));
        yield* start(TWO);
        yield* record(TWO, "Running Round secret", "src/secret.ts");

        const store = yield* EventStore;
        const model = yield* store.model;
        const all = model.vulnerabilities!.get(WS)!;
        const service = yield* Vulnerabilities;
        const as = toolsOf(service);

        const projection = yield* heldProjection(store, model, WS, unfollowable, all, all);

        expect(projection).toBeDefined();
        expect(projection?.book.vulnerabilities.has(v(2))).toBe(false);
        expect(projection?.firstFingerprints.size).toBe(0);

        const tool = as(unfollowable);
        const list = yield* tool("vulnerabilities", { status: "all" });

        expect(list.text).toContain("Published finding");
        expect(list.text).not.toContain("Running Round secret");
        expect(list.text).not.toContain("V-2");

        const byId = yield* tool("vulnerabilities", { id: "V-2" });
        const missing = yield* tool("vulnerabilities", { id: "V-77" });

        expect(byId.text).toStartWith("E-UNKNOWN");
        expect(byId.text).toBe(missing.text.replaceAll("V-77", "V-2"));

        // Still confined from cross-book checkout queries.
        const across = yield* tool("vulnerabilities", { checkout: "all" });

        expect(across.text).toContain("E-SWEEP-INDEPENDENT");

        // Home-targeted write against the running Round's own-checkout record also answers E-UNKNOWN.
        const { caller } = yield* service.agent(unfollowable);

        const homeFix = yield* Effect.result(
          service.command({
            workspaceId: WS,
            caller,
            home: v(2),
            commandId: CommandId.make(`orphan-home-${unfollowable}`),
            command: VulnerabilityCommand.Update({
              vulnerabilityId: v(2),
              evidence: null,
              suggestedFix: null,
              fix: { commit: null, note: "Attempt" },
              proposeDismissal: null,
              links: [],
            }),
          })
        );

        expect(Result.isFailure(homeFix) ? homeFix.failure : null).toMatchObject({
          code: "E-UNKNOWN",
        });

        // Blind fingerprint match also fails to hit V-2 (creates a new record instead).
        expect((yield* tool("sweep_start", { scope: "probe" })).error).toBe(false);

        const blind = yield* tool("vulnerability_record", {
          title: "Running Round secret",
          severity: "high",
          locations: [{ path: "src/secret.ts", startLine: 10 }],
          description: "Probe.",
          attackScenario: "Probe.",
        });

        expect(blind.error).toBe(false);
        expect(blind.text).not.toContain("V-2");
        expect(blind.text).not.toContain("Text held until");
      })
    )
);
