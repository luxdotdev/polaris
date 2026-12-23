/**
 * Pushes Needs You, notifications and finished Turns to Linked Devices registered for push
 * (apps/relay README: Push). It follows the Engine's Host stream only while some device is
 * registered, so a Host without one pays nothing; a timer runs only while a Turn settles.
 * While the user is at a Desktop App (`HostPresence`) Needs You is held and the rest dropped (`hold.ts`).
 * Failures (a Turn, a Constellation's Attempt) push too; a device's switch per Host stops all.
 * After a restart, the sessions waiting on Continue are held again from the first Snapshot (ENG-500).
 * A Needs You also goes at once to Contributors' devices (`../shares/notifications.ts`); a person
 * who muted the session, the owner included, gets none of its pushes.
 * Schedule trouble pushes too, with what the Daemon recorded as it started; one the relay couldn't
 * take goes out when it connects (ENG-1517).
 */
import {
  type Capability,
  type HostStreamItem,
  SCHEDULES_CAPABILITY,
  SessionId,
  type TurnId,
} from "@polaris/protocol";
import { Context, Effect, Fiber, Layer, Option, Predicate, Stream } from "effect";
import { Engine } from "../engine/Engine.ts";
import { EventStore } from "../store/EventStore.ts";
import type { ReadModel } from "../store/model.ts";
import { RelayRoute } from "../linkedDevices/route.ts";
import type { PushTarget } from "../linkedDevices/store.ts";
import { HostPresence } from "../presence/index.ts";
import { isScheduleEvent } from "../schedules/eventTags.ts";
import type { ScheduleBook } from "../schedules/fold.ts";
import { OWNER, ShareNotifications } from "../shares/notifications.ts";
import { type Held, hold, settleItem } from "./hold.ts";
import {
  type AttemptFailure,
  attemptFailed,
  emptyPlan,
  markDigestTurn,
  nextSettle,
  type PlanState,
  planItem,
  planSettled,
  pushStillNotifies,
  type Push,
  restoredNeeds,
} from "./plan.ts";

/** What the plan reads beyond the base Host stream. */
const PUSH_CAPABILITIES: ReadonlyArray<Capability> = [
  "session.notify",
  "session.polaris-subagents",
  "constellation",
  "constellation.navigator",
  SCHEDULES_CAPABILITY,
];

/** The most pushes kept for the relay's next connect; past it the oldest go. */
const MAX_UNSENT = 20;

/** Whether Polaris started Turn `turnId` to deliver a digest; a steered digest starts none. */
export const isDigestTurn = (model: ReadModel, turnId: TurnId): boolean =>
  [...model.constellations.values()].some((record) =>
    record.digests.some((d) => d.turnId === turnId && !d.steered)
  );

/** The Attempt `attemptId` of Constellation `constellationId`, if it settled failed. */
export const attemptFailure = (
  model: ReadModel,
  constellationId: string,
  attemptId: string
): AttemptFailure | null => {
  const graph = [...model.constellations.values()].find(
    (r) => r.graph.id === constellationId
  )?.graph;

  const attempt = graph?.attempts.find((a) => a.id === attemptId);

  if (graph === undefined || attempt === undefined || attempt.state !== "failed") return null;

  return {
    constellationId: graph.id,
    constellation: graph.name,
    leadSessionId: graph.leadSessionId,
    taskId: attempt.taskId,
    reason: attempt.settleReason ?? "The attempt failed",
  };
};

/** The Host stream the notifier follows (the Engine's, from now), and the digest Turns it can't carry. */
export class PushHostEvents extends Context.Service<
  PushHostEvents,
  {
    readonly subscribe: () => Stream.Stream<HostStreamItem>;
    /** `LeadNotified` stays off the Host stream, so this reads the store model (ENG-587). */
    readonly isDigestTurn: (turnId: TurnId) => Effect.Effect<boolean>;
    /** A failed Attempt's Task and Constellation, which `AttemptSettled` doesn't carry. */
    readonly attemptFailure: (
      constellationId: string,
      attemptId: string
    ) => Effect.Effect<AttemptFailure | null>;
  }
>()("polaris/daemon/push/PushHostEvents") {
  static readonly engine = Layer.effect(
    PushHostEvents,
    Effect.gen(function* () {
      const engine = yield* Engine;
      const store = yield* EventStore;

      // Without these the Host stream leaves out `SessionNotified` and the Constellation events.
      return PushHostEvents.of({
        subscribe: () => engine.subscribeHost(null, { capabilities: PUSH_CAPABILITIES }),
        isDigestTurn: (turnId) => Effect.map(store.model, (model) => isDigestTurn(model, turnId)),
        attemptFailure: (constellationId, attemptId) =>
          Effect.map(store.model, (model) => attemptFailure(model, constellationId, attemptId)),
      });
    })
  );
}

