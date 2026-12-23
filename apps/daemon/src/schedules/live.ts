/**
 * The live `Schedules` (ADR 0145): changes committed as Schedule events, and one sleeping
 * fiber for the earliest next firing, derived from the folded log, re-armed on every Schedule
 * event and on start, and absent when nothing is due (the pattern of `engine/limitResume.ts`).
 */
import {
  CommandId,
  CommandRejected,
  DomainEvent,
  NotFound,
  NotGranted,
  Schedule,
  type ScheduleCreateInput,
  ScheduleId,
  scheduleHandoffId,
  ScheduleLimit,
  ScheduleShortId,
  type ScheduleTimeInvalid,
  ScheduleUnknown,
  SCHEDULE_RECURRING_GRACE_SECONDS,
  Sequence,
} from "@polaris/protocol";
import {
  Clock,
  Duration,
  Effect,
  Layer,
  Match,
  Predicate,
  Result,
  Schema,
  Semaphore,
  Stream,
} from "effect";
import { Engine } from "../engine/Engine.ts";
import { EventStore } from "../store/EventStore.ts";
import type { ReadModel } from "../store/model.ts";
import type { Actor } from "../transport/actor.ts";
import { daybreakTargetRefusal } from "./daybreak.ts";
import { type DueOccurrence, dueOccurrence, nextAfter, nextFrom } from "./due.ts";
import { isScheduleEvent } from "./eventTags.ts";
import {
  automaticFiringId,
  dispatchFiring,
  legacyRunReceipt,
  type Firing,
  type HandOff,
  outcomeEvents,
  preflight,
  type Recheck,
  requestReceipt,
  type Settled,
  STALE,
} from "./firing.ts";
import { emptySchedules, forwardTarget, patchSchedule, scheduleIdOf } from "./fold.ts";
import { handedOff, settlerFor, pendingFirings } from "./handoff.ts";
import { type Admitted, type ScheduleAction, ScheduleAuthorityPolicy } from "./policy.ts";
import { type ScheduleChange, type ScheduleRef, Schedules } from "./service.ts";
import { graceRefusal, iso, noTimeAfterFloor, noTimeLeft, ruleRefusal } from "./time.ts";
import { sleepingTimer } from "./timer.ts";

const bookOf = (model: ReadModel) => model.schedules ?? emptySchedules;

/** Removing the Schedule disposes its pending ids, not the sessions its Turns belong to. */
const cancellation = (schedule: Schedule) =>
  DomainEvent.cases.ScheduleCancelled.make({
    scheduleId: schedule.id,
    clearedFiringIds: schedule.pending.map(scheduleHandoffId),
  });

const RUN_NOW_TRIES = 3;

/** How long "run now" waits for its handoff to settle: the Harness's start timeout and a margin. */
const SETTLE_WAIT = Duration.seconds(100);

/** The Engine events after which a pending handoff may have settled. */
const SETTLING = new Set(["TurnEnded", "QueuedTurnCancelled", "SessionDeleted", "TurnStarted"]);

type Kept = Schedule["rule"] | Schedule["target"] | Schedule["authority"];

const same = <A extends Kept>(a: A, b: A) => JSON.stringify(a) === JSON.stringify(b);

/** What the firing sends is as it was read, and the rule's own firing is still due then. */
const unchanged = (current: Schedule, { schedule, manual }: Firing) =>
  current.message === schedule.message &&
  current.zone === schedule.zone &&
  current.endsAt === schedule.endsAt &&
  same(current.rule, schedule.rule) &&
  same(current.target, schedule.target) &&
  same(current.authority, schedule.authority) &&
  (manual || (current.state === "active" && current.nextFiringAt === schedule.nextFiringAt));

/** The user paused one of `now` after `asked` was read, so no Approval covers it. */
const pausedSince = (asked: ReadonlyArray<ScheduleId>, now: ReadonlyArray<ScheduleId>) =>
  now.some((id) => !asked.includes(id));

