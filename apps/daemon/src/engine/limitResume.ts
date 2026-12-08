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
import { resumeDue } from "../constellation/liveness/resume.ts";
import { hasResetAdmission } from "../resources/workerAdmission.ts";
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

/** The session whose schedule this event may move, or null. */
const watched = (event: DomainEvent): SessionId | null =>
  Predicate.isTagged(event, "SessionStateChanged") ||
  Predicate.isTagged(event, "SessionResumeAtResetChanged")
    ? event.sessionId
    : null;

const make = Effect.gen(function* () {
  const rt = yield* EngineRuntime;
  const { dispatch } = yield* Dispatcher;
  const config = yield* EngineConfig;
  const grace = Duration.toMillis(config.resumeAtResetGrace ?? DEFAULT_GRACE);
  const timers = new Map<SessionId, Timer>();
  const gate = yield* Semaphore.make(1);

  const dueOf = (sessionId: SessionId) =>
    Effect.map(rt.store.model, (model) =>
      resumeDue(model, sessionId, hasResetAdmission(rt.store, sessionId))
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
    }).pipe(Effect.catchCause((cause) => Effect.logWarning("resume at reset failed", cause)));

  const sync = (sessionId: SessionId) =>
    Effect.gen(function* () {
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
    yield* Effect.forkIn(
      Effect.scoped(
        Effect.gen(function* () {
          const live = yield* rt.store.subscribe({
            filter: (item) =>
              Predicate.isTagged(item, "Event") && watched(item.envelope.event) !== null,
          });

          // Subscribed first, so nothing committed between the scan and the feed is missed.
          yield* refresh;

          yield* Stream.runForEach(live, (item) => {
            const sessionId = Predicate.isTagged(item, "Event")
              ? watched(item.envelope.event)
              : null;

            return sessionId === null ? Effect.void : gate.withPermit(sync(sessionId));
          });
        })
      ).pipe(Effect.forever),
      rt.engineScope
    );
  });

  return LimitResume.of({ start, refresh });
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
