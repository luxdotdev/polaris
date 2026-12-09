/**
 * Resume at reset: a Limited Constellation seat or a session the user opted in for gets a Continue when its usage
 * limit resets. One sleeping fiber per such session and nothing otherwise, so an idle
 * Daemon stays idle; the schedule is derived from the log, so a restart re-arms it.
 */
import { DomainEvent, type SessionId, type TurnId } from "@polaris/protocol";
import {
  Clock,
  Context,
  Duration,
  Effect,
  Fiber,
  Layer,
  Predicate,
  Semaphore,
  Stream,
} from "effect";
import { ConstellationHarness } from "../constellation/composition/attachments.ts";
import { resumeDue } from "../constellation/liveness/resume.ts";
import type { ReadModel } from "../store/model.ts";
import { resetReceipt } from "../store/resetReceipt.ts";
import { resetAdmissionOf, watchWorkerResetEligibility } from "../resources/workerAdmission.ts";
import { Dispatcher } from "./dispatch.ts";
import { EngineConfig, EngineRuntime } from "./runtime.ts";

/** Providers reset on the minute; a short wait keeps the first call from landing just before. */
const DEFAULT_GRACE = Duration.seconds(30);

const MIN_DELAY = Duration.toMillis(Duration.seconds(30));

const MAX_CONTINUES = 3;

interface Timer {
  readonly key: string;
  submitted: boolean;
  fiber?: Fiber.Fiber<void>;
}

const WAKE_EVENTS = [
  "SessionStateChanged",
  "SessionResumeAtResetChanged",
  "ConstellationStarted",
  "ConstellationStateChanged",
  "LeadChanged",
  "NavigatorAttached",
  "NavigatorReleased",
  "AttemptBlocked",
  "AttemptUnblocked",
  "AttemptStale",
  "AttemptFresh",
  "AttemptSettled",
  "AttemptClaimed",
  "AttemptRejected",
  "AttemptAccepted",
] as const;

const watched = DomainEvent.isAnyOf(WAKE_EVENTS);

type WakeEvent = Extract<DomainEvent, { _tag: (typeof WAKE_EVENTS)[number] }>;

const affectedSessions = (event: WakeEvent, model: ReadModel): ReadonlyArray<SessionId> => {
  if ("sessionId" in event) return [event.sessionId];

  if (Predicate.isTagged(event, "LeadChanged")) return [event.from, event.to];
  const graph = model.constellations.get(event.constellationId)?.graph;

  if (graph === undefined) return [];

  if ("attemptId" in event) {
    const worker = graph.attempts.find((attempt) => attempt.id === event.attemptId);

    return worker === undefined ? [] : [worker.sessionId];
  }

  const { leadSessionId, navigatorSessionId } = graph;

  const seats = new Set([leadSessionId]);

  if (navigatorSessionId != null) seats.add(navigatorSessionId);

  if (Predicate.isTagged(event, "ConstellationStateChanged"))
    for (const attempt of graph.attempts)
      if (attempt.state === "working") seats.add(attempt.sessionId);

  return [...seats];
};