/** Why whoever asked for "run now" may not run it any more; the rule's own firings have no asker. */
type DeniedNow = (model: ReadModel, current: Schedule) => NotGranted | null;

const isShortId = Schema.is(ScheduleShortId);

/** A ref shaped like a short id names a short id only, so no chosen id can shadow one. */
const lookup = (model: ReadModel, ref: ScheduleRef) => {
  const { schedules } = bookOf(model);

  return isShortId(ref)
    ? [...schedules.values()].find((s) => s.shortId === ref)
    : schedules.get(ScheduleId.make(ref));
};

/** Left out: an hour for a repeating rule, unlimited for a one-off. */
const graceOf = (input: ScheduleCreateInput) => {
  if (input.graceSeconds !== undefined) return input.graceSeconds;

  return Predicate.isTagged(input.rule, "Once") ? null : SCHEDULE_RECURRING_GRACE_SECONDS;
};

/** An agent may send a Schedule only into its own session; Daybreak only to a Model that has it. */
const targetRefusal = (target: Schedule["target"], by: Actor, what: string) =>
  daybreakTargetRefusal(target, what) ??
  (Predicate.isTagged(target, "OwnSession") &&
  !(by.kind === "agentSession" && by.sessionId === target.sessionId)
    ? new NotGranted({
        what,
        needed: null,
        reason: "A Schedule can send a Turn only into the session of the agent that makes it.",
      })
    : null);

