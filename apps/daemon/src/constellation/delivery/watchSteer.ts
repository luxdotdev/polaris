import {
  Constellation,
  ConstellationEvent,
  type ConstellationId,
  LEAD_QUESTION_ATTEMPT_ID,
  type SessionId,
  type TurnId,
} from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { decideSession } from "../../engine/session.ts";
import { EventStore } from "../../store/EventStore.ts";
import { questionKey, type ConstellationRecord } from "../../store/constellation.ts";
import { type WatchSteerPrefix, userQuestionKey } from "../../store/navigatorWatch.ts";
import { graphData } from "../data.ts";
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
  readonly text: string;
  readonly at: string;
  readonly snapshotSequence: number;
  readonly matches: (record: ConstellationRecord | undefined) => record is ConstellationRecord;
}

type WatchedEvent = Extract<ConstellationEvent, { _tag: "NavigatorWatched" }>;

const watched = ConstellationEvent.cases.NavigatorWatched;

const prepare = Effect.fnUntraced(function* (record: ConstellationRecord, input: SteerInput) {
  const store = yield* EventStore;
  const { navigatorId, turnId, prefix, at, matches } = input;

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

const describeQuestion = (
  record: ConstellationRecord,
  { attemptId, question }: ConstellationRecord["graph"]["openQuestions"][number]
) => ({
  question,
  task:
    attemptId === LEAD_QUESTION_ATTEMPT_ID
      ? "@lead"
      : (record.graph.attempts.find(({ id }) => id === attemptId)?.taskId ?? attemptId),
  escalated: record.questions.get(questionKey(attemptId, question.id))?.escalated === true,
});

export const recoveryPrefix = (record: ConstellationRecord) => {
  const watch = record.watch;
  const recovery = watch?.recoveredSteer;

  if (watch === null || recovery == null) return undefined;

  const turnIds = new Set(
    [...recovery.turns].flatMap(([id, ended]) => (watch.pending.get(id) === ended ? [id] : []))
  );

  const signalRevisions = new Set(recovery.signalRevisions);
  const signals = [...watch.signals].filter(([revision]) => signalRevisions.has(revision));
  const keys = new Set(recovery.questionKeys);

  const inRecovery = ({ attemptId, question }: (typeof record.graph.openQuestions)[number]) =>
    keys.has(userQuestionKey(attemptId, question.id));

  const questions = record.graph.openQuestions.filter(inRecovery);

  if (turnIds.size === 0 && signals.length === 0 && questions.length === 0) return undefined;

  return {
    revision: recovery.revision,
    turnIds,
    signalRevisions,
    signals: signals.map(([, signal]) => signal),
    questionKeys: keys,
    questions: questions.map((question) => describeQuestion(record, question)),
    remainingSignals: [...watch.signals].flatMap(([revision, signal]) =>
      signalRevisions.has(revision) ? [] : [signal]
    ),
    remainingRecord: {
      ...record,
      graph: new Constellation({
        ...graphData(record.graph),
        openQuestions: record.graph.openQuestions.filter((question) => !inRecovery(question)),
      }),
    },
  };
};

const showText = (text: string) => (text.length <= 4000 ? text : `${text.slice(0, 4000)}…`);

export const recoveredWatchPrompt = (
  id: ConstellationId,
  recovery: NonNullable<ReturnType<typeof recoveryPrefix>>,
  lastMessage: (id: TurnId) => string | undefined,
  suffix: string
) =>
  [
    `Navigator delivery ${deliveryId(id, recovery.revision)}: redelivered after a Daemon restart; ignore if already seen.`,
    ...recovery.signals.map(({ cause, text }) =>
      text === undefined ? `- ${cause}` : `- ${cause}: ${showText(text)}`
    ),
    ...recovery.questions.map(
      ({ question, task, escalated }) =>
        `- ${task} asks (questionId ${question.id}${question.blocking ? ", blocking" : ""}${escalated ? ", escalated: only the user answers" : ""}): ${showText(question.text)}`
    ),
    ...[...recovery.turnIds].map(
      (turn) =>
        `- Lead reply (${turn}): ${showText(lastMessage(turn) ?? "The Lead ended without a message.")}`
    ),
    "",
    "New items and current status (not covered by the restart marker):",
    suffix,
  ].join("\n");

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
