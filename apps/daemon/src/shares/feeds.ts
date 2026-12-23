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
import { neighbours, sharedDuring, windowOf } from "../git/attribution/neighbours.ts";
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

type Model = Pick<ReadModel, "sessions" | "worktrees">;

/** Whose feed it is, and the Host's sessions as they stand. */
export interface FeedOf {
  readonly sessionId: SessionId;
  readonly model: Effect.Effect<Model>;
}

/**
 * Whether what a command of `turn` saw change could be another session's (ADR 0117 records it
 * whoever wrote it). `late`: a Subagent's command, which may run on after the Turn.
 */
const mayBeOthers = (
  { sessions, worktrees }: Model,
  sessionId: SessionId,
  turn: Turn | undefined,
  late: boolean
): boolean => {
  const viewer = sessions.get(sessionId);

  if (viewer === undefined || turn === undefined) return true;
  const during = windowOf(turn, turn);
  const window = late ? { ...during, to: Infinity } : during;

  return sharedDuring(sessions, sessionId, neighbours(sessions, worktrees, viewer, window));
};

const hasFiles = (item: TurnItem) =>
  TurnItem.guards.CommandExecution(item) && item.changes !== undefined && item.changes.length > 0;

/** `item` as if the Daemon had taken no snapshots around it. */
const withoutFiles = (item: TurnItem): TurnItem => {
  if (!TurnItem.guards.CommandExecution(item) || !hasFiles(item)) return item;
  const { changes: _changes, moreChanges: _more, ...command } = item;

  return TurnItem.cases.CommandExecution.make(command);
};

const teammateTurn = (model: Model, sessionId: SessionId, detail: TurnDetail): TurnDetail => {
  const { turn, items, subagents } = detail;

  const shown = (list: ReadonlyArray<TurnItem>, late: boolean) =>
    list.some(hasFiles) && mayBeOthers(model, sessionId, turn, late)
      ? list.map(withoutFiles)
      : list;

  return new TurnDetail({
    turn,
    items: shown(items, false),
    subagents: subagents.map(
      (one) => new SubagentDetail({ subagent: one.subagent, items: shown(one.items, true) })
    ),
  });
};

/** A page of history as a Teammate reads it. */
export const teammateTurnPage = (page: TurnPage, { sessionId, model }: FeedOf) =>
  Effect.map(
    model,
    (now) =>
      new TurnPage({
        turns: page.turns.map((one) => teammateTurn(now, sessionId, one)),
        sequence: page.sequence,
        hasMore: page.hasMore,
      })
  );

/** `item` of a Turn the feed names by id; one the model no longer holds may have been shared. */
const liveItem = (
  { sessionId, model }: FeedOf,
  turnId: TurnId,
  item: TurnItem,
  late: boolean
): Effect.Effect<TurnItem> =>
  hasFiles(item)
    ? Effect.map(model, (now) => {
        const turn = now.sessions.get(sessionId)?.turns.find(({ id }) => id === turnId);

        return mayBeOthers(now, sessionId, turn, late) ? withoutFiles(item) : item;
      })
    : Effect.succeed(item);

const withoutOthersFiles =
  (feed: FeedOf) =>
  (item: SessionStreamItem): Effect.Effect<SessionStreamItem> => {
    if (Predicate.isTagged(item, "Snapshot"))
      return Effect.map(feed.model, (now) =>
        SessionStreamItem.cases.Snapshot.make({
          ...item,
          turns: item.turns.map((one) => teammateTurn(now, feed.sessionId, one)),
        })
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
