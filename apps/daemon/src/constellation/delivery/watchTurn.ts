/** Delivers the Navigator's window: one Watch Turn, or a steer into its live Turn (ADR 0124). */
import {
  ConstellationEvent,
  type ConstellationId,
  DomainEvent,
  NotificationItem,
  MessageTarget,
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
import { completedDismissals } from "../loop/leadDismissals.ts";
import { statusSince } from "../status.ts";
import { serialInput } from "./boundary.ts";
import { ConstellationSessionEffects } from "./inputs.ts";
import { launchWatch } from "./watchRecovery.ts";
import { newTurn, startedTurn } from "./turns.ts";
import { watchPending, watchRoute, watchWindow } from "./watch.ts";
import { renderWatchPage, type WatchPage, watchPage } from "./watchPage.ts";
import { withholdTransfer } from "./privateResults.ts";
import type { WorkerText } from "../statusPrivacy.ts";
import {
  deliverSteer,
  recoverAmbiguousSteer,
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

/** The attached Navigator, or a released one still owed its final Watch. */
export const watchRecipient = (record: ConstellationRecord) =>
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

  if (record?.watch == null || watchRecipient(record) !== navigatorId) return null;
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

  const changes = events.filter(
    ({ event }) =>
      !(
        DomainEvent.guards.OperatorMessageSent(event) &&
        MessageTarget.guards.Navigator(event.target)
      ) &&
      (recovery === undefined || !redeliveredText(event, recovery))
  );

  const leadDismissed = completedDismissals(model, record.graph);

  // Rendered again under the writer's privacy check for the Navigator (ENG-1278).
  const status = (allow?: WorkerText) =>
    statusSince(record, changes, since, model.sessions, undefined, {
      workerText: allow,
      leadDismissed: final ? undefined : leadDismissed,
      constellations: model.constellations,
    });

  return {
    record,
    message,
    mark: { revision: record.graph.revision, sequence: model.sequence },
    since,
    pending,
    final,
    leadDismissed,
    constellations: model.constellations,
    recovery,
    canSteer,
    now: new Date(currentTime).toISOString(),
    status,
    matches: (fresh: ConstellationRecord | undefined): fresh is ConstellationRecord =>
      fresh !== undefined &&
      watchRecipient(fresh) === navigatorId &&
      fresh.graph.revision === record.graph.revision &&
      fresh.watch?.pending === state.pending &&
      fresh.watch.signals === state.signals,
  };
});

type WatchSnapshot = NonNullable<Effect.Success<ReturnType<typeof capture>>>;

interface WatchTriggerFields {
  final?: true;
  reask?: true;
}

interface RecoveryReceiptField {
  preparedRevision?: number;
  more?: true;
}

const coversReask = (record: ConstellationRecord, page: WatchPage) =>
  page.prefix.signalRevisions.some(
    (revision) => record.watch?.signals.get(revision)?.cause === "Navigator re-ask"
  );

const startWatch = Effect.fnUntraced(function* (
  navigatorId: SessionId,
  snapshot: WatchSnapshot,
  render: (allow: WorkerText) => WatchPage
) {
  const store = yield* EventStore;
  const { record, matches, since, final, canSteer, recovery, now } = snapshot;
  const id = record.graph.id;

  const result = yield* store.commit({
    commandId: null,
    decide: (current, protect = withholdTransfer) =>
      Effect.gen(function* () {
        const fresh = current.constellations.get(id);
        const session = current.sessions.get(navigatorId);

        if (
          !matches(fresh) ||
          session === undefined ||
          watchRoute(session, canSteer, final) !== "turn"
        )
          return [];

        // The page that reaches the Navigator is the one its authors admitted.
        const page = yield* renderWatchPage(navigatorId, protect, render);
        const leadTurnIds = page.prefix.turnEnds.map(({ turnId }) => turnId);
        const triggerFields: WatchTriggerFields = {};
        const receiptFields: RecoveryReceiptField = {};

        if (page.final) triggerFields.final = true;

        if (!final && coversReask(record, page)) triggerFields.reask = true;

        if (recovery !== undefined) receiptFields.preparedRevision = recovery.revision;

        if (page.more) receiptFields.more = true;

        const turn = newTurn(
          session.session,
          page.prompt,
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

        return started.rejection === null && startedTurn(started.events) !== undefined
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
                prefix: page.prefix,
                ...receiptFields,
              }),
            ]
          : [];
      }),
  });

  if (!Predicate.isTagged(result, "Committed") || result.envelopes.length === 0) return null;
  yield* launchWatch(result, false);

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
  const { record, matches, canSteer, final, now } = snapshot;
  const refreshed = yield* store.model;
  const navigator = refreshed.sessions.get(navigatorId);

  if (!matches(refreshed.constellations.get(id))) return null;
  const route = watchRoute(navigator, canSteer, final);

  if (route === null) return null;
  const steered = route === "steer";

  const render = (allow?: WorkerText) =>
    watchPage(record, { ...snapshot, status: snapshot.status(allow), workerText: allow, steered });

  // Every author admitted: only to route and skip an empty page before the writer renders it.
  const page = render();
  const { turnEnds, questionKeys, signalRevisions } = page.prefix;

  if (page.more && turnEnds.length + questionKeys.length + signalRevisions.length === 0)
    return null;

  if (route === "turn") return yield* startWatch(navigatorId, snapshot, render);

  if (coversReask(record, page)) return null;

  const working =
    route === "steer" ? navigator?.turns.find((t) => t.status === "working") : undefined;

  if (working === undefined) return null;

  return yield* deliverSteer(record, {
    navigatorId,
    turnId: working.id,
    render,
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
    const navigatorId = record === undefined ? undefined : watchRecipient(record);

    if (navigatorId == null || record?.graph.hostId !== owner) return null;

    return yield* serialInput(
      navigatorId,
      recoverAmbiguousSteer(id).pipe(Effect.andThen(watch(id, navigatorId, mark)))
    );
  });
