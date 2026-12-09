/**
 * A Constellation in Mission Control's list: one row for its Lead, with only the workers that
 * need the user nested under it (ENG-586). Workers are never rows of their own.
 */
import type { ConstellationView } from "../../constellation/model/index.ts";
import { workerSessionsOf } from "../../constellation/model/workers.ts";
import type { LeadItem, NeedsYouWorker } from "../model/types.ts";
import { askOf, attentionRank, countedTasks, railOf, type Sessions } from "./rail.ts";

const LIVE = new Set(["working", "blocked", "review"]);

export const leadItemId = (hostKey: string, view: ConstellationView) =>
  `lead:${hostKey}:${view.constellation.id}`;

/** The Lead's row; null once the Constellation is archived. */
export const leadItem = (
  hostKey: string,
  view: ConstellationView,
  sessions: Sessions
): LeadItem | null => {
  const c = view.constellation;

  if (c.state === "archived") return null;
  const rows = countedTasks(railOf(view, sessions));

  const live = new Set(
    rows.flatMap((r) =>
      r.attempt !== null && LIVE.has(r.projection.state) && r.attempt.sessionId !== c.leadSessionId
        ? [r.attempt.sessionId]
        : []
    )
  );

  const needsYou = rows
    .flatMap((row) => {
      const ask = askOf(row);

      // Gates are the Lead's own Attempts: the Lead never nests under itself.
      return ask === null ||
        row.attempt === null ||
        row.task.kind === "gate" ||
        row.attempt.sessionId === c.leadSessionId
        ? []
        : [{ row, ask, sessionId: row.attempt.sessionId }];
    })
    .toSorted((a, b) => attentionRank(a.row) - attentionRank(b.row))
    .map(({ row, ask, sessionId }): NeedsYouWorker => ({
      sessionId,
      taskId: row.task.id,
      title: row.task.title,
      ask,
    }));

  const leadTitle = sessions.get(c.leadSessionId)?.session.title ?? "";

  return {
    kind: "lead",
    id: leadItemId(hostKey, view),
    title: c.name,
    aliases: [leadTitle, "lead"].filter((a) => a !== ""),
    hostKey,
    sessionId: c.leadSessionId,
    constellationId: c.id,
    workers: live.size,
    accepted: rows.filter((r) => r.projection.state === "done").length,
    total: rows.length,
    needsYou,
  };
};

/** Sessions that are a Constellation's workers: never their own rows, nor counted in Working. */
export const workerSessionIds = (views: ReadonlyArray<ConstellationView>): ReadonlySet<string> =>
  workerSessionsOf(views);
