/**
 * What a Teammate's session feed and history leave out: the owner's Secret Requests and their
 * answers, the owner's Asides (ADR 0125), and the files a command saw change while another Agent
 * Session worked in the same checkout (ADR 0153).
 */
import {
  type ApprovalRequest,
  AsideEvent,
  DomainEvent,
  EventEnvelope,
  type SessionId,
  SessionStreamItem,
  SubagentDetail,
  type Turn,
  TurnDetail,
  type TurnId,
  TurnItem,
  TurnPage,
} from "@polaris/protocol";
import { Effect, Predicate, Schema, Stream } from "effect";
import { windowOf } from "../git/attribution/neighbours.ts";
import { anyoneDuring, type ReachStore } from "../git/attribution/reaching.ts";
import type { ReadModel } from "../store/model.ts";

const isAsideEvent = Schema.is(AsideEvent);

const shown = (request: ApprovalRequest) => request.kind !== "secret";

/** Whether a Teammate sees `item`: never a Secret Request, a secret provided for one, or an Aside. */
const seen = (item: SessionStreamItem): boolean => {
  if (!Predicate.isTagged(item, "Event")) return !Predicate.isTagged(item, "AsideDelta");
  const { event } = item.envelope;

  if (isAsideEvent(event)) return false;

  if (Predicate.isTagged(event, "ApprovalRequested")) return shown(event.request);

  return !(
    Predicate.isTagged(event, "ApprovalResolved") && Predicate.isTagged(event.decision, "Provided")
  );
};

const withoutSecrets = (item: SessionStreamItem): SessionStreamItem => {
  if (!Predicate.isTagged(item, "Snapshot")) return item;
  const { asides, ...snapshot } = item;

  return asides === undefined && item.pendingApprovals.every(shown)
    ? item
    : SessionStreamItem.cases.Snapshot.make({
        ...snapshot,
        pendingApprovals: item.pendingApprovals.filter(shown),
      });
};

type Model = Pick<ReadModel, "sessions" | "worktrees" | "sequence">;

/** Whose feed it is, and the store: the Host's sessions as they stand, and what they did. */
export interface FeedOf {
  readonly sessionId: SessionId;
  readonly store: ReachStore & { readonly model: Effect.Effect<Model> };
}

/**
 * Whether what a command of `turn` saw change could be another session's (ADR 0117 records it
 * whoever wrote it). `late`: a Subagent's command, which may run on after the Turn.
 */
const mayBeOthers = Effect.fnUntraced(function* (
  { sessionId, store }: FeedOf,
  model: Model,
  turn: Turn | undefined,
  late: boolean
) {
  const viewer = model.sessions.get(sessionId);

  if (viewer === undefined || turn === undefined) return true;
  const during = windowOf(turn, turn);
  const window = late ? { ...during, to: Infinity } : during;

  // Unreadable: nothing says it is this session's.
  return yield* Effect.orElseSucceed(anyoneDuring(store, model, viewer, window), () => true);
});

const hasFiles = (item: TurnItem) =>
  TurnItem.guards.CommandExecution(item) && item.changes !== undefined && item.changes.length > 0;

/** `item` as if the Daemon had taken no snapshots around it. */
const withoutFiles = (item: TurnItem): TurnItem => {
  if (!TurnItem.guards.CommandExecution(item) || !hasFiles(item)) return item;
  const { changes: _changes, moreChanges: _more, ...command } = item;

  return TurnItem.cases.CommandExecution.make(command);
};

const teammateTurn = Effect.fnUntraced(function* (feed: FeedOf, model: Model, detail: TurnDetail) {
  const { turn, items, subagents } = detail;

  const shown = Effect.fnUntraced(function* (list: ReadonlyArray<TurnItem>, late: boolean) {
    return list.some(hasFiles) && (yield* mayBeOthers(feed, model, turn, late))
      ? list.map(withoutFiles)
      : list;
  });

  return new TurnDetail({
    turn,
    items: yield* shown(items, false),
    subagents: yield* Effect.forEach(subagents, (one) =>
      Effect.map(
        shown(one.items, true),
        (own) => new SubagentDetail({ subagent: one.subagent, items: own })
      )
    ),
  });
});

const teammateTurns = (feed: FeedOf, turns: ReadonlyArray<TurnDetail>) =>
  Effect.flatMap(feed.store.model, (now) =>
    Effect.forEach(turns, (one) => teammateTurn(feed, now, one))
  );

/** A page of history as a Teammate reads it. */
export const teammateTurnPage = (page: TurnPage, feed: FeedOf) =>
  Effect.map(
    teammateTurns(feed, page.turns),
    (turns) => new TurnPage({ turns, sequence: page.sequence, hasMore: page.hasMore })
  );

/** `item` of a Turn the feed names by id; one the model no longer holds may have been shared. */
const liveItem = Effect.fnUntraced(function* (
  feed: FeedOf,
  turnId: TurnId,
  item: TurnItem,
  late: boolean
) {
  if (!hasFiles(item)) return item;
  const now = yield* feed.store.model;
  const turn = now.sessions.get(feed.sessionId)?.turns.find(({ id }) => id === turnId);

  return (yield* mayBeOthers(feed, now, turn, late)) ? withoutFiles(item) : item;
});

const withoutOthersFiles =
  (feed: FeedOf) =>
  (item: SessionStreamItem): Effect.Effect<SessionStreamItem> => {
    if (Predicate.isTagged(item, "Snapshot"))
      return Effect.map(teammateTurns(feed, item.turns), (turns) =>
        SessionStreamItem.cases.Snapshot.make({ ...item, turns })
      );

    if (Predicate.isTagged(item, "ItemProgress"))
      return Effect.map(
        liveItem(feed, item.turnId, item.item, item.subagentId !== null),
        (shown) => (shown === item.item ? item : { ...item, item: shown })
      );

    if (!Predicate.isTagged(item, "Event")) return Effect.succeed(item);
    const { event } = item.envelope;

    if (!Predicate.isTagged(event, "TurnItemCompleted")) return Effect.succeed(item);

    return Effect.map(
      liveItem(feed, event.turnId, event.item, event.subagentId !== null),
      (shown) =>
        shown === event.item
          ? item
          : SessionStreamItem.cases.Event.make({
              envelope: new EventEnvelope({
                sequence: item.envelope.sequence,
                occurredAt: item.envelope.occurredAt,
                commandId: item.envelope.commandId,
                event: DomainEvent.cases.TurnItemCompleted.make({ ...event, item: shown }),
              }),
            })
    );
  };

/** A session feed as a Teammate reads it. */
export const teammateSessionFeed = <E, R>(
  items: Stream.Stream<SessionStreamItem, E, R>,
  feed: FeedOf
) =>
  items.pipe(
    Stream.filter(seen),
    Stream.map(withoutSecrets),
    Stream.mapEffect(withoutOthersFiles(feed))
  );
