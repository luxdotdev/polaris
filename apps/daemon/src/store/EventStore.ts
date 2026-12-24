/**
 * The event-sourced store. One SQLite database per Host holds the `events`
 * log (global, gapless `sequence`), the command receipts and the projection
 * tables; `commit` writes all three in one transaction.
 *
 * Commits are serialized (one drain writes batches of them), so the sequence is gapless and
 * the order subscribers see equals the order of commit. Subscribers are only
 * notified after the transaction commits.
 *
 * Design follows pingdotgg/t3code@de251fc (MIT), docs/internals/overview.md:
 * command receipts, projections in the same transaction as the events, and
 * reactors after commit. No code was copied.
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { SqliteClient } from "@effect/sql-sqlite-bun";
import {
  type AttemptId,
  type CommandId,
  type Constellation,
  type ConstellationId,
  type DomainEvent,
  EventEnvelope,
  Sequence,
  SessionId,
  SubagentDetail,
  type Turn,
  TurnId,
  type TurnItem,
  type Worktree,
  type WorkspaceId,
  VULNERABILITY_EVENT_TAGS,
} from "@polaris/protocol";
import {
  Cause,
  Clock,
  Context,
  Deferred,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Ref,
  type Scope,
  type Stream,
} from "effect";
import { SqlClient, type SqlError } from "effect/sql";
import { paths } from "../paths.ts";
import type { ServiceError } from "../services.ts";
import { StartupGraphIndex, startupSessions } from "./startupSessions.ts";
import { type EphemeralItem, type InFlight, LiveHub, LiveItem } from "./hub.ts";
import { MigrationsLayer } from "./migrations.ts";
import {
  memoryPrivacyStore,
  type MemoryPrivacyBoundary,
  type MemoryPrivacyStore,
} from "./memoryPrivacy.ts";
import {
  commitFences,
  decidedAfterRelease,
  unprotectedTransfer,
  type WorktreeFenced,
  worktreeFences,
} from "./commitFences.ts";
import { CommitResult, type CommitOptions, DrainFixture, type Rejection } from "./commitOptions.ts";
import { hostOmittedEventTypes, project, type ReadModel, sessionOf, workingTurn } from "./model.ts";
import { type ContinuityStore, continuityStore } from "./continuity.ts";
import { type OriginStore, originStore } from "./origins.ts";
import { bindTurnAttempt, type TurnAttemptSource } from "./turnAttempt.ts";
import { storeRead } from "./errors.ts";
import { commandReceipts, type Receipt, reservedReceiptNamespace } from "./receipts.ts";
import { type ReviewReads, reviewReads } from "./review.ts";
import type { TurnCreditReads } from "./turnCredits.ts";
import {
  decodeEventRow,
  EventJson,
  type EventRow,
  loadModel,
  storeError,
  SubagentJson,
  TurnItemJson,
  TurnJson,
  worktreeDetectedRows,
  writeEvent,
  writeProjection,
} from "./projection.ts";
import { subagentReportReads } from "./subagentReports.ts";

export { type EphemeralItem, LiveItem } from "./hub.ts";

export { CommitResult, type CommitOptions, type Rejection } from "./commitOptions.ts";

export type { ProtectTransfer } from "./commitFences.ts";

export interface StoreSettings {
  /**
   * Items buffered per live subscriber. A subscriber that falls this far behind
   * (a stalled Client) is dropped: its stream ends after the items it already
   * has, and the Client resubscribes from its last sequence. Ephemeral items are
   * dropped earlier, once the buffer is half full, so they never cost a subscriber.
   */
  readonly subscriberCapacity: number;
}

export const StoreConfig = Context.Reference<StoreSettings>("polaris/daemon/store/StoreConfig", {
  defaultValue: () => ({ subscriberCapacity: 4096 }),
});

