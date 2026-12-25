/**
 * Vulnerabilities and Sweeps (CONTEXT.md: Vulnerability, Open/Fixed/Dismissed, Proved,
 * Reasoned, Sweep, Severity; ADR 0123): a Workspace's security flaws as agents and the user
 * record them, kept as events in the Host's log. Capability `vulnerabilities`.
 */
import { Data, Predicate, Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { ConstellationId, LoopMembership, TaskId } from "./constellation/domain.ts";
import { NotFound, Unsupported } from "./errors.ts";
import { Actor } from "./extensions.ts";
import { HarnessKind } from "./harnesses.ts";
import {
  CommandId,
  RiskFindingId,
  RiskSummaryId,
  SessionId,
  SweepId,
  Timestamp,
  TurnId,
  VulnerabilityId,
  WorkspaceId,
  WorktreeId,
} from "./ids.ts";
import { addedNullable, ModelId, optionalNullable } from "./models.ts";
import { Severity, SEVERITY_RANK } from "./review.ts";
import {
  LeadActor,
  LeadDismissal,
  SnapshotPart,
  VulnerabilityBookKey,
  VulnerabilityBooks,
  VulnerabilityCheckout,
  VulnerabilityPlacement,
} from "./vulnerabilityBooks.ts";

export const VULNERABILITIES_CAPABILITY = "vulnerabilities";

// ── Limits ──────────────────────────────────────────────────────────────────

/** What a recorded text may hold, so a Workspace's Vulnerabilities stay cheap to keep in memory. */
export const VULNERABILITY_LIMITS = {
  title: 200,
  /** A description, attack scenario, suggested fix, note, repro output or transcript excerpt. */
  text: 8000,
  /** A path, route, command, scope label or coverage entry. */
  line: 500,
  locations: 20,
  attachments: 10,
  coverage: 200,
} as const;

const Title = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(VULNERABILITY_LIMITS.title)
);

const Text = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(VULNERABILITY_LIMITS.text)
);

const Line = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(VULNERABILITY_LIMITS.line)
);

const LineNumber = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

// ── Vulnerabilities ─────────────────────────────────────────────────────────

/** GitHub code scanning's three (CONTEXT.md: Open, Fixed, Dismissed). */
export const VulnerabilityStatus = Schema.Literals(["open", "fixed", "dismissed"]);

export type VulnerabilityStatus = typeof VulnerabilityStatus.Type;

/** Why the user dismissed one: code scanning's reasons, and Mitigated. */
export const DismissalReason = Schema.Literals([
  "false-positive",
  "wont-fix",
  "used-in-tests",
  "mitigated",
]);

export type DismissalReason = typeof DismissalReason.Type;

/** The reasons as a user reads them. */
export const DISMISSAL_REASON_LABELS: Readonly<Record<DismissalReason, string>> = {
  "false-positive": "False positive",
  "wont-fix": "Won't fix",
  "used-in-tests": "Used in tests",
  mitigated: "Mitigated",
};

/** `CWE-89`: the weakness, when the recorder names one. */
export const Cwe = Schema.String.check(Schema.isPattern(/^CWE-[1-9]\d{0,5}$/));

export type Cwe = typeof Cwe.Type;

/** Lines of a file as it stands, 1-based and inclusive. */
export const CodeLines = Schema.Struct({ start: LineNumber, end: LineNumber });

export type CodeLines = typeof CodeLines.Type;

/** Where the flaw is: code in the Workspace, or a Service and one of its routes. */
export const VulnerabilityLocation = Schema.TaggedUnion({
  /** `path` is relative to the Workspace; `lines` null for the whole file. */
  Code: { path: Line, lines: Schema.NullOr(CodeLines) },
  /** `route` as the Service declares it (`POST /api/users/:id`); null for the whole Service. */
  Route: { service: Line, route: Schema.NullOr(Line) },
});

export type VulnerabilityLocation = typeof VulnerabilityLocation.Type;

/**
 * The session that added an attachment or a commit, stamped by the Daemon, never agent input; its
 * bytes count to that session's share of the book (ADR 0146). Absent on older ones and the user's.
 */
const AddedBy = Schema.optionalKey(SessionId);

/** One thing that shows the flaw happening. */
export const EvidenceAttachment = Schema.TaggedUnion({
  /** A test that fails while the flaw stands; `name` null for the whole file. */
  Test: { path: Line, name: Schema.NullOr(Line), by: AddedBy },
  /** A command that reproduces it, and what it printed. */
  Repro: { command: Line, output: Text, by: AddedBy },
  /** Part of an Agent Session's transcript; the ids are null when it came from elsewhere. */
  Transcript: {
    sessionId: Schema.NullOr(SessionId),
    turnId: Schema.NullOr(TurnId),
    excerpt: Text,
    by: AddedBy,
  },
});

