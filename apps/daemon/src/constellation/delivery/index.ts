import { activeAttempt } from "../projections.ts";
import { expiredMessageReason } from "../heldMessages.ts";
import { unqueuedLeadQuestions } from "../leadQuestions.ts";
import {
  type Attempt,
  type ConstellationId,
  type SessionId,
  type TurnId,
  type DomainEvent,
} from "@polaris/protocol";
import {
  Clock,
  Context,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Option,
  Predicate,
  Scope,
  Semaphore,
  Stream,
} from "effect";
import { emptyResources } from "../../resources/model.ts";
import { hasWorkerAdmission } from "../../resources/workerAdmission.ts";
import { EventStore } from "../../store/EventStore.ts";
import { UsageIndex } from "../../usage/index.ts";
import { graphEvent, type ConstellationRecord } from "../../store/constellation.ts";
import { checkLeadQuestions, LEAD_PROSE_BATCH } from "../navigator/proseBackstop.ts";
import { reaskNavigator } from "../navigator/reask.ts";
import { ConstellationOwner } from "../runtime.ts";
import { ConstellationLiveness } from "../liveness.ts";
import { performHandover } from "../handover/index.ts";
import { InspectionRunner } from "../inspection/runner.ts";
import { LoopRunner } from "../loop/runner.ts";
import { nextRemoteHeadDeadline } from "../inspection/wake.ts";
import { ConstellationBranchStatus } from "../transfers/branches.ts";
import { digestWindow, type DigestWindow } from "./format.ts";
import { nextDigest, type DigestSchedule } from "./schedule.ts";
import { commitJournal } from "./journal.ts";
import { deliverLocalInput, nudgeSilentWorker } from "./local.ts";
import { deliverDigest } from "./digest.ts";
import { watchWindow } from "./watch.ts";
import { DaemonListening } from "../../transport/listening.ts";
import { queuedWatchRecoveries, resumeQueuedWatch } from "./watchRecovery.ts";
import { deliverWatch, type WatchMark } from "./watchTurn.ts";
import { settleArchivedWorkers, settleExpiredLease, settleFailedWorker } from "./failures.ts";
import { leases, nextLeaseExpiry } from "./lease.ts";
import { acceptedBlockInput, unblocksAttempt } from "../blocked.ts";
import { pendingInputs, type PendingInput } from "./messages.ts";
import { expiredWaits } from "./waits.ts";
import { nextWaitExpiry } from "../stall.ts";
import {
  ConstellationSessionEffects,
  ConstellationRemoteDelivery,
  DeliveryInput,
} from "./inputs.ts";

const inputCause = (attempt: Attempt, { boundary }: PendingInput) => {
  if (boundary === "answer" && attempt.blockedOn.length === 0) return "answer";

  if (attempt.state === "blocked") return "unblock";

  return boundary === undefined ? "message" : "boundary";
};

interface Timer {
  readonly at: number;
  due: boolean;
  fiber?: Fiber.Fiber<void> | undefined;
}

interface DigestTimer extends Timer, DigestSchedule {}

type ServiceFailure =
  | import("@polaris/protocol").ConstellationRejected
  | import("../../services.ts").ServiceError;

interface Job {
  readonly key: string;
  readonly fiber: Fiber.Fiber<void>;
}

/** Observe completed recovery and event handling, not the separately forked input jobs. */
export class DeliveryObserved extends Context.Reference<
  ((sequence: number) => Effect.Effect<void>) | undefined
>("polaris/daemon/constellation/DeliveryObserved", { defaultValue: () => undefined }) {}

export type DeliveryInputObservation = {
  readonly inputId: string;
  readonly sessionId: SessionId;
} & (
  | { readonly phase: "registered" | "retired" }
  | { readonly phase: "waiting"; readonly turnId: TurnId }
);

/** Forked input job milestones, separate from the event observer watermark. */
export class DeliveryInputObserved extends Context.Reference<
  ((observation: DeliveryInputObservation) => Effect.Effect<void>) | undefined
>("polaris/daemon/constellation/DeliveryInputObserved", { defaultValue: () => undefined }) {}

