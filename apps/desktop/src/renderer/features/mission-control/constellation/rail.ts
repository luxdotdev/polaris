/**
 * The Constellation tab's rail, read for Mission Control: worker facts from the Host's sessions
 * and the Daemon's liveness, as the tab reads them, so counts and words match the tab.
 */
import type { SessionEntry } from "../../../store/hostModel.ts";
import { contextPercentOf, observedOver, sessionFactsOf } from "../../constellation/liveFacts.ts";
import {
  buildRail,
  type ConstellationRecord,
  type ConstellationView,
  type Facts,
  NO_FACTS,
  plainFacts,
  type ProjectionData,
  type Rail,
  type RailOptions,
  type TaskRow,
} from "../../constellation/model/index.ts";

export type Sessions = ReadonlyMap<string, SessionEntry>;

export const NO_SESSIONS: Sessions = new Map();

/**
 * Worker facts the Host's session summaries and the Daemon's liveness carry; what only an open
 * feed or another Host knows (activity, slots, remote Hosts) stays unknown.
 */
export const factsFrom = (
  sessions: Sessions,
  now = Date.now(),
  view: Pick<ConstellationView, "constellation" | "projections"> | null = null
): Facts => {
  const observed = new Map<string, ProjectionData["liveness"]>(
    (view?.projections ?? []).flatMap((p) =>
      p.latestAttemptId === null ? [] : [[p.latestAttemptId, p.liveness] as const]
    )
  );

  const lead = view === null ? undefined : sessions.get(view.constellation.leadSessionId)?.session;

  return plainFacts({
    now,
    worker: (attempt) =>
      observedOver(
        { ...NO_FACTS, ...sessionFactsOf(attempt, sessions.get(attempt.sessionId)) },
        observed.get(attempt.id) ?? null
      ),
    lead: {
      harness: lead?.harness ?? null,
      model: lead?.model ?? null,
      contextPercent: contextPercentOf(lead ?? null),
    },
  });
};

/** A view as the rail reads it; a full record passes through with its handovers and proposals. */
export const recordOf = (view: ConstellationView | ConstellationRecord): ConstellationRecord =>
  "sequence" in view
    ? view
    : {
        ...view,
        sequence: 0,
        proposals: [],
        handovers: [],
        digests: [],
        notifications: new Map(),
        progress: new Map(),
        messages: [],
      };

const EMPTY_OPTIONS: RailOptions = { folds: new Map(), filter: "all", query: "" };

export const railOf = (
  view: ConstellationView,
  sessions: Sessions,
  options: RailOptions = EMPTY_OPTIONS
): Rail => buildRail(recordOf(view), factsFrom(sessions, Date.now(), view), options);

/** Leaf Tasks that count: canceled ones are out, as on the tab's strip. */
export const countedTasks = (rail: Rail): ReadonlyArray<TaskRow> =>
  rail.tasks.filter((row) => row.projection.state !== "canceled");

/** What a needs-you worker asks of the user, nested under its Lead; null for anything else. */
export const askOf = (row: TaskRow): "asks" | "handed" | null => {
  const kind = row.look.attention?.kind;

  if (kind === "approval" || kind === "question") return "asks";

  return kind === "handed" ? "handed" : null;
};

/** Needs you's order (spec §5): approvals, then questions, then handed-up Claims, then the rest. */
export const attentionRank = (row: TaskRow): number => {
  switch (row.look.attention?.kind) {
    case "approval":
      return 0;
    case "question":
      return 1;
    case "handed":
      return 2;
    default:
      return 3;
  }
};
