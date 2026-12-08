import {
  type AgentSession,
  CommandId,
  CommandRejected,
  type DomainEvent,
  SessionId,
  Turn,
  TurnId,
  type TurnTrigger,
} from "@polaris/protocol";
import { Clock, Effect, Match, Predicate, Stream, SubscriptionRef } from "effect";
import { withWorkerAdmission } from "../../resources/workerAdmission.ts";
import { decideSession } from "../../engine/session.ts";
import { serialInput, startupReceipted } from "./boundary.ts";
import { EventStore } from "../../store/EventStore.ts";
import type { ReadModel, SessionRecord } from "../../store/model.ts";
import { ConstellationSessionEffects, type DeliveryPacket } from "./inputs.ts";
import type { StartupQuota } from "../liveness/startupQuota.ts";

export const newTurn = (
  session: AgentSession,
  text: string,
  at: string,
  id: string = crypto.randomUUID(),
  /** Why Polaris started it (ADR 0124); null for a Turn that stands in for the user's. */
  trigger: TurnTrigger | null = null
) =>
  new Turn({
    id: TurnId.make(id),
    sessionId: session.id,
    index: session.turnCount,
    prompt: text,
    trigger,
    attachments: [],
    model: session.model,
    effort: session.effort,
    serviceTier: session.serviceTier ?? null,
    status: "working",
    checkpointBefore: null,
    checkpointAfter: null,
    startedAt: at,
    endedAt: null,
  });

export const startedTurn = (events: ReadonlyArray<DomainEvent>) =>
  events.find((e) => Predicate.isTagged(e, "TurnStarted"))?.turn;

/** Delivery readiness uses the Session machine and excludes infrastructure failures from auto-wake. */
export const takesDelivery = (record: SessionRecord | undefined, turn: Turn) =>
  record !== undefined &&
  (record.session.state === "idle" || record.session.state === "dormant") &&
  decideSession(record, { type: "turn.send", turn }).rejection === null;

export const waitForBoundary = Effect.fn("Constellation.waitForBoundary")(function* (
  sessionId: SessionId
) {
  const store = yield* EventStore;

  while (true) {
    const finished = yield* Effect.scoped(
      Effect.gen(function* () {
        const feed = yield* store.subscribe({ sessionId });

        const idle = (record: SessionRecord | undefined) =>
          record === undefined || !record.turns.some((t) => t.status === "working");

        if (idle((yield* store.model).sessions.get(sessionId))) return true;
        yield* feed.pipe(
          Stream.takeUntilEffect(() =>
            Effect.map(store.model, (m) => idle(m.sessions.get(sessionId)))
          ),
          Stream.runDrain
        );

        return idle((yield* store.model).sessions.get(sessionId));
      })
    );

    if (finished) return;
  }
});

const deliveryReadiness = Effect.fnUntraced(function* (
  record: SessionRecord | undefined,
  pendingStartup: boolean,
  quota?: StartupQuota
) {
  const session = record?.session;

  if (
    record === undefined ||
    session === undefined ||
    session.state === "archived" ||
    (pendingStartup && session.state === "failed")
  )
    return { state: "gone" } as const;

  const turn = newTurn(session, "", new Date().toISOString());
  const heldStartup = pendingStartup && quota !== undefined && session.state === "limited";

  const interruptedStartup =
    pendingStartup &&
    session.state === "needs-you" &&
    record.turns.at(-1)?.status === "interrupted" &&
    record.pending.size === 0;

  const takesStartup =
    (heldStartup || interruptedStartup) &&
    decideSession(record, { type: "turn.send", turn }).rejection === null;

  if (!takesStartup && !takesDelivery(record, turn)) return { state: "wait" } as const;
  const blocker = yield* quota?.blocker(session) ?? Effect.succeed(null);

  return blocker === null
    ? ({ state: "ready" } as const)
    : ({ state: "quota", retryAt: blocker.retryAt } as const);
});

const waitForQuotaChange = (
  version: StartupQuota["version"],
  before: number,
  retryAt: number | null
) => {
  const changed =
    version === undefined
      ? Effect.never
      : SubscriptionRef.changes(version).pipe(
          Stream.filter((current) => before !== current),
          Stream.take(1),
          Stream.runDrain
        );

  const reset =
    retryAt === null
      ? Effect.never
      : Effect.flatMap(Clock.currentTimeMillis, (now) => Effect.sleep(Math.max(0, retryAt - now)));

  return Effect.raceFirst(changed, reset);
};

/** Existing Sessions retain approvals and terminal ownership until their machine accepts a Turn. */
export const waitForDeliveryReady = Effect.fn("Constellation.waitForDeliveryReady")(function* (
  sessionId: SessionId,
  pendingStartup: boolean = false,
  quota?: StartupQuota
) {
  const store = yield* EventStore;
  const version = quota?.version;

  while (true) {
    const result = yield* Effect.scoped(
      Effect.gen(function* () {
        const feed = yield* store.subscribe({ sessionId });
        const before = version === undefined ? 0 : yield* SubscriptionRef.get(version);
        const model = yield* store.model;

        const readiness = yield* deliveryReadiness(
          model.sessions.get(sessionId),
          pendingStartup,
          quota
        );

        if (readiness.state === "gone" || readiness.state === "ready") return readiness.state;
        const changed = feed.pipe(Stream.take(1), Stream.runDrain);

        yield* readiness.state === "wait"
          ? changed
          : Effect.raceFirst(changed, waitForQuotaChange(version, before, readiness.retryAt));

        return "wait";
      })
    );

    if (result !== "wait") return result === "ready";
  }
});