export class EventStore extends Context.Service<
  EventStore,
  {
    readonly model: Effect.Effect<ReadModel>;
    readonly memoryPrivacy: MemoryPrivacyBoundary;
    readonly subagentReports: ReturnType<typeof subagentReportReads>;
    readonly hasStartupGraphs?: (sessionId: SessionId) => boolean;
    /** Current worker assignment on a remote owner's mirror, read when committing a fresh Turn. */
    readonly setTurnAttemptSource?: (source: TurnAttemptSource) => () => void;
    readonly hasQueuedInputNow?: (sessionId: SessionId) => boolean;
    readonly hasQueuedInput: (sessionId: SessionId) => Effect.Effect<boolean>;
    readonly markQueuedInput: (sessionId: SessionId) => Effect.Effect<void>;
    readonly startupGraphs: (sessionId: SessionId) => Effect.Effect<ReadonlyArray<Constellation>>;
    /**
     * Decide and commit atomically. A command id seen before returns
     * `Duplicate` (or re-fails with the original rejection) without deciding again.
     */
    readonly commit: <E extends Rejection = never>(
      options: CommitOptions<E>
    ) => Effect.Effect<CommitResult, E | ServiceError>;
    /** Runs `removal` while no commit can start work in `worktree`: one that would waits (V-6). */
    readonly whileRemoving: <A, E, R>(
      worktree: string,
      removal: Effect.Effect<A, E, R>
    ) => Effect.Effect<A, E | ServiceError, R>;
    /** Any durable outcome suppresses duplicate preflight; other callers need successful receipts. */
    readonly hasCommandReceipt: (
      id: CommandId,
      outcome?: "success" | "any"
    ) => Effect.Effect<boolean, ServiceError>;
    /**
     * Subscribe before reading a snapshot, so nothing committed in between is
     * missed. The subscription lives as long as the scope; `filter` keeps
     * unrelated items out of its buffer. The stream ends (without an error) if
     * the subscriber falls `subscriberCapacity` items behind; resume from the
     * last sequence seen.
     */
    readonly subscribe: (options?: {
      /** Only this session's items; cheaper than a filter, since other sessions' items skip it. */
      readonly sessionId?: SessionId;
      readonly includeConstellation?: boolean;
      readonly includePolarisSubagents?: boolean;
      readonly filter?: (item: LiveItem) => boolean;
    }) => Effect.Effect<Stream.Stream<LiveItem>, never, Scope.Scope>;
    readonly publishEphemeral: (item: EphemeralItem) => Effect.Effect<void>;
    /** The session's live output its Turn in flight has not committed yet (`hub.ts`), or null. */
    readonly inFlight: (sessionId: SessionId) => Effect.Effect<InFlight | null>;
    /** Live subscribers right now (for tests and diagnostics). */
    readonly subscriberCount: Effect.Effect<number>;
    /**
     * Committed events with `after < sequence <= upTo`, in order. With a
     * session id, only that session's events; without, the Host stream's events.
     */
    readonly readConstellationEvents: (options: {
      readonly constellationId: ConstellationId;
      readonly after: number;
      readonly upTo: number;
    }) => Effect.Effect<ReadonlyArray<EventEnvelope>, ServiceError>;
    readonly readEvents: (options: {
      readonly after: number;
      readonly upTo: number;
      readonly sessionId: SessionId | null;
      readonly eventTypes?: ReadonlyArray<DomainEvent["_tag"]>;
      /** Internal replay with an explicit filter, not the Client's Host stream. */
      readonly includeAllStreams?: true;
    }) => Effect.Effect<ReadonlyArray<EventEnvelope>, ServiceError>;
    /** Internal record history, not part of the Host event stream. */
    readonly readVulnerabilityEvents: (
      workspaceId: WorkspaceId,
      upTo: number
    ) => Effect.Effect<ReadonlyArray<EventEnvelope>, ServiceError>;
    /**
     * A session's Turns from SQL, ordered by index: those with `index < beforeIndex`
     * (all when null), at most the last `limit` of them (all when null).
     */
    readonly readTurns: (options: {
      readonly sessionId: SessionId;
      readonly beforeIndex: number | null;
      readonly limit: number | null;
    }) => Effect.Effect<ReadonlyArray<Turn>, ServiceError>;
    /** One Turn of a session by its id, from SQL; null when the session has no such Turn. */
    readonly readTurn: (options: {
      readonly sessionId: SessionId;
      readonly turnId: TurnId;
    }) => Effect.Effect<Turn | null, ServiceError>;
    /** The ids of each session's Turns, ordered by index, without decoding a Turn. */
    readonly readTurnIds: (
      sessionIds: ReadonlyArray<SessionId>
    ) => Effect.Effect<ReadonlyMap<SessionId, ReadonlyArray<TurnId>>, ServiceError>;
    /**
     * The last recorded state of a Worktree, even one since removed (from its `WorktreeDetected`);
     * with `before`, the last one committed before that sequence.
     */
    readonly lastKnownWorktree: (
      worktreeId: Worktree["id"],
      before?: number
    ) => Effect.Effect<Worktree | null, ServiceError>;
    /** Completed items of the given Turns (not their Subagents'), as of `upTo`, in completion order. */
    readonly readTurnItems: (options: {
      readonly turnIds: ReadonlyArray<TurnId>;
      readonly upTo: number;
    }) => Effect.Effect<ReadonlyMap<TurnId, ReadonlyArray<TurnItem>>, ServiceError>;
    /**
     * The Subagents the given Turns spawned, with their own items as of `upTo`.
     * A Subagent's record is its latest, which may be newer than `upTo`; the
     * `SubagentStarted`/`SubagentEnded` events after it replace it by id.
     */
    readonly readSubagents: (options: {
      readonly turnIds: ReadonlyArray<TurnId>;
      readonly upTo: number;
    }) => Effect.Effect<ReadonlyMap<TurnId, ReadonlyArray<SubagentDetail>>, ServiceError>;
    /** The Turns with a command, or a file tool's change, that names one of `paths`; Subagents' too. */
    readonly turnsNaming: (options: {
      readonly turnIds: ReadonlyArray<TurnId>;
      readonly paths: ReadonlyArray<string>;
      readonly upTo: number;
    }) => Effect.Effect<ReadonlyArray<TurnId>, ServiceError>;
    /** Risk Summaries and Verdicts, which live in SQL only (`review.ts`). */
    readonly review: ReviewReads;
    /** Loaded on first use: only a Host that has had a Share reads them. */
    readonly credits: Effect.Effect<TurnCreditReads>;
    /** Read positions and drafts (`continuity.ts`), outside the log. */
    readonly continuity: ContinuityStore;
    /** Line fingerprints of what each Turn wrote (`origins.ts`, ADR 0111), outside the log. */
    readonly origins: OriginStore;
  }
