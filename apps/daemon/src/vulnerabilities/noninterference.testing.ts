/**
 * Shared world builder and fresh-id normalizer for `noninterference.prop.slow.test.ts` (ADR 0146).
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AgentSession,
  AttemptCause,
  type ConstellationCommand,
  ConstellationId,
  ConstellationSettings,
  DomainEvent,
  PlanOperation,
  SessionId,
  SweepId,
  TaskDefinition,
  TaskId,
  TaskSweep,
  TurnId,
  VULNERABILITY_VIEW_META,
  VulnerabilityCheckout,
  Workspace,
  Worktree,
} from "@polaris/protocol";
import { Array as Arr, Effect, Predicate, Schema } from "effect";
import { loopedReview } from "../constellation/sweeps/loop.testing.ts";
import { CLAUDE_PAIR, CODEX_PAIR, NEW, ONE, TWO } from "../constellation/sweeps/testing.ts";
import { C, CID, ctx, draft, foldDecision, LEAD, WS } from "../engine/constellation.testing.ts";
import { AT as LOOP_AT } from "../engine/constellation.testing.ts";
import { decideConstellation } from "../engine/constellation.ts";
import { worktreeIdFor } from "../engine/decider.ts";
import { unavailableSessions } from "../mcp/sessions/index.ts";
import { sessionVulnerabilityTools } from "../mcp/sessions/vulnerabilities.ts";
import { idempotency } from "../mcp/tools/idempotency.ts";
import type { McpToolResult } from "../mcp/tools/shared.ts";
import { vulnerabilityTools } from "../mcp/tools/vulnerabilities.ts";
import { leadDismissTool } from "../mcp/tools/vulnerabilityDismiss.ts";
import type { ConstellationRecord } from "../store/constellation.ts";
import { EventStore } from "../store/EventStore.ts";
import type { VulnerabilityBook } from "../store/vulnerabilities.ts";
import { v } from "./decider.testing.ts";
import { legacyPairMerge } from "./runningRound.testing.ts";
import { AT, finish, fix, fixtureSession, layerAt, record, start } from "./service.testing.ts";
import { Vulnerabilities } from "./service.ts";

export type ObserverRole =
  | "non-pair-worker"
  | "lead"
  | "lead-and-pair"
  | "other-review-pair"
  | "sibling-pair"
  | "sibling-pair-early"
  | "unfollowable-subagent";

export type HiddenAction =
  | { readonly kind: "record-new"; readonly actor: "one" | "two"; readonly slot: number }
  | { readonly kind: "refind"; readonly actor: "one" | "two"; readonly target: 1 | 2 | 3 | 4 | 5 }
  | { readonly kind: "proof"; readonly actor: "one" | "two"; readonly target: 1 | 2 | 3 }
  | { readonly kind: "suggested-fix"; readonly actor: "one" | "two"; readonly target: 1 | 2 }
  | { readonly kind: "fix"; readonly actor: "one" | "two"; readonly target: 1 | 2 }
  | { readonly kind: "propose"; readonly actor: "one" | "two"; readonly target: 1 | 2 }
  | { readonly kind: "confirm-v1"; readonly actor: "one" | "two" }
  | {
      readonly kind: "merge";
      readonly actor: "one" | "two";
      readonly from: 3 | 5;
      readonly into: 2;
    }
  | { readonly kind: "import-same"; readonly actor: "one" | "two" }
  | { readonly kind: "finish"; readonly actor: "one" | "two" };

export type VulnTarget = 1 | 2 | 3 | 4 | 5 | "fresh" | "hidden";

export type SweepTarget = 1 | 2 | "fresh" | "hidden";

export type ObserverAction =
  | { readonly kind: "list"; readonly status: "open" | "all" | "fixed" | "dismissed" }
  | { readonly kind: "read-id"; readonly target: VulnTarget }
  | { readonly kind: "read-sweep"; readonly target: SweepTarget }
  | {
      readonly kind: "read-checkout";
      readonly checkout: "all" | "workspace" | "S-1" | "hidden-sweep";
    }
  | { readonly kind: "sweep-start" }
  | { readonly kind: "import"; readonly file: "same.sarif" | "other.sarif" }
  | { readonly kind: "record-new"; readonly matchHidden: boolean; readonly slot: number }
  | { readonly kind: "record-known"; readonly target: VulnTarget }
  | {
      readonly kind: "update";
      readonly target: VulnTarget;
      readonly field: "proof" | "suggestedFix" | "commits" | "fix" | "propose";
    }
  | { readonly kind: "merge"; readonly from: 2 | 3 | 5; readonly into: 1 | 2 | 3 }
  | { readonly kind: "sweep-finish"; readonly noLonger: 0 | 1 | 2 | 4 | "hidden" }
  | { readonly kind: "lead-dismiss"; readonly target: VulnTarget };

const RB = TaskId.make("RB");

const RB1 = TaskId.make("RB-1");

const RB2 = TaskId.make("RB-2");

const A1 = ONE;

const A2 = TWO;

const B1 = SessionId.make("pair-b1");

const B2 = SessionId.make("pair-b2");

const WORKER = SessionId.make("non-pair-worker");

const FIXER = SessionId.make("round1-fixer");

const ORPHAN = SessionId.make("orphan-subagent");

const C2 = ConstellationId.make("c-other");

const textOf = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ text: Schema.String })));

const subagentOf = (id: SessionId, parent: SessionId, cwd: string) =>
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

const sarifDoc = (
  ruleId: string,
  message: string,
  uri: string,
  line: number,
  suppressed = false
) => {
  const base = {
    ruleId,
    level: "error",
    message: { text: message },
    locations: [{ physicalLocation: { artifactLocation: { uri }, region: { startLine: line } } }],
    partialFingerprints: { primaryLocationLineHash: `${ruleId}:${uri}:${line}` },
  };

  const entry = suppressed
    ? {
        ...base,
        suppressions: [{ kind: "inSource", status: "accepted", justification: "false positive" }],
      }
    : base;

  return JSON.stringify({
    version: "2.1.0",
    runs: [{ tool: { driver: { name: "Semgrep", version: "1.0" } }, results: [entry] }],
  });
};

/** Seed SARIF fixtures once in a temp directory shared across runs (read-only during runs). */
export const writeSarifFixtures = (dir: string) => {
  writeFileSync(
    join(dir, "same.sarif"),
    sarifDoc("sql-inj", "SQL injection in query", "src/db.ts", 10)
  );
  writeFileSync(
    join(dir, "other.sarif"),
    sarifDoc("flaw-b", "Published flaw B", "src/b.ts", 10, true)
  );
};