const make = Effect.gen(function* () {
  const rt = yield* EngineRuntime;
  const { dispatchReset } = yield* Dispatcher;
  const config = yield* EngineConfig;
  const clock = yield* Clock.Clock;
  // Timers run in the Engine's context, not that of whoever called refresh.
  const engineContext = yield* Effect.context<never>();
  let ready = !(yield* ConstellationHarness).waitsForWorkerStartup;
  const grace = Duration.toMillis(config.resumeAtResetGrace ?? DEFAULT_GRACE);
  const timers = new Map<SessionId, Timer>();
  const gate = yield* Semaphore.make(1);

  const dueOf = (sessionId: SessionId) =>
    Effect.map(rt.store.model, (model) =>
      resumeDue(model, sessionId, resetAdmissionOf(rt.store, sessionId))
    );

  const nextReceipt = Effect.fnUntraced(
    function* (sessionId: SessionId, turnId: TurnId) {
      for (let count = 0; count < MAX_CONTINUES; count++) {
        const id = resetReceipt(sessionId, turnId, count);

        if (!(yield* rt.store.hasCommandReceipt(id))) return { id, count };
      }

      return null;
    },
    Effect.catch((error) =>
      Effect.logWarning("reading reset Continue receipts failed", error).pipe(Effect.as(null))
    )
  );

  const fire = (sessionId: SessionId, timer: Timer, commandId: ReturnType<typeof resetReceipt>) =>
    Effect.gen(function* () {
      if (timers.get(sessionId) !== timer) return;
      yield* dispatchReset({
        sessionId,
        key: timer.key,
        commandId,
        onSubmit: () => {
          timer.submitted = true;
        },
      });
    }).pipe(
      Effect.catchTag("CommandRejected", () => Effect.void),
      Effect.catchCause((cause) => Effect.logWarning("resume at reset failed", cause)),
      Effect.ensuring(
        Effect.sync(() => {
          if (timers.get(sessionId) === timer) timers.delete(sessionId);
        })
      )
    );

  const sync = (sessionId: SessionId) =>
    Effect.gen(function* () {
      if (!ready) return;
      const due = yield* dueOf(sessionId);
      const timer = timers.get(sessionId);

      if (timer?.key === due?.key) return;

      if (timer !== undefined) {
        timers.delete(sessionId);

        // Withdraw queued Continues; a submitted one uses the commit fence and finishes its handoff.
        if (!timer.submitted && timer.fiber !== undefined)
          yield* Effect.forkIn(Fiber.interrupt(timer.fiber), rt.engineScope, {
            startImmediately: true,
          });
      }

      if (due === null) return;
      const receipt = yield* nextReceipt(sessionId, due.turnId);

      if (receipt === null) return;
      const earliest = Math.max(due.at + grace, due.endedAt + MIN_DELAY * 2 ** receipt.count);
      const wait = Math.max(0, earliest - (yield* clock.currentTimeMillis));
      const next: Timer = { key: due.key, submitted: false };
      timers.set(sessionId, next);
      next.fiber = yield* clock
        .sleep(Duration.millis(wait))
        .pipe(
          Effect.andThen(fire(sessionId, next, receipt.id)),
          Effect.provideContext(engineContext),
          Effect.forkIn(rt.engineScope)
        );
    });

  const refresh = gate.withPermit(
    Effect.gen(function* () {
      for (const sessionId of (yield* rt.store.model).sessions.keys()) yield* sync(sessionId);
    })
  );

  const start = Effect.gen(function* () {
    yield* watchWorkerResetEligibility(rt.store, rt.engineScope, (sessionId) =>
      gate.withPermit(sync(sessionId))
    );
    yield* Effect.forkIn(
      Effect.scoped(
        Effect.gen(function* () {
          const live = yield* rt.store.subscribe({
            filter: (item) => Predicate.isTagged(item, "Event") && watched(item.envelope.event),
          });

          // Subscribed first, so nothing committed between the scan and the feed is missed.
          yield* refresh;

          yield* Stream.runForEach(live, (item) => {
            if (!Predicate.isTagged(item, "Event") || !watched(item.envelope.event))
              return Effect.void;
            const { event } = item.envelope;

            return gate.withPermit(
              Effect.gen(function* () {
                const ids = affectedSessions(event, yield* rt.store.model);

                for (const id of ids) yield* sync(id);
              })
            );
          });
        })
      ).pipe(Effect.forever),
      rt.engineScope
    );
  });

  return LimitResume.of({
    start,
    refresh: Effect.sync(() => {
      ready = true;
    }).pipe(Effect.andThen(refresh)),
  });
});

export class LimitResume extends Context.Service<
  LimitResume,
  {
    /** Follow the log and keep one timer per Limited session that resumes at its reset. */
    readonly start: Effect.Effect<void>;
    readonly refresh: Effect.Effect<void>;
  }
>()("polaris/daemon/engine/LimitResume") {
  static readonly layer = Layer.effect(LimitResume, make);
}