>()("polaris/daemon/store/EventStore") {
  static readonly layer = Layer.effect(
    EventStore,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const loaded = yield* loadModel(sql).pipe(Effect.mapError(storeError("load the read model")));
      // A commit is durable once it is in the WAL: see docs/adr/0003-wal-with-synchronous-normal.md.
      yield* sql`PRAGMA synchronous = NORMAL`.pipe(Effect.orDie);
      const modelRef = yield* Ref.make(loaded);
      const { subscriberCapacity } = yield* StoreConfig;
      const hub = new LiveHub(subscriberCapacity);
      const startupIndex = new StartupGraphIndex(loaded);
      let mirror: TurnAttemptSource | undefined;

      const memoryPrivacy = yield* memoryPrivacyStore(sql, Ref.get(modelRef)).pipe(
        Effect.mapError(storeError("load shared memory fences"))
      );

      const fences = worktreeFences();

      const commit = yield* groupCommit({
        sql,
        fences,
        modelRef,
        hub,
        startupIndex,
        attemptOf: (id, model) => mirror?.(id, model) ?? null,
        memoryPrivacy,
      });

      const readEvents: EventStore["Service"]["readEvents"] = (options) =>
        (options.sessionId === null
          ? sql<EventRow>`
              SELECT sequence, occurred_at, command_id, payload FROM events
              WHERE sequence > ${options.after} AND sequence <= ${options.upTo}
                AND ${options.includeAllStreams && options.eventTypes !== undefined ? sql.literal("1") : sql`event_type NOT IN ${sql.in(hostOmittedEventTypes)}`}
                AND ${options.eventTypes === undefined ? sql.literal("1") : sql`event_type IN ${sql.in(options.eventTypes)}`}
              ORDER BY sequence`
          : sql<EventRow>`
              SELECT sequence, occurred_at, command_id, payload FROM events
              WHERE session_id = ${options.sessionId}
                AND sequence > ${options.after} AND sequence <= ${options.upTo}
                AND ${options.eventTypes === undefined ? sql.literal("1") : sql`event_type IN ${sql.in(options.eventTypes)}`}
              ORDER BY sequence`
        ).pipe(
          Effect.map((rows) => rows.map(decodeEventRow)),
          storeRead("read events", "EventStore.readEvents")
        );

      const readTurnItems = (options: {
        readonly turnIds: ReadonlyArray<TurnId>;
        readonly upTo: number;
      }) =>
        Effect.gen(function* () {
          if (options.turnIds.length === 0) return new Map<TurnId, Array<TurnItem>>();

          const rows = yield* sql<{ turn_id: string; item_id: string; data: string }>`
            SELECT turn_id, item_id, data FROM turn_items
            WHERE turn_id IN ${sql.in(options.turnIds)} AND sequence <= ${options.upTo}
              AND subagent_id IS NULL
            ORDER BY sequence`;

          // An item completed twice keeps its first position and its latest content.
          const byTurn = new Map<TurnId, Map<string, TurnItem>>();

          for (const row of rows) {
            const turnId = TurnId.make(row.turn_id);
            const items = byTurn.get(turnId) ?? new Map<string, TurnItem>();
            items.set(row.item_id, TurnItemJson.decode(row.data));
            byTurn.set(turnId, items);
          }

          return new Map([...byTurn].map(([turnId, items]) => [turnId, [...items.values()]]));
        }).pipe(storeRead("read turn items", "EventStore.readTurnItems"));

      const turnsNaming = (options: {
        readonly turnIds: ReadonlyArray<TurnId>;
        readonly paths: ReadonlyArray<string>;
        readonly upTo: number;
      }) =>
        Effect.gen(function* () {
          if (options.turnIds.length === 0 || options.paths.length === 0) return [];
          // Loaded on first use: only a Teammate's reads ask.
          const { namingGlob, WRITTEN_WHERE } = yield* Effect.promise(() => import("./naming.ts"));
          const where = sql.literal(WRITTEN_WHERE);
          const named = sql.or(options.paths.map((path) => sql`${where} GLOB ${namingGlob(path)}`));

          const rows = yield* sql<{ turn_id: string }>`
            SELECT DISTINCT turn_id FROM turn_items
            WHERE turn_id IN ${sql.in(options.turnIds)} AND sequence <= ${options.upTo} AND ${named}`;

          return rows.map((row) => TurnId.make(row.turn_id));
        }).pipe(storeRead("search turn items", "EventStore.turnsNaming"));

      const readSubagents = (options: {
        readonly turnIds: ReadonlyArray<TurnId>;
        readonly upTo: number;
      }) =>
        Effect.gen(function* () {
          if (options.turnIds.length === 0) return new Map<TurnId, Array<SubagentDetail>>();

          const subagents = yield* sql<{ data: string }>`
            SELECT data FROM subagents WHERE turn_id IN ${sql.in(options.turnIds)}`;

          if (subagents.length === 0) return new Map<TurnId, Array<SubagentDetail>>();

          const rows = yield* sql<{ subagent_id: string; item_id: string; data: string }>`
            SELECT subagent_id, item_id, data FROM turn_items
            WHERE turn_id IN ${sql.in(options.turnIds)} AND sequence <= ${options.upTo}
              AND subagent_id IS NOT NULL
            ORDER BY sequence`;

          // As for a Turn: an item completed twice keeps its first position and its latest content.
          const items = new Map<string, Map<string, TurnItem>>();

          for (const row of rows) {
            const own = items.get(row.subagent_id) ?? new Map<string, TurnItem>();
            own.set(row.item_id, TurnItemJson.decode(row.data));
            items.set(row.subagent_id, own);
          }

          const byTurn = new Map<TurnId, Array<SubagentDetail>>();

          for (const row of subagents) {
            const subagent = SubagentJson.decode(row.data);
            const list = byTurn.get(subagent.turnId) ?? [];
            list.push(
              new SubagentDetail({ subagent, items: [...(items.get(subagent.id)?.values() ?? [])] })
            );
            byTurn.set(subagent.turnId, list);
          }

          for (const list of byTurn.values())
            list.sort((a, b) => a.subagent.startedAt.localeCompare(b.subagent.startedAt));

          return byTurn;
        }).pipe(Effect.mapError(storeError("read subagents")));

      const readTurns = (options: {
        readonly sessionId: SessionId;
        readonly beforeIndex: number | null;
        readonly limit: number | null;
      }) =>
        sql<{ data: string }>`
          SELECT data FROM (
            SELECT data, turn_index FROM turns
            WHERE session_id = ${options.sessionId}
              AND turn_index < ${options.beforeIndex ?? Number.MAX_SAFE_INTEGER}
            ORDER BY turn_index DESC
            LIMIT ${options.limit ?? -1}
          ) ORDER BY turn_index`.pipe(
          Effect.map((rows) => rows.map((row) => TurnJson.decode(row.data))),
          storeRead("read turns", "EventStore.readTurns")
        );

      const readTurn = (options: { readonly sessionId: SessionId; readonly turnId: TurnId }) =>
        sql<{ data: string }>`
          SELECT data FROM turns
          WHERE id = ${options.turnId} AND session_id = ${options.sessionId}`.pipe(
          Effect.map(([row]) => (row === undefined ? null : TurnJson.decode(row.data))),
          Effect.mapError(storeError("read a Turn"))
        );

      // The ids travel as one JSON parameter, so any number of sessions is one query.
      const readTurnIds = (sessionIds: ReadonlyArray<SessionId>) =>
        Effect.gen(function* () {
          const bySession = new Map<SessionId, Array<TurnId>>();

          if (sessionIds.length === 0) return bySession;

          const rows = yield* sql<{ session_id: string; id: string }>`
            SELECT session_id, id FROM turns
            WHERE session_id IN (SELECT value FROM json_each(${JSON.stringify(sessionIds)}))
            ORDER BY session_id, turn_index`;

          for (const row of rows) {
            const sessionId = SessionId.make(row.session_id);
            const ids = bySession.get(sessionId) ?? [];
            ids.push(TurnId.make(row.id));
            bySession.set(sessionId, ids);
          }

          return bySession;
        }).pipe(Effect.mapError(storeError("read Turn ids")));

      const lastKnownWorktree = (worktreeId: Worktree["id"], before?: number) =>
        worktreeDetectedRows(sql, worktreeId, before).pipe(
          Effect.map((rows) => {
            const event = rows[0] === undefined ? null : EventJson.decode(rows[0].payload);

            return Predicate.isTagged(event, "WorktreeDetected") ? event.worktree : null;
          }),
          Effect.mapError(storeError("read a Worktree"))
        );

      return EventStore.of({
        model: Ref.get(modelRef),
        memoryPrivacy,
        subagentReports: subagentReportReads(sql),
        hasStartupGraphs: (sessionId) => startupIndex.sessions.has(sessionId),
        setTurnAttemptSource: (source) => {
          mirror = source;

          return () => {
            if (mirror === source) mirror = undefined;
          };
        },
        hasQueuedInputNow: (sessionId) => startupIndex.queuedTurns.has(sessionId),
        hasQueuedInput: (sessionId) => Effect.sync(() => startupIndex.queuedTurns.has(sessionId)),
        markQueuedInput: (sessionId) =>
          Effect.map(Ref.get(modelRef), (model) => {
            const record = model.sessions.get(sessionId);
            const turn = record === undefined ? undefined : workingTurn(record);

            if (turn !== undefined) startupIndex.queuedTurns.set(sessionId, turn.id);
          }),
        startupGraphs: (sessionId) =>
          Effect.map(Ref.get(modelRef), (model) => startupIndex.graphs(model, sessionId)),
        commit,
        whileRemoving: (worktree, removal) =>
          fences.whileRemoving(
            worktree,
            commit({ commandId: null, decide: () => Effect.succeed([]) }),
            removal
          ),
        hasCommandReceipt: (id, outcome = "success") =>
          sql<{
            accepted: number;
          }>`SELECT rejection IS NULL AS accepted FROM command_receipts WHERE command_id = ${id}`.pipe(
            Effect.map(([row]) => row !== undefined && (outcome === "any" || row.accepted === 1)),
            Effect.mapError(storeError("read a command receipt"))
          ),
        subscribe: (options) => hub.subscribe(options),
        publishEphemeral: (item) => Effect.sync(() => hub.publish(item)),
        inFlight: (sessionId) => Effect.sync(() => hub.inFlight(sessionId)),
        subscriberCount: Effect.sync(() => hub.size),
        readEvents,
        readVulnerabilityEvents: (workspaceId, upTo) =>
          sql<EventRow>`SELECT sequence, occurred_at, command_id, payload FROM events
            WHERE event_type IN ${sql.in([...VULNERABILITY_EVENT_TAGS])}
              AND COALESCE(json_extract(payload, '$.workspaceId'), json_extract(payload, '$.vulnerability.workspaceId'), json_extract(payload, '$.sweep.workspaceId')) = ${workspaceId}
              AND sequence <= ${upTo} AND sequence > (
                SELECT COALESCE(MAX(sequence), 0) FROM events WHERE event_type = 'WorkspaceRemoved'
                  AND sequence <= ${upTo} AND json_extract(payload, '$.workspaceId') = ${workspaceId}
              )
            ORDER BY sequence`.pipe(
            Effect.map((rows) => rows.map(decodeEventRow)),
            Effect.mapError(storeError("read Vulnerability history"))
          ),
        readConstellationEvents: (options) =>
          sql<EventRow>`SELECT sequence, occurred_at, command_id, payload FROM events WHERE constellation_id = ${options.constellationId} AND sequence > ${options.after} AND sequence <= ${options.upTo} ORDER BY sequence`.pipe(
            Effect.map((rows) => rows.map(decodeEventRow)),
            Effect.mapError(storeError("read Constellation events"))
          ),
        readTurns,
        readTurn,
        readTurnIds,
        lastKnownWorktree,
        readTurnItems,
        readSubagents,
        turnsNaming,
        review: reviewReads(sql),
        credits: Effect.promise(async () => (await import("./turnCredits.ts")).creditReads(sql)),
        continuity: continuityStore(sql),
        origins: originStore(sql),
      });
    })
  );

  /** A migrated SQLite database at `filename` (`:memory:` in tests). */
  static readonly layerSqlite = (filename: string) =>
    EventStore.layer.pipe(
      Layer.provide(MigrationsLayer),
      Layer.provide(SqliteClient.layer({ filename })),
      Layer.orDie
    );

  /** The Host's database at `~/.polaris/state.sqlite`. */
  static readonly layerLive = Layer.unwrap(
    Effect.sync(() => {
      const file = paths().database;
      mkdirSync(dirname(file), { recursive: true });

      return EventStore.layerSqlite(file);
    })
  );
}

