/**
 * The Constellation tab's rail, read for Mission Control: worker facts from the Host's sessions
 * and the leaf Tasks with the tab's own looks, so counts and words match the tab.
 */
import type { SessionEntry } from "../../../store/hostModel.ts";
import {
  buildRail,
  type ConstellationRecord,
  type ConstellationView,
  type Facts,
  NO_FACTS,
  plainFacts,
  type Rail,
  type RailOptions,
  type TaskRow,
} from "../../constellation/model/index.ts";

export type Sessions = ReadonlyMap<string, SessionEntry>;

export const NO_SESSIONS: Sessions = new Map();

/** Worker facts the Host's session summaries carry: the approval each worker waits on. */
export const factsFrom = (sessions: Sessions, now = Date.now()): Facts =>
  plainFacts({
    now,
    worker: (attempt) => {
      const since = sessions.get(attempt.sessionId)?.pendingApprovals[0]?.openedAt ?? null;

      return since === null ? NO_FACTS : { ...NO_FACTS, approvalSince: since };
    },
  });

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
): Rail => buildRail(recordOf(view), factsFrom(sessions), options);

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
