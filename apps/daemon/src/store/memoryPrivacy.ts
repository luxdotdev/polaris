import {
  PRIVATE_SHARE_REFUSAL,
  type DomainEvent,
  SessionId,
  type Share,
  type ShareTarget,
  SharedMemoryError,
} from "@polaris/protocol";
import { Effect, Predicate, Semaphore } from "effect";
import type { SqlClient } from "effect/sql";
import { ServiceError } from "../services.ts";
import { sharedMemoryTarget } from "../shares/shared.ts";
import type { ReadModel } from "./model.ts";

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

  const historicalMembership = (sessionId: SessionId, all: ReadonlyArray<Share>) => {
    const graphs = all.flatMap(({ target }) =>
      Predicate.isTagged(target, "Constellation") ? [target.constellationId] : []
    );

    if (graphs.length === 0) return Effect.succeed(false);

    // A session subscription was authorized at its start, before a Lead or Navigator left.
    return sql`
      SELECT 1 FROM events
      WHERE constellation_id IN (SELECT value FROM json_each(${JSON.stringify(graphs)}))
        AND (
          (event_type IN ('NavigatorAttached', 'InspectionStarted')
            AND json_extract(payload, '$.sessionId') = ${sessionId})
          OR (event_type = 'AttemptStarted' AND json_extract(payload, '$.attempt.sessionId') = ${sessionId})
          OR (event_type = 'LeadChanged' AND json_extract(payload, '$.to') = ${sessionId})
          OR (event_type = 'ConstellationStarted' AND (
            json_extract(payload, '$.constellation.leadSessionId') = ${sessionId}
            OR json_extract(payload, '$.constellation.navigatorSessionId') = ${sessionId}
          ))
        ) LIMIT 1`.pipe(
      Effect.map((rows) => rows.length > 0),
      Effect.orElseSucceed(() => true)
    );
  };

  const previouslyShared = (current: ReadModel, sessionId: SessionId, all: ReadonlyArray<Share>) =>
    all.some(({ target }) => sharedMemoryTarget(current, target, sessionId))
      ? Effect.succeed(true)
      : historicalMembership(sessionId, all);

  const isShared = Effect.fnUntraced(function* (sessionId: SessionId) {
    if (shares === undefined) return true;
    const all = yield* shares;

    if (all.length === 0) return false;

    return yield* previouslyShared(yield* model, sessionId, all);
  });

  const refusal = () => new ServiceError({ service: "store", message: PRIVATE_SHARE_REFUSAL });

  const persist = (id: SessionId) => sql`
    INSERT OR IGNORE INTO private_memory_exposures (session_id) VALUES (${id})`;

  return {
    serialize,
    isShared,
    exposed: (id: SessionId) => fenced.has(id),
    hasExposures: () => fenced.size !== 0,
    allowsTarget: (current: ReadModel, target: ShareTarget) =>
      ![...fenced].some((id) => sharedMemoryTarget(current, target, id)),
    bindShares: (source: Effect.Effect<ReadonlyArray<Share>>) => {
      shares = source;
    },
    /** Called inside serialize, after rechecking live eligibility. */
    recordExposure: Effect.fnUntraced(function* (id: SessionId) {
      if (!(yield* model).sessions.has(id) || (yield* isShared(id))) return yield* ineligible();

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
      next: ReadModel,
      inherited: ReadonlySet<SessionId>,
      staged: ReadonlySet<SessionId>
    ) {
      if (shares === undefined || fenced.size + inherited.size + staged.size === 0) return null;
      const all = yield* shares;

      for (const id of inherited) if (yield* previouslyShared(next, id, all)) return refusal();

      // Expiry alone can be reversed by a wall-clock rollback; only revocation ends coverage here.
      const publishable = all.filter((share) => share.revokedAt === null);

      if (publishable.length === 0) return null;

      for (const id of new Set([...fenced, ...staged, ...inherited]))
        if (publishable.some(({ target }) => sharedMemoryTarget(next, target, id)))
          return refusal();

      return null;
    }),
  };
});

type MemoryPrivacy = Effect.Success<ReturnType<typeof memoryPrivacyStore>>;

export type MemoryPrivacyBoundary = Pick<
  MemoryPrivacy,
  | "serialize"
  | "isShared"
  | "exposed"
  | "hasExposures"
  | "allowsTarget"
  | "bindShares"
  | "recordExposure"
>;
