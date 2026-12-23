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
import { sameLeadEnd, userQuestionKey } from "../../store/navigatorWatch.ts";
import type { WorkerText } from "../statusPrivacy.ts";
import { ConstellationSessionEffects } from "./inputs.ts";
import { withholdTransfer } from "./privateResults.ts";
import { watchRoute } from "./watch.ts";
import { renderWatchPage, type WatchPage } from "./watchPage.ts";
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
  /** The page as its authors admit it for this recipient; rendered inside the writer. */
  readonly render: (allow: WorkerText) => WatchPage;
  readonly at: string;
  readonly snapshotSequence: number;
  readonly matches: (record: ConstellationRecord | undefined) => record is ConstellationRecord;
}

type WatchedEvent = Extract<ConstellationEvent, { _tag: "NavigatorWatched" }>;

const watched = ConstellationEvent.cases.NavigatorWatched;

interface PageFields {
  more?: true;
}

const prepare = Effect.fnUntraced(function* (record: ConstellationRecord, input: SteerInput) {
  const store = yield* EventStore;
  const { navigatorId, turnId, at, matches } = input;
  let text: string | undefined;

  const result = yield* store.commit({
    commandId: null,
    decide: (model, protect = withholdTransfer) =>
      Effect.gen(function* () {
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
          return [];

        const decision = decideSession(session, {
          type: "turn.steer",
          canSteer: true,
          takesAttachments: true,
        });

        if (decision.rejection !== null) return [];
        // The steered page is the one its authors admitted for the Navigator (ENG-1278).
        const page = yield* renderWatchPage(navigatorId, protect, input.render);
        const fields: PageFields = {};

        if (page.more) fields.more = true;
        text = page.prompt;

        return [
          watched.make({
            constellationId: fresh.graph.id,
            revision: fresh.graph.revision + 1,
            navigatorSessionId: navigatorId,
            turnId,
            leadTurnIds: page.prefix.turnEnds.map(({ turnId }) => turnId),
            steered: true,
            at,
            phase: "prepared",
            prefix: page.prefix,
            ...fields,
          }),
        ];
      }),
  });

  const intent = Predicate.isTagged(result, "Committed")
    ? result.envelopes.map(({ event }) => event).find(ConstellationEvent.guards.NavigatorWatched)
    : undefined;

  return intent === undefined || text === undefined ? undefined : { intent, text };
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
    [...recovery.turns].flatMap(([id, ended]) =>
      sameLeadEnd(ended, watch.pending.get(id)) ? [id] : []
    )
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
  const prepared = yield* prepare(record, input);

  if (prepared === undefined) return null;
  const { intent } = prepared;

  const text = `Navigator delivery ${deliveryId(intent.constellationId, intent.revision)}.\n\n${prepared.text}`;
  const accepted = yield* effects.steer(input.navigatorId, text, input.turnId);
  const receipt = yield* settle(intent, accepted ? undefined : "refused");

  return accepted && Predicate.isTagged(receipt, "Committed") && receipt.envelopes.length > 0
    ? ({
        revision: record.graph.revision,
        sequence: input.snapshotSequence,
      } satisfies WatchMark)
    : null;
});
