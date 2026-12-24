import type {
  Attempt,
  AttemptId,
  Constellation,
  ConstellationId,
  PlanLimit,
  RemoteAttemptEnd,
  SessionId,
  TurnId,
} from "@polaris/protocol";
import { Effect, Predicate, Stream } from "effect";
import type { ConstellationRecord } from "../../store/constellation.ts";
import type { SessionRecord } from "../../store/model.ts";
import { finding, refusal } from "../decision.ts";
import { latestAttempt } from "../projections.ts";
import { EventStore } from "../../store/EventStore.ts";
import { capacityResetsAt, classifyFailure } from "../failureKind.ts";
import { decideConstellationJournal } from "../journal.ts";
import { ConstellationOwner } from "../runtime.ts";
import { journalContext } from "./journal.ts";
import { attemptLease } from "./lease.ts";

/** Only a failed current local worker settles mechanically; an Offline Host retains its Attempt. */
export const settleFailedWorker = Effect.fn("Constellation.settleFailedWorker")(function* (
  id: ConstellationId,
  sessionId: SessionId,
  turnId: TurnId,
  limits: Effect.Effect<ReadonlyArray<PlanLimit>> = Effect.succeed([])
) {
  const store = yield* EventStore;
  const owner = yield* ConstellationOwner;
  // Read before the commit: the decision stays pure and the Usage index stays outside the lock.
  const known = yield* limits;
  yield* store.commit({
    commandId: null,
    decide: (model) => {
      const graph = model.constellations.get(id);
      const record = model.sessions.get(sessionId);

      const attempt = graph?.graph.attempts.findLast(
        (a) => a.sessionId === sessionId && a.state === "working"
      );

      if (
        graph === undefined ||
        record === undefined ||
        attempt === undefined ||
        graph.graph.hostId !== owner ||
        attempt.hostId !== owner ||
        (record.turns.at(-1)?.startedAt ?? "") < attempt.startedAt ||
        graph.graph.leadSessionId === sessionId ||
        graph.stale.has(attempt.id) ||
        record.session.state !== "failed" ||
        record.turns.at(-1)?.id !== turnId
      )
        return Effect.succeed([]);

      const now = new Date().toISOString();
      const failureKind = classifyFailure(record.session.lastError);

      // Capacity is reported, never redispatched: the Lead decides when and where to retry.
      const decision = decideConstellationJournal(
        graph,
        {
          type: "settle",
          attemptId: attempt.id,
          outcome: "failed",
          reason: record.session.lastError ?? "The worker Harness failed",
          failureKind,
          resetsAt:
            failureKind === "capacity"
              ? capacityResetsAt(record.session.harness, known, now)
              : null,
        },
        journalContext(graph, now)
      );

      return decision.rejection === null
        ? Effect.succeed(decision.events)
        : Effect.fail(decision.rejection);
    },
  });
});

export const WORKER_ARCHIVED: RemoteAttemptEnd = {
  outcome: "lost",
  reason: "The worker's Agent Session was archived",
};

const isArchived = (record: SessionRecord | undefined) => record?.session.state === "archived";

/** An Attempt with no result yet, in a Constellation that still runs its workers. */
export const unfinishedAttempt = (graph: Constellation, attempt: Attempt) =>
  (attempt.state === "working" || attempt.state === "blocked") &&
  graph.state !== "completed" &&
  graph.state !== "archived" &&
  latestAttempt(graph, attempt.taskId)?.id === attempt.id;

/** Another Host's time as a plain ISO time, or null: status and the Lead's Turns print it. */
const readTimestamp = (value: string | null | undefined) => {
  const at = Date.parse(value ?? "");

  return Number.isNaN(at) ? null : new Date(at).toISOString();
};

