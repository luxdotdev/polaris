import { watchTriggered, type HostId, type SessionId, type TurnId } from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { decideSession } from "../../engine/session.ts";
import { EventStore, type CommitResult } from "../../store/EventStore.ts";
import { lastTurn, type ReadModel, type SessionRecord } from "../../store/model.ts";
import { ConstellationOwner } from "../runtime.ts";
import { serialInput } from "./boundary.ts";
import { ConstellationSessionEffects } from "./inputs.ts";
import { startedTurn } from "./turns.ts";

const interruptedWatch = (record: SessionRecord) => {
  const turn = lastTurn(record);

  return turn?.status === "interrupted" &&
    turn.finalWatchInterrupted === true &&
    turn.interruptRequestedAt == null &&
    record.pending.size === 0 &&
    watchTriggered(turn.trigger)
    ? { constellationId: turn.trigger.constellationId, sessionId: turn.sessionId, turnId: turn.id }
    : null;
};

/** Startup only indexes the durable interruption markers, including released Navigators. */
export const queuedWatchRecoveries = (model: ReadModel, owner: HostId) => {
  const queued = [];

  for (const record of model.sessions.values()) {
    const watch = interruptedWatch(record);

    if (watch !== null && model.constellations.get(watch.constellationId)?.graph.hostId === owner)
      queued.push(watch);
  }

  return Map.groupBy(queued, (watch) => watch.constellationId);
};

/** Only the writer of TurnStarted launches it, whether this is a new window or a Continue. */
export const launchWatch = Effect.fnUntraced(function* (commit: CommitResult, restart: boolean) {
  if (!Predicate.isTagged(commit, "Committed")) return;
  const turn = startedTurn(commit.envelopes.map((e) => e.event));

  if (turn === undefined) return;

  const prompt = restart
    ? `Navigator Watch Turn ${turn.id}: redelivered after a Daemon restart; ignore any work already done, and finish anything still outstanding.\n\n${turn.prompt}`
    : turn.prompt;

  // A redelivered Watch Turn continues; it attaches no fresh startup context (ENG-1278).
  yield* (yield* ConstellationSessionEffects).runTurn(
    turn,
    prompt,
    restart ? "continue" : "new-turn"
  );
});

export const resumeQueuedWatch = (sessionId: SessionId, turnId: TurnId) =>
  serialInput(
    sessionId,
    Effect.gen(function* () {
      const store = yield* EventStore;
      const owner = yield* ConstellationOwner;

      let held = false;

      const commit = yield* store.commit({
        commandId: null,
        decide: (model) => {
          const record = model.sessions.get(sessionId);
          const watch = record === undefined ? null : interruptedWatch(record);

          const graph =
            watch === null ? undefined : model.constellations.get(watch.constellationId)?.graph;

          held = graph?.state === "paused";

          return Effect.succeed(
            record !== undefined && watch?.turnId === turnId && graph?.hostId === owner && !held
              ? decideSession(record, { type: "turn.continue" }).events
              : []
          );
        },
      });

      yield* launchWatch(commit, true);

      return held;
    })
  );