const LATER = "2099-01-01T00:00:00.000Z";

const afterWrites = (event: DomainEvent) =>
  Schema.decodeUnknownSync(DomainEvent)(
    JSON.parse(JSON.stringify(Schema.encodeSync(DomainEvent)(event)).replaceAll(LOOP_AT, LATER))
  );

/** Pre-built Loop events: Round 1 settled, Round 2 of SR running; RB running in C2. */
const buildConstellationEvents = () => {
  const { events, firstDispatch, record } = loopedReview(2);

  // Second concurrent Constellation C2 with running paired review RB (pairs B1, B2).
  let state2: ConstellationRecord | undefined;
  const events2: Array<DomainEvent> = [];

  const step2 = (command: ConstellationCommand, context = ctx()) => {
    const decision = decideConstellation(state2, command, context);

    if (decision.rejection !== null) throw new Error(JSON.stringify(decision.rejection.findings));
    events2.push(...decision.events);
    state2 = foldDecision(state2, decision.events);

    return state2;
  };

  step2(
    C.Plan.make({
      constellationId: C2,
      start: {
        name: "Review B",
        workspaceId: WS,
        leadSessionId: LEAD,
        settings: new ConstellationSettings({}),
      },
      operations: [
        PlanOperation.cases.Add.make({
          task: new TaskDefinition({
            id: RB,
            title: "Review B",
            brief: "Review B.",
            kind: "task",
            sweep: TaskSweep.cases.Paired.make({ scope: "src", pairs: [CODEX_PAIR, CLAUDE_PAIR] }),
          }),
        }),
      ],
    })
  );
  step2(
    C.Dispatch.make({ constellationId: C2, tasks: [{ taskId: RB, worker: NEW }] }),
    ctx({
      attempts: [
        draft(RB1, "wb1", B1, AttemptCause.cases.Initial.make({})),
        draft(RB2, "wb2", B2, AttemptCause.cases.Initial.make({})),
      ],
    })
  );

  return {
    round1: events.slice(0, firstDispatch),
    round2: events.slice(firstDispatch).map(afterWrites),
    reviewB: events2,
    c1Rev: record.graph.revision,
  };
};