/** The Attempt a Host stream item settles failed, if any. */
const failedAttempt = (item: HostStreamItem) =>
  Predicate.isTagged(item, "Event") &&
  Predicate.isTagged(item.envelope.event, "AttemptSettled") &&
  item.envelope.event.outcome === "failed"
    ? item.envelope.event
    : null;

/** Whether a Host stream item holds or changes a Schedule; a Host with none loads no planner. */
const touchesSchedules = (item: HostStreamItem) =>
  Predicate.isTagged(item, "Snapshot")
    ? (item.schedules ?? []).length > 0
    : Predicate.isTagged(item, "Event") && isScheduleEvent(item.envelope.event);

/** The Turn a Host stream item ends, if any. */
const endedTurn = (item: HostStreamItem): TurnId | null =>
  Predicate.isTagged(item, "Event") && Predicate.isTagged(item.envelope.event, "TurnEnded")
    ? item.envelope.event.turn.id
    : null;

export interface PushNotifierOptions {
  /** Called whenever the count of in-flight push wake fibers changes (for test barriers). */
  readonly onPending?: (pending: number) => void;
  /** When this Daemon started (ms); the process's own start by default. */
  readonly startedAt?: number;
}

export const makePushNotifier = (options: PushNotifierOptions = {}) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const events = yield* PushHostEvents;
      const route = yield* RelayRoute;
      const presence = yield* HostPresence;
      const shared = Option.getOrNull(yield* Effect.serviceOption(ShareNotifications));
      const context = yield* Effect.context<never>();
      const runFork = Effect.runForkWith(context);
      let pending = 0;

      const forkWake = (effect: Effect.Effect<void, unknown>) => {
        if (options.onPending === undefined) {
          runFork(effect);

          return;
        }

        pending += 1;
        options.onPending(pending);

        runFork(
          effect.pipe(
            Effect.ensuring(
              Effect.sync(() => {
                pending -= 1;
                options.onPending?.(pending);
              })
            )
          )
        );
      };

      let plan: PlanState = emptyPlan;
      let following: Fiber.Fiber<void> | null = null;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let held: Held = [];
      let schedules: ScheduleBook | null = null;
      /** Whether this Daemon's first Snapshot was re-planned yet (`restoredNeeds`). */
      let restored = false;
      /** Following since the Daemon started, so its first Snapshot may hold trouble no one told. */
      let sinceStart = false;
      let starting = true;
      let unsent: ReadonlyArray<{ readonly target: PushTarget; readonly push: Push }> = [];

      const contextNow = () => ({ ...route.host, now: Date.now() });

      const touchOf = (push: Push) =>
        shared === null || push.need.sessionId === ""
          ? null
          : shared.touchOf(SessionId.make(push.need.sessionId));

      const wakeTarget = (target: PushTarget, push: Push) =>
        Effect.flatMap(route.wake(target, push.message), (outcome) => {
          if (outcome === "unavailable" && push.keep === true)
            unsent = [...unsent, { target, push }].slice(-MAX_UNSENT);

          return Effect.logInfo(`push: ${push.message.kind} ${outcome}`);
        });

      /** The relay connected: what it couldn't take goes to the devices still registered. */
      const resend = () => {
        const due = unsent;
        unsent = [];

        if (presence.present()) return;

        for (const { target, push } of due) {
          const now = route.pushTargets().find((t) => t.device.id === target.device.id);

          if (now !== undefined && now.registration.notifications !== false)
            forkWake(wakeTarget(now, push));
        }
      };

      const wakeOwner = (push: Push) =>
        Effect.gen(function* () {
          const { automatic } = push;
          const touch = touchOf(push);

          if (shared !== null && touch !== null && shared.muted(OWNER, yield* touch)) return;

          for (const target of route.pushTargets())
            // The device's switch for this Host (ENG-561), then for automatic ones (ENG-462).
            if (
              target.registration.notifications !== false &&
              (!automatic || target.registration.automatic !== false)
            )
              forkWake(wakeTarget(target, push));
        });

      const wake = (pushes: ReadonlyArray<Push>) => {
        for (const push of pushes) if (pushStillNotifies(plan, push)) forkWake(wakeOwner(push));
      };

      // A Contributor's devices hear of a Needs You at once: the owner's presence isn't theirs.
      const fanOut = (pushes: ReadonlyArray<Push>) => {
        for (const push of pushes) {
          const touch = touchOf(push);

          if (
            shared === null ||
            touch === null ||
            push.message.kind !== "needs-you" ||
            push.ownerOnly
          )
            continue;
          forkWake(
            Effect.flatMap(touch, (touched) =>
              Effect.forEach(
                shared.teammatesFor(touched),
                (target) =>
                  Effect.flatMap(shared.wake(target, push.message), (outcome) =>
                    Effect.logInfo(`push: teammate ${push.message.kind} ${outcome}`)
                  ),
                { discard: true, concurrency: "unbounded" }
              )
            )
          );
        }
      };

      // While the user is at a Desktop App the push waits for them to leave (ENG-495).
      const send = (pushes: ReadonlyArray<Push>) => {
        fanOut(pushes);

        if (presence.present()) held = hold(held, pushes);
        else wake(pushes);
      };

      const release = (present: boolean) => {
        if (present) return;
        const due = held;
        held = [];
        wake(due);
      };

      const schedule = () => {
        if (timer !== null) clearTimeout(timer);
        timer = null;
        const next = nextSettle(plan);

        if (next === null) return;
        timer = setTimeout(settle, Math.max(0, next - Date.now()));
      };

      const settle = () => {
        timer = null;
        const planned = planSettled(plan, contextNow());
        plan = planned.state;
        send(planned.send);
        schedule();
      };

      const onSchedules = (item: HostStreamItem, untold: boolean) =>
        Effect.gen(function* () {
          if (!touchesSchedules(item)) {
            if (Predicate.isTagged(item, "Snapshot")) schedules = null;

            return;
          }

          const planner = yield* Effect.promise(() => import("./schedules.ts"));
          const planned = planner.planSchedules(schedules, item, plan, contextNow());
          schedules = planned.book;
          send(planned.send);

          if (untold && Predicate.isTagged(item, "Snapshot")) {
            const since = options.startedAt ?? performance.timeOrigin;
            send(planner.restoredTrouble(item, since, plan, contextNow()));
          }
        });

      const onItem = (item: HostStreamItem) =>
        Effect.gen(function* () {
          const ended = endedTurn(item);

          // The digest is committed with its TurnStarted, so the model has it by the Turn's end.
          if (ended !== null && (yield* events.isDigestTurn(ended)))
            plan = markDigestTurn(plan, ended);
          held = settleItem(held, item);
          const first = !restored && Predicate.isTagged(item, "Snapshot");

          // Held, whatever the presence now: the user hears of them when they next leave.
          if (first) {
            restored = true;
            held = hold(held, restoredNeeds(item, contextNow()));
          }

          const planned = planItem(plan, item, contextNow());
          plan = planned.state;
          send(planned.send);
          schedule();
          yield* onSchedules(item, first && sinceStart);
          const settled = failedAttempt(item);

          if (settled === null || !plan.synchronized) return;
          const failure = yield* events.attemptFailure(settled.constellationId, settled.attemptId);

          if (failure !== null && !plan.quietLeads.has(failure.leadSessionId))
            send([attemptFailed(failure, contextNow())]);
        });

      const stop = () => {
        if (following !== null) runFork(Fiber.interrupt(following));
        following = null;
        plan = emptyPlan;
        held = [];
        schedules = null;
        unsent = [];
        schedule();
      };

      const reconcile = () => {
        const wanted = route.pushTargets().length > 0 || (shared?.registered() ?? 0) > 0;

        if (wanted && following === null) {
          sinceStart = starting;
          following = runFork(Stream.runForEach(events.subscribe(), onItem));
        } else if (!wanted && following !== null) stop();
      };

      const unwatch = route.watchPush(reconcile);
      const unwatchShared = shared?.watch(reconcile) ?? (() => {});
      const unwatchPresence = presence.watch(release);
      const unwatchRelay = route.watchLive(resend);
      reconcile();
      starting = false;
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          unwatch();
          unwatchShared();
          unwatchPresence();
          unwatchRelay();
          stop();
        })
      );
    })
  );

export const PushNotifier = makePushNotifier();

/** The notifier on the Engine's Host stream, as the Daemon runs it. */
export const PushNotifierLive = PushNotifier.pipe(Layer.provide(PushHostEvents.engine));