export type EvidenceAttachment = typeof EvidenceAttachment.Type;

/** Proved shows the flaw happening; Reasoned argues it from the code alone (CONTEXT.md). */
export const VulnerabilityEvidence = Schema.TaggedUnion({
  Proved: {
    attachments: Schema.NonEmptyArray(EvidenceAttachment).check(
      Schema.isMaxLength(VULNERABILITY_LIMITS.attachments)
    ),
  },
  Reasoned: {},
});

export type VulnerabilityEvidence = typeof VulnerabilityEvidence.Type;

/** A Sweep that found the Vulnerability, with the Severity it gave: disagreements are kept. */
export class SweepCredit extends Schema.Class<SweepCredit>("SweepCredit")({
  sweepId: SweepId,
  severity: Severity,
  at: Timestamp,
}) {}

/**
 * The pair a Sweep or fix belongs to (ENG-1088): its session worked a pair of a Constellation
 * review Task. The Daemon stamps it; it is never agent input.
 */
export class SweepPairing extends Schema.Class<SweepPairing>("SweepPairing")({
  constellationId: ConstellationId,
  /** The review Task that named the pairs. */
  taskId: TaskId,
  /** This pair's worker Task: one side of the comparison, whatever its Attempts. */
  worker: TaskId,
  /** Absent for standalone reviews and Sweeps logged before Rounds were stamped. */
  round: Schema.optionalKey(Schema.Int),
  /** The Harness and Model the review Task named for this pair. */
  harness: HarnessKind,
  model: ModelId,
  /** The pair ran with Daybreak (ADR 0147); absent is off, or a pair from before it. */
  daybreak: Schema.optionalKey(Schema.Boolean),
  /** How many pairs the review Task was running when this Sweep started. */
  pairs: Schema.Int,
  /** The pairs were given different parts of the scope, so one pair alone finding a flaw is expected. */
  partitioned: Schema.Boolean,
}) {}

/** A fix as an Agent Session reports it; only a later, independent Sweep makes it Fixed. */
export class VulnerabilityFix extends Schema.Class<VulnerabilityFix>("VulnerabilityFix")({
  /** The session that made the fix, and the Harness and Model it ran on then. */
  sessionId: SessionId,
  harness: HarnessKind,
  model: Schema.NullOr(ModelId),
  commit: Schema.NullOr(Schema.String),
  note: Schema.NullOr(Schema.String),
  /** The number of the Workspace's newest Sweep then (0: none); a later Sweep's is higher. */
  afterSweep: Schema.Int,
  /** The writing pair and Round; absent on legacy fixes. */
  pairing: optionalNullable(SweepPairing),
  /** The book the session worked in, when the record's home is another (ADR 0146). */
  writtenFrom: Schema.optionalKey(VulnerabilityBookKey),
  at: Timestamp,
}) {}

/** An agent's proposal to dismiss; the user decides, or the record's own Lead (ADR 0146). */
export class DismissalProposal extends Schema.Class<DismissalProposal>("DismissalProposal")({
  reason: DismissalReason,
  note: Schema.String,
  sessionId: SessionId,
  /** The book the session worked in, when the record's home is another (ADR 0146). */
  writtenFrom: Schema.optionalKey(VulnerabilityBookKey),
  at: Timestamp,
}) {}

/** A suppression in an imported report the user's import dismissed by (ENG-1087). */
export class ImportedDismissal extends Schema.Class<ImportedDismissal>("ImportedDismissal")({
  /** The tool that wrote the report, as its driver names itself (`Semgrep`, `CodeQL`). */
  tool: Schema.String,
  /** The suppression's justification; null when it gave none. */
  justification: Schema.NullOr(Schema.String),
  /** The Sweep the import was recorded as. */
  sweepId: SweepId,
}) {}

export class Dismissal extends Schema.Class<Dismissal>("Dismissal")({
  reason: DismissalReason,
  note: Schema.NullOr(Schema.String),
  /** The user's Client. With `lead` set it is `Client`, a stand-in: read `dismissedBy`. */
  by: Actor,
  at: Timestamp,
  /** Set when the user's import dismissed it from a suppression, not the user by hand. */
  imported: addedNullable(ImportedDismissal),
  /** Set when a Constellation's Lead dismissed it on its own (ADR 0146), not the user. */
  lead: optionalNullable(LeadDismissal),
}) {}

/** Who a dismissal is shown as made by. */
export type DismissedBy = Data.TaggedEnum<{
  Lead: { readonly lead: LeadDismissal };
  Import: { readonly actor: Actor; readonly imported: ImportedDismissal };
  User: { readonly actor: Actor };
}>;

