import type {
  Actor,
  Attempt,
  CheckedCode,
  ConstellationCommand,
  HostId,
  SessionId,
  SweepId,
  ToolCallReference,
  TurnId,
  TurnItem,
} from "@polaris/protocol";

/** Supplied by the authenticated connection or session MCP binding, never by command arguments. */
export type ConstellationBinding =
  /** `actor`: a Teammate acting as the user through a Share (the gate scoped the request). */
  | { readonly kind: "user"; readonly actor?: Actor }
  | { readonly kind: "session"; readonly sessionId: SessionId };

export interface ClaimProbe {
  readonly dirtyPaths: ReadonlyArray<string>;
  readonly branch: string;
  readonly head: string;
}

export interface RecordedCheck {
  readonly reference: ToolCallReference;
  readonly item: TurnItem;
  /** The code it ran on beside the code reviewed (`constellation/receipts/code.ts`). */
  readonly code?: CheckedCode;
}

/** All external observations needed by the pure graph decider. */
export interface ConstellationContext {
  readonly binding: ConstellationBinding;
  readonly hostId: HostId;
  readonly now: string;
  readonly attempts: ReadonlyArray<Attempt>;
  readonly handoverDeferred?: boolean;
  readonly newLeadSessionId: SessionId | null;
  /** The Lead checkout's branch, read when a Plan starts the graph. */
  readonly leadBranch?: string | undefined;
  /** What a retarget read from git: the branch and checkout to record (ADR 0099). */
  readonly leadTarget?:
    | {
        readonly branch: string;
        readonly checkout: string | null;
        readonly unmerged: ReadonlyArray<import("@polaris/protocol").TaskId>;
      }
    | undefined;
  readonly claimProbe: ClaimProbe | null;
  /** The Sweep a claiming pair's session left running for its worker Task (ENG-1104). */
  readonly unfinishedSweep?: SweepId | undefined;
  readonly recordedChecks: ReadonlyArray<RecordedCheck>;
  /** What Accept's merge found, recorded on the accepted Attempt (ENG-276). */
  readonly mergeFindings?: ReadonlyArray<import("@polaris/protocol").ConstellationFinding>;
  /**
   * What merging an approved Claim under the Inspector's Accept grant did: `refusal` is the
   * merge's own, as a Lead Accept would hear it. Null or absent when nothing was merged.
   */
  readonly inspectorMerge?: { readonly refusal: string | null } | null;
  readonly offlineSessionIds: ReadonlySet<SessionId>;
  readonly commanded: boolean;
  readonly defaults: import("@polaris/protocol").ConstellationSettings;
  readonly resourceHolders: ReadonlyArray<{
    readonly hostId: HostId;
    readonly name: string;
    readonly holders: number;
  }>;
  /** The attached Navigator's Session State, which routes a question to the user (ADR 0124). */
  readonly navigatorState?: import("@polaris/protocol").SessionState | undefined;
  /** The Turn in flight for the current Lead when a Lead question commits. */
  readonly leadTurnId?: TurnId | undefined;
  /** Active worker sessions across all other Constellations on this Host. */
  readonly occupiedSessions: ReadonlySet<SessionId>;
}

export type GraphCommand<Tag extends ConstellationCommand["_tag"]> = Extract<
  ConstellationCommand,
  { _tag: Tag }
>;
