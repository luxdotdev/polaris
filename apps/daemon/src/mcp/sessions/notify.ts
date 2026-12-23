/**
 * `notify`: an agent's notification for the user, as a `SessionNotified` event; and Polaris's
 * own when a Constellation needs the user (`automatic`, ENG-462), which an agent's repeat joins.
 */
import {
  agentNotifies,
  CommandId,
  DomainEvent,
  finalWatchTriggered,
  navigatedLead,
  SessionNotification,
  type SessionId,
  type TurnId,
} from "@polaris/protocol";
import { Data, Effect, Predicate } from "effect";
import { hasNavigatorChannel } from "../../constellation/navigator/channel.ts";
import { targetLocks } from "../../data/writeLocks.ts";
import { ServiceError } from "../../services.ts";
import type { EventStore } from "../../store/EventStore.ts";
import { lastTurn, type ReadModel, workingTurn } from "../../store/model.ts";

/** At most one notification per session in this long, so an agent can't flood the user. */
export const NOTIFY_INTERVAL_MS = 30_000;

export type NotifyOutcome = Data.TaggedEnum<{
  Sent: Record<never, never>;
  /** A retry of a call that already sent it. */
  AlreadySent: Record<never, never>;
  /** Polaris told the user about this session moments ago (a question, an approval, a Claim). */
  Collapsed: Record<never, never>;
  NotFound: Record<never, never>;
  Suppressed: Record<never, never>;
  RateLimited: { readonly retryInSeconds: number };
}>;

export const NotifyOutcome = Data.taggedEnum<NotifyOutcome>();

export interface NotifyInput {
  readonly title: string;
  readonly body: string;
}

export interface AutomaticInput extends NotifyInput {
  /** The session it is shown on, which a tap opens. */
  readonly sessionId: SessionId;
  readonly constellationId: string;
  /** Other sessions it is also about (the asking worker): their own `notify` joins it too. */
  readonly about: ReadonlyArray<SessionId>;
  /** Stable per cause, so a cause notifies once (`attention:…`). */
  readonly id: string;
}

export interface Notifier {
  readonly notify: (
    sessionId: SessionId,
    input: NotifyInput,
    id: CommandId
  ) => Effect.Effect<NotifyOutcome, ServiceError>;
  /**
   * Records an automatic notification once per `input.id`. `Limited`: its source sent one in
   * the last 30 s, so it waits for a later call rather than flooding the user.
   */
  readonly automatic: (input: AutomaticInput) => Effect.Effect<AutomaticOutcome, ServiceError>;
}

/** `Done`: sent now, or already sent; either way, the cause needs nothing more. */
export type AutomaticOutcome = "Done" | "Limited";

const within = (at: number, last: number | undefined) =>
  last !== undefined && at - last < NOTIFY_INTERVAL_MS;

const notifiedEvent = (
  sessionId: SessionId,
  id: string,
  input: NotifyInput,
  at: number,
  automatic: { readonly constellationId: string } | null
) =>
  DomainEvent.cases.SessionNotified.make({
    sessionId,
    notification: new SessionNotification({
      id,
      title: input.title,
      body: input.body,
      at: new Date(at).toISOString(),
      automatic: automatic !== null,
      constellationId: automatic?.constellationId ?? null,
    }),
  });

const quietLead = (model: ReadModel, sessionId: SessionId) => {
  for (const { graph } of model.constellations.values())
    if (navigatedLead(graph, graph.settings.navigator === true) === sessionId) return true;

  return false;
};

const notifyTurn = (model: ReadModel, sessionId: SessionId) => {
  const record = model.sessions.get(sessionId);

  return record === undefined ? undefined : (workingTurn(record) ?? lastTurn(record));
};

const canNotify = (model: ReadModel, sessionId: SessionId) => {
  const session = model.sessions.get(sessionId)?.session;

  return (
    session !== undefined &&
    session.state !== "archived" &&
    !hasNavigatorChannel(model, sessionId) &&
    agentNotifies(quietLead(model, sessionId), notifyTurn(model, sessionId)?.trigger)
  );
};

const suppressedAtCommit = new ServiceError({
  service: "notify",
  message: "The session no longer allows this notification",
});

interface Notice {
  readonly id: CommandId;
  /** The caller's id, when the notice is keyed by its Turn: a retry in a later Turn finds it. */
  readonly requestId?: CommandId;
  readonly sessionId: SessionId;
  readonly turnId: TurnId | undefined;
  readonly input: NotifyInput;
  readonly at: number;
}

