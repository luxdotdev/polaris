/**
 * Host and session streams. Each subscribes to the live hub first, then takes
 * the model's sequence as the cut: a snapshot (or a replay of the events after
 * the Client's sequence) up to the cut, `Synchronized`, then live items after it.
 */
import { AsideAnswering } from "../aside/answering.ts";
import { asidesOf } from "../store/asides.ts";
import { commentsOf } from "../store/comments.ts";
import { queueOf } from "../store/queuedTurns.ts";
import { sharedAttention, sharedAttentionSource } from "../shares/sessionAttention.ts";
import { approvalCapability } from "../store/eventCapability.ts";
import {
  type Capability,
  HostStreamItem,
  NotFound,
  Sequence,
  type SessionId,
  SessionStreamItem,
  SessionSummary,
  constellationSummaryOf,
  type DomainEvent,
  type SubagentDetail,
  TurnDetail,
  type TurnId,
  TurnPage,
  type Turn,
} from "@polaris/protocol";
import { Context, Effect, Layer, Option, Predicate, Result, Stream } from "effect";
import { WORKERS_RESOURCE } from "../resources/model.ts";
import type { LiveItem } from "../store/EventStore.ts";
import {
  eventCapability,
  gatingCapabilities,
  isHostStreamEvent,
  isSubagentEvent,
  lastTurn,
  type SessionRecord,
} from "../store/model.ts";
import { EngineRuntime } from "./runtime.ts";
import { newestWithin } from "./turnBudget.ts";
import { markedWorker, workerSessions } from "./workers.ts";

export interface SessionSubscription {
  readonly sessionId: SessionId;
  readonly afterSequence: Sequence | null;
  readonly turnLimit: number | null;
  /** Send `ItemProgress` (the Client announced `session.live-items`). Default false. */
  readonly liveItems?: boolean;
  /** Send Subagents and their items (the Client announced `session.subagents`). Default false. */
  readonly subagents?: boolean;
  /** What the Client announced: events that need another capability are left out. Default none. */
  readonly capabilities?: ReadonlyArray<Capability>;
  /** A Share may read its own attention flag, not a Constellation listing. */
  readonly sharedAttention?: boolean;
}

export interface TurnPageRequest {
  readonly sessionId: SessionId;
  readonly beforeIndex: number;
  readonly limit: number;
  /** Include Subagents and their items (the Client announced `session.subagents`). */
  readonly subagents?: boolean;
}

/** The most Turns one `session.turns` call returns. */
export const MAX_TURN_PAGE = 50;

export interface HostSubscription {
  /** Send Subagents (the Client announced `session.subagents`). Default false. */
  readonly subagents?: boolean;
  /** What the Client announced (see `eventCapability`). Default none. */
  readonly capabilities?: ReadonlyArray<Capability>;
}

/** Whether a Client with `capabilities` can decode `event` (`eventCapability`). */
const decodes =
  (capabilities: ReadonlyArray<Capability>) =>
  (event: DomainEvent): boolean => {
    const needed = eventCapability(event);

    return needed === null || capabilities.includes(needed);
  };

/** Pending requests a Client can decode: a gated kind only with its capability. */
const pendingFor = (record: SessionRecord, capabilities: ReadonlyArray<Capability>) =>
  [...record.pending.values()].filter((request) => {
    const needed = approvalCapability(request.kind);

    return needed === null || capabilities.includes(needed);
  });

const summaryOf = (
  record: SessionRecord,
  subagents: boolean,
  workers: ReturnType<typeof workerSessions>,
  capabilities: ReadonlyArray<Capability>
) => {
  const fields = {
    session: markedWorker(record.session, workers),
    pendingApprovals: pendingFor(record, capabilities),
    lastTurnPreview: lastTurn(record)?.prompt.slice(0, 140) ?? null,
    subagents: subagents ? [...record.subagents.values()] : [],
  };

  // Only a Client that gets `SessionSeenChanged` can keep Unseen current.
  if (!capabilities.includes("session.unseen")) return new SessionSummary(fields);

  return new SessionSummary({ ...fields, unseenSince: record.unseenSince ?? null });
};

/** Whether a Client that didn't announce `session.subagents` may see this item. */
const withoutSubagents = (item: LiveItem): boolean =>
  Predicate.isTagged(item, "Event")
    ? !isSubagentEvent(item.envelope.event)
    : Predicate.isTagged(item, "AsideDelta") || item.subagentId === null;

