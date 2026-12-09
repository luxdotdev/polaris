import {
  ConstellationEvent,
  type ConstellationId,
  type SessionId,
  type TurnId,
} from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { decideSession } from "../../engine/session.ts";
import { EventStore } from "../../store/EventStore.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { type WatchSteerPrefix, userQuestionKey } from "../../store/navigatorWatch.ts";
import { ConstellationSessionEffects } from "./inputs.ts";
import { watchRoute } from "./watch.ts";
import type { WatchMark } from "./watchTurn.ts";

/** The receipt itself, or a later graph event, cannot wake a refused steer. */
export const refusedSteerHeld = Effect.fnUntraced(function* (
  navigatorId: SessionId,
  after: number | null,
  upTo: number
) {
  if (after === null) return false;
  const store = yield* EventStore;
  const events = yield* store.readEvents({ sessionId: navigatorId, after, upTo });

  return events.length === 0;
});

interface SteerInput {
  readonly navigatorId: SessionId;
  readonly turnId: TurnId;
  readonly prefix: WatchSteerPrefix;
  readonly more: boolean;
  readonly text: string;
  readonly at: string;
  readonly snapshotSequence: number;
  readonly matches: (record: ConstellationRecord | undefined) => record is ConstellationRecord;
}

type WatchedEvent = Extract<ConstellationEvent, { _tag: "NavigatorWatched" }>;

const watched = ConstellationEvent.cases.NavigatorWatched;

type PageFields = Pick<WatchedEvent, "more">;

const prepare = Effect.fnUntraced(function* (record: ConstellationRecord, input: SteerInput) {
  const store = yield* EventStore;
  const { navigatorId, turnId, prefix, at, matches } = input;
  const page: PageFields = {};

  if (input.more) page.more = true;

  const result = yield* store.commit({
    commandId: null,
    decide: (model) => {
      const fresh = model.constellations.get(record.graph.id);
      const session = model.sessions.get(navigatorId);
      const working = session?.turns.find((turn) => turn.status === "working");

      if (
        !matches(fresh) ||
        fresh.watch?.steer !== null ||
        session === undefined ||
        working?.id !== turnId ||
        watchRoute(session, true) !== "steer"
      )
        return Effect.succeed([]);

      const decision = decideSession(session, {
        type: "turn.steer",
        canSteer: true,
        takesAttachments: true,
      });

      return Effect.succeed(
        decision.rejection === null
          ? [
              watched.make({
                constellationId: fresh.graph.id,
                revision: fresh.graph.revision + 1,
                navigatorSessionId: navigatorId,
                turnId,
                leadTurnIds: prefix.turnEnds.map(({ turnId }) => turnId),
                steered: true,
                at,
                phase: "prepared",
                prefix,
                ...page,
              }),
            ]
          : []
      );
    },
  });

  return Predicate.isTagged(result, "Committed")
    ? result.envelopes.map(({ event }) => event).find(ConstellationEvent.guards.NavigatorWatched)
    : undefined;
});

interface SteerReceiptDetails {
  at?: NonNullable<WatchedEvent["at"]>;
  phase?: "refused" | "recovered";
  refusedAfterSequence?: number;
}

const settle = Effect.fnUntraced(function* (
  intent: WatchedEvent,
  phase?: SteerReceiptDetails["phase"]
) {
  const store = yield* EventStore;
  const { constellationId, navigatorSessionId, turnId, leadTurnIds } = intent;

  return yield* store.commit({
    commandId: null,
    decide: (model) => {
      const fresh = model.constellations.get(constellationId);

      if (fresh?.watch?.steer?.event.revision !== intent.revision) return Effect.succeed([]);

      const details: SteerReceiptDetails = {};

      if (intent.at !== undefined) details.at = intent.at;

      if (phase !== undefined) details.phase = phase;

      if (phase === "refused") details.refusedAfterSequence = model.sequence;

      return Effect.succeed([
        watched.make({
          constellationId,
          revision: fresh.graph.revision + 1,
          navigatorSessionId,
          turnId,
          leadTurnIds,
          steered: true,
          preparedRevision: intent.revision,
          ...details,
        }),
      ]);
    },
  });
});

const deliveryId = (id: ConstellationId, revision: number) => `${id}:${revision}`;

/** Only a Watch Turn redelivers uncertain wake items; it cannot retry the old Harness steer. */
export const recoverAmbiguousSteer = Effect.fnUntraced(function* (id: ConstellationId) {
  const store = yield* EventStore;
  const intent = (yield* store.model).constellations.get(id)?.watch?.steer?.event;

  if (intent !== undefined) yield* settle(intent, "recovered");
});

export const recoveryPrefix = (record: ConstellationRecord) => {
  const watch = record.watch;
  const recovery = watch?.recoveredSteer;

  if (watch === null || recovery == null) return undefined;

  const turnIds = new Set(
    [...recovery.turns].flatMap(([id, ended]) => (watch.pending.get(id) === ended ? [id] : []))
  );

  const signalRevisions = new Set(
    recovery.signalRevisions.filter((revision) => watch.signals.has(revision))
  );

  const keys = new Set(recovery.questionKeys);

  const questionKeys = new Set(
    record.graph.openQuestions.flatMap(({ attemptId, question }) => {
      const key = userQuestionKey(attemptId, question.id);

      return keys.has(key) && watch.asked.has(key) ? [key] : [];
    })
  );

  if (turnIds.size === 0 && signalRevisions.size === 0 && questionKeys.size === 0) return undefined;

  return { revision: recovery.revision, turnIds, signalRevisions, questionKeys };
};

export const deliverSteer = Effect.fnUntraced(function* (
  record: ConstellationRecord,
  input: SteerInput
) {
  const effects = yield* ConstellationSessionEffects;
  const intent = yield* prepare(record, input);

  if (intent === undefined) return null;

  const text = `Navigator delivery ${deliveryId(intent.constellationId, intent.revision)}.\n\n${input.text}`;
  const accepted = yield* effects.steer(input.navigatorId, text, input.turnId);
  const receipt = yield* settle(intent, accepted ? undefined : "refused");

  return accepted && Predicate.isTagged(receipt, "Committed") && receipt.envelopes.length > 0
    ? ({
        revision: input.prefix.snapshotRevision,
        sequence: input.snapshotSequence,
      } satisfies WatchMark)
    : null;
});
