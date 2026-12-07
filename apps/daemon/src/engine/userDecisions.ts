/**
 * A Navigator's `message_user` decision (ADR 0124): Polaris opens a `question` approval on the
 * session's Turn in flight, so it shows in Needs You and notifies, and waits for the answer.
 */
import {
  ApprovalDecision,
  ApprovalQuestion,
  ApprovalRequest,
  DomainEvent,
  QuestionOption,
  RequestId,
  type SessionId,
} from "@polaris/protocol";
import { Context, Data, Effect, Layer, Match, Option, Predicate, Stream } from "effect";
import type { ServiceError } from "../services.ts";
import { workingTurn } from "../store/model.ts";
import { EngineRuntime } from "./runtime.ts";
import {
  isMemoryDecision,
  memoryDecisionPrefix,
  openMemoryDecision,
} from "../sharedMemory/decisionAuthority.ts";

export interface UserDecisionInput {
  readonly text: string;
  readonly options: ReadonlyArray<{ readonly label: string; readonly description?: string }>;
  readonly timeoutMs: number;
  /** A Shared Memory Approval is bound to one Turn. The title alone may go into pushes. */
  readonly memory?: { readonly title: string; readonly turnId: ApprovalRequest["turnId"] };
}

export type UserDecisionOutcome = Data.TaggedEnum<{
  Answered: {
    readonly text: string;
    readonly stillAuthorized?: Effect.Effect<boolean, ServiceError>;
  };
  Dismissed: { readonly reason: string | null };
  TimedOut: Record<never, never>;
  /** It went away unanswered: the Turn ended or was stopped, or the Daemon restarted. */
  Cancelled: { readonly reason: string };
  NoTurn: Record<never, never>;
  NotFound: Record<never, never>;
}>;

export const UserDecisionOutcome = Data.taggedEnum<UserDecisionOutcome>();

/** Identifies Navigator decisions that the Daemon, not the Harness, consumes. */
export const USER_DECISION_PREFIX = "navigator-decision-";

export const isUserDecision = (requestId: RequestId) =>
  requestId.startsWith(USER_DECISION_PREFIX) || isMemoryDecision(requestId);

export const DECISION_TIMED_OUT = "No answer in time";

const TITLE_MAX = 80;

const titleOf = (text: string) => {
  const line = text.split("\n", 1)[0]!.trim();

  return line.length <= TITLE_MAX ? line : `${line.slice(0, TITLE_MAX - 1)}…`;
};

/** The pending approval a decision opens; `options` become the question's choices. */
export const decisionRequest = (
  id: RequestId,
  sessionId: SessionId,
  turnId: ApprovalRequest["turnId"],
  input: UserDecisionInput,
  openedAt: string
) =>
  new ApprovalRequest({
    id,
    sessionId,
    turnId,
    kind: "question",
    title: input.memory?.title ?? titleOf(input.text),
    detail: input.memory === undefined ? input.text : null,
    options: input.options.map((option) => option.label),
    questions: [
      new ApprovalQuestion({
        header: input.memory === undefined ? "Navigator" : "Shared memory",
        question: input.text,
        options: input.options.map(
          (option) =>
            new QuestionOption({ label: option.label, description: option.description ?? null })
        ),
        multiSelect: false,
      }),
    ],
    openedAt,
  });

const outcomeOf = (
  event: DomainEvent | undefined,
  stillAuthorized: Effect.Effect<boolean, ServiceError> | undefined
): UserDecisionOutcome =>
  Match.value(event).pipe(
    Match.tag("ApprovalResolved", ({ decision }) =>
      ApprovalDecision.match(decision, {
        Answer: ({ text }): UserDecisionOutcome =>
          UserDecisionOutcome.Answered(
            stillAuthorized === undefined ? { text } : { text, stillAuthorized }
          ),
        Deny: ({ reason }): UserDecisionOutcome => UserDecisionOutcome.Dismissed({ reason }),
        Allow: (): UserDecisionOutcome => UserDecisionOutcome.Dismissed({ reason: null }),
        Provided: (): UserDecisionOutcome => UserDecisionOutcome.Dismissed({ reason: null }),
      })
    ),
    Match.tag("ApprovalWithdrawn", ({ reason }) =>
      reason === DECISION_TIMED_OUT
        ? UserDecisionOutcome.TimedOut()
        : UserDecisionOutcome.Cancelled({ reason })
    ),
    Match.orElse(() => UserDecisionOutcome.Cancelled({ reason: "The request ended" }))
  );

