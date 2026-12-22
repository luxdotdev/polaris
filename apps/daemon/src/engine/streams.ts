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
  SCHEDULES_CAPABILITY,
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
  sessionOf,
  type ReadModel,
  type SessionRecord,
} from "../store/model.ts";
import { EngineRuntime } from "./runtime.ts";
import { textSoFar } from "./liveText.ts";
import { newestWithin } from "./turnBudget.ts";
import { markedWorker, workerSessions } from "./workers.ts";
import { attributeApproval } from "./approvals/subagents.ts";
import { polarisSubagent } from "./session.subagents.ts";
import {
  childDetails,
  childReplay,
  childrenByParent,
  hostEvent,
  isApprovalEvent,
  isRosterEvent,
  polarisParent,
  rowEnvelope,
} from "./polarisSubagentFeeds.ts";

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
  /** False for a Share or agent connection: a parent feed is not a Share of the child. */
  readonly includePolarisChildren?: boolean;
}

export interface TurnPageRequest {
  readonly sessionId: SessionId;
  readonly beforeIndex: number;
  readonly limit: number;
  readonly polarisSubagents?: boolean;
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
  readonly includePolarisChildren?: boolean;
}

type ChildProjection = "hidden" | "standalone" | "nested";

const canProjectPolarisChildren = (capabilities: ReadonlyArray<Capability>) =>
  capabilities.includes("session.polaris-subagents");

/** Whether a Client with `capabilities` can decode `event` (`eventCapability`). */
const decodes =
  (capabilities: ReadonlyArray<Capability>) =>
  (event: DomainEvent): boolean => {
    const needed = eventCapability(event);

    return needed === null || capabilities.includes(needed);
  };

/** Pending requests a Client can decode: a gated kind only with its capability. */
const pendingFor = (
  record: SessionRecord,
  capabilities: ReadonlyArray<Capability>,
  children: ReadonlyArray<SessionRecord>
) =>
  [
    ...record.pending.values(),
    ...children.flatMap((child) =>
      [...child.pending.values()].map((r) => attributeApproval(child.session, r))
    ),
  ].filter((request) => {
    const needed = approvalCapability(request.kind);

    return needed === null || capabilities.includes(needed);
  });