const make = Effect.gen(function* () {
  const store = yield* EventStore;
  const engine = yield* Engine;
  const policy = yield* ScheduleAuthorityPolicy;
  const clock = yield* Clock.Clock;
  // Writes of Schedule events, one at a time; a firing's dispatch runs outside it.
  const gate = yield* Semaphore.make(1);
  const now = clock.currentTimeMillis;

  /**
   * Commits what `decide` makes of the model under the gate. `refuse` writes nothing and hands
   * the refusal back with the model after.
   */
  const commit = <E = never>(
    commandId: CommandId | null,
    decide: (
      model: ReadModel,
      refuse: (error: E) => ReadonlyArray<DomainEvent>
    ) => ReadonlyArray<DomainEvent>
  ) =>
    gate
      .withPermit(
        Effect.gen(function* () {
          let refused: E | undefined;

          const refuse = (error: E) => {
            refused = error;

            return [];
          };

          // A refusal leaves no receipt, so the same id may try again.
          yield* store
            .commit({
              commandId,
              internalReceipt: commandId === null ? undefined : "schedule",
              recordRejection: false,
              decide: (model) => {
                const events = decide(model, refuse);

                return refused === undefined
                  ? Effect.succeed(events)
                  : Effect.fail(
                      new CommandRejected({
                        commandId: commandId ?? CommandId.make("schedules"),
                        reason: "refused",
                      })
                    );
              },
            })
            .pipe(Effect.catchTag("CommandRejected", () => Effect.void));

          return { model: yield* store.model, refused };
        })
      )
      .pipe(Effect.orDie);

  const write = <E = never>(request: CommandId | null, decide: Parameters<typeof commit<E>>[1]) =>
    commit(request === null ? null : requestReceipt(request), decide);

  /** The caller's command id already has a receipt: the change is replayed, not made again. */
  const replayed = (request: CommandId) =>
    store.hasCommandReceipt(requestReceipt(request), "success").pipe(Effect.orDie);

  const scheduleIn = (model: ReadModel, id: ScheduleId, ref: ScheduleRef) => {
    const schedule = bookOf(model).schedules.get(id);

    return schedule === undefined
      ? Effect.fail(new ScheduleUnknown({ id: ref }))
      : Effect.succeed(schedule);
  };

  const find = Effect.fnUntraced(function* (ref: ScheduleRef, by: Actor) {
    const model = yield* store.model;
    const schedule = lookup(model, ref);

    if (schedule === undefined || !policy.sees(schedule, by, model))
      return yield* new ScheduleUnknown({ id: ref });

    return schedule;
  });

  /** Only a resume counts against the agent limit; anything else it refuses is not granted. */
  const allowed = (
    schedule: Schedule,
    action: Exclude<ScheduleAction, "resume">,
    by: Actor,
    options?: { readonly change?: ScheduleChange; readonly model?: ReadModel }
  ) =>
    policy
      .authorize(schedule, action, by, options)
      .pipe(
        Effect.catchTag("ScheduleLimit", (limit) =>
          Effect.fail(
            new NotGranted({ what: `schedules.${action}`, needed: null, reason: limit.message })
          )
        )
      );

  // ── Firing ──────────────────────────────────────────────────────────────

  const busy = new Set<ScheduleId>();

  /** A pre-admission outcome consumes the same id as admission, never a stale occurrence. */
  const record = (firing: Firing, outcome: Settled, next: string | null) =>
    commit<typeof STALE>(firing.firingId, (model, refuse) => {
      const current = bookOf(model).schedules.get(firing.schedule.id);

      if (current === undefined || !unchanged(current, firing)) return refuse(STALE);

      return outcomeEvents(current, firing, outcome, firing.manual ? current.nextFiringAt : next);
    });

  /** What stops the firing in `model`: run before it is sent, and again inside its commit. */
  const recheck =
    (firing: Firing, deniedNow: DeniedNow): Recheck =>
    (model) => {
      const current = bookOf(model).schedules.get(firing.schedule.id);

      if (current === undefined || !unchanged(current, firing) || deniedNow(model, current))
        return STALE;
      const stopped = preflight(model, { ...firing, schedule: current });

      if (stopped !== null) return stopped;
      const refused = policy.check(current, model);

      return refused === null ? null : { kind: "failed", ...refused };
    };

  /** The handoff committed with the Engine's admission; a "run now" keeps the next firing. */
  const handOff =
    (firing: Firing, next: string | null): HandOff =>
    (model, sessionId, turn, message, placement) => {
      const current = bookOf(model).schedules.get(firing.schedule.id);

      return [
        handedOff(
          firing,
          sessionId,
          turn,
          message,
          placement,
          firing.manual ? (current?.nextFiringAt ?? null) : next
        ),
      ];
    };

  /** Fires and records the outcome, or leaves it to the handoff; stale when nothing was sent. */
  const fire = (firing: Firing, next: string | null, deniedNow: DeniedNow = () => null) =>
    Effect.gen(function* () {
      busy.add(firing.schedule.id);
      const check = recheck(firing, deniedNow);

      const outcome =
        check(yield* store.model) ??
        (yield* dispatchFiring(engine.dispatch, firing, check, handOff(firing, next)));

      if (outcome.kind !== "stale" && outcome.kind !== "replayed" && outcome.kind !== "handedOff") {
        const written = yield* record(firing, outcome, next);

        if (written.refused) return written.refused;
      }

      return outcome;
    }).pipe(Effect.ensuring(Effect.sync(() => busy.delete(firing.schedule.id))));

  const settler = settlerFor({
    store,
    write: (decide) => Effect.asVoid(write(null, decide)),
    confirming: engine.confirmingDelivery ?? (() => false),
  });

  /** Until the handoff of `firingId` settles, or `SETTLE_WAIT` passes. */
  const settled = (scheduleId: ScheduleId, firingId: string) =>
    Effect.scoped(
      Effect.gen(function* () {
        const events = yield* store.subscribe({
          filter: (item) =>
            Predicate.isTagged(item, "Event") &&
            isScheduleEvent(item.envelope.event) &&
            scheduleIdOf(item.envelope.event) === scheduleId,
        });

        const waiting = Effect.map(
          store.model,
          (model) =>
            bookOf(model)
              .schedules.get(scheduleId)
              ?.pending.some((h) => h.firingId === firingId) ?? false
        );

        if (!(yield* waiting)) return;
        yield* events.pipe(
          Stream.mapEffect(() => waiting),
          Stream.filter((still) => !still),
          Stream.runHead,
          Effect.timeout(SETTLE_WAIT),
          Effect.ignore
        );
      })
    );

  /** Pauses the Schedules a pass could not evaluate, so they never stop the others again. */
  const pauseInvalid = (ids: ReadonlyArray<ScheduleId>) =>
    write(null, (model) =>
      ids.flatMap((id) =>
        bookOf(model).schedules.get(id)?.state === "active"
          ? [DomainEvent.cases.SchedulePaused.make({ scheduleId: id, reason: "invalid" })]
          : []
      )
    );

  /** One Schedule's due occurrence; "invalid" when its stored fields can't be evaluated. */
  const evaluate = (schedule: Schedule, at: number) => {
    try {
      return busy.has(schedule.id) ? null : dueOccurrence(schedule, at);
    } catch {
      return "invalid" as const;
    }
  };

  /** One due occurrence fired or skipped; a failure is logged and leaves the others to fire. */
  const act = (schedule: Schedule, occurrence: DueOccurrence) => {
    const next = occurrence.next === null ? null : iso(occurrence.next);

    const scheduledFor = iso(occurrence.scheduledFor);

    const firing = {
      firingId: automaticFiringId(schedule.id, scheduledFor),
      schedule,
      scheduledFor,
      missed: occurrence.missed,
      manual: false,
    };

    const acted: Effect.Effect<void> = occurrence.inGrace
      ? Effect.asVoid(fire(firing, next))
      : Effect.asVoid(record(firing, { kind: "missed" }, next));

    return acted.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(`Schedule ${schedule.shortId} failed to fire`, cause)
      )
    );
  };

  /** Everything due at the wake: missed times past their grace are skipped, the rest fire once. */
  const pass = Effect.gen(function* () {
    const at = yield* now;
    const due: Array<readonly [Schedule, DueOccurrence]> = [];
    const invalid: Array<ScheduleId> = [];

    for (const schedule of bookOf(yield* store.model).schedules.values()) {
      const occurrence = evaluate(schedule, at);

      if (occurrence === "invalid") invalid.push(schedule.id);
      else if (occurrence !== null) due.push([schedule, occurrence]);
    }

    if (invalid.length > 0) yield* pauseInvalid(invalid);
    yield* Effect.forEach(due, ([schedule, occurrence]) => act(schedule, occurrence), {
      concurrency: "unbounded",
      discard: true,
    });
  });

  const timer = yield* sleepingTimer({
    clock,
    earliest: Effect.map(store.model, (model) => bookOf(model).schedules.values()),
    busy,
    pass,
  });

  // ── Changes ─────────────────────────────────────────────────────────────

  /** Asks where the policy says to, then commits; `again` when the user paused another one since. */
  const admitAndCreate = Effect.fnUntraced(function* (
    input: ScheduleCreateInput,
    by: Actor,
    request: CommandId,
    seen: ReadModel,
    { at, endsAt }: { readonly at: number; readonly endsAt: string | null }
  ) {
    const admitted: Admitted = yield* policy.admit(input, by, seen);
    const asked = policy.userPaused(seen, by);

    const written = yield* write<ScheduleLimit | NotFound | typeof STALE>(
      request,
      (current, refuse) => {
        if (bookOf(current).schedules.has(input.scheduleId)) return [];

        if (!current.workspaces.has(input.workspaceId))
          return refuse(new NotFound({ what: "workspace", id: input.workspaceId }));

        if (pausedSince(asked, policy.userPaused(current, by))) return refuse(STALE);
        const limit = policy.limitAtCommit(current, admitted, "create");

        if (limit !== null) return refuse(limit);

        return [
          DomainEvent.cases.ScheduleCreated.make({
            schedule: new Schedule({
              id: input.scheduleId,
              shortId: ScheduleShortId.make(`s${bookOf(current).made + 1}`),
              workspaceId: input.workspaceId,
              message: input.message,
              rule: input.rule,
              zone: input.zone,
              graceSeconds: graceOf(input),
              endsAt,
              target: input.target,
              ...admitted,
              chain: [...admitted.chain],
              state: "active",
              pauseReason: null,
              nextFiringAt: iso(nextFrom({ rule: input.rule, zone: input.zone, endsAt }, at) ?? at),
              lastFiring: null,
              consecutiveFailures: 0,
              createdAt: iso(at),
            }),
          }),
        ];
      }
    );

    const { model, refused } = written;

    if (refused !== undefined) return "kind" in refused ? { again: model } : yield* refused;

    return {
      made: yield* scheduleIn(model, input.scheduleId, input.scheduleId).pipe(Effect.orDie),
    };
  });

  const create = Effect.fnUntraced(function* (
    given: ScheduleCreateInput,
    by: Actor,
    request: CommandId
  ) {
    const input = { ...given, target: forwardTarget(given.target) };
    const model = yield* store.model;
    const existing = bookOf(model).schedules.get(input.scheduleId);

    if (existing !== undefined) {
      if (policy.sees(existing, by, model)) return existing;

      return yield* new NotGranted({
        what: "schedules.create",
        needed: null,
        reason: "That id is taken.",
      });
    }

    const at = yield* now;
    const endsAt = input.endsAt ?? null;

    const refusal =
      graceRefusal(input.graceSeconds) ??
      ruleRefusal({ rule: input.rule, zone: input.zone, endsAt }, at);

    if (refusal !== null) return yield* refusal;

    if (!model.workspaces.has(input.workspaceId))
      return yield* new NotFound({ what: "workspace", id: input.workspaceId });
    const target = targetRefusal(input.target, by, "schedules.create");

    if (target !== null) return yield* target;
    let result = yield* admitAndCreate(input, by, request, model, { at, endsAt });

    // Each round needs another pause by the user, so this ends.
    while (result.again !== undefined)
      result = yield* admitAndCreate(input, by, request, result.again, { at, endsAt });

    return result.made;
  });

  /** Asks where the policy says to, then commits; null when the user paused another one since. */
  const askAndChange = Effect.fnUntraced(function* (
    ref: ScheduleRef,
    given: ScheduleChange,
    by: Actor,
    request: CommandId
  ) {
    const edit =
      given.target === undefined ? given : { ...given, target: forwardTarget(given.target) };

    const before = yield* find(ref, by);

    if (yield* replayed(request)) return before;
    const seen = yield* store.model;
    yield* allowed(before, "change", by, { change: edit, model: seen });
    const asked = policy.userPaused(seen, by, { changing: before, edit });

    if (edit.target !== undefined && edit.target !== before.target) {
      const target = targetRefusal(edit.target, by, "schedules.change");

      if (target !== null) return yield* target;
    }

    const at = yield* now;
    const timed = edit.rule !== undefined || edit.zone !== undefined || edit.endsAt !== undefined;

    const fields = {
      rule: edit.rule ?? before.rule,
      zone: edit.zone ?? before.zone,
      endsAt: edit.endsAt === undefined ? before.endsAt : edit.endsAt,
    };

    const refusal = graceRefusal(edit.graceSeconds) ?? (timed ? ruleRefusal(fields, at) : null);

    if (refusal !== null) return yield* refusal;

    const written = yield* write<ScheduleUnknown | ScheduleTimeInvalid | NotGranted | typeof STALE>(
      request,
      (model, refuse) => {
        const current = bookOf(model).schedules.get(before.id);

        if (current === undefined) return refuse(new ScheduleUnknown({ id: ref }));
        const denied = policy.refusedAtCommit(model, current, "change", by, edit);

        if (denied !== null) return refuse(denied);

        if (pausedSince(asked, policy.userPaused(model, by, { changing: current, edit })))
          return refuse(STALE);
        const next = timed ? nextAfter(current, at, fields) : null;

        // An active Schedule always has a next firing, the floor after its last one applied.
        if (timed && current.state === "active" && next === null)
          return refuse(noTimeAfterFloor(fields));
        const reopened = timed && current.state === "done" && next !== null;
        const limit = reopened ? policy.limitAtCommit(model, current, "resume") : null;

        if (limit !== null)
          return refuse(
            new NotGranted({ what: "schedules.change", needed: null, reason: limit.message })
          );
        const state = reopened ? "active" : current.state;

        return [
          DomainEvent.cases.ScheduleChanged.make({
            schedule: patchSchedule(current, {
              ...edit,
              ...fields,
              state,
              consecutiveFailures: reopened ? 0 : current.consecutiveFailures,
              nextFiringAt:
                timed && state === "active"
                  ? next === null
                    ? null
                    : iso(next)
                  : current.nextFiringAt,
            }),
          }),
        ];
      }
    );

    const { model, refused } = written;

    if (refused !== undefined) return "kind" in refused ? null : yield* refused;

    return yield* scheduleIn(model, before.id, ref);
  });

  const change: Schedules["Service"]["change"] = Effect.fnUntraced(
    function* (ref, edit, by, request) {
      let changed = yield* askAndChange(ref, edit, by, request);

      while (changed === null) changed = yield* askAndChange(ref, edit, by, request);

      return changed;
    }
  );

  const pause = Effect.fnUntraced(function* (ref: ScheduleRef, by: Actor, request: CommandId) {
    const before = yield* find(ref, by);

    if (yield* replayed(request)) return before;
    yield* allowed(before, "pause", by);

    const written = yield* write(request, (model) => {
      const current = bookOf(model).schedules.get(before.id);
      // Only the user resumes or runs what the user paused.
      const reason = by.kind === "user" ? "user" : "requested";

      // The user's pause also takes over one already paused for another reason (V-328).
      const pauses =
        current?.state === "active" ||
        (reason === "user" && current?.state === "paused" && current.pauseReason !== "user");

      return pauses
        ? [DomainEvent.cases.SchedulePaused.make({ scheduleId: before.id, reason })]
        : [];
    });

    return yield* scheduleIn(written.model, before.id, ref);
  });

  const resume = Effect.fnUntraced(function* (ref: ScheduleRef, by: Actor, request: CommandId) {
    const before = yield* find(ref, by);

    if (yield* replayed(request)) return before;
    yield* policy.authorize(before, "resume", by);
    const at = yield* now;

    const written = yield* write<ScheduleLimit | ScheduleTimeInvalid | NotGranted>(
      request,
      (model, refuse) => {
        const current = bookOf(model).schedules.get(before.id);

        if (current === undefined || current.state !== "paused") return [];
        const denied = policy.refusedAtCommit(model, current, "resume", by);

        if (denied !== null) return refuse(denied);
        const next = nextAfter(current, at);

        if (next === null) return refuse(noTimeLeft(current));
        const limit = policy.limitAtCommit(model, current, "resume");

        if (limit !== null) return refuse(limit);

        return [
          DomainEvent.cases.ScheduleResumed.make({
            scheduleId: before.id,
            nextFiringAt: iso(next),
          }),
        ];
      }
    );

    if (written.refused !== undefined) return yield* written.refused;

    return yield* scheduleIn(written.model, before.id, ref);
  });

  const cancel = Effect.fnUntraced(function* (ref: ScheduleRef, by: Actor, request: CommandId) {
    // Replayed first: a cancelled Schedule is gone, so a retry would not find it.
    if (yield* replayed(request)) return;
    let stale = true;

    // Asks again when the user paused it after an agent's cancel was let through (V-508).
    while (stale) {
      const before = yield* find(ref, by);
      yield* allowed(before, "cancel", by);

      const { refused } = yield* write<typeof STALE>(request, (model, refuse) => {
        const current = bookOf(model).schedules.get(before.id);

        if (current === undefined) return [];

        return pausedSince(
          policy.userPaused(model, by, { cancelling: before }),
          policy.userPaused(model, by, { cancelling: current })
        )
          ? refuse(STALE)
          : [cancellation(current)];
      });

      stale = refused === STALE;
    }
  });

  const runNow = Effect.fnUntraced(function* (ref: ScheduleRef, by: Actor, request: CommandId) {
    const before = yield* find(ref, by);

    if (yield* replayed(request)) return before;

    if (
      yield* store
        .hasCommandReceipt(legacyRunReceipt(before.id, request), "success")
        .pipe(Effect.orDie)
    )
      return before;
    yield* allowed(before, "runNow", by);
    const scheduledFor = iso(yield* now);
    const firingId = requestReceipt(request);
    let schedule = before;

    const deniedNow: DeniedNow = (model, current) =>
      policy.refusedAtCommit(model, current, "runNow", by);

    // An edit landing between the read and the commit sends the edited Schedule instead.
    for (let tries = 0; tries < RUN_NOW_TRIES; tries++) {
      const outcome = yield* fire(
        { schedule, firingId, scheduledFor, missed: 0, manual: true },
        null,
        deniedNow
      );

      // A queued Turn waits for the Turn ahead of it; anything else settles as it starts.
      if (outcome.kind === "handedOff" && !outcome.queued) yield* settled(schedule.id, firingId);

      if (outcome.kind !== "stale") break;
      schedule = yield* find(ref, by);
      const denied = deniedNow(yield* store.model, schedule);

      if (denied !== null) return yield* denied;
    }

    return yield* scheduleIn(yield* store.model, before.id, ref);
  });

  const list: Schedules["Service"]["list"] = ({ workspaceId }, by) =>
    Effect.map(store.model, (model) => ({
      schedules: [...bookOf(model).schedules.values()].filter(
        (s) =>
          (workspaceId === undefined || s.workspaceId === workspaceId) && policy.sees(s, by, model)
      ),
      sequence: Sequence.make(model.sequence),
    }));

  /** A removed Workspace's Schedules are cancelled: at start, and after each WorkspaceRemoved. */
  const cancelOrphans = write(null, (model) =>
    [...bookOf(model).schedules.values()].flatMap((schedule) =>
      model.workspaces.has(schedule.workspaceId) ? [] : [cancellation(schedule)]
    )
  );

  const subscribe = Effect.all({
    events: store.subscribe({
      filter: (item) =>
        Predicate.isTagged(item, "Event") &&
        (isScheduleEvent(item.envelope.event) ||
          SETTLING.has(item.envelope.event._tag) ||
          Predicate.isTagged(item.envelope.event, "WorkspaceRemoved")),
    }),
    delivered: engine.scheduledDeliveries ?? Effect.succeed(Stream.empty),
  });

  const wake = (tag: string) =>
    Match.value(tag).pipe(
      Match.when("WorkspaceRemoved", () => cancelOrphans),
      Match.when(
        (t) => t === "Delivered" || SETTLING.has(t),
        () => settler.settleAll()
      ),
      Match.orElse(() => timer.arm)
    );

  const follow = ({ events, delivered }: Effect.Success<typeof subscribe>) =>
    Stream.runForEach(
      Stream.merge(
        Stream.filterMap(events, (item) =>
          Predicate.isTagged(item, "Event")
            ? Result.succeed(item.envelope.event._tag)
            : Result.failVoid
        ),
        Stream.map(delivered, () => "Delivered")
      ),
      wake
    );

  // Subscribed before any firing can start, so no event or delivery in between is missed.
  const first = yield* subscribe;
  const boot = pendingFirings(yield* store.model);

  // Finish recovery before a caller can resume a surviving queue or run this Schedule.
  yield* cancelOrphans;
  yield* settler.settleAll(boot);
  yield* Effect.forkScoped(
    Effect.gen(function* () {
      yield* timer.arm;
      yield* follow(first);
      // A subscription that fell behind ends; take a new one and catch up.
      yield* Effect.forever(
        Effect.scoped(
          Effect.gen(function* () {
            const again = yield* subscribe;
            yield* settler.settleAll();
            yield* timer.arm;
            yield* follow(again);
          })
        )
      );
    })
  );

  return Schedules.of({ create, change, pause, resume, cancel, runNow, list });
});

/** The live layer; needs the Engine, the store and the authority policy. */
export const SchedulesLive = Layer.effect(Schedules, make);
