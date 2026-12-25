/**
 * What the Vulnerabilities decider is asked, and by whom (ADR 0123). The entry point names
 * the caller: an RPC is the user, an MCP tool is the calling Agent Session; it is never input.
 */
import type {
  Actor,
  DismissalReason,
  LeadActor,
  HarnessKind,
  ModelId,
  RiskFindingId,
  RiskSummaryId,
  SessionId,
  SweepCoverage,
  SweepId,
  VulnerabilityDraft,
  VulnerabilityEvidence,
  VulnerabilityId,
  VulnerabilityLink,
} from "@polaris/protocol";
import { Data } from "effect";
import type { ImportedReport } from "./import/report.ts";

/**
 * A Lead seat the Daemon binds a session to (ADR 0146): who it is now, and the Sweeps the
 * Daemon attributes to that Constellation by its own stamps.
 */
export interface LeadSeat {
  readonly lead: LeadActor;
  readonly sweeps: ReadonlySet<SweepId>;
}

export type VulnerabilityCaller = Data.TaggedEnum<{
  /** A Client of the user's, past the user gate. */
  User: { readonly actor: Actor };
  /** An Agent Session, with the Harness and Model it runs on now. */
  Agent: {
    readonly sessionId: SessionId;
    readonly harness: HarnessKind;
    readonly model: ModelId | null;
  };
  /**
   * A Constellation's Lead (ADR 0146): the seats the commit bound the calling session to
   * (`leadOf`), never input. It dismisses its own Constellations' records or agrees with
   * their pre-existing labels, nothing else.
   */
  Lead: { readonly seats: ReadonlyArray<LeadSeat> };
  /** The Daemon's own modules (the Reviewer linking a Risk Finding). */
  Daemon: Record<never, never>;
}>;

export const VulnerabilityCaller = Data.taggedEnum<VulnerabilityCaller>();

export type VulnerabilityCommand = Data.TaggedEnum<{
  StartSweep: { readonly scope: string };
  /** `known` names a recorded one this Sweep found again; else `fingerprints` decide. */
  Record: {
    readonly draft: VulnerabilityDraft;
    readonly fingerprints: ReadonlyArray<string>;
    readonly known: VulnerabilityId | null;
  };
  Update: {
    readonly vulnerabilityId: VulnerabilityId;
    readonly evidence: VulnerabilityEvidence | null;
    readonly suggestedFix: string | null;
    /** The calling session fixed it; the decider stamps its Harness and Model. */
    readonly fix: { readonly commit: string | null; readonly note: string | null } | null;
    readonly proposeDismissal: { readonly reason: DismissalReason; readonly note: string } | null;
    readonly links: ReadonlyArray<VulnerabilityLink>;
  };
  FinishSweep: {
    readonly coverage: SweepCoverage;
    readonly noLongerFinds: ReadonlyArray<VulnerabilityId>;
  };
  Dismiss: {
    readonly vulnerabilityId: VulnerabilityId;
    readonly reason: DismissalReason;
    readonly note: string | null;
  };
  /** A Lead agrees the record is pre-existing (ADR 0129): it stays Open and leaves its count. */
  AgreePreExisting: { readonly vulnerabilityId: VulnerabilityId; readonly note: string };
  Reopen: { readonly vulnerabilityId: VulnerabilityId };
  /** `from` is the same flaw as `into`. */
  Merge: { readonly from: VulnerabilityId; readonly into: VulnerabilityId };
  /** A scanner's report, read and parsed whole, as one finished Sweep (ENG-1087). */
  Import: { readonly report: ImportedReport };
  /** The Finding is on a change that fixes the Vulnerability: it takes its Severity. */
  LinkFinding: {
    readonly vulnerabilityId: VulnerabilityId;
    readonly summaryId: RiskSummaryId;
    readonly findingId: RiskFindingId;
  };
}>;

export const VulnerabilityCommand = Data.taggedEnum<VulnerabilityCommand>();

export type LeadCommand = Extract<
  VulnerabilityCommand,
  { readonly _tag: "Dismiss" | "AgreePreExisting" }
>;

/** The commands a Lead gives in its own name, decided across the Workspace's books (ADR 0146). */
export const isLeadCommand = (command: VulnerabilityCommand): command is LeadCommand =>
  VulnerabilityCommand.$is("Dismiss")(command) ||
  VulnerabilityCommand.$is("AgreePreExisting")(command);