const CONSTELLATION = buildConstellationEvents();

const commit = (events: ReadonlyArray<DomainEvent>) =>
  EventStore.use((store) =>
    store.commit({ commandId: null, decide: () => Effect.succeed(events) })
  );

export interface ToolAnswer {
  readonly isError: boolean;
  readonly text: string;
  readonly meta: Schema.Json;
}

const parseMeta = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));

type ToolRunner = (
  name: string,
  input: Readonly<Record<string, Schema.Json>>
) => Effect.Effect<ToolAnswer>;

const makeTools = (sessionId: SessionId): Effect.Effect<ToolRunner, never, Vulnerabilities> =>
  Effect.map(Vulnerabilities.use(Effect.succeed), (service) => {
    const sessions = {
      ...unavailableSessions,
      vulnerabilities: sessionVulnerabilityTools(service, () => Effect.void),
    };

    const caller = { sessionId, ids: idempotency() };
    const tools = [...vulnerabilityTools(caller, sessions), leadDismissTool(caller, sessions)];

    return (name: string, input: Readonly<Record<string, Schema.Json>>) =>
      Effect.promise(async () => {
        const result: McpToolResult = await tools.find((t) => t.name === name)!.call(input);

        return {
          isError: result.isError === true,
          text: textOf(result.content)
            .map((part) => part.text)
            .join("\n"),
          meta: parseMeta(JSON.stringify(result._meta?.[VULNERABILITY_VIEW_META] ?? null)),
        };
      });
  });

const observerSessionOf = (role: ObserverRole): SessionId => {
  switch (role) {
    case "non-pair-worker":
      return WORKER;
    case "lead":
      return LEAD;
    case "lead-and-pair":
      return B1;
    case "other-review-pair":
      return B1;
    case "sibling-pair":
    case "sibling-pair-early":
      return A2;
    case "unfollowable-subagent":
      return ORPHAN;
  }
};

const hiddenDraft = (slot: number) => ({
  title: `Hidden round flaw ${slot}`,
  severity: "high" as const,
  locations: [{ path: `src/hidden-${slot}.ts`, startLine: 10 }],
  cwe: "CWE-89",
  description: "Hidden finding description.",
  attackScenario: "Hidden attack scenario.",
});