/** Recheck the Turn and attachment under the commit lock; a refused notice leaves no receipt. */
const commitNotice = (store: EventStore["Service"], notice: Notice) =>
  store
    .commit({
      commandId: notice.id,
      alsoReceipt: notice.requestId,
      decide: (latest) =>
        canNotify(latest, notice.sessionId) &&
        notifyTurn(latest, notice.sessionId)?.id === notice.turnId
          ? Effect.succeed([
              notifiedEvent(notice.sessionId, notice.id, notice.input, notice.at, null),
            ])
          : Effect.fail(suppressedAtCommit),
    })
    .pipe(
      Effect.map((commit) =>
        Predicate.isTagged(commit, "Committed") ? NotifyOutcome.Sent() : NotifyOutcome.AlreadySent()
      ),
      Effect.catchIf(
        (error) => error === suppressedAtCommit,
        () => Effect.succeed(NotifyOutcome.Suppressed())
      )
    );

export const notifier = (store: EventStore["Service"], now: () => number = Date.now): Notifier => {
  const lastSent = new Map<SessionId, number>();
  const lastAutomatic = new Map<SessionId, number>();
  /** Per source (the asking worker, or the Lead): one automatic notification per interval. */
  const lastBySource = new Map<SessionId, number>();

  /** Needs You already reached every device for an approval or question opened this recently. */
  const askedRecently = (pending: ReadonlyMap<string, { readonly openedAt: string }>, at: number) =>
    [...pending.values()].some((request) => within(at, Date.parse(request.openedAt)));

  /** One notify per session at a time, so a concurrent retry sees the first one's receipt. */
  const perSession = targetLocks();

  const notifyLocked = Effect.fnUntraced(function* (
    sessionId: SessionId,
    input: NotifyInput,
    id: CommandId
  ) {
    if (yield* store.hasCommandReceipt(id)) return NotifyOutcome.AlreadySent();
    const model = yield* store.model;
    const record = model.sessions.get(sessionId);

    if (record === undefined || record.session.state === "archived")
      return NotifyOutcome.NotFound();

    if (!canNotify(model, sessionId)) return NotifyOutcome.Suppressed();
    const turn = notifyTurn(model, sessionId);
    const at = now();

    if (turn !== undefined && finalWatchTriggered(turn.trigger)) {
      const outcome = yield* commitNotice(store, {
        id: CommandId.make(`navigator-final-notify:${turn.id}`),
        requestId: id,
        sessionId,
        turnId: turn.id,
        input,
        at,
      });

      if (NotifyOutcome.$is("Sent")(outcome)) lastSent.set(sessionId, at);

      return outcome;
    }

    if (within(at, lastAutomatic.get(sessionId)) || askedRecently(record.pending, at))
      return NotifyOutcome.Collapsed();
    const last = lastSent.get(sessionId);

    if (last !== undefined && within(at, last))
      return NotifyOutcome.RateLimited({
        retryInSeconds: Math.ceil((NOTIFY_INTERVAL_MS - (at - last)) / 1000),
      });

    lastSent.set(sessionId, at);
    const outcome = yield* commitNotice(store, { id, sessionId, turnId: turn?.id, input, at });

    if (NotifyOutcome.$is("Suppressed")(outcome) && lastSent.get(sessionId) === at)
      lastSent.delete(sessionId);

    return outcome;
  });

  const notify = (sessionId: SessionId, input: NotifyInput, id: CommandId) =>
    perSession(sessionId, notifyLocked(sessionId, input, id));

  const automatic = Effect.fnUntraced(function* (input: AutomaticInput) {
    const commandId = CommandId.make(input.id);

    if (yield* store.hasCommandReceipt(commandId)) return "Done";
    const model = yield* store.model;

    if (!model.sessions.has(input.sessionId)) return "Done";
    const at = now();
    const source = input.about[0] ?? input.sessionId;

    if (within(at, lastBySource.get(source))) return "Limited";
    lastBySource.set(source, at);

    for (const sessionId of [input.sessionId, ...input.about]) lastAutomatic.set(sessionId, at);
    yield* store.commit({
      commandId,
      decide: () =>
        Effect.succeed([
          notifiedEvent(input.sessionId, input.id, input, at, {
            constellationId: input.constellationId,
          }),
        ]),
    });

    return "Done";
  });

  return { notify, automatic };
};
