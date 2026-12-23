import {
  PRIVATE_SHARE_REFUSAL,
  type DomainEvent,
  SessionId,
  type Share,
  ShareTarget,
  SharedMemoryError,
} from "@polaris/protocol";
import { Effect, Predicate, Semaphore } from "effect";
import type { SqlClient } from "effect/sql";
import { ServiceError } from "../services.ts";
import { sharedMemoryTarget } from "../shares/shared.ts";
import type { ReadModel } from "./model.ts";
import { sessionLineage } from "./sessionLineage.ts";

const covered = (model: ReadModel, all: ReadonlyArray<Share>, id: SessionId) =>
  all.some(({ target }) => sharedMemoryTarget(model, target, id));

const addsCoverage = (
  before: ReadModel,
  after: ReadModel,
  targets: ReadonlyArray<ShareTarget>,
  ids: Iterable<SessionId>
) => {
  for (const id of ids)
    if (
      targets.some(
        (target) => sharedMemoryTarget(after, target, id) && !sharedMemoryTarget(before, target, id)
      )
    )
      return true;

  return false;
};

/** With the Shares unread, any Constellation may be shared: only membership can add coverage. */
const everyConstellation = (model: ReadModel) =>
  [...model.constellations.keys()].map((constellationId) =>
    ShareTarget.cases.Constellation.make({ constellationId })
  );

const ineligible = () =>
  new SharedMemoryError({
    reason: "ineligible",
    message: "This session cannot receive private shared memory.",
    fix: "Use a private agent session that has not been shared.",
  });

