/**
 * Polaris's own notifications when a Constellation needs the user (ENG-462): a question to the
 * user and a Claim the Lead hands up. Each is a `SessionNotified` on the Lead's session, sent
 * once per cause, so the Desktop App and every Linked Device get it without the agent's `notify`.
 * Approvals already reach both as Needs You, so they aren't repeated here. A question asked
 * under a live Navigator waits for it instead, until it escalates the question (ADR 0122).
 */
import {
  type AttemptId,
  liveQuestions,
  type SessionId,
  type SessionState,
} from "@polaris/protocol";
import { Effect, Predicate, Stream } from "effect";
import type { AutomaticInput, Notifier } from "../mcp/sessions/index.ts";
import { type ConstellationRecord, graphEvent, questionKey } from "../store/constellation.ts";
import type { EventStore, LiveItem } from "../store/EventStore.ts";

const cut = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;

const LIVE = new Set(["planning", "running", "paused"]);

// A Navigator in one of these has no Turn to answer in: its questions fall back to the user.
const AWAY = new Set<SessionState>(["dormant", "failed", "limited", "archived"]);

/** How the Constellation's Navigator stands for routing; empty without a Navigator. */
export interface NavigatorRouting {
  /** The Navigator's Session State; undefined when its session is unknown. */
  readonly state?: SessionState | undefined;
  /** Notice ids of questions routed to the Navigator when they were asked. */
  readonly routed?: ReadonlySet<string>;
}

const questionNoticeId = (record: ConstellationRecord, attemptId: AttemptId, questionId: string) =>
  `attention:${record.graph.id}:question:${attemptId}:${questionId}`;

const userQuestions = (record: ConstellationRecord) =>
  LIVE.has(record.graph.state)
    ? liveQuestions(record.graph.openQuestions, record.graph.attempts).filter(
        (q) => q.question.to === "user"
      )
    : [];

const watching = (record: ConstellationRecord, navigator: NavigatorRouting) =>
  record.graph.navigatorSessionId != null &&
  navigator.state !== undefined &&
  !AWAY.has(navigator.state);

const escalated = (record: ConstellationRecord, attemptId: AttemptId, questionId: string) =>
  record.questions.get(questionKey(attemptId, questionId))?.escalated === true;

/** The notice ids of open questions to the user that a live Navigator holds. Pure. */
export const routedToNavigator = (
  record: ConstellationRecord,
  navigator: NavigatorRouting
): ReadonlyArray<string> =>
  watching(record, navigator)
    ? userQuestions(record)
        .filter((q) => !escalated(record, q.attemptId, q.question.id))
        .map((q) => questionNoticeId(record, q.attemptId, q.question.id))
    : [];

/**
 * What in `record` waits on the user now, as the notification each one sends. Pure. Under a
 * Navigator, a question waits on the user once escalated, or when the Navigator was away as
 * it was asked; one already routed to the Navigator stays with it.
 */
export const attentionOf = (
  record: ConstellationRecord,
  navigator: NavigatorRouting = {}
): ReadonlyArray<AutomaticInput> => {
  const { graph } = record;

  if (!LIVE.has(graph.state)) return [];
  const attached = graph.navigatorSessionId != null;
  const live = watching(record, navigator);
  const base = { sessionId: graph.leadSessionId, constellationId: graph.id };
  const attempt = (id: string) => graph.attempts.find((a) => a.id === id);

  const about = (sessionId: SessionId | undefined) =>
    sessionId === undefined || sessionId === graph.leadSessionId ? [] : [sessionId];

  const questions = userQuestions(record)
    .filter(({ attemptId, question }) => {
      if (!attached || escalated(record, attemptId, question.id)) return true;

      return (
        !live && navigator.routed?.has(questionNoticeId(record, attemptId, question.id)) !== true
      );
    })
    .map(({ attemptId, question }): AutomaticInput => {
      const asking = attempt(attemptId);

      return {
        ...base,
        about: about(asking?.sessionId),
        id: questionNoticeId(record, attemptId, question.id),
        title: cut(`${asking?.taskId ?? "A worker"} asks you`, 80),
        body: cut(question.text, 400),
      };
    });

  const claims = graph.attempts
    .filter((a) => a.state === "review" && a.handedUpAt !== null)
    .map((a): AutomaticInput => ({
      ...base,
      about: about(a.sessionId),
      id: `attention:${graph.id}:handup:${a.id}:${a.handedUpAt}`,
      title: cut(`${a.taskId}'s claim needs your review`, 80),
      body: cut(
        a.handedUpReason ?? graph.tasks.find((t) => t.id === a.taskId)?.title ?? a.taskId,
        400
      ),
    }));

  return [...questions, ...claims];
};

/**
 * Which causes were already sent, and which questions a live Navigator held when they were
 * first seen: those stay its own, even while it is away, until it escalates them.
 */
export const attentionLedger = () => {
  const known = new Set<string>();
  const routed = new Set<string>();

  return {
    /** What in `record` newly waits on the user, given its Navigator's Session State. */
    due: (record: ConstellationRecord, state?: SessionState): ReadonlyArray<AutomaticInput> => {
      const navigator: NavigatorRouting = { state, routed };

      for (const id of routedToNavigator(record, navigator)) if (!known.has(id)) routed.add(id);

      return attentionOf(record, navigator).filter((input) => !known.has(input.id));
    },
    settle: (id: string) => void known.add(id),
  };
};

/**
 * Follows graph events for as long as the scope lives. What waited on the user when it started
 * stays quiet; each later cause notifies once, even across a reopen after falling behind.
 */
export const startAttention = Effect.fn("Constellation.startAttention")(function* (
  store: EventStore["Service"],
  notifications: Notifier
) {
  const ledger = attentionLedger();

  const scan = Effect.fnUntraced(function* (records: Iterable<ConstellationRecord>, send: boolean) {
    const { sessions } = yield* store.model;

    for (const record of records) {
      const navigatorId = record.graph.navigatorSessionId;
      const state = navigatorId == null ? undefined : sessions.get(navigatorId)?.session.state;

      for (const input of ledger.due(record, state))
        // A limited cause stays unsettled, so a later graph event sends it.
        if (!send || (yield* notifications.automatic(input)) === "Done") ledger.settle(input.id);
    }
  });

  const subscribe = store.subscribe({
    filter: (i) => Predicate.isTagged(i, "Event") && graphEvent(i.envelope.event) !== null,
  });

  const follow = (feed: Stream.Stream<LiveItem>) =>
    feed.pipe(
      Stream.runForEach((i) => {
        const graph = Predicate.isTagged(i, "Event") ? graphEvent(i.envelope.event) : null;

        if (graph === null) return Effect.void;

        return Effect.flatMap(store.model, (model) => {
          const record = model.constellations.get(graph.constellationId);

          return record === undefined ? Effect.void : scan([record], true);
        });
      })
    );

  // Subscribed before the first scan, so nothing committed in between is missed.
  const first = yield* subscribe;
  yield* scan((yield* store.model).constellations.values(), false);

  const reopen = Effect.scoped(
    Effect.gen(function* () {
      const feed = yield* subscribe;
      yield* scan((yield* store.model).constellations.values(), true);
      yield* follow(feed);
    })
  );

  const logged = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Effect.andThen(
          Effect.logError("Constellation attention observer reopening", cause),
          Effect.sleep("1 second")
        )
      )
    );

  yield* follow(first).pipe(
    logged,
    Effect.andThen(logged(reopen).pipe(Effect.forever)),
    Effect.forkScoped
  );
});