export const DismissedBy = Data.taggedEnum<DismissedBy>();

/**
 * The last time a Lead dismissed the record (ADR 0146), kept on it after the user reopens it
 * and through a merge, so a report can still name the Lead, the reason and the note.
 */
export class LeadDismissalRecord extends Schema.Class<LeadDismissalRecord>("LeadDismissalRecord")({
  dismissal: LeadDismissal,
  reason: DismissalReason,
  note: Schema.String,
  at: Timestamp,
  /** When the user reopened it; null while it stands. */
  reopenedAt: Schema.NullOr(Timestamp),
}) {}

/**
 * A Lead's agreement that a record is pre-existing (ADR 0129): that Constellation's Loops then
 * leave it out of their count. The record stays Open.
 */
export class LabelAgreement extends Schema.Class<LabelAgreement>("LabelAgreement")({
  lead: LeadActor,
  note: Schema.String,
  at: Timestamp,
}) {}

/** The Lead's stamp wins over the stand-in `by`; then the import's. */
export const dismissedBy = (dismissal: Dismissal): DismissedBy => {
  if (dismissal.lead !== null) return DismissedBy.Lead({ lead: dismissal.lead });

  return dismissal.imported === null
    ? DismissedBy.User({ actor: dismissal.by })
    : DismissedBy.Import({ actor: dismissal.by, imported: dismissal.imported });
};

/** What a Vulnerability points at: the sessions that worked on it, commits, and Risk Findings. */
export const VulnerabilityLink = Schema.TaggedUnion({
  Session: { sessionId: SessionId },
  Commit: { sha: Schema.String.check(Schema.isPattern(/^[0-9a-f]{7,64}$/i)), by: AddedBy },
  /** A Risk Finding on a change that fixes it; that Finding takes this Severity. */
  RiskFinding: { summaryId: RiskSummaryId, findingId: RiskFindingId },
});

export type VulnerabilityLink = typeof VulnerabilityLink.Type;

/** UTF-8 JSON bytes of locations and fingerprints `sessionId` added to a record. */
export const AddedBytes = Schema.Struct({ sessionId: SessionId, bytes: Schema.Int });

export type AddedBytes = typeof AddedBytes.Type;

/** A Vulnerability as its Workspace's events fold it. */
export class Vulnerability extends Schema.Class<Vulnerability>("Vulnerability")({
  id: VulnerabilityId,
  workspaceId: WorkspaceId,
  title: Schema.String,
  /** The recorded code was already present at the Worktree's base. Only true labels the record. */
  preExisting: Schema.optionalKey(Schema.Boolean),
  /** The Lead's agreement with the label; null once a later find, merge or reopen voids it. */
  labelAgreement: Schema.optionalKey(Schema.NullOr(LabelAgreement)),
  /** The highest Severity any credited Sweep gave it (`highestSeverity`). */
  severity: Severity,
  locations: Schema.Array(VulnerabilityLocation),
  description: Schema.String,
  attackScenario: Schema.String,
  suggestedFix: Schema.NullOr(Schema.String),
  evidence: VulnerabilityEvidence,
  cwe: Schema.NullOr(Cwe),
  status: VulnerabilityStatus,
  /** Set while Dismissed. */
  dismissal: Schema.NullOr(Dismissal),
  /** An agent's open proposal to dismiss; cleared when the user dismisses or reopens. */
  proposedDismissal: Schema.NullOr(DismissalProposal),
  /**
   * The user reopened it once: from then on only the user dismisses it (ADR 0146). A merge
   * keeps it: the record merged into is locked when either was.
   */
  reopenedByUser: Schema.optionalKey(Schema.Boolean),
  /** Set by a Lead's dismissal and kept on this record through reopens and merges (ADR 0146). */
  lastLeadDismissal: Schema.optionalKey(LeadDismissalRecord),
  /**
   * Only on a `vulnerabilities.read` answer whose request gave `checkout`: where the record
   * lives, for dismiss and reopen. Never in an event, a list or a feed item.
   */
  placement: Schema.optionalKey(VulnerabilityPlacement),
  /** What a later record is matched against: its own, and those of the records merged into it. */
  fingerprints: Schema.Array(Schema.String),
  /** Every Sweep that found it, oldest first; a Sweep finding it twice is credited once. */
  credits: Schema.Array(SweepCredit),
  /** The Sweep that first recorded it; unchanged by later credits or merges (ADR 0146). */
  firstSweep: Schema.optionalKey(SweepId),
  /** The session that wrote `suggestedFix` after the record was made; absent for its finder's. */
  suggestedFixBy: AddedBy,
  /** What each session's finds and merges added; its bytes count to its share (ADR 0146). */
  addedBytes: Schema.optionalKey(Schema.Array(AddedBytes)),
  fixes: Schema.Array(VulnerabilityFix),
  /** The Sweep that made it Fixed; null unless Fixed. */
  fixedBy: Schema.NullOr(SweepId),
  links: Schema.Array(VulnerabilityLink),
  /** Set once this record was merged into another: read that one instead. */
  mergedInto: Schema.NullOr(VulnerabilityId),
  /** The records merged into this one. */
  merged: Schema.Array(VulnerabilityId),
  recordedAt: Timestamp,
  updatedAt: Timestamp,
}) {}