// ── Group commit (docs/adr/0002-group-commit.md) ────────────────────────────

interface Pending {
  readonly options: CommitOptions<Rejection>;
  readonly deferred: Deferred.Deferred<CommitResult, Rejection | ServiceError | WorktreeFenced>;
  /** The caller was interrupted before its batch started: skip it. */
  abandoned: boolean;
}

type Outcome = Exit.Exit<CommitResult, Rejection | ServiceError | WorktreeFenced>;

/** What the store's commit writes to and publishes on. */
interface CommitTarget {
  readonly sql: SqlClient.SqlClient;
  readonly modelRef: Ref.Ref<ReadModel>;
  readonly hub: LiveHub;
  readonly startupIndex: StartupGraphIndex;
  readonly attemptOf: TurnAttemptSource;
  readonly memoryPrivacy: MemoryPrivacyStore;
  readonly fences: ReturnType<typeof worktreeFences>;
}

/** One batch in progress: the model so far, and what it will write and publish. */
interface Batch {
  readonly now: string;
  next: ReadModel;
  starts?: Map<SessionId, ConstellationId> | undefined;
  readonly writes: Array<Effect.Effect<unknown, SqlError.SqlError>>;
  readonly published: Array<EventEnvelope>;
  /** Receipts written earlier in this batch, not yet visible in SQL. */
  readonly receipts: Map<CommandId, Receipt>;
  readonly fences: Set<SessionId>;
}

