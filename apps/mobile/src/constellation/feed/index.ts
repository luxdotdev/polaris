import { type ConstellationStreamItem, type HarnessKind, TaskProjection } from "@polaris/protocol";
import { Match } from "effect";
import type { ConstellationSource } from "../model.ts";
import { type DigestLedger, foldLedger, ledgerFrom } from "./ledger.ts";

export interface LeadSession {
  readonly harness: HarnessKind;
  readonly model: string | null;
  readonly state: string;
  /** The lead's latest message to the user, and when it started. */
  readonly lastMessage: { readonly text: string; readonly at: string | null } | null;
}

type Patch = Partial<Pick<TaskProjection, "liveness" | "branchFetched">>;

type Patches = ReadonlyMap<string, Patch>;

const replay = (source: ConstellationSource, patches: Patches): ConstellationSource => {
  if (patches.size === 0) return source;

  const projections = source.projections.map((p) => {
    const patch = p.latestAttemptId === null ? undefined : patches.get(p.latestAttemptId);

    if (patch === undefined) return p;

    return new TaskProjection({
      taskId: p.taskId,
      state: p.state,
      latestAttemptId: p.latestAttemptId,
      blockedBy: p.blockedBy,
      children: p.children,
      gatePromoted: p.gatePromoted,
      stale: p.stale,
      branchFetched: patch.branchFetched ?? p.branchFetched,
      liveness: patch.liveness === undefined ? p.liveness : patch.liveness,
    });
  });

  return { ...source, projections };
};

export const withLiveness = (source: ConstellationSource, attemptId: string, patch: Patch) =>
  replay(source, new Map([[attemptId, patch]]));

interface FeedState {
  readonly source: ConstellationSource | null;
  readonly ledger: DigestLedger;
  readonly lead: LeadSession | null;
  readonly leadRequest: number;
  /** Reject Lead responses older than a handover, Snapshot or already applied response. */
  readonly leadFloor: number;
  /** A pending graph change, coalesced even while a read is running. */
  readonly dirty: boolean;
  /** A Snapshot invalidates a read but still occupies its slot until the response arrives. */
  readonly read: Patches | "superseded" | null;
  /** The last status read got no answer, so the graph is behind until a retry lands. */
  readonly behind: boolean;
}

export const initialFeed: FeedState = {
  source: null,
  ledger: { digests: [], notifications: new Map(), proposals: new Map() },
  lead: null,
  leadRequest: 0,
  leadFloor: 0,
  dirty: false,
  read: null,
  behind: false,
};

const patched = (state: FeedState, attemptId: string, patch: Patch): FeedState => {
  if (state.source === null) return state;
  const source = withLiveness(state.source, attemptId, patch);
  const { read } = state;

  if (read === null || read === "superseded") return { ...state, source };

  // Keep only the last value per field per Attempt, including Attempts first seen in this read.
  return {
    ...state,
    source,
    read: new Map(read).set(attemptId, { ...read.get(attemptId), ...patch }),
  };
};

const received = (state: FeedState, item: ConstellationStreamItem): FeedState =>
  Match.value(item).pipe(
    Match.tag("Snapshot", (s): FeedState => ({
      ...state,
      source: { constellation: s.constellation, projections: s.projections },
      ledger: ledgerFrom(s),
      lead: null,
      leadFloor: state.leadRequest + 1,
      dirty: true,
      read: state.read === null ? null : "superseded",
      behind: false,
    })),
    Match.tag("Event", ({ envelope }) => ({
      ...state,
      ledger: foldLedger(state.ledger, envelope.event, envelope.occurredAt),
      dirty: true,
    })),
    Match.tag("LivenessChanged", ({ attemptId, liveness }) =>
      patched(state, attemptId, { liveness })
    ),
    Match.tag("BranchFetched", ({ attemptId, branchFetched }) =>
      patched(state, attemptId, { branchFetched })
    ),
    Match.tag("Synchronized", () => state),
    Match.exhaustive
  );

const completed = (state: FeedState, source: ConstellationSource | null): FeedState => {
  const { read } = state;

  if (read === null) return state;

  if (source === null) return { ...state, read: null, dirty: true, behind: true };

  if (
    read === "superseded" ||
    (state.source !== null && source.constellation.revision < state.source.constellation.revision)
  ) {
    return { ...state, read: null, behind: false };
  }

  const handover = source.constellation.leadSessionId !== state.source?.constellation.leadSessionId;
  const leadRequest = state.leadRequest + 1;

  return {
    ...state,
    source: replay(source, read),
    read: null,
    behind: false,
    leadRequest,
    lead: handover ? null : state.lead,
    leadFloor: handover ? leadRequest : state.leadFloor,
  };
};

export type FeedAction =
  | { kind: "item"; item: ConstellationStreamItem }
  | { kind: "start" }
  | { kind: "status"; source: ConstellationSource | null }
  | { kind: "lead"; request: number; lead: LeadSession | null };

export const reduceFeed = (state: FeedState, action: FeedAction): FeedState => {
  switch (action.kind) {
    case "item":
      return received(state, action.item);
    case "start":
      return state.read === null && state.dirty
        ? { ...state, dirty: false, read: new Map() }
        : state;
    case "status":
      return completed(state, action.source);
    case "lead":
      return action.request < state.leadFloor
        ? state
        : { ...state, lead: action.lead, leadFloor: action.request };
  }
};