const summaryOf = (
  record: SessionRecord,
  subagents: boolean,
  workers: ReturnType<typeof workerSessions>,
  capabilities: ReadonlyArray<Capability>,
  children: ReadonlyArray<SessionRecord>,
  withPolarisRoster: boolean
) => {
  const fields = {
    session: markedWorker(record.session, workers),
    pendingApprovals: pendingFor(record, capabilities, children),
    lastTurnPreview:
      record.turns.findLast((turn) => turn.trigger == null)?.prompt.slice(0, 140) ?? null,
    subagents: [
      ...(subagents ? record.subagents.values() : []),
      ...(withPolarisRoster
        ? children.flatMap((child) => {
            const row = polarisSubagent(child);

            return row?.status === "working" ? [row] : [];
          })
        : []),
    ],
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

const hostItem =
  (subagents: boolean, capabilities: ReadonlyArray<Capability>) =>
  (item: LiveItem): boolean =>
    Predicate.isTagged(item, "Event") &&
    isHostStreamEvent(item.envelope.event) &&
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

  const projectHost = (
    envelope: Parameters<typeof hostEvent>[0],
    parent: SessionId | undefined,
    model: ReadModel,
    projection: ChildProjection
  ) => {
    if (parent === undefined || projection === "standalone") return hostEvent(envelope);

    if (projection === "hidden") return null;

    const owner = sessionOf(envelope.event);

    const child =
      owner !== null && isRosterEvent(envelope.event) ? model.sessions.get(owner) : undefined;

    return hostEvent(envelope, parent, child === undefined ? null : polarisSubagent(child));
  };

  const hostSnapshot = (
    model: ReadModel,
    cut: Sequence,
    withSubagents: boolean,
    capabilities: ReadonlyArray<Capability>,
    projection: ChildProjection
  ) => {
    const workers = workerSessions(model);
    const children = projection === "nested" ? childrenByParent(model) : undefined;

    return HostStreamItem.cases.Snapshot.make({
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
      sessions: [...model.sessions.values()].flatMap((r) =>
        r.session.subagent === undefined || projection === "standalone"
          ? [
              summaryOf(
                r,
                withSubagents,
                workers,
                capabilities,
                children?.get(r.session.id) ?? [],
                projection === "nested"
              ),
            ]
          : []
      ),
      constellations: capabilities.includes("constellation")
        ? [...model.constellations.values()].map((record) => constellationSummaryOf(record.graph))
        : [],
      reviewCheckouts: capabilities.includes("review.checkouts")
        ? [...model.reviewCheckouts.values()]
        : [],
      schedules: capabilities.includes(SCHEDULES_CAPABILITY)
        ? [...(model.schedules?.schedules.values() ?? [])]
        : [],
    });
  };

  const liveHostItem = (cut: Sequence, projection: ChildProjection) => (item: LiveItem) => {
    if (!Predicate.isTagged(item, "Event") || item.envelope.sequence <= cut)
      return Effect.succeed(Result.failVoid);

    if (item.polarisParent === undefined || projection === "standalone")
      return Effect.succeed(
        Result.succeed(HostStreamItem.cases.Event.make({ envelope: item.envelope }))
      );

    return Effect.map(store.model, (current) => {
      const projected = projectHost(item.envelope, item.polarisParent, current, projection);

      return projected === null ? Result.failVoid : Result.succeed(projected);
    });
  };

  const subscribeHost = (
    afterSequence: Sequence | null,
    options: HostSubscription = {}
  ): Stream.Stream<HostStreamItem> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const withSubagents = options.subagents === true;
        const capabilities = options.capabilities ?? [];

        const projection: ChildProjection =
          options.includePolarisChildren === false
            ? "hidden"
            : canProjectPolarisChildren(capabilities)
              ? "nested"
              : "standalone";

        const accepts = hostItem(withSubagents, capabilities);

        const subscription = yield* store.subscribe({
          filter: (item) => {
            if (!Predicate.isTagged(item, "Event")) return false;

            if (item.polarisParent === undefined || projection === "standalone")
              return accepts(item);

            return (
              projection === "nested" &&
              (isRosterEvent(item.envelope.event) ||
                (isApprovalEvent(item.envelope.event) && accepts(item)))
            );
          },
        });

        const model = yield* store.model;
        const cut = Sequence.make(model.sequence);
        const head: Array<HostStreamItem> = [];

        if (afterSequence === null || afterSequence > cut) {
          head.push(hostSnapshot(model, cut, withSubagents, capabilities, projection));
        } else {
          const events = yield* store.readEvents({
            after: afterSequence,
            upTo: cut,
            sessionId: null,
          });

          const known = allowedEvent(withSubagents, capabilities);

          for (const envelope of events) {
            const parent = polarisParent(model, envelope.event);

            // A nested Client gets the roster row, never the child event that changed it.
            if (
              !known(envelope) &&
              !(parent !== undefined && projection === "nested" && isRosterEvent(envelope.event))
            )
              continue;
            const item = projectHost(envelope, parent, model, projection);

            if (item !== null) head.push(item);
          }
        }

        head.push(HostStreamItem.cases.Synchronized.make({ sequence: cut }));

        const liveItems = subscription.pipe(Stream.filterMapEffect(liveHostItem(cut, projection)));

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
    children: ReadonlyArray<SessionRecord>,
    withPolarisRoster: boolean,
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
        turns: newestWithin(
          yield* turnDetails(
            [...older, ...recent],
            cut,
            withSubagents,
            withPolarisRoster ? children : []
          )
        ),
        pendingApprovals: pendingFor(record, capabilities, children),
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
  const turnDetails = (
    turns: ReadonlyArray<Turn>,
    cut: Sequence,
    withSubagents: boolean,
    children: ReadonlyArray<SessionRecord>
  ) =>
    Effect.gen(function* () {
      const turnIds = turns.map((t) => t.id);
      const items = yield* store.readTurnItems({ turnIds, upTo: cut });

      const subagents = withSubagents
        ? yield* store.readSubagents({ turnIds, upTo: cut })
        : new Map<TurnId, ReadonlyArray<SubagentDetail>>();

      const included = new Set(turnIds);

      const polaris = yield* childDetails(
        store,
        children.filter(
          (child) =>
            child.session.subagent !== undefined &&
            included.has(child.session.subagent.parentTurnId)
        ),
        cut
      );

      return turns.map(
        (turn) =>
          new TurnDetail({
            turn,
            items: [...(items.get(turn.id) ?? [])],
            subagents: [
              ...(subagents.get(turn.id) ?? []),
              ...polaris.filter(({ subagent }) => subagent.turnId === turn.id),
            ],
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

      const children =
        options.polarisSubagents === true
          ? (childrenByParent(model, options.sessionId).get(options.sessionId) ?? [])
          : [];

      const details = yield* turnDetails(page, cut, options.subagents === true, children).pipe(
        Effect.orDie
      );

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

      return Result.succeed(
        Predicate.isTagged(ephemeral, "Delta")
          ? { ...ephemeral, offset: ephemeral.offset ?? null }
          : ephemeral
      );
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

    if (options.includePolarisChildren === false || !canProjectPolarisChildren(capabilities))
      return store.subscribe(filter === undefined ? { sessionId } : { sessionId, filter });

    return store.subscribe({
      sessionId,
      includePolarisSubagents: true,
      filter: (item) => {
        if (item.sessionId === sessionId) return filter === undefined || filter(item);

        if (!Predicate.isTagged(item, "Event")) return false;

        return (
          isRosterEvent(item.envelope.event) ||
          (isApprovalEvent(item.envelope.event) && (filter === undefined || filter(item)))
        );
      },
    });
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

  const livePolarisItem = (cut: Sequence, sessionId: SessionId) => {
    const ownItem = liveSessionItem(cut);

    return Effect.fnUntraced(function* (item: LiveItem) {
      if (item.sessionId === sessionId) return ownItem(item);

      if (
        !Predicate.isTagged(item, "Event") ||
        item.envelope.sequence <= cut ||
        item.polarisParent !== sessionId
      )
        return Result.failVoid;
      const { envelope } = item;

      if (isApprovalEvent(envelope.event))
        return Result.succeed(SessionStreamItem.cases.Event.make({ envelope }));

      if (!isRosterEvent(envelope.event) || item.sessionId === null) return Result.failVoid;
      const model = yield* store.model;
      const child = model.sessions.get(item.sessionId);

      if (child === undefined) return Result.failVoid;
      const [detail] = yield* childDetails(store, [child], model.sequence).pipe(Effect.orDie);

      return detail === undefined
        ? Result.failVoid
        : Result.succeed(
            SessionStreamItem.cases.Event.make({ envelope: rowEnvelope(envelope, detail.subagent) })
          );
    });
  };

  const replaySession = Effect.fnUntraced(function* (
    sessionId: SessionId,
    after: Sequence,
    cut: Sequence,
    withSubagents: boolean,
    capabilities: ReadonlyArray<Capability>,
    children: ReadonlyArray<SessionRecord>,
    withPolarisRoster: boolean
  ) {
    const events = yield* store.readEvents({ after, upTo: cut, sessionId });
    const related = yield* childReplay(store, children, after, cut, withPolarisRoster);
    const own = events.filter(allowedEvent(withSubagents, capabilities));
    const known = decodes(capabilities);
    const projected = related.filter(({ event }) => known(event));

    const ordered =
      projected.length === 0 ? own : [...own, ...projected].sort((a, b) => a.sequence - b.sequence);

    return ordered.map((envelope) => SessionStreamItem.cases.Event.make({ envelope }));
  }, Effect.orDie);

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

        const withPolarisRoster =
          options.includePolarisChildren !== false &&
          options.sharedAttention !== true &&
          canProjectPolarisChildren(capabilities);

        const children = withPolarisRoster
          ? (childrenByParent(model, sessionId).get(sessionId) ?? [])
          : [];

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
              children,
              withPolarisRoster,
              attention?.quietLead
            )
          );
        } else {
          head.push(
            ...(yield* replaySession(
              sessionId,
              afterSequence,
              cut,
              withSubagents,
              capabilities,
              children,
              withPolarisRoster
            ))
          );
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

        // Each message still being written, whole, at offset 0, the same way.
        if (capabilities.includes("session.live-text"))
          head.push(...textSoFar(yield* store.inFlight(sessionId), record.turns, head));

        const liveItems = withPolarisRoster
          ? subscription.pipe(Stream.filterMapEffect(livePolarisItem(cut, sessionId)))
          : subscription.pipe(
              Stream.filterMap(
                attention === null
                  ? liveSessionItem(cut)
                  : liveSharedItem(cut, sessionId, attention)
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