/** What an agent or an importer hands over to record one; the Daemon numbers and credits it. */
export const VulnerabilityDraft = Schema.Struct({
  title: Title,
  severity: Severity,
  locations: Schema.NonEmptyArray(VulnerabilityLocation).check(
    Schema.isMaxLength(VULNERABILITY_LIMITS.locations)
  ),
  description: Text,
  attackScenario: Text,
  suggestedFix: Schema.NullOr(Text),
  evidence: VulnerabilityEvidence,
  cwe: Schema.NullOr(Cwe),
});

export type VulnerabilityDraft = typeof VulnerabilityDraft.Type;

// ── Sweeps ──────────────────────────────────────────────────────────────────

const CoverageList = Schema.Array(Line).check(Schema.isMaxLength(VULNERABILITY_LIMITS.coverage));

/** What a Sweep checked and found nothing in, and what it did not check. */
export class SweepCoverage extends Schema.Class<SweepCoverage>("SweepCoverage")({
  clean: CoverageList,
  notChecked: CoverageList,
}) {}

/** The report an imported Sweep was read from (ENG-1087). */
export class SweepSource extends Schema.Class<SweepSource>("SweepSource")({
  /** The tool that wrote it, as its driver names itself (`Semgrep`, `CodeQL`, `Codex Security`). */
  tool: Schema.String,
  version: Schema.NullOr(Schema.String),
  /** SARIF's `automationDetails.id` or Codex Security's scan id: a run of one kind of analysis. */
  category: Schema.NullOr(Schema.String),
  /** `sarif` or `codex-security`. */
  format: Schema.Literals(["sarif", "codex-security"]),
  /** sha256 of what was read: the same report imported again is recognised. */
  digest: Schema.String,
}) {}

/**
 * One security pass over a named part of a Workspace (CONTEXT.md: Sweep): an agent's, or a
 * scanner's report imported into it (`source`).
 */
export class Sweep extends Schema.Class<Sweep>("Sweep")({
  id: SweepId,
  workspaceId: WorkspaceId,
  /** Absent for the Workspace directory (including legacy Sweeps). */
  worktreeId: Schema.optionalKey(WorktreeId),
  /** Checkout generation; absent on Workspace-root and legacy Sweeps. */
  checkoutGeneration: Schema.optionalKey(Schema.Int),
  /** Linked Worktree instance observed on disk; absent on the Workspace root and older Sweeps. */
  checkoutIdentity: Schema.optionalKey(Schema.String),
  /** The agent session that swept or imported; null for the user's import. */
  sessionId: Schema.NullOr(SessionId),
  /**
   * The Harness and Model the session ran on when the Sweep started; null for an import,
   * whose scanner is no Harness.
   */
  harness: Schema.NullOr(HarnessKind),
  model: Schema.NullOr(ModelId),
  /** Set for an imported report; an imported Sweep never makes a Vulnerability Fixed. */
  source: addedNullable(SweepSource),
  /** The part of the Workspace it covers, as the agent named it. */
  scope: Schema.String,
  /** Null until it finishes. */
  coverage: Schema.NullOr(SweepCoverage),
  /** The Vulnerabilities it recorded or found again. */
  found: Schema.Array(VulnerabilityId),
  /** Vulnerabilities it re-checked and no longer finds, including ones already Fixed. */
  noLongerFound: Schema.Array(VulnerabilityId),
  /** Those of `noLongerFound` it made Fixed (`checkFix`). */
  fixed: Schema.Array(VulnerabilityId),
  /**
   * Those of `noLongerFound` it could not confirm because its session and a fixer's act for
   * one another (ENG-1639); absent when there are none and on older Sweeps.
   */
  sameChain: Schema.optionalKey(Schema.Array(VulnerabilityId)),
  startedAt: Timestamp,
  /** Null while it runs. */
  endedAt: Schema.NullOr(Timestamp),
  /** Set when it is one side of paired Sweeps (`sweepAgreements`); null for any other Sweep. */
  pairing: optionalNullable(SweepPairing),
  /** Durable Count membership of an unpaired Sweep; absent only on older events. */
  loopOrigin: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ constellationId: ConstellationId, ...LoopMembership.fields }))
  ),
}) {}

