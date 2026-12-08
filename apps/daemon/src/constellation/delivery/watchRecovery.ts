import { watchTriggered, type SessionId } from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { decideSession } from "../../engine/session.ts";
import { EventStore } from "../../store/EventStore.ts";
import { lastTurn, type SessionRecord } from "../../store/model.ts";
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
    ? turn.trigger
    : null;
};

const recoverWatch = Effect.fnUntraced(function* (id: SessionId) {
  const store = yield* EventStore;
  const effects = yield* ConstellationSessionEffects;
  const owner = yield* ConstellationOwner;

  const commit = yield* store.commit({
    commandId: null,
    decide: (model) => {
      const record = model.sessions.get(id);
      const watch = record === undefined ? null : interruptedWatch(record);

      return Effect.succeed(
        record !== undefined &&
          watch !== null &&
          model.constellations.get(watch.constellationId)?.graph.hostId === owner
          ? decideSession(record, { type: "turn.continue" }).events
          : []
      );
    },
  });

  if (!Predicate.isTagged(commit, "Committed")) return;
  const resumed = startedTurn(commit.envelopes.map((e) => e.event));

  if (resumed !== undefined)
    yield* effects.runTurn(
      resumed,
      `Navigator Watch Turn ${resumed.id}: redelivered after a Daemon restart; ignore any work already done, and finish anything still outstanding.\n\n${resumed.prompt}`
    );
});

/** Startup resumes Watch Turns cut by the Daemon, not user-stopped Turns. */
export const recoverWatches = Effect.fnUntraced(function* () {
  const store = yield* EventStore;

  for (const record of (yield* store.model).sessions.values()) {
    if (interruptedWatch(record) === null) continue;
    const id = record.session.id;
    yield* serialInput(id, recoverWatch(id));
  }
});