const listable = (event: DomainEvent) =>
  !Predicate.isTagged(event, "SessionCreated") || event.session.subagent === undefined;

const hostItem =
  (subagents: boolean, capabilities: ReadonlyArray<Capability>) =>
  (item: LiveItem): boolean =>
    Predicate.isTagged(item, "Event") &&
    isHostStreamEvent(item.envelope.event) &&
    listable(item.envelope.event) &&
    (subagents || !isSubagentEvent(item.envelope.event)) &&
    decodes(capabilities)(item.envelope.event);

/** What a session stream sends live, by what the Client announced. */
const sessionFilter = (
  liveItems: boolean,
  subagents: boolean,
  capabilities: ReadonlyArray<Capability>
) => {
  const known = decodes(capabilities);
  const asides = capabilities.includes("session.asides");
  const decodesAll = gatingCapabilities.every((c) => capabilities.includes(c));

  // No filter at all is cheaper: this would run for every Delta.
  if (liveItems && subagents && decodesAll) return undefined;

  return (item: LiveItem): boolean =>
    (liveItems || !Predicate.isTagged(item, "ItemProgress")) &&
    (subagents || withoutSubagents(item)) &&
    (asides || !Predicate.isTagged(item, "AsideDelta")) &&
    (!Predicate.isTagged(item, "Event") || known(item.envelope.event));
};

const allowedEvent =
  (subagents: boolean, capabilities: ReadonlyArray<Capability>) =>
  (envelope: { readonly event: DomainEvent }) =>
    (subagents || !isSubagentEvent(envelope.event)) && decodes(capabilities)(envelope.event);