const sequenceOf = (value: number | null) => (value === null ? null : Sequence.make(value));

/** The store's `commit`: queued commits are decided in order and written one batch at a time. */
const groupCommit = ({
  sql,
  modelRef,
  hub,
  startupIndex,
  attemptOf,
  memoryPrivacy,
  fences: worktrees,
}: CommitTarget) =>
  Effect.gen(function* () {
    let queued: Array<Pending> = [];
    /** A drain is scheduled or running; later commits queue for it. */
    let writing = false;
    const context = yield* Effect.context<never>();
    const drainFixture = yield* DrainFixture;

    const receipts = commandReceipts(sql);

    const rejected = (
      batch: Batch,
      commandId: CommandId | null,
      cause: Cause.Cause<Rejection | ServiceError>
    ): Outcome => {
      const rejection = Cause.findErrorOption(cause);

      if (
        commandId !== null &&
        Option.isSome(rejection) &&
        !Predicate.isTagged(rejection.value, "ServiceError")
      ) {
        receipts.write(batch, commandId, { sequence: null, rejection: rejection.value });
      }

      return Exit.failCause(cause);
    };

    const currentAssignment = (batch: Batch, id: SessionId, model: ReadModel) =>
      startupIndex.currentAttempt(model, id, batch.starts?.get(id)) ?? attemptOf(id, model);

    const { inheritFence, deliveryFences, protectInBatch, validateDelivery } =
      commitFences(memoryPrivacy);

    const committed = Effect.fnUntraced(function* (
      batch: Batch,
      { commandId, admitDelivery }: CommitOptions<Rejection>,
      events: ReadonlyArray<DomainEvent>,
      transfers: ReadonlySet<SessionId> | undefined,
      checkedSession: SessionId | undefined,
      checkedAttempt: AttemptId | null | undefined
    ): Effect.fn.Return<Outcome> {
      const envelopes: Array<EventEnvelope> = [];
      const writeStart = batch.writes.length;
      const publishStart = batch.published.length;
      const fences = deliveryFences(batch, transfers);
      const startsBefore = batch.starts === undefined ? undefined : new Map(batch.starts);
      let next = batch.next;

      const decidedAgainst = batch.next;

      const current: TurnAttemptSource = (id, model) =>
        model === decidedAgainst && id === checkedSession && checkedAttempt !== undefined
          ? checkedAttempt
          : currentAssignment(batch, id, model);

      for (const event of events) {
        const envelope = new EventEnvelope({
          sequence: Sequence.make(next.sequence + 1),
          occurredAt: batch.now,
          commandId,
          event: bindTurnAttempt(next, event, current),
        });

        if (Predicate.isTagged(event, "AttemptStarted")) {
          (batch.starts ??= new Map()).set(event.attempt.sessionId, event.constellationId);
        }

        const after = project(next, envelope);
        batch.writes.push(
          writeEvent(sql, envelope),
          writeProjection(sql, { before: next, after }, envelope)
        );

        inheritFence(batch, fences, event, next);

        envelopes.push(envelope);
        batch.published.push(envelope);
        next = after;
      }

      if (admitDelivery !== undefined || fences !== undefined) {
        const admitted = yield* Effect.exit(validateDelivery(batch, next, fences, admitDelivery));

        if (Exit.isFailure(admitted)) {
          batch.writes.length = writeStart;
          batch.published.length = publishStart;
          batch.starts = startsBefore;

          return Exit.failCause(admitted.cause);
        }
      }

      if (fences !== undefined) for (const id of fences) batch.fences.add(id);
      batch.next = next;
      const sequence = envelopes.at(-1)?.sequence ?? null;

      if (commandId !== null) receipts.write(batch, commandId, { sequence, rejection: null });

      return Exit.succeed(CommitResult.Committed({ envelopes, sequence, model: next }));
    });

    /** A refused authorization, a reserved id or an earlier receipt answers without deciding. */
    const answeredEarlier = (batch: Batch, options: CommitOptions<Rejection>) =>
      Effect.gen(function* () {
        const { commandId, authorize } = options;

        if (authorize !== undefined) {
          const admitted = yield* Effect.exit(authorize);

          if (Exit.isFailure(admitted)) return Exit.failCause<Rejection>(admitted.cause);
        }

        if (commandId === null) return undefined;
        const reserved = reservedReceiptNamespace(commandId);

        if (reserved !== undefined && options.internalReceipt !== reserved)
          return Exit.fail(storeError("commit command with a reserved id")(commandId));
        const receipt = yield* receipts.find(batch, commandId);

        if (receipt === undefined) return undefined;

        return receipt.rejection === null
          ? Exit.succeed(CommitResult.Duplicate({ sequence: sequenceOf(receipt.sequence) }))
          : Exit.fail(receipt.rejection);
      });

    const decideCommand = (batch: Batch, options: CommitOptions<Rejection>) =>
      Effect.gen(function* () {
        const { commandId } = options;
        const earlier = yield* answeredEarlier(batch, options);

        if (earlier !== undefined) return earlier;

        const session = options.readTurnAssignment;

        const assigned =
          session === undefined ? undefined : currentAssignment(batch, session, batch.next);

        const transfers = memoryPrivacy.hasExposures() ? new Set<SessionId>() : undefined;

        const protectTransfer =
          transfers === undefined
            ? unprotectedTransfer
            : protectInBatch(batch, batch.next, transfers);

        const decided = yield* Effect.exit(
          options.decide(batch.next, protectTransfer, batch.published, assigned)
        );

        const receiptId = options.recordRejection === false ? null : commandId;

        if (Exit.isFailure(decided)) return rejected(batch, receiptId, decided.cause);

        const fenced = worktrees.blocking(batch.next, decided.value);

        if (fenced !== undefined) return Exit.fail(fenced);

        return yield* committed(batch, options, decided.value, transfers, session, assigned);
      });

    /** Decide one command against the batch's model so far. */
    const decideOne = Effect.fnUntraced(function* (
      batch: Batch,
      options: CommitOptions<Rejection>
    ) {
      const { alsoReceipt } = options;

      if (alsoReceipt !== undefined && reservedReceiptNamespace(alsoReceipt) !== undefined)
        return Exit.fail(storeError("commit command with a reserved id")(alsoReceipt));
      const outcome = yield* decideCommand(batch, options);

      if (alsoReceipt !== undefined && Exit.isSuccess(outcome))
        yield* receipts.alias(batch, alsoReceipt, outcome.value.sequence);

      return outcome;
    });

    const runBatch = (pending: ReadonlyArray<Pending>) =>
      Effect.gen(function* () {
        const batch: Batch = {
          now: new Date(yield* Clock.currentTimeMillis).toISOString(),
          next: yield* Ref.get(modelRef),
          writes: [],
          published: [],
          receipts: new Map(),
          fences: new Set(),
        };

        const outcomes: Array<Outcome> = [];

        for (const { options } of pending) outcomes.push(yield* decideOne(batch, options));

        if (batch.writes.length > 0) {
          yield* sql
            .withTransaction(Effect.forEach(batch.writes, (write) => write, { discard: true }))
            .pipe(Effect.mapError(storeError("commit events")));
        }

        yield* Ref.update(modelRef, () => {
          memoryPrivacy.committed(batch.fences);

          for (const envelope of batch.published) startupIndex.committed(envelope.event);

          return batch.next;
        });

        for (const envelope of batch.published) {
          const event = envelope.event;
          const related = startupSessions(event, batch.next);

          const sessionId = sessionOf(event);

          const polarisParent = Predicate.isTagged(event, "SessionCreated")
            ? event.session.subagent?.parentSessionId
            : sessionId === null
              ? undefined
              : batch.next.sessions.get(sessionId)?.session.subagent?.parentSessionId;

          hub.publish(
            LiveItem.Event(
              polarisParent === undefined
                ? { envelope, sessionId }
                : { envelope, sessionId, polarisParent }
            ),
            related
          );
        }

        return outcomes;
      }).pipe(memoryPrivacy.serialize);

    const settle = (batch: ReadonlyArray<Pending>, outcomes: ReadonlyArray<Outcome>) => {
      for (let i = 0; i < batch.length; i++) Deferred.doneUnsafe(batch[i]!.deferred, outcomes[i]!);
    };

    /** A failed batch settles each of its commands with the batch's failure. */
    const failedWith = (result: Exit.Exit<unknown, ServiceError>, size: number): Array<Outcome> =>
      Exit.isFailure(result)
        ? Array.from({ length: size }, () => Exit.failCause(result.cause))
        : [];

    const writeBatch = (taken: ReadonlyArray<Pending>) =>
      Effect.gen(function* () {
        const batch = taken.filter((pending) => !pending.abandoned);

        if (batch.length === 0) return;
        const result = yield* Effect.exit(runBatch(batch));

        if (Exit.isSuccess(result)) return settle(batch, result.value);

        if (batch.length === 1) return settle(batch, failedWith(result, 1));

        // A failed batch wrote nothing: commit its commands one by one, so one bad command only fails itself.
        for (const pending of batch) {
          const single = yield* Effect.exit(runBatch([pending]));
          settle([pending], Exit.isSuccess(single) ? single.value : failedWith(single, 1));
        }
      }).pipe(Effect.uninterruptible);

    const writeTaken = Effect.fnUntraced(function* (taken: ReadonlyArray<Pending>) {
      let begin = 0;

      // Privacy admission reads committed projections and membership history, not staged events.
      for (let i = 0; i < taken.length; i++) {
        const pending = taken[i]!;

        if (pending.options.authorize === undefined) continue;

        if (begin < i) yield* writeBatch(taken.slice(begin, i));
        yield* writeBatch([pending]);
        begin = i + 1;
      }

      if (begin < taken.length) yield* writeBatch(begin === 0 ? taken : taken.slice(begin));
    });

    /** Schedules the drain; the caller has just seen that none is scheduled or running. */
    const schedule = (): void => {
      writing = true;
      // A microtask: the fibers running now queue their commits first (docs/adr/0002-group-commit.md).
      queueMicrotask(() => Effect.runForkWith(context)(drain));
    };

    /** Writes batches until nothing is queued. */
    const drain = Effect.gen(function* () {
      if (drainFixture?.beforeTake !== undefined) yield* drainFixture.beforeTake;

      while (queued.length > 0) {
        const taken = queued;
        queued = [];
        yield* writeTaken(taken);
      }

      if (drainFixture?.afterEmpty !== undefined) yield* drainFixture.afterEmpty;
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          writing = false;

          // A commit queued after the loop's last check has no writer yet: start one.
          if (queued.length > 0) schedule();
        })
      ),
      Effect.uninterruptible
    );

    const submit = <E extends Rejection>(options: CommitOptions<E>) =>
      Effect.suspend(() => {
        const pending: Pending = {
          options,
          deferred: Deferred.makeUnsafe(),
          abandoned: false,
        };

        queued.push(pending);

        if (!writing) schedule();

        // SAFETY: a command id names one command, so a rejection replayed from its receipt is one its `decide` failed with.
        return Deferred.await(pending.deferred).pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              pending.abandoned = true;
            })
          )
        ) as Effect.Effect<CommitResult, E | ServiceError | WorktreeFenced>;
      });

    return decidedAfterRelease(submit);
  });
