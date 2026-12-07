/** Delivers the Navigator's window: one Watch Turn, or a steer into its live Turn (ADR 0124). */
import {
  ConstellationEvent,
  type ConstellationId,
  DomainEvent,
  NotificationItem,
  type SessionId,
  type TurnId,
  TurnItem,
  TurnTrigger,
} from "@polaris/protocol";
import { Clock, Effect, Predicate } from "effect";
import { decideSession } from "../../engine/session.ts";
import { EventStore } from "../../store/EventStore.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { userQuestionKey } from "../../store/navigatorWatch.ts";
import { ConstellationOwner } from "../runtime.ts";
import { statusSince } from "../status.ts";
import { serialInput } from "./boundary.ts";
import { ConstellationSessionEffects } from "./inputs.ts";
import { newTurn, startedTurn } from "./turns.ts";
import { watchPending, watchPrompt, watchRoute, watchWindow } from "./watch.ts";
import {
  deliverSteer,
  recoverAmbiguousSteer,
  recoveredWatchPrompt,
  recoveryPrefix,
  refusedSteerHeld,
} from "./watchSteer.ts";

/** Where the last watch left the log, so the next one reads only the events after it. */
export interface WatchMark {
  readonly revision: number;
  readonly sequence: number;
}

/** The ended Lead Turn's final message, as the handover summary reads a Turn's items. */
const lastMessage = (items: ReadonlyArray<TurnItem> | undefined) =>
  items?.findLast(TurnItem.guards.AssistantMessage)?.text;

const recipient = (record: ConstellationRecord) =>
  record.graph.navigatorSessionId ?? record.watch?.final?.sessionId;

const redeliveredText = (
  event: DomainEvent,
  recovery: NonNullable<ReturnType<typeof recoveryPrefix>>
) => {
  if (DomainEvent.guards.OperatorMessageSent(event))
    return recovery.signalRevisions.has(event.revision);

  if (!DomainEvent.guards.NotificationQueued(event)) return false;
  const { item } = event.notification;

  return (
    NotificationItem.guards.Question(item) &&
    recovery.questionKeys.has(userQuestionKey(item.attemptId, item.question.id))
  );
};

const capture = Effect.fnUntraced(function* (
  id: ConstellationId,
  navigatorId: SessionId,
  mark: WatchMark | undefined
) {
  const store = yield* EventStore;
  const effects = yield* ConstellationSessionEffects;
  const model = yield* store.model;
  const record = model.constellations.get(id);

  if (record?.watch == null || recipient(record) !== navigatorId) return null;
  const state = record.watch;
  const currentTime = yield* Clock.currentTimeMillis;
  const deadline = watchWindow(record);

  if (deadline === null || deadline > currentTime) return null;
  const pending = watchPending(record);
  const final = pending.final !== null;
  const recovery = recoveryPrefix(record);
  const canSteer = !final && recovery === undefined && (yield* effects.canSteer(navigatorId));

  // A held window leaves the digest unread until a Session event refreshes it.
  if (watchRoute(model.sessions.get(navigatorId), canSteer, final) === null) return null;

  if (!final && (yield* refusedSteerHeld(navigatorId, state.refusedAfterSequence, model.sequence)))
    return null;

  const since = state.revision;

  const events = yield* store.readConstellationEvents({
    constellationId: id,
    after: mark?.revision === since ? mark.sequence : 0,
    upTo: model.sequence,
  });

  const items = yield* store.readTurnItems({ turnIds: pending.turnIds, upTo: model.sequence });
  const message = (id: TurnId) => lastMessage(items.get(id));
  const suffix = pending.turnIds.filter((id) => !recovery?.turnIds.has(id));

  const latest = suffix
    .toReversed()
    .map(message)
    .find((text) => text !== undefined);

  const changes =
    recovery === undefined
      ? events
      : events.filter(({ event }) => !redeliveredText(event, recovery));

  return {
    record,
    message,
    mark: { revision: record.graph.revision, sequence: model.sequence },
    since,
    pending,
    final,
    recovery,
    canSteer,
    now: new Date(currentTime).toISOString(),
    said: {
      final,
      signals: recovery?.remainingSignals ?? pending.signals,
      leadTurns: suffix.length,
      lastMessage: latest ?? "",
      status: statusSince(record, changes, since, model.sessions),
    },
    matches: (fresh: ConstellationRecord | undefined): fresh is ConstellationRecord =>
      fresh !== undefined &&
      recipient(fresh) === navigatorId &&
      fresh.graph.revision === record.graph.revision &&
      fresh.watch?.pending === state.pending,
  };
});