// ── Rules ───────────────────────────────────────────────────────────────────

/** `12` of `V-12` or `S-12`. */
export const recordNumber = (id: VulnerabilityId | SweepId): number => Number(id.slice(2));

/** The higher of two Severities (Critical first). */
export const higherSeverity = (a: Severity, b: Severity): Severity =>
  SEVERITY_RANK[b] < SEVERITY_RANK[a] ? b : a;

/** The highest Severity among `credits` (Critical first); null when there are none. */
export const highestSeverity = (credits: ReadonlyArray<SweepCredit>): Severity | null =>
  credits.reduce<Severity | null>(
    (highest, credit) =>
      highest === null ? credit.severity : higherSeverity(highest, credit.severity),
    null
  );

/** The fixes recorded since a Sweep last found it: an earlier fix did not hold. */
export const standingFixes = (vulnerability: Vulnerability): ReadonlyArray<VulnerabilityFix> => {
  const lastFound = Math.max(0, ...vulnerability.credits.map((c) => recordNumber(c.sweepId)));

  return vulnerability.fixes.filter((fix) => fix.afterSweep >= lastFound);
};

/** A Harness and the Model a session ran on there; `model` is null when the Daemon can't tell. */
export interface Runner {
  readonly harness: HarnessKind;
  readonly model: ModelId | null;
}

/** Names that pick no Model: the Harness resolves them itself. */
const UNNAMED_MODELS: ReadonlySet<string> = new Set(["", "default", "auto"]);

/**
 * A Model id as the rules compare it: trimmed, lower case, without a variant suffix such as
 * `[1m]`. Null when the Model is unknown: none was given, or the name leaves it to the Harness.
 */
export const canonicalModel = (model: ModelId | null): string | null => {
  const name = (model ?? "")
    .trim()
    .toLowerCase()
    .replace(/\[[^\]]*\]$/, "");

  return UNNAMED_MODELS.has(name) ? null : name;
};

const words = (name: string) => name.split(/[^a-z0-9]+/).filter((word) => word !== "");

/** One name says the other when all its words are in it: `opus` says `claude-opus-5-5`. */
const says = (a: string, b: string) => {
  const held = new Set(words(b));

  return words(a).every((word) => held.has(word));
};

/** A name without a version is an alias: the Harness decides which Model it means. */
const isAlias = (name: string) => !/\d/.test(name);

/**
 * How two sessions' Models compare on one Harness, failing closed:
 * - `unknown`: one Model is unknown, or an alias (`opus`, `sonnet`) that may mean the other;
 * - `same`: one name says the other (the same id, a dated build of it, an alias of its family);
 * - `distinct`: two versioned ids, neither saying the other.
 */
export const compareModels = (
  a: ModelId | null,
  b: ModelId | null
): "distinct" | "same" | "unknown" => {
  const [one, other] = [canonicalModel(a), canonicalModel(b)];

  if (one === null || other === null) return "unknown";

  if (says(one, other) || says(other, one)) return "same";

  return isAlias(one) || isAlias(other) ? "unknown" : "distinct";
};

/**
 * Whether `sweep`, which no longer finds `vulnerability`, makes it Fixed:
 * - `imported`: the Sweep is an imported report, which confirms no fix;
 * - `no-fix`: no fix is recorded since it was last found;
 * - `not-later`: the Sweep started before a fix was recorded;
 * - `same-harness-and-model`: the Sweep ran on the Harness and Model of a fix;
 * - `unknown-model`: it ran on the Harness of a fix, and their Models can't be told apart;
 * - `same-chain`: the Sweep's session is in a fixer's chain of Subagent parents, Forks and Starters, or
 *   the reverse, or a chain can't be followed (`Sweep.sameChain`, decided when it finished);
 * - `verified`: it is later than every standing fix and independent of each: another
 *   Harness, or on the same one a Model known to be distinct (`compareModels`).
 */
export const FixCheck = Schema.Literals([
  "verified",
  "imported",
  "no-fix",
  "not-later",
  "same-harness-and-model",
  "unknown-model",
  "same-chain",
]);

export type FixCheck = typeof FixCheck.Type;