export class UserDecisions extends Context.Service<
  UserDecisions,
  {
    /** Opens the decision on the session's Turn in flight and waits for its outcome. */
    readonly ask: (
      sessionId: SessionId,
      input: UserDecisionInput
    ) => Effect.Effect<UserDecisionOutcome, ServiceError>;
  }
>()("polaris/daemon/engine/UserDecisions") {
  static readonly layer = Layer.effect(
    UserDecisions,
    Effect.gen(function* () {
      return make(yield* EngineRuntime);
    })
  );
}

const make = (rt: EngineRuntime["Service"]): UserDecisions["Service"] => {
  const pending = (sessionId: SessionId, requestId: RequestId) =>
    Effect.map(
      rt.store.model,
      (model) => model.sessions.get(sessionId)?.pending.has(requestId) ?? false
    );

  const withdraw = (sessionId: SessionId, requestId: RequestId, reason: string) =>
    rt.signal(sessionId, {
      type: "harness.approvalWithdrawn",
      requestId,
      withdrawnBy: "daemon",
      reason,
    });

  const closing = Effect.fnUntraced(function* (
    sessionId: SessionId,
    requestId: RequestId,
    after: number
  ) {
    const model = yield* rt.store.model;

    const events = yield* rt.store.readEvents({
      after,
      upTo: model.sequence ?? after,
      sessionId,
      eventTypes: ["ApprovalResolved", "ApprovalWithdrawn"],
    });

    return events
      .map((envelope) => envelope.event)
      .find(
        (event) =>
          (Predicate.isTagged(event, "ApprovalResolved") ||
            Predicate.isTagged(event, "ApprovalWithdrawn")) &&
          event.requestId === requestId
      );
  });

  const wait = Effect.fnUntraced(function* (
    sessionId: SessionId,
    requestId: RequestId,
    input: UserDecisionInput,
    stillAuthorized: (() => boolean) | undefined
  ) {
    const commits = yield* rt.store.subscribe({ sessionId });
    const record = (yield* rt.store.model).sessions.get(sessionId);

    if (record === undefined) return UserDecisionOutcome.NotFound();
    const turn = workingTurn(record);

    if (
      turn === undefined ||
      (input.memory !== undefined &&
        (input.memory.turnId !== turn.id || turn.interruptRequestedAt != null))
    )
      return UserDecisionOutcome.NoTurn();

    const opened = yield* rt.signal(sessionId, {
      type: "harness.approvalRequested",
      request: decisionRequest(requestId, sessionId, turn.id, input, yield* rt.now),
    });

    if (!Predicate.isTagged(opened, "Committed") || opened.sequence === null)
      return UserDecisionOutcome.NoTurn();

    const decisionEnded = Effect.gen(function* () {
      const current = (yield* rt.store.model).sessions.get(sessionId);

      if (current?.pending.has(requestId) !== true) return true;

      if (input.memory === undefined || workingTurn(current)?.interruptRequestedAt == null)
        return false;
      yield* withdraw(sessionId, requestId, "The turn was stopped");

      return true;
    });

    const answered = yield* commits.pipe(
      Stream.mapEffect(() => decisionEnded),
      Stream.takeUntil((done) => done),
      Stream.runDrain,
      Effect.timeoutOption(input.timeoutMs)
    );

    if (Option.isNone(answered) && (yield* pending(sessionId, requestId)))
      yield* withdraw(sessionId, requestId, DECISION_TIMED_OUT);

    const guard =
      stillAuthorized === undefined
        ? undefined
        : rt.store
            .readEvents({
              after: opened.sequence,
              upTo: Number.MAX_SAFE_INTEGER,
              sessionId,
              eventTypes: ["InterruptRequested", "TurnEnded", "TurnStarted"],
            })
            .pipe(Effect.map((events) => events.length === 0 && stillAuthorized()));

    return outcomeOf(yield* closing(sessionId, requestId, opened.sequence), guard);
  });

  return {
    ask: (sessionId, input) =>
      Effect.suspend(() => {
        const prefix = input.memory === undefined ? USER_DECISION_PREFIX : memoryDecisionPrefix;
        const requestId = RequestId.make(`${prefix}${crypto.randomUUID()}`);

        const gate =
          input.memory === undefined
            ? undefined
            : openMemoryDecision(rt.store, requestId, sessionId);

        return Effect.scoped(wait(sessionId, requestId, input, gate?.authorized)).pipe(
          Effect.ensuring(Effect.sync(() => gate?.close())),
          // A tool call the agent abandons withdraws its question.
          Effect.onInterrupt(() =>
            Effect.ignore(withdraw(sessionId, requestId, "The agent stopped waiting"))
          )
        );
      }),
  };
};