const make = (
  rt: EngineRuntime["Service"],
  asides: AsideAnswering["Service"] | undefined
): Streams["Service"] => {
  const { store } = rt;

  const subscribeHost = (
    afterSequence: Sequence | null,
    options: HostSubscription = {}
  ): Stream.Stream<HostStreamItem> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const withSubagents = options.subagents === true;
        const capabilities = options.capabilities ?? [];

        const subscription = yield* store.subscribe({
          filter: hostItem(withSubagents, capabilities),
        });

        const model = yield* store.model;
        const cut = Sequence.make(model.sequence);
        const head: Array<HostStreamItem> = [];

        if (afterSequence === null || afterSequence > cut) {
          const workers = workerSessions(model);

          head.push(
            HostStreamItem.cases.Snapshot.make({
              sequence: cut,
              resources: capabilities.includes("host.resources")
                ? [...(model.hostResources?.resources.values() ?? [])].filter(
                    (r) => r.name !== WORKERS_RESOURCE
                  )
                : [],
              resourceLeases: capabilities.includes("host.resources")
                ? [...(model.hostResources?.leases.values() ?? [])]
                : [],
              workspaces: [...model.workspaces.values()],
              worktrees: [...model.worktrees.values()],
              sessions: [...model.sessions.values()].flatMap((record) =>
                record.session.subagent === undefined
                  ? [summaryOf(record, withSubagents, workers, capabilities)]
                  : []
              ),
              constellations: capabilities.includes("constellation")
                ? [...model.constellations.values()].map((record) =>
                    constellationSummaryOf(record.graph)
                  )
                : [],
              reviewCheckouts: capabilities.includes("review.checkouts")
                ? [...model.reviewCheckouts.values()]
                : [],
            })
          );
        } else {
          const events = yield* store.readEvents({
            after: afterSequence,
            upTo: cut,
            sessionId: null,
          });

          for (const envelope of events
            .filter(allowedEvent(withSubagents, capabilities))
            .filter(({ event }) => listable(event)))
            head.push(HostStreamItem.cases.Event.make({ envelope }));
        }

        head.push(HostStreamItem.cases.Synchronized.make({ sequence: cut }));

        const liveItems = subscription.pipe(
          Stream.filterMap((item) =>
            Predicate.isTagged(item, "Event") && item.envelope.sequence > cut
              ? Result.succeed(HostStreamItem.cases.Event.make({ envelope: item.envelope }))
              : Result.failVoid
          )
        );

        return Stream.concat(Stream.fromIterable(head), liveItems);
      }).pipe(Effect.orDie)
    );

  /** Recent Turns come from the model (consistent with the cut); older, finished ones from SQL. */
  const sessionSnapshot = (
    record: SessionRecord,
    cut: Sequence,
    turnLimit: number | null,
    withSubagents: boolean,
    capabilities: ReadonlyArray<Capability>,
    quietLead?: boolean
  ) =>
    Effect.gen(function* () {
      const total = record.session.turnCount;
      const wanted = turnLimit === null ? total : Math.min(turnLimit, total);
      const recent = record.turns.slice(Math.max(0, record.turns.length - wanted));

      const older =
        wanted > recent.length
          ? yield* store.readTurns({
              sessionId: record.session.id,
              beforeIndex: recent[0]?.index ?? total,
              limit: wanted - recent.length,
            })
          : [];

      const fields = {
        sequence: cut,
        session: record.session,
        turns: newestWithin(yield* turnDetails([...older, ...recent], cut, withSubagents)),
        pendingApprovals: pendingFor(record, capabilities),
        comments: capabilities.includes("session.comments") ? [...commentsOf(record).values()] : [],
        queuedTurns: capabilities.includes("session.queued-turns") ? [...queueOf(record)] : [],
      };

      const snapshot = quietLead === undefined ? fields : { ...fields, quietLead };

      // An answering entry's answer is empty here: its text so far follows `Synchronized`.
      return SessionStreamItem.cases.Snapshot.make(
        capabilities.includes("session.asides")
          ? { ...snapshot, asides: [...asidesOf(record)] }
          : snapshot
      );
    }).pipe(Effect.orDie);

  /** Turns with their items (and Subagents, when asked) as of `cut`. */
  const turnDetails = (turns: ReadonlyArray<Turn>, cut: Sequence, withSubagents: boolean) =>
    Effect.gen(function* () {
      const turnIds = turns.map((t) => t.id);
      const items = yield* store.readTurnItems({ turnIds, upTo: cut });

      const subagents = withSubagents
        ? yield* store.readSubagents({ turnIds, upTo: cut })
        : new Map<TurnId, ReadonlyArray<SubagentDetail>>();

      return turns.map(
        (turn) =>
          new TurnDetail({
            turn,
            items: [...(items.get(turn.id) ?? [])],
            subagents: [...(subagents.get(turn.id) ?? [])],
          })
      );
    });

  /** `session.turns`: up to `limit` Turns before `beforeIndex`, oldest first. */
  const readTurnPage = (options: TurnPageRequest): Effect.Effect<TurnPage, NotFound> =>
    Effect.gen(function* () {
      const model = yield* store.model;

      if (!model.sessions.has(options.sessionId))
        return yield* new NotFound({ what: "session", id: options.sessionId });
      const cut = Sequence.make(model.sequence);
      const limit = Math.min(Math.max(options.limit, 1), MAX_TURN_PAGE);

      const turns = yield* store
        .readTurns({
          sessionId: options.sessionId,
          beforeIndex: options.beforeIndex,
          limit: limit + 1,
        })
        .pipe(Effect.orDie);

      const page = turns.slice(Math.max(0, turns.length - limit));
      const details = yield* turnDetails(page, cut, options.subagents === true).pipe(Effect.orDie);
      const fit = newestWithin(details);

      return new TurnPage({
        turns: fit,
        sequence: cut,
        hasMore: turns.length > limit || fit.length < details.length,
      });
    });

  // One stage rather than a filter and a map: this runs for every Delta.
  const liveSessionItem =
    (cut: Sequence) =>
    (item: LiveItem): Result.Result<SessionStreamItem, void> => {
      if (Predicate.isTagged(item, "Event")) {
        return item.envelope.sequence > cut
          ? Result.succeed(SessionStreamItem.cases.Event.make({ envelope: item.envelope }))
          : Result.failVoid;
      }

      const { sessionId: _, ...ephemeral } = item;

      return Result.succeed(ephemeral);
    };

  const liveSharedItem = (
    cut: Sequence,
    sessionId: SessionId,
    attention: ReturnType<typeof sharedAttention>
  ) => {
    const sessionItem = liveSessionItem(cut);

    return (item: LiveItem): Result.Result<SessionStreamItem, void> => {
      if (item.sessionId === sessionId) return sessionItem(item);

      if (!Predicate.isTagged(item, "Event") || item.envelope.sequence <= cut)
        return Result.failVoid;
      const change = attention.advance(item.envelope);

      return change === null ? Result.failVoid : Result.succeed(change);
    };
  };

  const sessionSubscription = (
    options: SessionSubscription,
    capabilities: ReadonlyArray<Capability>
  ) => {
    const { sessionId, sharedAttention: shared } = options;

    const filter = sessionFilter(
      options.liveItems === true,
      options.subagents === true,
      capabilities
    );

    if (shared === true)
      return store.subscribe({ filter: sharedAttentionSource(sessionId, filter) });

    return store.subscribe(filter === undefined ? { sessionId } : { sessionId, filter });
  };

  const pendingProgress = (sessionId: SessionId, withSubagents: boolean) => {
    const items: Array<SessionStreamItem> = [];

    for (const { turnId, item, subagentId } of rt.progress.get(sessionId)?.values() ?? []) {
      if (subagentId === null || withSubagents) {
        items.push(SessionStreamItem.cases.ItemProgress.make({ turnId, item, subagentId }));
      }
    }

    return items;
  };

  const subscribeSession = (
    options: SessionSubscription
  ): Stream.Stream<SessionStreamItem, NotFound> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const { sessionId, afterSequence } = options;
        const withProgress = options.liveItems === true;
        const withSubagents = options.subagents === true;
        const capabilities = options.capabilities ?? [];
        const subscription = yield* sessionSubscription(options, capabilities);

        const model = yield* store.model;
        const record = model.sessions.get(sessionId);

        if (record === undefined) {
          return yield* new NotFound({ what: "session", id: sessionId });
        }

        const cut = Sequence.make(model.sequence);
        const head: Array<SessionStreamItem> = [];

        const attention =
          options.sharedAttention === true ? sharedAttention(model, sessionId) : null;

        // Use a fresh cut on Shares so replay never applies today's flag to past Turns.
        if (attention !== null || afterSequence === null || afterSequence > cut) {
          head.push(
            yield* sessionSnapshot(
              record,
              cut,
              options.turnLimit,
              withSubagents,
              capabilities,
              attention?.quietLead
            )
          );
        } else {
          const events = yield* store
            .readEvents({ after: afterSequence, upTo: cut, sessionId })
            .pipe(Effect.orDie);

          for (const envelope of events
            .filter(allowedEvent(withSubagents, capabilities))
            .filter(({ event }) => listable(event)))
            head.push(SessionStreamItem.cases.Event.make({ envelope }));
        }

        head.push(SessionStreamItem.cases.Synchronized.make({ sequence: cut }));

        // Items still running, so a Client that subscribes mid-Turn sees them at once.
        if (withProgress) head.push(...pendingProgress(sessionId, withSubagents));

        // The whole answer so far at offset 0; a live piece the Client then gets again lands
        // on the same characters (`applyAsideDelta`), so nothing doubles.
        const answering = capabilities.includes("session.asides")
          ? asides?.current(sessionId)
          : undefined;

        if (answering !== undefined && answering.text !== "")
          head.push(SessionStreamItem.cases.AsideDelta.make({ ...answering, offset: 0 }));

        const liveItems = subscription.pipe(
          Stream.filterMap(
            attention === null ? liveSessionItem(cut) : liveSharedItem(cut, sessionId, attention)
          )
        );

        return Stream.concat(Stream.fromIterable(head), liveItems);
      })
    );

  return { subscribeHost, subscribeSession, readTurnPage };
};

export class Streams extends Context.Service<
  Streams,
  {
    readonly subscribeHost: (
      afterSequence: Sequence | null,
      options?: HostSubscription
    ) => Stream.Stream<HostStreamItem>;
    readonly subscribeSession: (
      options: SessionSubscription
    ) => Stream.Stream<SessionStreamItem, NotFound>;
    readonly readTurnPage: (options: TurnPageRequest) => Effect.Effect<TurnPage, NotFound>;
  }
>()("polaris/daemon/engine/Streams") {
  static readonly layer = Layer.effect(
    Streams,
    Effect.gen(function* () {
      // Absent where no Aside service runs (most tests): then nothing is ever answering.
      const asides = Option.getOrUndefined(yield* Effect.serviceOption(AsideAnswering));

      return make(yield* EngineRuntime, asides);
    })
  );
}