/** Settle an unfinished Attempt whose worker can't go on; one that already ended is refused. */
export const decideAttemptEnd = (
  record: ConstellationRecord,
  attemptId: AttemptId,
  end: RemoteAttemptEnd,
  now: string
) => {
  const attempt = record.graph.attempts.find((a) => a.id === attemptId);

  if (attempt === undefined || !unfinishedAttempt(record.graph, attempt))
    return {
      events: [],
      rejection: refusal(record, [
        finding(
          "E-SETTLED",
          `Attempt ${attemptId} already has a result`,
          "Read status for the Task's latest Attempt."
        ),
      ]),
    };

  return decideConstellationJournal(
    record,
    {
      type: "settle",
      attemptId,
      outcome: end.outcome,
      reason: end.reason,
      failureKind: end.outcome === "failed" ? classifyFailure(end.reason) : null,
      resetsAt: readTimestamp(end.resetsAt),
    },
    journalContext(record, now)
  );
};

/**
 * Settle this Host's own Attempt when its worker can't go on. `ended` is asked again inside the
 * commit, so an Attempt that moved on meanwhile is left alone, as is a stale one.
 */
export const settleEndedAttempt = Effect.fn("Constellation.settleEndedAttempt")(function* (
  attemptId: AttemptId,
  end: RemoteAttemptEnd,
  ended: (session: SessionRecord | undefined) => boolean = () => true
) {
  const store = yield* EventStore;
  const owner = yield* ConstellationOwner;
  yield* store.commit({
    commandId: null,
    decide: (model) => {
      const record = [...model.constellations.values()].find((r) =>
        r.graph.attempts.some((a) => a.id === attemptId)
      );

      const attempt = record?.graph.attempts.find((a) => a.id === attemptId);

      if (
        record === undefined ||
        attempt === undefined ||
        record.graph.hostId !== owner ||
        attempt.hostId !== owner ||
        record.stale.has(attemptId) ||
        !unfinishedAttempt(record.graph, attempt) ||
        !ended(model.sessions.get(attempt.sessionId))
      )
        return Effect.succeed([]);

      const decision = decideAttemptEnd(record, attemptId, end, new Date().toISOString());

      return decision.rejection === null
        ? Effect.succeed(decision.events)
        : Effect.fail(decision.rejection);
    },
  });
});

/** An archived Agent Session runs no Turn, so its unfinished Attempts settle lost. */
const settleArchivedWorkers = Effect.fn("Constellation.settleArchivedWorkers")(function* () {
  const { constellations, sessions } = yield* (yield* EventStore).model;

  for (const { graph } of constellations.values())
    for (const attempt of graph.attempts)
      if (unfinishedAttempt(graph, attempt) && isArchived(sessions.get(attempt.sessionId)))
        yield* settleEndedAttempt(attempt.id, WORKER_ARCHIVED, isArchived).pipe(
          Effect.catchCause((cause) =>
            Effect.logError("An archived worker's Attempt remains unsettled", cause)
          )
        );
});

/** Settles archived workers now and at each archive; a dropped subscription sweeps them again. */
export const watchArchivedWorkers = Effect.scoped(
  Effect.gen(function* () {
    const archives = yield* (yield* EventStore).subscribe({
      filter: (item) =>
        Predicate.isTagged(item, "Event") &&
        Predicate.isTagged(item.envelope.event, "SessionStateChanged") &&
        item.envelope.event.state === "archived",
    });

    yield* settleArchivedWorkers();
    yield* archives.pipe(Stream.runForEach(settleArchivedWorkers));
  })
).pipe(Effect.forever);

/** A lease that ran out settles its Attempt lost; the decision re-derives it from the fold. */
export const settleExpiredLease = Effect.fn("Constellation.settleExpiredLease")(function* (
  id: ConstellationId,
  attemptId: AttemptId,
  now: number
) {
  const store = yield* EventStore;
  const owner = yield* ConstellationOwner;
  yield* store.commit({
    commandId: null,
    decide: (model) => {
      const graph = model.constellations.get(id);
      const attempt = graph?.graph.attempts.find((a) => a.id === attemptId);

      const lease =
        graph === undefined || attempt === undefined
          ? null
          : attemptLease(graph, attempt, model.sessions, owner);

      if (graph === undefined || lease === null || lease.until > now) return Effect.succeed([]);

      const decision = decideConstellationJournal(
        graph,
        { type: "settle", attemptId, outcome: "lost", reason: lease.reason },
        journalContext(graph, new Date(now).toISOString())
      );

      return decision.rejection === null
        ? Effect.succeed(decision.events)
        : Effect.fail(decision.rejection);
    },
  });
});