export const checkFix = (vulnerability: Vulnerability, sweep: Sweep): FixCheck => {
  if (sweep.source !== null || sweep.harness === null) return "imported";

  const fixes = standingFixes(vulnerability);

  if (fixes.length === 0) return "no-fix";

  if (fixes.some((fix) => fix.afterSweep >= recordNumber(sweep.id))) return "not-later";

  const models = fixes
    .filter((fix) => fix.harness === sweep.harness)
    .map((fix) => compareModels(fix.model, sweep.model));

  if (models.includes("same")) return "same-harness-and-model";

  if (models.includes("unknown")) return "unknown-model";

  return sweep.sameChain?.includes(vulnerability.id) === true ? "same-chain" : "verified";
};

/**
 * Whether a find by `sweepId` reopens `vulnerability`: only a Fixed one, and only a Sweep
 * started after the Sweep that made it Fixed. An earlier Sweep looked before the fix was confirmed.
 */
export const reopensFixed = (vulnerability: Vulnerability, sweepId: SweepId): boolean =>
  vulnerability.status === "fixed" &&
  recordNumber(sweepId) >
    (vulnerability.fixedBy === null ? 0 : recordNumber(vulnerability.fixedBy));

const proved = (vulnerability: Vulnerability) =>
  Predicate.isTagged(vulnerability.evidence, "Proved") ? 0 : 1;

/** Severity, then Proved before Reasoned, then the order recorded. */
export const rankVulnerabilities = (
  vulnerabilities: ReadonlyArray<Vulnerability>
): ReadonlyArray<Vulnerability> =>
  vulnerabilities.toSorted(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      proved(a) - proved(b) ||
      recordNumber(a.id) - recordNumber(b.id)
  );

// ── Events ──────────────────────────────────────────────────────────────────

const onVulnerability = { workspaceId: WorkspaceId, vulnerabilityId: VulnerabilityId };

/**
 * The Vulnerability events of the Host's log (`events.ts`). The Host stream leaves them
 * out; `vulnerabilities.watch` serves what they fold to.
 */
export const vulnerabilityEventFields = {
  SweepStarted: { sweep: Sweep },
  /** Ends the Sweep with its coverage; each one it made Fixed has its own `VulnerabilityFixed`. */
  SweepFinished: {
    workspaceId: WorkspaceId,
    sweepId: SweepId,
    coverage: SweepCoverage,
    noLongerFound: Schema.Array(VulnerabilityId),
    /** The pair's confirmation results before publication; stored confirmations are separate events. */
    viewConfirmations: Schema.optionalKey(Schema.Array(VulnerabilityId)),
    /** `Sweep.sameChain`; absent when there are none and on older events. */
    sameChain: Schema.optionalKey(Schema.Array(VulnerabilityId)),
  },
  /** A new record, credited to the Sweep that found it. */
  VulnerabilityRecorded: {
    vulnerability: Vulnerability,
    /** This observation's own locations were verified as pre-existing. */
    observationVerified: Schema.optionalKey(Schema.Boolean),
  },
  /**
   * A Sweep found a recorded one again: it is credited with its own Severity (the highest it
   * gave), and what it adds is merged in. A Dismissed one stays Dismissed.
   */
  VulnerabilityFound: {
    ...onVulnerability,
    sweepId: SweepId,
    /** It was Fixed and is Open again: the Sweep started after the one that made it Fixed. */
    reopens: Schema.Boolean,
    /** This observation could not establish that the Vulnerability was pre-existing. */
    clearsPreExisting: Schema.optionalKey(Schema.Boolean),
    /** This observation's own locations were verified as pre-existing. */
    observationVerified: Schema.optionalKey(Schema.Boolean),
    severity: Severity,
    locations: Schema.Array(VulnerabilityLocation),
    /** Null keeps the evidence; Proved replaces Reasoned and adds its attachments to Proved. */
    evidence: Schema.NullOr(VulnerabilityEvidence),
    fingerprints: Schema.Array(Schema.String),
  },
  /** Evidence, a fix or links were added; a fix leaves it Open. */
  VulnerabilityUpdated: {
    ...onVulnerability,
    /** The session that added them; null when the Daemon linked a Risk Finding itself. */
    sessionId: Schema.NullOr(SessionId),
    /** The writing session's pair and current Round, even outside its Attempt. */
    pairing: Schema.optionalKey(Schema.NullOr(SweepPairing)),
    evidence: Schema.NullOr(VulnerabilityEvidence),
    suggestedFix: Schema.NullOr(Schema.String),
    fix: Schema.NullOr(VulnerabilityFix),
    links: Schema.Array(VulnerabilityLink),
    /** Set when the Lead agreed the record is pre-existing (ADR 0129); an older reader drops it. */
    labelAgreement: Schema.optionalKey(LabelAgreement),
  },
  VulnerabilityDismissalProposed: {
    ...onVulnerability,
    proposal: DismissalProposal,
    pairing: Schema.optionalKey(Schema.NullOr(SweepPairing)),
  },
  /** The user's Clients record it, or the record's own Lead with `dismissal.lead` (ADR 0146). */
  VulnerabilityDismissed: { ...onVulnerability, dismissal: Dismissal },
  /** The user reopened a Dismissed one; the fold sets `reopenedByUser`. */
  VulnerabilityReopened: { ...onVulnerability, actor: Actor },
  /** `sweepId` no longer finds it and `checkFix` verified its fix. */
  VulnerabilityFixed: { ...onVulnerability, sweepId: SweepId },
  /**
   * `from` is the same flaw as `into`: `into` takes its credits, fingerprints, evidence,
   * locations, fixes and links, and keeps its status unless `reopens`.
   */
  VulnerabilitiesMerged: {
    workspaceId: WorkspaceId,
    from: VulnerabilityId,
    into: VulnerabilityId,
    /** `into` is Open again: `from` is Open, and the status rules let it reopen `into`. */
    reopens: Schema.Boolean,
    /** The session that merged them, or null when the user did. */
    sessionId: Schema.NullOr(SessionId),
    pairing: Schema.optionalKey(Schema.NullOr(SweepPairing)),
  },
};

