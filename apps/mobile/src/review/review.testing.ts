/** Risk Findings and Risk Summaries for tests: a finding is open on `serve.ts` line 1 unless told otherwise. */
import {
  IntentGroup,
  LayerRun,
  LineRange,
  ReviewSubject,
  RiskFinding,
  RiskFindingId,
  RiskSummary,
  RiskSummaryId,
  RiskSummaryKey,
  RiskSummaryLayers,
  SessionId,
  type Turn,
  Walkthrough,
  WorkspaceId,
} from "@polaris/protocol";

export const finding = (
  id: string,
  severity: RiskFinding["severity"],
  options: Partial<{
    status: RiskFinding["status"];
    path: string;
    line: number;
    side: "new" | "old";
    confidence: number;
  }> = {}
) =>
  new RiskFinding({
    id: RiskFindingId.make(id),
    identity: id,
    source: "rule",
    ruleId: null,
    path: options.path ?? "serve.ts",
    lines: new LineRange({
      start: options.line ?? 1,
      end: options.line ?? 1,
      side: options.side ?? "new",
    }),
    severity,
    confidence: options.confidence ?? 0.9,
    title: `${severity} ${id}`,
    reason: "because",
    suggestion: null,
    status: options.status ?? "open",
    resolution: null,
  });

/** A session Turn's Risk Summary with `findings`, in `status`. */
export const summary = (
  status: RiskSummary["status"],
  findings: ReadonlyArray<RiskFinding> = [],
  note: string | null = null
) =>
  new RiskSummary({
    id: RiskSummaryId.make("summary"),
    key: new RiskSummaryKey({
      repo: "/w",
      mergeBase: "a".repeat(40),
      head: "b".repeat(40),
      since: null,
    }),
    workspaceId: WorkspaceId.make("workspace"),
    subject: ReviewSubject.cases.SessionTurns.make({
      sessionId: SessionId.make("session"),
      firstTurnId: null,
      lastTurnId: null,
    }),
    checkoutId: null,
    status,
    layers: new RiskSummaryLayers({
      rules: new LayerRun({ status: status === "running" ? "running" : "completed", note: null }),
      agent: new LayerRun({ status: status === "running" ? "running" : "completed", note: null }),
    }),
    reviewer: null,
    cost: null,
    note,
    findings,
    startedAt: "2026-10-27T10:00:00.000Z",
    endedAt: status === "running" ? null : "2026-10-27T10:01:00.000Z",
  });

/** The Risk Summary of `turn` alone, whose Reviewer ended with `agent` ("skipped": rules only). */
export const turnReview = (turn: Turn, agent: LayerRun["status"] = "completed") => {
  const { id, key, workspaceId, checkoutId, reviewer, cost, note, findings, startedAt, endedAt } =
    summary("completed");

  return new RiskSummary({
    id,
    key,
    workspaceId,
    checkoutId,
    reviewer,
    cost,
    note,
    findings,
    startedAt,
    endedAt,
    status: "completed",
    subject: ReviewSubject.cases.SessionTurns.make({
      sessionId: turn.sessionId,
      firstTurnId: turn.id,
      lastTurnId: turn.id,
    }),
    layers: new RiskSummaryLayers({
      rules: new LayerRun({ status: "completed", note: null }),
      agent: new LayerRun({ status: agent, note: null }),
    }),
  });
};

/** An intent group over `<key>.ts`. */
export const group = (key: string, critical = false) =>
  new IntentGroup({
    key,
    label: key,
    summary: "why",
    category: "config",
    critical,
    paths: [`${key}.ts`],
  });

/** A walkthrough in `state`; `startedAt` tells one run from the next. */
export const walkthrough = (
  state: Walkthrough["state"],
  groups: ReadonlyArray<IntentGroup> = [],
  startedAt: string | null = null
) =>
  new Walkthrough({
    groups,
    state,
    markdown: "",
    head: "b",
    fromHead: null,
    fullSummaryId: null,
    harness: null,
    model: null,
    effort: null,
    sessionId: null,
    lines: 0,
    tokensEstimate: null,
    filesRead: 0,
    filesTotal: 0,
    startedAt,
    durationMs: null,
    tokens: null,
    reason: null,
    evidence: null,
  });

/** `base` (a completed summary by default) carrying `w`. */
export const withWalkthrough = (w: Walkthrough, base: RiskSummary = summary("completed")) => {
  return new RiskSummary({
    walkthrough: w,
    id: base.id,
    key: base.key,
    workspaceId: base.workspaceId,
    subject: base.subject,
    checkoutId: base.checkoutId,
    status: base.status,
    layers: base.layers,
    reviewer: base.reviewer,
    cost: base.cost,
    note: base.note,
    findings: base.findings,
    startedAt: base.startedAt,
    endedAt: base.endedAt,
  });
};