const applyHiddenAction = (
  one: ToolRunner,
  two: ToolRunner,
  action: HiddenAction,
  started: { one: boolean; two: boolean }
) =>
  Effect.gen(function* () {
    const tool = action.actor === "one" ? one : two;

    const ensureSweep = Effect.gen(function* () {
      if (started[action.actor]) return;
      const res = yield* tool("sweep_start", { scope: `hidden-${action.actor}` });

      if (!res.isError) started[action.actor] = true;
    });

    switch (action.kind) {
      case "record-new":
        yield* ensureSweep;
        yield* tool("vulnerability_record", hiddenDraft(action.slot));
        break;
      case "refind":
        yield* ensureSweep;
        yield* tool("vulnerability_record", {
          title: `Refind ${action.target}`,
          severity: "high",
          locations: [{ path: `src/refind-${action.target}.ts`, startLine: 12 }],
          description: "Refound in running round.",
          attackScenario: "Attack.",
          known: `V-${action.target}`,
        });
        break;
      case "proof":
        yield* tool("vulnerability_record", {
          id: `V-${action.target}`,
          proof: [{ command: "secret-cmd", output: "secret-proof-output" }],
        });
        break;
      case "suggested-fix":
        yield* tool("vulnerability_record", {
          id: `V-${action.target}`,
          suggestedFix: "Secret running-round suggested fix.",
          commits: ["deadbeef"],
        });
        break;
      case "fix":
        yield* tool("vulnerability_record", {
          id: `V-${action.target}`,
          fix: { note: "Secret running-round fix." },
        });
        break;
      case "propose":
        yield* tool("vulnerability_record", {
          id: `V-${action.target}`,
          proposeDismissal: { reason: "false-positive", note: "Secret running-round proposal." },
        });
        break;
      case "confirm-v1":
        yield* ensureSweep;
        yield* tool("sweep_finish", { clean: ["src"], notChecked: [], noLongerFinds: ["V-1"] });
        started[action.actor] = false;
        break;
      case "merge":
        // A running pair's merge is refused (V-407), so only an older Daemon's log holds one.
        yield* legacyPairMerge(action.actor === "one" ? A1 : A2, v(action.from), v(action.into));
        break;
      case "import-same":
        yield* tool("sweep_start", { importPath: "same.sarif" });
        break;
      case "finish":
        if (started[action.actor]) {
          yield* tool("sweep_finish", { clean: ["src"], notChecked: [] });
          started[action.actor] = false;
        }

        break;
    }
  });

interface WorldIds {
  readonly probeV: string;
  readonly probeS: string;
  freshV: string | null;
  freshS: string | null;
}

const resolveV = (target: VulnTarget, ids: WorldIds): string => {
  if (target === "hidden") return ids.probeV;

  if (target === "fresh") return ids.freshV ?? ids.probeV;

  return `V-${target}`;
};

const resolveS = (target: SweepTarget, ids: WorldIds): string => {
  if (target === "hidden") return ids.probeS;

  if (target === "fresh") return ids.freshS ?? ids.probeS;

  return `S-${target}`;
};

const updatePayload = (
  action: Extract<ObserverAction, { readonly kind: "update" }>,
  ids: WorldIds
) => {
  const id = resolveV(action.target, ids);

  switch (action.field) {
    case "proof":
      return { id, proof: [{ test: "src/obs.test.ts" }] };
    case "suggestedFix":
      return { id, suggestedFix: "Observer suggestion." };
    case "commits":
      return { id, commits: ["1234abcd"] };
    case "fix":
      return { id, fix: { note: "Observer fix." } };
    case "propose":
      return { id, proposeDismissal: { reason: "mitigated", note: "Observer proposal." } };
  }
};

const finishPayload = (
  action: Extract<ObserverAction, { readonly kind: "sweep-finish" }>,
  ids: WorldIds
) => {
  if (action.noLonger === 0) return { clean: ["src"], notChecked: [] };

  return {
    clean: ["src"],
    notChecked: [],
    noLongerFinds: [action.noLonger === "hidden" ? ids.probeV : `V-${action.noLonger}`],
  };
};

const runObserverAction = (
  tool: ToolRunner,
  action: ObserverAction,
  ids: WorldIds
): Effect.Effect<ToolAnswer> => {
  switch (action.kind) {
    case "list":
      return tool("vulnerabilities", { status: action.status });
    case "read-id":
      return tool("vulnerabilities", { id: resolveV(action.target, ids) });
    case "read-sweep":
      return tool("vulnerabilities", { sweep: resolveS(action.target, ids) });
    case "read-checkout":
      return tool("vulnerabilities", {
        checkout: action.checkout === "hidden-sweep" ? ids.probeS : action.checkout,
      });
    case "sweep-start":
      return tool("sweep_start", { scope: "observer-scope" });
    case "import":
      return tool("sweep_start", { importPath: action.file });
    case "record-new":
      return tool(
        "vulnerability_record",
        action.matchHidden
          ? hiddenDraft(action.slot)
          : {
              title: `Observer flaw ${action.slot}`,
              severity: "medium",
              locations: [{ path: `src/obs-${action.slot}.ts`, startLine: 5 }],
              description: "Observer description.",
              attackScenario: "Observer scenario.",
            }
      );
    case "record-known":
      return tool("vulnerability_record", {
        title: `Known refind ${String(action.target)}`,
        severity: "high",
        locations: [{ path: `src/obs-k-${String(action.target)}.ts`, startLine: 8 }],
        description: "Observer refind.",
        attackScenario: "Observer attack.",
        known: resolveV(action.target, ids),
      });
    case "update":
      return tool("vulnerability_record", updatePayload(action, ids));
    case "merge":
      return tool("vulnerability_record", {
        id: `V-${action.from}`,
        duplicateOf: `V-${action.into}`,
      });
    case "sweep-finish":
      return tool("sweep_finish", finishPayload(action, ids));
    case "lead-dismiss":
      return tool("vulnerability_dismiss", {
        id: resolveV(action.target, ids),
        reason: "wont-fix",
        note: "Checked code.",
      });
  }
};