export const memoryPrivacyStore = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  model: Effect.Effect<ReadModel>
) {
  const fenced = new Set(
    (yield* sql<{ session_id: string }>`SELECT session_id FROM private_memory_exposures`).map(
      ({ session_id }) => SessionId.make(session_id)
    )
  );

  const lock = yield* Semaphore.make(1);
  const serialize = lock.withPermits(1);
  let shares: Effect.Effect<ReadonlyArray<Share>> | undefined;

  const historicalMembership = (ids: ReadonlyArray<SessionId>, all: ReadonlyArray<Share>) => {
    const graphs = all.flatMap(({ target }) =>
      Predicate.isTagged(target, "Constellation") ? [target.constellationId] : []
    );

    if (graphs.length === 0) return Effect.succeed(false);

    // A session subscription was authorized at its start, before a Lead or Navigator left.
    return sql`
      WITH lineage(id) AS (SELECT value FROM json_each(${JSON.stringify(ids)}))
      SELECT 1 FROM events
      WHERE constellation_id IN (SELECT value FROM json_each(${JSON.stringify(graphs)}))
        AND (
          (event_type IN ('NavigatorAttached', 'InspectionStarted')
            AND json_extract(payload, '$.sessionId') IN lineage)
          OR (event_type = 'AttemptStarted' AND json_extract(payload, '$.attempt.sessionId') IN lineage)
          OR (event_type = 'LeadChanged' AND json_extract(payload, '$.to') IN lineage)
          OR (event_type = 'ConstellationStarted' AND (
            json_extract(payload, '$.constellation.leadSessionId') IN lineage
            OR json_extract(payload, '$.constellation.navigatorSessionId') IN lineage
          ))
        ) LIMIT 1`.pipe(
      Effect.map((rows) => rows.length > 0),
      Effect.orElseSucceed(() => true)
    );
  };

  const lineageIsPrivate = (current: ReadModel, id: SessionId, all: ReadonlyArray<Share>) => {
    const ids = [...sessionLineage(current, [id])];

    return ids.some((id) => !current.sessions.has(id) || covered(current, all, id))
      ? Effect.succeed(false)
      : Effect.map(historicalMembership(ids, all), (shared) => !shared);
  };

  const privateIn = (current: ReadModel, id: SessionId) =>
    shares === undefined
      ? Effect.succeed(false)
      : Effect.flatMap(shares, (all) => lineageIsPrivate(current, id, all));

  const isPrivate = (id: SessionId) => Effect.flatMap(model, (current) => privateIn(current, id));

  const refusal = () => new ServiceError({ service: "store", message: PRIVATE_SHARE_REFUSAL });

  const persist = (id: SessionId) => sql`
    INSERT OR IGNORE INTO private_memory_exposures (session_id) VALUES (${id})`;

  return {
    serialize,
    isPrivate,
    exposed: (id: SessionId) => fenced.has(id),
    hasExposures: () => fenced.size !== 0,
    allowsTarget: (current: ReadModel, target: ShareTarget) => {
      for (const id of sessionLineage(current, fenced))
        if (sharedMemoryTarget(current, target, id)) return false;

      return true;
    },
    bindShares: (source: Effect.Effect<ReadonlyArray<Share>>) => {
      shares = source;
    },
    /** Called inside serialize, after rechecking live eligibility. */
    recordExposure: Effect.fnUntraced(function* (id: SessionId) {
      if (!(yield* isPrivate(id))) return yield* ineligible();

      if (fenced.has(id)) return;
      yield* persist(id).pipe(
        Effect.mapError(
          () =>
            new SharedMemoryError({
              reason: "storage",
              message: "Could not keep this session private.",
              fix: "Check the host database and try again.",
            })
        )
      );
      fenced.add(id);
    }, Effect.uninterruptible),
    privateIn,
    fenceOnTransfer: (
      event: DomainEvent,
      before: ReadModel,
      current: ReadonlySet<SessionId>,
      staged: ReadonlySet<SessionId>
    ) => {
      const protectedSession = (id: SessionId) =>
        fenced.has(id) || current.has(id) || staged.has(id);

      if (Predicate.isTagged(event, "LeadChanged"))
        return protectedSession(event.from) ? event.to : null;

      if (Predicate.isTagged(event, "NavigatorWatched")) {
        const lead = before.constellations.get(event.constellationId)?.graph.leadSessionId;

        return lead !== undefined && event.leadTurnIds.length > 0 && protectedSession(lead)
          ? event.navigatorSessionId
          : null;
      }

      if (!Predicate.isTagged(event, "SessionCreated")) return null;
      const { id, parentSessionId, forkedFromTurnId } = event.session;

      const inherits =
        forkedFromTurnId !== null && parentSessionId !== null && protectedSession(parentSessionId);

      return fenced.has(id) || inherits ? id : null;
    },
    persist,
    committed: (ids: ReadonlySet<SessionId>) => {
      for (const id of ids) fenced.add(id);
    },
    /** Called on the prospective model before a membership change becomes visible. */
    validate: Effect.fnUntraced(function* (
      before: ReadModel,
      next: ReadModel,
      inherited: ReadonlySet<SessionId>,
      staged: ReadonlySet<SessionId>
    ) {
      for (const id of inherited) if (!(yield* privateIn(next, id))) return refusal();

      // Expiry alone can be reversed by a wall-clock rollback; only revocation ends coverage here.
      const publishable =
        shares === undefined
          ? everyConstellation(next)
          : (yield* shares).flatMap(({ revokedAt, target }) =>
              revokedAt === null ? [target] : []
            );

      if (publishable.length === 0 || before.constellations === next.constellations) return null;

      // Refuse newly covered lineage, without freezing unrelated changes to pre-existing graphs.
      return addsCoverage(before, next, publishable, sessionLineage(next, [...fenced, ...staged]))
        ? refusal()
        : null;
    }),
  };
});

type MemoryPrivacy = Effect.Success<ReturnType<typeof memoryPrivacyStore>>;

export type MemoryPrivacyBoundary = Pick<
  MemoryPrivacy,
  | "serialize"
  | "isPrivate"
  | "exposed"
  | "hasExposures"
  | "allowsTarget"
  | "bindShares"
  | "recordExposure"
>;

export type MemoryPrivacyStore = Effect.Success<ReturnType<typeof memoryPrivacyStore>>;