const make = Effect.gen(function* () {
  const store = yield* EventStore;
  const observed = yield* DeliveryObserved;
  const observedInput = yield* DeliveryInputObserved;
  const owner = yield* ConstellationOwner;
  const remote = yield* ConstellationRemoteDelivery;
  const liveness = yield* ConstellationLiveness;
  const inspections = yield* InspectionRunner;
  const loops = yield* LoopRunner;
  const branches = yield* ConstellationBranchStatus;
  const usage = yield* Effect.serviceOption(UsageIndex);
  const queued = new Map<SessionId, number>();
  const scope = yield* Scope.Scope;

  const dependencies = yield* Effect.context<
    EventStore | ConstellationOwner | ConstellationSessionEffects
  >();

  const gate = yield* Semaphore.make(1);
  const timers = new Map<ConstellationId, DigestTimer>();
  /** One Navigator wake per Constellation (ADR 0124): its Lead's ended Turns, coalesced. */
  const watchTimers = new Map<ConstellationId, Timer>();
  const watchMarks = new Map<ConstellationId, WatchMark>();
  /** One worker wake per Constellation: its next held wait (ENG-742) or lease (ENG-1015) runs out. */
  const waitTimers = new Map<ConstellationId, Timer>();
  /** Expired waits already handed to the nudge, by `[attemptId, turnId]`. */
  const expired = new Set<string>();
  const handovers = new Map<ConstellationId, Job>();
  const inputs = new Set<string>();
  const listening = yield* DaemonListening;
  let recoveries: ReturnType<typeof queuedWatchRecoveries> = new Map();
  let running = false;
  let sequence = 0;

  const cancelTimer = Effect.fnUntraced(function* (
    id: ConstellationId,
    map: Map<ConstellationId, Timer> = timers
  ) {
    const timer = map.get(id);
    map.delete(id);

    if (timer?.fiber !== undefined) yield* Fiber.interrupt(timer.fiber);
  });

  const acknowledge = Effect.fn("ConstellationDelivery.acknowledge")(function* (
    id: string,
    sessionId: SessionId
  ) {
    for (const graph of (yield* store.model).constellations.values()) {
      if (graph.graph.hostId !== owner) continue;

      const source = [
        ...graph.sentMessages.keys(),
        ...graph.peers.keys(),
        ...graph.graph.attempts.flatMap((a) => {
          const input = acceptedBlockInput(graph, a);

          return input === null ? [] : [input.id];
        }),
      ].find((sourceId) => sourceId === id || JSON.stringify([sourceId, sessionId]) === id);

      if (source !== undefined)
        yield* commitJournal(graph.graph.id, {
          type: "inputDelivered",
          id: source,
          sessionId,
          turnEvents: [],
        });
    }
  });

  const retireInput = (key: string, input: PendingInput) =>
    Effect.sync(() => {
      inputs.delete(key);
    }).pipe(
      Effect.andThen(
        () =>
          observedInput?.({ phase: "retired", inputId: input.id, sessionId: input.sessionId }) ??
          Effect.void
      )
    );

  const sendInputs = Effect.fnUntraced(function* (id: ConstellationId) {
    const model = yield* store.model;
    const record = model.constellations.get(id);

    if (record === undefined || record.graph.hostId !== owner || record.graph.state === "archived")
      return;

    for (const input of pendingInputs(record)) {
      const attempt = record.graph.attempts.findLast((a) => a.sessionId === input.sessionId);

      if (attempt?.state === "blocked" && !unblocksAttempt(record, attempt, input.id)) continue;

      const key = JSON.stringify([input.id, input.sessionId]);

      if (inputs.has(key) || (attempt !== undefined && record.stale.has(attempt.id))) continue;
      inputs.add(key);

      if (attempt === undefined || attempt.hostId === owner) {
        if (!hasWorkerAdmission(store, input.sessionId)) {
          inputs.delete(key);
          yield* deliverLocalInput(id, input, false);
          continue;
        }

        yield* deliverLocalInput(
          id,
          input,
          true,
          (turnId) =>
            observedInput?.({
              phase: "waiting",
              inputId: input.id,
              sessionId: input.sessionId,
              turnId,
            }) ?? Effect.void
        ).pipe(
          Effect.provide(dependencies),
          Effect.catchCause((cause) =>
            Effect.logError("Local Constellation input remains queued", cause)
          ),
          Effect.ensuring(retireInput(key, input)),
          Effect.forkIn(scope)
        );
        continue;
      }

      yield* (
        observedInput?.({ phase: "registered", inputId: input.id, sessionId: input.sessionId }) ??
          Effect.void
      );
      yield* remote
        .send({
          id: key,
          ownerHostId: owner,
          workerHostId: attempt.hostId,
          constellationId: id,
          attemptId: attempt.id,
          sessionId: input.sessionId,
          input: DeliveryInput.Turn({
            text: input.text,
            cause: inputCause(attempt, input),
          }),
        })
        .pipe(
          Effect.flatMap((result) =>
            result === "expired" ? Effect.void : acknowledge(input.id, input.sessionId)
          ),
          Effect.catchCause((cause) =>
            Effect.logError("Remote Constellation input remains queued", cause)
          ),
          Effect.ensuring(retireInput(key, input)),
          Effect.forkIn(scope)
        );
    }
  });

  /** A wait that ran out with no Turn after it gets the silent-end nudge, or its Stopped. */
  const nudgeExpired = Effect.fnUntraced(function* (id: ConstellationId, now: number) {
    const model = yield* store.model;
    const record = model.constellations.get(id);

    if (record === undefined || record.graph.state !== "running") return;

    for (const wait of expiredWaits(record, model.sessions, owner, now)) {
      const key = JSON.stringify([wait.attemptId, wait.turnId]);

      if (expired.has(key)) continue;
      expired.add(key);
      yield* nudgeSilentWorker(id, wait.sessionId, wait.turnId).pipe(
        Effect.provide(dependencies),
        Effect.catchCause((cause) => Effect.logError("Expired wait nudge failed", cause)),
        Effect.forkIn(scope)
      );
    }
  });

  const workerWake = (
    record: ConstellationRecord,
    model: Effect.Success<typeof store.model>,
    now: number
  ) => {
    const source = { hostId: owner, resources: model.hostResources ?? emptyResources(), now };

    const due = [
      nextWaitExpiry(record, model.sessions, source),
      nextLeaseExpiry(record, model.sessions, owner),
      nextRemoteHeadDeadline(record, model.sessions, owner, now),
    ].filter((at) => at !== null);

    return due.length === 0 ? null : Math.min(...due);
  };

  const armWait = Effect.fnUntraced(function* (
    id: ConstellationId,
    at: number | null,
    now: number
  ) {
    const existing = waitTimers.get(id);

    if (existing?.at === at) return;
    waitTimers.delete(id);

    if (existing?.fiber !== undefined) yield* Fiber.interrupt(existing.fiber);

    if (at === null) return;
    const timer: Timer = { at, due: false };
    waitTimers.set(id, timer);
    timer.fiber = yield* Effect.sleep(Math.max(0, at - now)).pipe(
      Effect.andThen(
        Effect.gen(function* () {
          if (waitTimers.get(id) !== timer) return;
          waitTimers.delete(id);
          yield* gate.withPermits(1)(refresh(id));
        })
      ),
      Effect.catchCause((cause) => Effect.logError("Constellation wait wake failed", cause)),
      Effect.forkIn(scope)
    );
  });

  /** Expired leases settle lost before the refresh reads the graph, so the digest carries them. */
  const settleLeases = Effect.fnUntraced(function* (id: ConstellationId, now: number) {
    const model = yield* store.model;
    const record = model.constellations.get(id);

    if (record === undefined) return;

    for (const lease of leases(record, model.sessions, owner))
      if (lease.until <= now)
        yield* settleExpiredLease(id, lease.attemptId, now).pipe(
          Effect.provide(dependencies),
          Effect.catchCause((cause) => Effect.logError("Expired lease remains unsettled", cause))
        );
  });

  const refreshHandover = Effect.fnUntraced(function* (id: ConstellationId) {
    const request = (yield* store.model).constellations.get(id)?.handoverRequest;
    const job = handovers.get(id);

    if (job?.key === request?.requestId) return;

    if (job !== undefined) {
      handovers.delete(id);
      yield* Fiber.interrupt(job.fiber);
    }

    if (request === undefined || request === null) return;

    const fiber = yield* performHandover(id, request.requestId).pipe(
      Effect.catchCause((cause) => Effect.logError("Lead handover needs attention", cause)),
      Effect.forkIn(scope)
    );

    handovers.set(id, { key: request.requestId, fiber });
  });

  const refresh = Effect.fnUntraced(function* (
    id: ConstellationId
  ): Effect.fn.Return<void, ServiceFailure, never> {
    yield* listening;
    const queuedWatches = recoveries.get(id);

    if (queuedWatches !== undefined) {
      for (const watch of queuedWatches)
        yield* resumeQueuedWatch(watch.sessionId, watch.turnId).pipe(Effect.provide(dependencies));
      recoveries.delete(id);
    }

    yield* settleLeases(id, yield* Clock.currentTimeMillis);
    const record = (yield* store.model).constellations.get(id);

    if (record === undefined || record.graph.hostId !== owner) return;
    const pending = pendingInputs(record);

    for (const sessionId of new Set(record.graph.attempts.map((a) => a.sessionId))) {
      const count = pending.filter((i) => i.sessionId === sessionId).length;

      if (queued.get(sessionId) === count) continue;
      queued.set(sessionId, count);
      yield* liveness.queued(sessionId, count);
    }

    yield* inspections.refresh(id);
    yield* loops.refresh(id);
    yield* refreshHandover(id).pipe(Effect.provide(dependencies));
    yield* sendInputs(id).pipe(Effect.provide(dependencies));
    const model = yield* store.model;
    const now = yield* Clock.currentTimeMillis;
    const source = { hostId: owner, resources: model.hostResources ?? emptyResources(), now };
    yield* nudgeExpired(id, now);

    yield* armWait(
      id,
      record.graph.state === "running" ? workerWake(record, model, now) : null,
      now
    );
    const current = model.constellations.get(id);
    const watch = current === undefined ? null : watchWindow(current);

    if (watch === null) yield* cancelTimer(id, watchTimers);
    else yield* armWatch(id, watch, now);

    const window = digestWindow(record, model.sessions, source);

    if (window === null || record.graph.state !== "running" || record.handoverRequest !== null) {
      yield* cancelTimer(id);

      return;
    }

    yield* armDigest(id, window, now);
  });

  /** One wake per Constellation in `map`; a delivered window ends it. */
  const arm = <Schedule extends { readonly at: number }, Window>(
    map: Map<ConstellationId, Timer & Schedule>,
    plan: (
      existing: (Timer & Schedule) | undefined,
      window: Window,
      now: number
    ) => Schedule | null,
    deliver: (id: ConstellationId) => Effect.Effect<boolean, ServiceFailure>,
    queued: string
  ) =>
    Effect.fnUntraced(function* (id: ConstellationId, window: Window, now: number) {
      let timer = map.get(id);
      const next = plan(timer, window, now);

      if (next !== null) {
        yield* cancelTimer(id, map);
        const scheduled: Timer & Schedule = { ...next, due: next.at <= now };
        map.set(id, scheduled);
        timer = scheduled;

        if (!scheduled.due)
          scheduled.fiber = yield* Effect.sleep(next.at - now).pipe(
            Effect.andThen(
              Effect.gen(function* () {
                if (map.get(id) !== scheduled) return;
                scheduled.due = true;
                scheduled.fiber = undefined;
                yield* gate.withPermits(1)(refresh(id));
              })
            ),
            Effect.catchCause((cause) => Effect.logError(queued, cause)),
            Effect.forkIn(scope)
          );
      }

      // A held window stays due without another timer; a recipient Session event refreshes it.
      if (timer?.due && (yield* deliver(id))) map.delete(id);
    });

  const armDigest = arm<DigestSchedule, DigestWindow>(
    timers,
    (existing, window: DigestWindow, now) =>
      existing?.due ? null : nextDigest(existing, window, now),
    (id) => deliverDigest(id).pipe(Effect.provide(dependencies)),
    "Lead digest remains queued"
  );

  const armWatch = arm(
    watchTimers,
    (existing, at: number) => (existing?.at === at ? null : { at }),
    (id) =>
      deliverWatch(id, watchMarks.get(id)).pipe(
        Effect.provide(dependencies),
        Effect.map((mark) => {
          if (mark !== null) watchMarks.set(id, mark);

          return mark !== null;
        })
      ),
    "Watch Turn remains queued"
  );

  // A remote worker's branch arrived: the Inspector waiting on it starts on this refresh.
  yield* branches.onChanged((id) =>
    gate
      .withPermits(1)(refresh(id))
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logError("Refresh after a fetched branch failed", cause)
        ),
        Effect.forkIn(scope),
        Effect.asVoid
      )
  );

  const flush = Effect.fn("ConstellationDelivery.flush")(function* () {
    for (const record of (yield* store.model).constellations.values())
      yield* refresh(record.graph.id);
  }, gate.withPermits(1));

  /** A declared wait changes what the worker's row shows before any Harness event does. */
  const touchWaiting = Effect.fnUntraced(function* (event: DomainEvent) {
    if (!Predicate.isTagged(event, "AttemptProgressed") || event.waiting == null) return;
    const record = (yield* store.model).constellations.get(event.constellationId);
    const attempt = record?.graph.attempts.find((a) => a.id === event.attemptId);

    if (attempt !== undefined) yield* liveness.touch(attempt.sessionId);
  });

  const inspectLead = Effect.fnUntraced(function* (
    record: ConstellationRecord,
    turnIds: ReadonlyArray<TurnId>
  ) {
    yield* checkLeadQuestions(record.graph.id, turnIds).pipe(
      Effect.provideService(EventStore, store),
      Effect.catchCause((cause) =>
        Effect.logError("Could not check the Lead's reply for a user question", cause)
      )
    );
  });

  const resumeProseChecks = Effect.fnUntraced(function* (record: ConstellationRecord) {
    if (record.graph.hostId !== owner || record.graph.navigatorSessionId === null) return;
    let batch: Array<TurnId> = [];

    for (const id of record.watch?.proseCandidates.keys() ?? []) {
      batch.push(id);

      if (batch.length === LEAD_PROSE_BATCH) {
        yield* inspectLead(record, batch);
        batch = [];
      }
    }

    if (batch.length > 0) yield* inspectLead(record, batch);
  });

  const inspectNavigator = (
    record: ConstellationRecord,
    turn: Extract<DomainEvent, { _tag: "TurnEnded" }>["turn"]
  ) =>
    reaskNavigator(record, turn).pipe(
      Effect.provideService(EventStore, store),
      Effect.catchCause((cause) =>
        Effect.logError("Could not check the Navigator's reply for choices", cause)
      )
    );

  const onTurnEnded = Effect.fnUntraced(function* (
    turn: Extract<DomainEvent, { _tag: "TurnEnded" }>["turn"]
  ) {
    for (const record of (yield* store.model).constellations.values()) {
      if (record.graph.hostId === owner && record.watch?.proseCandidates.has(turn.id))
        yield* inspectLead(record, [turn.id]);

      if (record.graph.hostId === owner && record.graph.navigatorSessionId === turn.sessionId)
        yield* inspectNavigator(record, turn);

      if (turn.status === "failed")
        yield* settleFailedWorker(
          record.graph.id,
          turn.sessionId,
          turn.id,
          Option.isSome(usage) ? usage.value.planLimits : Effect.succeed([])
        ).pipe(Effect.provide(dependencies));
      else if (
        turn.status === "completed" &&
        record.graph.attempts.some((a) => a.sessionId === turn.sessionId && a.state === "working")
      )
        yield* nudgeSilentWorker(record.graph.id, turn.sessionId, turn.id).pipe(
          Effect.provide(dependencies)
        );
    }
  });

  const expireRemote = Effect.fnUntraced(function* (
    record: ConstellationRecord,
    attempt?: Attempt
  ) {
    if (record.graph.hostId !== owner || remote.expire === undefined) return;

    for (const candidate of attempt === undefined ? record.graph.attempts : [attempt])
      if (candidate.hostId !== owner && !activeAttempt(candidate))
        yield* remote
          .expire(record.graph.id, candidate.id)
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logError("Could not close expired remote worker inputs", cause)
            )
          );
  });

  const closeRemoteInput = Effect.fnUntraced(function* (event: DomainEvent) {
    if (
      !Predicate.isTagged(event, "AttemptSettled") &&
      !Predicate.isTagged(event, "AttemptRejected") &&
      !Predicate.isTagged(event, "AttemptAccepted")
    )
      return;
    const record = (yield* store.model).constellations.get(event.constellationId);
    const attempt = record?.graph.attempts.find((candidate) => candidate.id === event.attemptId);

    if (record !== undefined && attempt !== undefined) yield* expireRemote(record, attempt);
  });

  const settleArchived = (record: ConstellationRecord) =>
    settleArchivedWorkers(record).pipe(
      Effect.provide(dependencies),
      Effect.catchCause((cause) =>
        Effect.logError("An archived worker's Attempt remains unsettled", cause)
      )
    );

  const committed = Effect.fnUntraced(function* (event: DomainEvent) {
    yield* touchWaiting(event);
    yield* closeRemoteInput(event);

    if (Predicate.isTagged(event, "SessionStateChanged") && event.state === "archived")
      for (const record of (yield* store.model).constellations.values())
        if (record.graph.attempts.some((a) => a.sessionId === event.sessionId))
          yield* settleArchived(record);

    if (Predicate.isTagged(event, "TurnEnded")) yield* onTurnEnded(event.turn);

    yield* flush();
  });

  const resumeDelivery = Effect.fnUntraced(function* () {
    for (const record of (yield* store.model).constellations.values()) {
      if (record.graph.hostId !== owner) continue;
      yield* settleArchived(record);
      yield* expireRemote(record);

      const expired = [...record.messages.values()].some(
        (m) => expiredMessageReason(record, m) !== null
      );

      if (expired || unqueuedLeadQuestions(record).length > 0)
        yield* commitJournal(record.graph.id, { type: "resumeDelivery" }).pipe(
          Effect.provide(dependencies)
        );
    }
  });

  const resumeNavigatorChecks = Effect.fnUntraced(function* () {
    const { constellations, sessions } = yield* store.model;

    for (const record of constellations.values()) {
      const { hostId, navigatorSessionId } = record.graph;

      if (hostId !== owner || navigatorSessionId == null) continue;

      // The Session keeps only recent Turns; each re-ask has its own durable receipt.
      for (const turn of sessions.get(navigatorSessionId)?.turns ?? [])
        if (turn.status === "completed") yield* inspectNavigator(record, turn);
    }
  });

  const start = Effect.fn("ConstellationDelivery.start")(function* () {
    if (running) return;
    running = true;
    const subscribed = yield* Deferred.make<void>();
    recoveries = queuedWatchRecoveries(yield* store.model, owner);

    const observe = Effect.scoped(
      Effect.gen(function* () {
        const feed = yield* store.subscribe({
          filter: (i) =>
            Predicate.isTagged(i, "Event") &&
            (graphEvent(i.envelope.event) !== null ||
              Predicate.isTagged(i.envelope.event, "SessionStateChanged") ||
              // A worker slot granted with no Turn arms the stall wake (`nextSlotStall`).
              Predicate.isTagged(i.envelope.event, "ResourceLeased") ||
              // Background work ending starts a waiting worker's grace (`waiting.ts`).
              Predicate.isTagged(i.envelope.event, "SessionBackgroundTasksChanged") ||
              Predicate.isTagged(i.envelope.event, "TurnEnded")),
        });

        const cut = (yield* store.model).sequence;
        yield* Deferred.succeed(subscribed, undefined);
        yield* listening;

        // Restart re-derives work from the snapshot; old TurnEnded events must not re-trigger nudges.
        if (sequence !== 0) {
          const suffix = yield* store.readEvents({ after: sequence, upTo: cut, sessionId: null });

          for (const e of suffix) yield* committed(e.event);
        } else {
          for (const record of (yield* store.model).constellations.values())
            yield* resumeProseChecks(record);
          yield* resumeNavigatorChecks();
        }

        if (sequence === 0) yield* resumeDelivery();
        sequence = cut;
        yield* flush();

        if (observed !== undefined) yield* observed(cut);
        yield* feed.pipe(
          Stream.runForEach(
            Effect.fnUntraced(function* (i) {
              if (!Predicate.isTagged(i, "Event") || i.envelope.sequence <= sequence) return;
              yield* committed(i.envelope.event);
              sequence = i.envelope.sequence;

              if (observed !== undefined) yield* observed(sequence);
            })
          )
        );
      })
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.andThen(
          Effect.logError("Constellation delivery observer reopening", cause),
          Effect.sleep("1 second")
        )
      )
    );

    yield* observe.pipe(Effect.forever, Effect.forkIn(scope));
    yield* Deferred.await(subscribed);
  });

  return {
    start,
    flush,
    acknowledge: (id: string, sessionId: SessionId) =>
      acknowledge(id, sessionId).pipe(Effect.provide(dependencies), Effect.andThen(flush)),
    pendingTimers: Effect.sync(() => timers.size + waitTimers.size + watchTimers.size),
  };
});

export class ConstellationDelivery extends Context.Service<
  ConstellationDelivery,
  Effect.Success<typeof make>
>()("polaris/daemon/constellation/Delivery") {
  static readonly layer = Layer.effect(ConstellationDelivery, make);
}

export {
  ConstellationSessionEffects,
  ConstellationRemoteDelivery,
  DeliveryInput,
  type DeliveryPacket,
  type RecoveryCandidate,
} from "./inputs.ts";

export { applyWorkerDelivery } from "./turns.ts";

export { digestPrompt, digestWindow } from "./format.ts";