const collectHiddenTouched = (before: VulnerabilityBook, after: VulnerabilityBook): Set<string> => {
  const touched = new Set<string>();

  for (const id of PUBLISHED_V) {
    const prev = before.vulnerabilities.get(v(Number(id.slice(2))));
    const next = after.vulnerabilities.get(v(Number(id.slice(2))));

    if (
      prev !== undefined &&
      next !== undefined &&
      (next.status !== prev.status ||
        next.mergedInto !== prev.mergedInto ||
        next.merged.length !== prev.merged.length ||
        next.credits.length !== prev.credits.length)
    )
      touched.add(id);
  }

  return touched;
};

const trackFreshIds = (answer: ToolAnswer, action: ObserverAction, ids: WorldIds): void => {
  if (answer.isError) return;
  const createsV = action.kind === "record-new" || action.kind === "import";
  const createsS = action.kind === "sweep-start" || action.kind === "import";

  for (const match of answer.text.matchAll(ID_PATTERN)) {
    const id = match[0];

    if (
      match[1] === "V" &&
      createsV &&
      ids.freshV === null &&
      !PUBLISHED_V.has(id) &&
      id !== ids.probeV
    )
      ids.freshV = id;

    if (
      match[1] === "S" &&
      createsS &&
      ids.freshS === null &&
      !PUBLISHED_S.has(id) &&
      id !== ids.probeS
    )
      ids.freshS = id;
  }
};

export interface WorldRun {
  readonly answers: ReadonlyArray<ToolAnswer>;
  readonly probeV: string;
  readonly probeS: string;
  /** Published V-ids whose stored status, running-Round credits, or merges moved during `hidden`. */
  readonly hiddenTouched: ReadonlySet<string>;
  readonly stored: ReadonlyMap<
    string,
    {
      readonly status: string;
      readonly merged: ReadonlyArray<string>;
      readonly mergedInto: string | null;
    }
  >;
}

