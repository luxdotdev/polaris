import { finalWatchTriggered, type SessionId } from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { decideSession } from "../../engine/session.ts";
import { EventStore } from "../../store/EventStore.ts";
import { lastTurn, type SessionRecord } from "../../store/model.ts";
import { ConstellationOwner } from "../runtime.ts";
import { serialInput } from "./boundary.ts";
import { ConstellationSessionEffects } from "./inputs.ts";
import { startedTurn } from "./turns.ts";

const interruptedFinal = (record: SessionRecord) => {
  const turn = lastTurn(record);

  return turn?.status === "interrupted" &&
    turn.finalWatchInterrupted === true &&
    turn.interruptRequestedAt == null &&
    record.pending.size === 0 &&
    finalWatchTriggered(turn.trigger)
    ? { turnId: turn.id, constellationId: turn.trigger.constellationId }
    : null;
};

const recoverFinal = Effect.fnUntraced(function* (id: SessionId) {
  const store = yield* EventStore;
  const effects = yield* ConstellationSessionEffects;
  const owner = yield* ConstellationOwner;

  const commit = yield* store.commit({
    commandId: null,
    decide: (model) => {
      const record = model.sessions.get(id);
      const final = record === undefined ? null : interruptedFinal(record);

      return Effect.succeed(
        record !== undefined &&
          final !== null &&
          model.constellations.get(final.constellationId)?.graph.hostId === owner
          ? decideSession(record, { type: "turn.continue" }).events
          : []
      );
    },
  });

  if (!Predicate.isTagged(commit, "Committed")) return;
  const resumed = startedTurn(commit.envelopes.map((e) => e.event));

  if (resumed !== undefined) yield* effects.runTurn(resumed, resumed.prompt);
});

/** Startup resumes only final Watches cut by the Daemon, not a user-stopped Turn. */
export const recoverFinalWatches = Effect.fnUntraced(function* () {
  const store = yield* EventStore;

  for (const record of (yield* store.model).sessions.values()) {
    if (interruptedFinal(record) === null) continue;
    const id = record.session.id;
    yield* serialInput(id, recoverFinal(id));
  }
});