/** The tags of `vulnerabilityEventFields`, for the store's stream and capability tables. */
export const VULNERABILITY_EVENT_TAGS = [
  "SweepStarted",
  "SweepFinished",
  "VulnerabilityRecorded",
  "VulnerabilityFound",
  "VulnerabilityUpdated",
  "VulnerabilityDismissalProposed",
  "VulnerabilityDismissed",
  "VulnerabilityReopened",
  "VulnerabilityFixed",
  "VulnerabilitiesMerged",
] as const satisfies ReadonlyArray<keyof typeof vulnerabilityEventFields>;

// ── RPCs ────────────────────────────────────────────────────────────────────

/** A refused change, as agents and Clients read it: what was wrong and what to do instead. */
export class VulnerabilityRefused extends Schema.TaggedError<VulnerabilityRefused>()(
  "VulnerabilityRefused",
  { code: Schema.String, message: Schema.String, fix: Schema.String }
) {}

/** A Workspace's Vulnerabilities (never a merged-away record) and its Sweeps, oldest first. */
export class VulnerabilityList extends Schema.Class<VulnerabilityList>("VulnerabilityList")({
  vulnerabilities: Schema.Array(Vulnerability),
  sweeps: Schema.Array(Sweep),
  /** One per record when the request gave `checkout` (ADR 0146); absent otherwise. */
  placements: Schema.optionalKey(Schema.Array(VulnerabilityPlacement)),
  /** `vulnerabilities.list` with `checkout`: pass it as `cursor` for the rest; null at the end. */
  next: Schema.optionalKey(Schema.NullOr(Schema.String)),
}) {}

/**
 * `vulnerabilities.watch`: the Workspace's list, then each record as it changes. A changed
 * Vulnerability with `mergedInto` set leaves the list.
 */
export const VulnerabilityFeedItem = Schema.TaggedUnion({
  Snapshot: {
    list: VulnerabilityList,
    /**
     * Set when the snapshot comes in several items (ADR 0146): part 0 replaces what the Client
     * holds, later parts add to it. Each item, with its placements and `books`, stays within
     * `VULNERABILITY_ITEM_BUDGET_BYTES`. Only with `checkout`.
     */
    part: Schema.optionalKey(SnapshotPart),
    /** The listing's first page, on part 0 of a watch that gave `checkout`. */
    books: Schema.optionalKey(VulnerabilityBooks),
  },
  Changed: {
    vulnerabilities: Schema.Array(Vulnerability),
    sweeps: Schema.Array(Sweep),
    /** The changed records' placements, on a watch that gave `checkout`. */
    placements: Schema.optionalKey(Schema.Array(VulnerabilityPlacement)),
    /** The books and Loops that appeared or changed state or counts: a delta, never the listing. */
    books: Schema.optionalKey(VulnerabilityBooks),
  },
});

export type VulnerabilityFeedItem = typeof VulnerabilityFeedItem.Type;

/** A read can be refused once it names a `checkout` (`E-CHECKOUT-UNKNOWN`, ADR 0146). */
const Errors = Schema.Union([VulnerabilityRefused, NotFound, Unsupported]);

const ChangeErrors = Schema.Union([VulnerabilityRefused, NotFound, Unsupported]);

const InWorkspace = { workspaceId: WorkspaceId, worktreeId: Schema.optionalKey(WorktreeId) };

/**
 * A read's books (ADR 0146). Without `checkout` the answer is as before it: `worktreeId`'s
 * book or the Workspace directory's, with no placements. With it, `worktreeId` is ignored.
 */