/** Run one world (base published state + `hidden` actions + `observer` actions) on a fresh store. */
export const runWorld = (
  dir: string,
  role: ObserverRole,
  hidden: ReadonlyArray<HiddenAction>,
  observerActions: ReadonlyArray<ObserverAction>
): Promise<WorldRun> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const wt1 = "/tmp/wa1";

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
        DomainEvent.cases.WorktreeDetected.make({
          worktree: new Worktree({
            id: worktreeIdFor(wt1),
            workspaceId: WS,
            path: wt1,
            branch: "branch-wa1",
            head: "base",
            createdBySessionId: A1,
            isMain: false,
          }),
        }),
        DomainEvent.cases.SessionCreated.make({
          session: fixtureSession(LEAD, WS, "codex", "gpt-6.2-sol", { cwd: dir, worktreeId: null }),
        }),
        DomainEvent.cases.SessionCreated.make({
          session: fixtureSession(WORKER, WS, "codex", "gpt-6.2-sol", {
            cwd: dir,
            worktreeId: null,
          }),
        }),
        DomainEvent.cases.SessionCreated.make({
          session: fixtureSession(FIXER, WS, "opencode", "oc-1.0", { cwd: dir, worktreeId: null }),
        }),
        DomainEvent.cases.SessionCreated.make({
          session: fixtureSession(A1, WS, "claude", "claude-mythos-5-2", {
            cwd: dir,
            worktreeId: null,
          }),
        }),
        DomainEvent.cases.SessionCreated.make({
          session: fixtureSession(A2, WS, "claude", "claude-mythos-5-2", {
            cwd: dir,
            worktreeId: null,
          }),
        }),
        DomainEvent.cases.SessionCreated.make({
          session: fixtureSession(B1, WS, "codex", "gpt-6.2-sol", { cwd: dir, worktreeId: null }),
        }),
        DomainEvent.cases.SessionCreated.make({
          session: fixtureSession(B2, WS, "claude", "claude-mythos-5-2", {
            cwd: dir,
            worktreeId: null,
          }),
        }),
        DomainEvent.cases.SessionCreated.make({
          session: subagentOf(ORPHAN, SessionId.make("missing-parent"), dir),
        }),
        ...CONSTELLATION.round1,
        ...CONSTELLATION.reviewB,
      ]);

      // Round 1 published state: V-1..V-4 by Constellation c1 (S-1), then settle Round 1 & open Round 2.
      yield* start(A1);
      yield* record(A1, "Published flaw A", "src/a.ts");
      yield* record(A1, "Published flaw B", "src/b.ts");
      yield* record(A1, "Published flaw C", "src/c.ts");
      yield* record(A1, "Published flaw D", "src/d.ts");
      yield* finish(A1);

      // Advance Constellation c1 to running Round 2 so V-1..V-4 are published.
      yield* commit(CONSTELLATION.round2);

      // Published fixes on V-1 and V-4; WORKER records V-5 and confirms V-4 Fixed (S-2).
      yield* fix(FIXER, v(1));
      yield* fix(FIXER, v(4));
      yield* start(WORKER);
      yield* record(WORKER, "Outsider flaw E", "src/e.ts");
      yield* finish(WORKER, [v(4)]);

      // For `lead-and-pair`, hand over c1's Lead seat to B1 (a running pair of RB).
      if (role === "lead-and-pair")
        yield* commit([
          DomainEvent.cases.LeadChanged.make({
            constellationId: CID,
            revision: CONSTELLATION.c1Rev + 1,
            from: LEAD,
            to: B1,
            summary: "Handover to pair B1.",
            requestId: null,
          }),
        ]);

      const observer = yield* makeTools(observerSessionOf(role));

      // V-420's ordering: the sibling pair's Sweep starts before the hidden work.
      if (role === "sibling-pair-early")
        yield* observer("sweep_start", { scope: "observer-early" });

      const beforeHidden = (yield* (yield* Vulnerabilities).selected(
        WS,
        VulnerabilityCheckout.cases.All.make({})
      )).book;

      const one = yield* makeTools(A1);
      const two = yield* makeTools(A2);
      const started = { one: false, two: false };

      for (const action of hidden) yield* applyHiddenAction(one, two, action, started);

      // Capture the first hidden V-/S- id created by the running Round (else a missing probe id).
      const afterHidden = (yield* (yield* Vulnerabilities).selected(
        WS,
        VulnerabilityCheckout.cases.All.make({})
      )).book;

      const hiddenTouched = collectHiddenTouched(beforeHidden, afterHidden);

      const probeV =
        [...afterHidden.vulnerabilities.keys()].map(String).find((id) => !PUBLISHED_V.has(id)) ??
        "V-77";

      const probeS =
        [...afterHidden.sweeps.keys()]
          .map(String)
          .find((id) => !PUBLISHED_S.has(id) && !beforeHidden.sweeps.has(SweepId.make(id))) ??
        "S-77";

      const ids: WorldIds = { probeV, probeS, freshV: null, freshS: null };
      const answers: Array<ToolAnswer> = [];

      for (const action of observerActions) {
        const answer = yield* runObserverAction(observer, action, ids);

        answers.push(answer);
        trackFreshIds(answer, action, ids);
      }

      const all = (yield* (yield* Vulnerabilities).selected(
        WS,
        VulnerabilityCheckout.cases.All.make({})
      )).book;

      const stored = new Map(
        [...all.vulnerabilities].map(([id, rec]) => [
          String(id),
          {
            status: rec.status,
            merged: rec.merged.map(String),
            mergedInto: rec.mergedInto === null ? null : String(rec.mergedInto),
          },
        ])
      );

      return { answers, probeV, probeS, hiddenTouched, stored };
    }).pipe(Effect.provide(layerAt(":memory:")))
  );