type ValidateDelivery = (
  packet: DeliveryPacket,
  model: ReadModel
) => Effect.Effect<void, CommandRejected>;

const rejectDelivery = (packet: DeliveryPacket, reason: string) =>
  new CommandRejected({ commandId: CommandId.make(packet.id), reason });

const deliveryEvents = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  packet: DeliveryPacket,
  model: ReadModel,
  validate: ValidateDelivery,
  canSteer: boolean,
  steerOnly: boolean,
  steered: boolean
) {
  yield* validate(packet, model);

  // The Harness already took this steer: only its receipt is left to record.
  if (steered) return [];
  const record = model.sessions.get(packet.sessionId);

  if (record === undefined || record.session.state === "archived")
    return yield* new CommandRejected({
      commandId: CommandId.make(packet.id),
      reason: "Unavailable worker Session",
    });

  if (Predicate.isTagged(packet.input, "Turn") && packet.input.cause === "recover")
    return yield* new CommandRejected({
      commandId: CommandId.make(packet.id),
      reason: "Remote recovery requires verified interrupted Turn facts",
    });

  const working = record.turns.some((t) => t.status === "working");

  const unblock = Predicate.isTagged(packet.input, "Turn") && packet.input.cause === "unblock";

  if (
    (working && unblock) ||
    (steerOnly && (!working || !canSteer || !(yield* startupReceipted(store, packet.attemptId))))
  )
    return yield* new CommandRejected({
      commandId: CommandId.make(packet.id),
      reason: "Worker input is queued",
    });

  const turn = newTurn(record.session, packet.input.text, new Date().toISOString(), packet.id);

  const decision = decideSession(
    record,
    working ? { type: "turn.steer", canSteer, takesAttachments: true } : { type: "turn.send", turn }
  );

  if (decision.rejection !== null || (!working && !takesDelivery(record, turn)))
    return yield* new CommandRejected({
      commandId: CommandId.make(packet.id),
      reason: "Worker input is queued",
    });

  if (working)
    return yield* new CommandRejected({ commandId: CommandId.make(packet.id), reason: STEER });

  return decision.events;
});

/** Not a refusal: the decision is a steer, whose receipt waits until the Harness takes it. */
const STEER = "Worker input steers the live Turn";

/** Decide against committed Turn facts; a failed fast path cannot start a new Turn. */
const commitDelivery = Effect.fnUntraced(function* (
  packet: DeliveryPacket,
  validate: ValidateDelivery,
  steerOnly: boolean = false
) {
  const store = yield* EventStore;
  const effects = yield* ConstellationSessionEffects;
  const canSteer = yield* effects.canSteer(packet.sessionId);

  const commit = (steered: boolean) =>
    store
      .commit({
        recordRejection: false,
        commandId: CommandId.make(packet.id),
        decide: (model) =>
          deliveryEvents(store, packet, model, validate, canSteer, steerOnly, steered),
      })
      .pipe(
        Effect.catchTag("CommandRejected", (error) =>
          Match.value(error.reason).pipe(
            Match.when("Worker input is queued", () => Effect.succeed("queued" as const)),
            Match.when(STEER, () => Effect.succeed("steer" as const)),
            Match.orElse(() => Effect.fail(error))
          )
        )
      );

  const result = yield* commit(false);

  if (result === "queued") return false;

  // A steer the Harness refuses (its Turn already ended) stays queued for the next Turn (ENG-1156).
  if (result === "steer") {
    if (!(yield* effects.steer(packet.sessionId, packet.input.text))) return false;
    yield* commit(true);

    return true;
  }

  if (!Predicate.isTagged(result, "Committed")) return true;
  const turn = startedTurn(result.envelopes.map((e) => e.event));

  if (turn !== undefined) yield* effects.runTurn(turn, packet.input.text);

  return true;
});

/** Receipt lookup precedes validation, including retries after an Attempt ends. */
const applyDelivery = Effect.fn("Constellation.applyWorkerDelivery")(function* (
  packet: DeliveryPacket,
  validate: ValidateDelivery
) {
  const store = yield* EventStore;

  while (true) {
    const done = yield* Effect.scoped(
      Effect.gen(function* () {
        const feed = yield* store.subscribe({ sessionId: packet.sessionId });

        if (yield* store.hasCommandReceipt(CommandId.make(packet.id)).pipe(Effect.orDie))
          return true;
        yield* validate(packet, yield* store.model);

        if (yield* Effect.uninterruptible(commitDelivery(packet, validate, true))) return true;

        const result = yield* withWorkerAdmission(
          store,
          packet.sessionId,
          serialInput(packet.sessionId, Effect.uninterruptible(commitDelivery(packet, validate))),
          Predicate.isTagged(packet.input, "Turn") && packet.input.cause === "unblock"
        );

        if (result === undefined)
          return yield* rejectDelivery(packet, "Worker admission closed while input was queued");

        if (!result) yield* feed.pipe(Stream.take(1), Stream.runDrain);

        return result;
      })
    );

    if (done) return;
  }
});

export const applyWorkerDelivery = applyDelivery;
