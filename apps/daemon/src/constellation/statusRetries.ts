import { type Attempt, type AttemptId, type HostId, type Turn, TurnItem } from "@polaris/protocol";
import { Effect } from "effect";
import { FX_PROVIDER_RETRY_ID } from "../harness/acp/fxPromptRetry.ts";
import type { ConstellationRecord } from "../store/constellation.ts";
import type { EventStore } from "../store/EventStore.ts";
import type { ReadModel, SessionRecord } from "../store/model.ts";
import { latestAttempt } from "./projections.ts";
import { statusScope, type StatusView } from "./statusView.ts";

const belongsTo = (attempt: Attempt, turn: Turn) =>
  turn.startedAt >= attempt.startedAt &&
  (attempt.endedAt == null || turn.startedAt <= attempt.endedAt);

const attemptTurns = (store: EventStore["Service"], attempt: Attempt, session: SessionRecord) => {
  const first = session.turns[0];
  const hasOlder = first !== undefined && first.index > 0 && first.startedAt >= attempt.startedAt;

  const turns = hasOlder
    ? store.readTurns({ sessionId: attempt.sessionId, beforeIndex: null, limit: null })
    : Effect.succeed(session.turns);

  return Effect.map(turns, (all) => ({
    id: attempt.id,
    turnIds: all.filter((turn) => belongsTo(attempt, turn)).map((turn) => turn.id),
  }));
};

/** Count durable retry items only for the visible local fx Attempts that status will show. */
export const statusRetries = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  model: ReadModel,
  record: ConstellationRecord,
  hostId: HostId,
  view: StatusView
) {
  const scope = statusScope(record, view);

  const visible = record.graph.tasks.flatMap((task) => {
    if (scope?.shown(task.id) === false || view.held?.tasks.has(task.id) === true) return [];
    const attempt = latestAttempt(record.graph, task.id);

    if (attempt?.hostId !== hostId) return [];
    const session = model.sessions.get(attempt.sessionId);

    return session?.session.harness === "fx" ? [{ attempt, session }] : [];
  });

  const counts = new Map<AttemptId, number>();

  if (visible.length === 0) return counts;

  const attempts = yield* Effect.forEach(visible, ({ attempt, session }) =>
    attemptTurns(store, attempt, session)
  );

  const items = yield* store.readTurnItems({
    turnIds: attempts.flatMap((attempt) => attempt.turnIds),
    upTo: model.sequence,
  });

  for (const { id, turnIds } of attempts) {
    let count = 0;

    for (const turnId of turnIds)
      count += (items.get(turnId) ?? []).filter(
        (item) => TurnItem.guards.Error(item) && item.id.startsWith(FX_PROVIDER_RETRY_ID)
      ).length;

    if (count > 0) counts.set(id, count);
  }

  return counts;
});