type WatchSnapshot = NonNullable<Effect.Success<ReturnType<typeof capture>>>;

interface FinalTriggerField {
  final?: true;
}

interface RecoveryReceiptField {
  preparedRevision?: number;
}

const startWatch = Effect.fnUntraced(function* (navigatorId: SessionId, snapshot: WatchSnapshot) {
  const store = yield* EventStore;
  const effects = yield* ConstellationSessionEffects;
  const { record, pending, matches, since, final, canSteer, recovery, now, said } = snapshot;
  const id = record.graph.id;
  const { turnIds: leadTurnIds } = pending;
  const summary = watchPrompt(recovery?.remainingRecord ?? record, { ...said, steered: false });

  const prompt =
    recovery === undefined
      ? summary
      : recoveredWatchPrompt(id, recovery, snapshot.message, summary);

  const triggerFields: FinalTriggerField = {};
  const receiptFields: RecoveryReceiptField = {};

  if (final) triggerFields.final = true;

  if (recovery !== undefined) receiptFields.preparedRevision = recovery.revision;

  const result = yield* store.commit({
    commandId: null,
    decide: (current) => {
      const fresh = current.constellations.get(id);
      const session = current.sessions.get(navigatorId);

      if (
        !matches(fresh) ||
        session === undefined ||
        watchRoute(session, canSteer, final) !== "turn"
      )
        return Effect.succeed([]);

      const turn = newTurn(
        session.session,
        prompt,
        now,
        undefined,
        TurnTrigger.cases.WatchTurn.make({
          constellationId: id,
          leadTurnIds,
          sinceRevision: since,
          ...triggerFields,
        })
      );

      const started = decideSession(session, { type: "turn.send", turn });

      return Effect.succeed(
        started.rejection === null && startedTurn(started.events) !== undefined
          ? [
              ...started.events,
              ConstellationEvent.cases.NavigatorWatched.make({
                constellationId: id,
                revision: fresh.graph.revision + 1,
                navigatorSessionId: navigatorId,
                turnId: turn.id,
                leadTurnIds,
                steered: false,
                at: now,
                ...receiptFields,
              }),
            ]
          : []
      );
    },
  });

  if (!Predicate.isTagged(result, "Committed") || result.envelopes.length === 0) return null;
  const turn = startedTurn(result.envelopes.map((e) => e.event));

  if (turn !== undefined) yield* effects.runTurn(turn, turn.prompt);

  return {
    revision: record.graph.revision + 1,
    sequence: result.envelopes.at(-1)?.sequence ?? 0,
  } satisfies WatchMark;
});

const watch = Effect.fn("Constellation.deliverWatch")(function* (
  id: ConstellationId,
  navigatorId: SessionId,
  mark: WatchMark | undefined
) {
  const store = yield* EventStore;
  const snapshot = yield* capture(id, navigatorId, mark);

  if (snapshot === null) return null;
  const { record, pending, matches, canSteer, final, now, said } = snapshot;
  const refreshed = yield* store.model;
  const navigator = refreshed.sessions.get(navigatorId);

  if (!matches(refreshed.constellations.get(id))) return null;
  const route = watchRoute(navigator, canSteer, final);

  if (route === "turn") return yield* startWatch(navigatorId, snapshot);

  const working =
    route === "steer" ? navigator?.turns.find((t) => t.status === "working") : undefined;

  if (working === undefined) return null;

  return yield* deliverSteer(record, {
    navigatorId,
    turnId: working.id,
    prefix: {
      snapshotRevision: snapshot.mark.revision,
      turnEnds: [...(record.watch?.pending ?? [])].map(([turnId, { endedAt }]) => ({
        turnId,
        endedAt,
      })),
      questionKeys: pending.questions.map(({ attemptId, question }) =>
        userQuestionKey(attemptId, question.id)
      ),
      signalRevisions: [...(record.watch?.signals.keys() ?? [])],
    },
    text: watchPrompt(record, { ...said, steered: true }),
    at: now,
    snapshotSequence: snapshot.mark.sequence,
    matches,
  });
});

/** The mark of a watch that committed; null while the window holds for the Navigator's return. */
export const deliverWatch = (id: ConstellationId, mark: WatchMark | undefined) =>
  Effect.gen(function* () {
    const store = yield* EventStore;
    const owner = yield* ConstellationOwner;
    const record = (yield* store.model).constellations.get(id);
    const navigatorId = record === undefined ? undefined : recipient(record);

    if (navigatorId == null || record?.graph.hostId !== owner) return null;

    return yield* serialInput(
      navigatorId,
      recoverAmbiguousSteer(id).pipe(Effect.andThen(watch(id, navigatorId, mark)))
    );
  });
