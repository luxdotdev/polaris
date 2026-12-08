/**
 * Resume at reset: a Limited Constellation seat or a session the user opted in for gets a Continue when its usage
 * limit resets. One sleeping fiber per such session and nothing otherwise, so an idle
 * Daemon stays idle; the schedule is derived from the log, so a restart re-arms it.
 */
import { Command, CommandId, DomainEvent, type SessionId } from "@polaris/protocol";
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
import { resetAdmissionOf, watchWorkerResetEligibility } from "../resources/workerAdmission.ts";
import { Dispatcher } from "./dispatch.ts";
import { EngineConfig, EngineRuntime } from "./runtime.ts";

/** Who the Continue reads as in the log: Polaris, not a Client device. */
export const RESUME_DEVICE = "Polaris (resume at reset)";

/** Providers reset on the minute; a short wait keeps the first call from landing just before. */
const DEFAULT_GRACE = Duration.seconds(30);

interface Timer {
  readonly key: string;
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

  return navigatorSessionId == null ? [leadSessionId] : [leadSessionId, navigatorSessionId];
};

const make = Effect.gen(function* () {
  const rt = yield* EngineRuntime;
  const { dispatch } = yield* Dispatcher;
  const config = yield* EngineConfig;
  let ready = !(yield* ConstellationHarness).waitsForWorkerStartup;
  const grace = Duration.toMillis(config.resumeAtResetGrace ?? DEFAULT_GRACE);
  const timers = new Map<SessionId, Timer>();
  const gate = yield* Semaphore.make(1);

  const dueOf = (sessionId: SessionId) =>
    Effect.map(rt.store.model, (model) =>
      resumeDue(model, sessionId, resetAdmissionOf(rt.store, sessionId))
    );

  /** The key is the command id too: a repeat (or a restart mid-dispatch) replays the receipt. */
  const fire = (sessionId: SessionId, timer: Timer) =>
    Effect.gen(function* () {
      if (timers.get(sessionId) !== timer) return;
      timers.delete(sessionId);

      const { key } = timer;

      if ((yield* dueOf(sessionId))?.key !== key) return;
      yield* dispatch({
        commandId: CommandId.make(key),
        command: Command.cases.Continue.make({ sessionId }),
        deviceLabel: RESUME_DEVICE,
        resetResumeKey: key,
      });
    }).pipe(
      Effect.catchTag("CommandRejected", () => Effect.void),
      Effect.catchCause((cause) => Effect.logWarning("resume at reset failed", cause))
    );

  const sync = (sessionId: SessionId) =>
    Effect.gen(function* () {
      if (!ready) return;
      const due = yield* dueOf(sessionId);
      const timer = timers.get(sessionId);

      if (timer?.key === due?.key) return;

      if (timer !== undefined) {
        timers.delete(sessionId);

        if (timer.fiber !== undefined) yield* Fiber.interrupt(timer.fiber);
      }

      if (due === null) return;
      const wait = Math.max(0, Date.parse(due.at) + grace - (yield* Clock.currentTimeMillis));

      const next: Timer = { key: due.key };
      timers.set(sessionId, next);
      next.fiber = yield* Effect.sleep(Duration.millis(wait)).pipe(
        Effect.andThen(fire(sessionId, next)),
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