/** Published ids seeded before Round 2; never normalized (leaking a hidden id fails equality). */
const PUBLISHED_V = new Set(["V-1", "V-2", "V-3", "V-4", "V-5"]);

const PUBLISHED_S = new Set(["S-1", "S-2"]);

const ID_PATTERN = /\b([VS])-(\d+)\b/g;

const isJsonArray = (v: Schema.Json): v is ReadonlyArray<Schema.Json> => Arr.isArray(v);

const isJsonObject = (v: Schema.Json): v is Schema.JsonObject =>
  Predicate.isObject(v) && !Arr.isArray(v);

/**
 * Bijective fresh-id normalizer: maps observer-allocated fresh V-/S- ids in order of first
 * appearance in World A and World B, while keeping published ids (`V-1..V-5`, `S-1..S-2`) and
 * explicit probe ids (`V-6`, `V-77`, `S-3`, `S-4`, `S-77`, `S-99`) verbatim unless newly created.
 */
export class IdNormalizer {
  private readonly mapA = new Map<string, string>();
  private readonly mapB = new Map<string, string>();
  private nextV = 0;
  private nextS = 0;

  constructor(probeVA: string, probeSA: string, probeVB: string, probeSB: string) {
    this.mapA.set(probeVA, "V-PROBE");
    this.mapA.set(probeSA, "S-PROBE");
    this.mapB.set(probeVB, "V-PROBE");
    this.mapB.set(probeSB, "S-PROBE");
  }

  register(textA: string, textB: string, action: ObserverAction) {
    if (action.kind !== "sweep-start" && action.kind !== "import" && action.kind !== "record-new")
      return;

    const freshIn = (text: string, prefix: "V" | "S", map: Map<string, string>) => {
      const pub = prefix === "V" ? PUBLISHED_V : PUBLISHED_S;
      const out: Array<string> = [];

      for (const match of text.matchAll(ID_PATTERN)) {
        const id = match[0];

        if (match[1] === prefix && !pub.has(id) && !map.has(id) && !out.includes(id)) out.push(id);
      }

      return out;
    };

    for (const prefix of ["S", "V"] as const) {
      const aIds = freshIn(textA, prefix, this.mapA);
      const bIds = freshIn(textB, prefix, this.mapB);

      if (aIds.length !== bIds.length) continue;

      for (let i = 0; i < aIds.length; i += 1) {
        const token = prefix === "V" ? `V-FRESH-${++this.nextV}` : `S-FRESH-${++this.nextS}`;

        this.mapA.set(aIds[i]!, token);
        this.mapB.set(bIds[i]!, token);
      }
    }
  }

  private mapJson(value: Schema.Json, map: Map<string, string>): Schema.Json {
    if (Predicate.isString(value)) return value.replace(ID_PATTERN, (id) => map.get(id) ?? id);

    if (isJsonArray(value)) return value.map((item) => this.mapJson(item, map));

    if (isJsonObject(value)) {
      const out: Record<string, Schema.Json> = {};

      for (const k of Object.keys(value)) {
        const item = value[k];

        if (item !== undefined) out[k] = this.mapJson(item, map);
      }

      return out;
    }

    return value;
  }

  normalize(side: "a" | "b", answer: ToolAnswer): string {
    const map = side === "a" ? this.mapA : this.mapB;

    return JSON.stringify({
      isError: answer.isError,
      text: answer.text.replace(ID_PATTERN, (id) => map.get(id) ?? id),
      meta: this.mapJson(answer.meta, map),
    });
  }
}