const Selected = { ...InWorkspace, checkout: Schema.optionalKey(VulnerabilityCheckout) };

/** `commandId` makes a retried change apply once. */
const Change = { commandId: CommandId, ...InWorkspace };

/** A change to one record, sent to its home book (`VulnerabilityPlacement.home`) as `book`. */
const ChangeInBook = { ...Change, book: Schema.optionalKey(VulnerabilityBookKey) };

/** The Workspace's books and Loops with their open counts, a page at a time (ADR 0146). */
export const ListVulnerabilityBooks = Rpc.make("vulnerabilities.books", {
  payload: { workspaceId: WorkspaceId, cursor: Schema.optionalKey(Schema.String) },
  success: VulnerabilityBooks,
  error: Errors,
});

export const ListVulnerabilities = Rpc.make("vulnerabilities.list", {
  payload: { ...Selected, cursor: Schema.optionalKey(Schema.String) },
  success: VulnerabilityList,
  error: Errors,
});

/** One Vulnerability; a merged-away id answers the record it was merged into. */
export const ReadVulnerability = Rpc.make("vulnerabilities.read", {
  payload: { ...Selected, vulnerabilityId: VulnerabilityId },
  success: Vulnerability,
  error: Errors,
});

export const WatchVulnerabilities = Rpc.make("vulnerabilities.watch", {
  payload: Selected,
  success: VulnerabilityFeedItem,
  error: Errors,
  stream: true,
});

/** Dismiss an Open Vulnerability: the user only, never an Extension or an agent. */
export const DismissVulnerability = Rpc.make("vulnerabilities.dismiss", {
  payload: {
    ...ChangeInBook,
    vulnerabilityId: VulnerabilityId,
    reason: DismissalReason,
    note: Schema.NullOr(Schema.String.check(Schema.isMaxLength(VULNERABILITY_LIMITS.text))),
  },
  success: Vulnerability,
  error: ChangeErrors,
});

/** Reopen a Dismissed Vulnerability. A Fixed one reopens only when a later Sweep finds it. */
export const ReopenVulnerability = Rpc.make("vulnerabilities.reopen", {
  payload: { ...ChangeInBook, vulnerabilityId: VulnerabilityId },
  success: Vulnerability,
  error: ChangeErrors,
});

/** Merge `from` into `into`, two records of one flaw; answers the merged record. */
export const MergeVulnerabilities = Rpc.make("vulnerabilities.merge", {
  payload: { ...Change, from: VulnerabilityId, into: VulnerabilityId },
  success: Vulnerability,
  error: ChangeErrors,
});

/** What an import did; `sweep` is the Sweep it was recorded as (ENG-1087). */
export class VulnerabilityImport extends Schema.Class<VulnerabilityImport>("VulnerabilityImport")({
  sweep: Sweep,
  /** The same report was imported before, as `sweep`: nothing changed. */
  alreadyImported: Schema.Boolean,
  /** New records. */
  recorded: Schema.Array(VulnerabilityId),
  /** Records the report found again, credited to `sweep`. */
  foundAgain: Schema.Array(VulnerabilityId),
  /** Dismissed from the report's suppressions. */
  dismissed: Schema.Array(VulnerabilityId),
  /** Results left out: not a failure, or without a location. */
  skipped: Schema.Int,
}) {}

/**
 * Import a SARIF 2.1.0 report or a Codex Security scan at `path` on the Host as a Sweep: the
 * user only. A path is a `.sarif`/`.json` file or a Codex Security scan directory.
 */
export const ImportVulnerabilities = Rpc.make("vulnerabilities.import", {
  payload: { ...Change, path: Line },
  success: VulnerabilityImport,
  error: ChangeErrors,
});

export class VulnerabilityRpcs extends RpcGroup.make(
  ListVulnerabilities,
  ReadVulnerability,
  WatchVulnerabilities,
  DismissVulnerability,
  ReopenVulnerability,
  MergeVulnerabilities,
  ImportVulnerabilities,
  ListVulnerabilityBooks
) {}

/** Every Vulnerability RPC: the SDK's Client leaves them out, as none is open to Extensions. */
export const VULNERABILITY_RPC_TAGS = [
  "vulnerabilities.list",
  "vulnerabilities.read",
  "vulnerabilities.watch",
  "vulnerabilities.dismiss",
  "vulnerabilities.reopen",
  "vulnerabilities.merge",
  "vulnerabilities.import",
  "vulnerabilities.books",
] as const satisfies ReadonlyArray<RpcGroup.Rpcs<typeof VulnerabilityRpcs>["_tag"]>;
