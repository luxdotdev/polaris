import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  AgentSession,
  AnswerAction,
  Claim,
  CommandId,
  type ConstellationCommand,
  ConstellationEvent,
  ConstellationQuestion,
  ConstellationSettings,
  DomainEvent,
  LEAD_QUESTION_ATTEMPT_ID,
  PlanOperation,
  ReviewAction,
  SessionId,
  type SessionState,
  Workspace,
} from "@polaris/protocol";
import {
  Effect,
  Layer,
  Predicate,
  Schema,
  type Scope,
  Stream,
  Struct,
  SubscriptionRef,
} from "effect";
import {
  apply,
  AT,
  C,
  CID,
  claimed,
  ctx,
  dispatched,
  draft,
  foldDecision,
  HOST,
  LEAD,
  report,
  task,
  WS,
} from "../engine/constellation.testing.ts";
import { notifier, NotifyOutcome, type Notifier } from "../mcp/sessions/index.ts";
import type { ConstellationRecord } from "../store/constellation.ts";
import { EventStore } from "../store/EventStore.ts";
import { attentionLedger, attentionOf, startAttention } from "./attention.ts";
import { ConstellationOwner, ConstellationRuntime } from "./runtime.ts";
import { Constellations } from "./service.ts";
import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";

const WORKER = SessionId.make("worker");

/** What waits on the user after `command`. */
const notices = (
  record: ConstellationRecord,
  command: ConstellationCommand,
  context = ctx({ binding: { kind: "session", sessionId: WORKER } })
) => attentionOf(apply(record, command, context));

const ask = (to: "user" | "lead", id = "base") =>
  C.WorkerAsk.make({
    constellationId: CID,
    attemptId: draft().id,
    question: new ConstellationQuestion({
      id,
      to,
      text: "Which base should I use?",
      blocking: true,
    }),
  });

describe("attention", () => {
  test("a worker's question to the user notifies on the Lead's session, about the worker", () => {
    expect(notices(dispatched(), ask("user"))).toEqual([
      {
        sessionId: LEAD,
        constellationId: CID,
        about: [WORKER],
        id: `attention:${CID}:question:a1:base`,
        title: "A asks you",
        body: "Which base should I use?",
      },
    ]);
  });

  test("a question to the Lead doesn't notify the user", () => {
    expect(notices(dispatched(), ask("lead"))).toEqual([]);
  });

  test("a Claim the Lead hands up notifies with the Lead's reason", () => {
    const record = apply(
      claimed(),
      C.Review.make({
        constellationId: CID,
        attemptId: draft().id,
        revision: claimed().graph.attempts[0]!.revision,
        action: ReviewAction.cases.Approve.make({}),
      })
    );

    const handUp = C.Review.make({
      constellationId: CID,
      attemptId: draft().id,
      revision: record.graph.attempts[0]!.revision,
      action: ReviewAction.cases.HandUp.make({ reason: "Choose the design" }),
    });

    const [notice, ...rest] = notices(
      record,
      handUp,
      ctx({ binding: { kind: "session", sessionId: LEAD } })
    );

    expect(rest).toEqual([]);
    expect(notice).toMatchObject({
      sessionId: LEAD,
      about: [WORKER],
      title: "A's claim needs your review",
      body: "Choose the design",
    });
    expect(notice?.id).toStartWith(`attention:${CID}:handup:a1:`);
  });

  test("a completed Constellation never notifies", () => {
    const asked = apply(
      dispatched(),
      ask("user"),
      ctx({ binding: { kind: "session", sessionId: WORKER } })
    );

    const done = foldDecision(asked, [
      DomainEvent.cases.ConstellationStateChanged.make({
        constellationId: CID,
        revision: asked.graph.revision + 1,
        state: "completed",
      }),
    ]);

    expect(attentionOf(asked)).toHaveLength(1);
    expect(attentionOf(done)).toEqual([]);
  });
});

const NAV = SessionId.make("navigator");

const asNavigator = ctx({ binding: { kind: "session", sessionId: NAV } });

const attached = (record: ConstellationRecord) =>
  foldDecision(record, [
    ConstellationEvent.cases.NavigatorAttached.make({
      constellationId: CID,
      revision: record.graph.revision + 1,
      sessionId: NAV,
    }),
  ]);

const escalateIt = (id = "base") =>
  C.Escalate.make({ constellationId: CID, attemptId: draft().id, questionId: id });

/** The record after a worker asks the user `id` while the Navigator's Session State is `state`. */
const asked = (record: ConstellationRecord, state?: SessionState, id = "base") =>
  apply(
    record,
    ask("user", id),
    ctx({ binding: { kind: "session", sessionId: WORKER }, navigatorState: state })
  );

const titles = (record: ConstellationRecord) => attentionOf(record).map((n) => n.title);

const routes = (record: ConstellationRecord) =>
  record.graph.openQuestions.map((q) => [q.question.id, q.routedTo]);

describe("attention under a Navigator (ADR 0124)", () => {
  const held = asked(attached(dispatched()), "idle");
  const noticeId = `attention:${CID}:question:a1:base`;

  test.each(["idle", "working", "needs-you", "in-terminal"] as const)(
    "a question to the user asked while the Navigator is %s is routed to it and raises no notice",
    (state) => {
      const record = asked(attached(dispatched()), state);

      expect(routes(record)).toEqual([["base", "navigator"]]);
      expect(titles(record)).toEqual([]);
      expect(record.watch?.asked.size).toBe(1);
    }
  );

  test("once the Navigator escalates it, the user is notified as without a Navigator", () => {
    const escalated = apply(held, escalateIt(), asNavigator);

    expect(routes(escalated)).toEqual([["base", "user"]]);
    expect(attentionOf(escalated)).toEqual(attentionOf(asked(dispatched())));
  });

  test.each(["dormant", "failed", "limited", "archived", undefined] as const)(
    "a question asked while the Navigator is %s falls back to the user",
    (state) => {
      const record = asked(attached(dispatched()), state);

      expect(routes(record)).toEqual([["base", "user"]]);
      expect(titles(record)).toEqual(["A asks you"]);
      // Nothing for the Navigator's next Watch Turn: the question is not its own.
      expect(record.watch?.asked.size).toBe(0);
    }
  );

  test.each(["fallback", "escalation"] as const)(
    "a Lead question identifies the Lead on %s",
    (route) => {
      const text = "Which data format should we use?";

      const askedByLead = apply(
        attached(dispatched()),
        C.LeadAsk.make({ constellationId: CID, text, blocking: true }),
        ctx({
          binding: { kind: "session", sessionId: LEAD },
          navigatorState: route === "fallback" ? "dormant" : "idle",
        })
      );

      const record =
        route === "fallback"
          ? askedByLead
          : apply(
              askedByLead,
              C.Escalate.make({
                constellationId: CID,
                attemptId: LEAD_QUESTION_ATTEMPT_ID,
                questionId: "q1",
              }),
              asNavigator
            );

      expect(attentionOf(record)).toEqual([
        {
          sessionId: LEAD,
          constellationId: CID,
          about: [],
          id: `attention:${CID}:question:${LEAD_QUESTION_ATTEMPT_ID}:q1`,
          title: "The Lead asks you",
          body: text,
        },
      ]);
    }
  );

  test("without a Navigator, and for a question to the Lead under one, no routing is recorded", () => {
    const toLead = apply(
      attached(dispatched()),
      ask("lead"),
      ctx({ binding: { kind: "session", sessionId: WORKER }, navigatorState: "idle" })
    );

    expect(routes(asked(dispatched(), "idle"))).toEqual([["base", null]]);
    expect(routes(toLead)).toEqual([["base", null]]);
  });

  test("a question asked in a Claim is routed like one asked alone", () => {
    const claim = Claim.make(
      Struct.assign(report(), {
        questions: [
          new ConstellationQuestion({
            id: "base",
            to: "user",
            text: "Which base?",
            blocking: true,
          }),
        ],
      })
    );

    const record = apply(
      attached(dispatched()),
      C.WorkerClaim.make({ constellationId: CID, attemptId: draft().id, claim }),
      ctx({
        binding: { kind: "session", sessionId: WORKER },
        claimProbe: { dirtyPaths: [], branch: claim.branch, head: claim.head },
        navigatorState: "idle",
      })
    );

    expect(routes(record)).toEqual([["base", "navigator"]]);
    expect(titles(record)).toEqual([]);
  });

  test("a held question stays with a Navigator that goes away; one asked then falls back, once", () => {
    const ledger = attentionLedger();
    const later = asked(held, "dormant", "ship");
    const due = (on: ConstellationRecord) => ledger.due(on).map((n) => n.id);

    expect(due(held)).toEqual([]);
    expect(due(later)).toEqual([`attention:${CID}:question:a1:ship`]);
    ledger.settle(`attention:${CID}:question:a1:ship`);
    expect(due(later)).toEqual([]);
    // Escalating the held one: it is due once; the settled one is not repeated.
    expect(due(apply(later, escalateIt(), asNavigator))).toEqual([noticeId]);
  });

  test("a question that fell back stays the user's when the Navigator returns", () => {
    const fallen = asked(attached(dispatched()), "limited");
    const later = asked(fallen, "idle", "ship");

    expect(routes(later)).toEqual([
      ["base", "user"],
      ["ship", "navigator"],
    ]);
    expect(attentionOf(later).map((n) => n.id)).toEqual([noticeId]);
  });

  test("a released Navigator's questions wait on the user", () => {
    const released = foldDecision(held, [
      ConstellationEvent.cases.NavigatorReleased.make({
        constellationId: CID,
        revision: held.graph.revision + 1,
        sessionId: NAV,
        reason: "archived",
      }),
    ]);

    expect(routes(released)).toEqual([["base", "user"]]);
    expect(titles(released)).toEqual(["A asks you"]);
  });

  test("a question asked by a log older than the routing waits on the user", () => {
    const before = attached(dispatched());

    const old = foldDecision(before, [
      Schema.decodeUnknownSync(Schema.fromJsonString(DomainEvent))(
        `{"_tag":"NotificationQueued","constellationId":"${CID}","revision":${before.graph.revision + 1},"notification":{"id":"n-old","queuedAt":"${AT}","item":{"_tag":"Question","attemptId":"${draft().id}","question":{"id":"base","to":"user","text":"Which base?","blocking":true}}}}`
      ),
    ]);

    expect(routes(old)).toEqual([["base", null]]);
    expect(titles(old)).toEqual(["A asks you"]);
  });

  test("a handed-up Claim goes straight to the user past a live Navigator", () => {
    const approved = apply(
      attached(claimed()),
      C.Review.make({
        constellationId: CID,
        attemptId: draft().id,
        revision: claimed().graph.attempts[0]!.revision,
        action: ReviewAction.cases.Approve.make({}),
      })
    );

    const handedUp = apply(
      approved,
      C.Review.make({
        constellationId: CID,
        attemptId: draft().id,
        revision: approved.graph.attempts[0]!.revision,
        action: ReviewAction.cases.HandUp.make({ reason: "Choose the design" }),
      }),
      ctx({ binding: { kind: "session", sessionId: LEAD }, navigatorState: "idle" })
    );

    expect(titles(handedUp)).toEqual(["A's claim needs your review"]);
  });
});

const session = (id: SessionId, state: SessionState = "idle") =>
  new AgentSession({
    id,
    workspaceId: WS,
    harness: "codex",
    title: id,
    cwd: "/tmp",
    worktreeId: null,
    state,
    permissionMode: "supervised",
    model: null,
    effort: null,
    parentSessionId: null,
    forkedFromTurnId: null,
    harnessCursor: null,
    turnCount: 0,
    contextUsage: null,
    lastError: null,
    createdAt: AT,
    updatedAt: AT,
  });

const layer = (file: string) =>
  Constellations.layer.pipe(
    Layer.provideMerge(EventStore.layerSqlite(file)),
    Layer.provide(Layer.succeed(ConstellationOwner)(HOST)),
    Layer.provide(
      Layer.succeed(ConstellationRuntime)({
        prepare: () =>
          Effect.succeed({
            attempts: [draft()],
            newLeadSessionId: null,
            claimProbe: null,
            recordedChecks: [],
          }),
        afterCommit: () => Effect.void,
        resumeWorking: () => Effect.void,
      })
    )
  );

const user = { kind: "user" as const };

const observeAttention = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  notes: Notifier = notifier(store, () => Date.parse(AT))
) {
  const observed = yield* SubscriptionRef.make(-1);
  yield* startAttention(store, notes, (sequence) => SubscriptionRef.set(observed, sequence));

  return Effect.fnUntraced(function* (sequence: number | null) {
    if (sequence === null) throw new Error("Expected a committed attention event");

    yield* SubscriptionRef.changes(observed).pipe(
      Stream.filter((seen) => seen >= sequence),
      Stream.take(1),
      Stream.runDrain
    );
  });
});

const readNotices = Effect.fnUntraced(function* () {
  const store = yield* EventStore;

  const events = yield* store.readEvents({
    after: 0,
    upTo: (yield* store.model).sequence,
    sessionId: null,
    eventTypes: ["SessionNotified"],
  });

  return events.flatMap((e) => (Predicate.isTagged(e.event, "SessionNotified") ? [e.event] : []));
});

test("a question to the user is one SessionNotified on the Lead; the agents' notify after it collapses", async () => {
  const dir = newTempDir("attention-");

  try {
    const [notifications, outcomes] = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* EventStore;
          yield* store.commit({
            commandId: CommandId.make("seed"),
            decide: () =>
              Effect.succeed([
                DomainEvent.cases.WorkspaceRegistered.make({
                  workspace: new Workspace({
                    id: WS,
                    path: "/tmp",
                    name: "test",
                    isGitRepo: true,
                    worktreeRoot: "/tmp/trees",
                    hidden: false,
                    registeredAt: AT,
                  }),
                }),
                DomainEvent.cases.SessionCreated.make({ session: session(LEAD) }),
                DomainEvent.cases.SessionCreated.make({ session: session(WORKER) }),
              ]),
          });
          const notes = notifier(store, () => Date.parse(AT));
          const observed = yield* observeAttention(store, notes);
          const graphs = yield* Constellations;
          yield* graphs.command(
            user,
            CommandId.make("plan"),
            C.Plan.make({
              constellationId: CID,
              start: {
                name: "Build",
                workspaceId: WS,
                leadSessionId: LEAD,
                settings: new ConstellationSettings({}),
              },
              operations: [PlanOperation.cases.Add.make({ task: task() })],
            })
          );
          yield* graphs.command(
            user,
            CommandId.make("dispatch"),
            C.Dispatch.make({ constellationId: CID })
          );

          const asked = yield* graphs.command(
            { kind: "session", sessionId: WORKER },
            CommandId.make("ask"),
            ask("user")
          );

          yield* observed(asked.sequence);

          const echoes = [
            yield* notes.notify(
              LEAD,
              { title: "Question for you", body: "" },
              CommandId.make("n1")
            ),
            yield* notes.notify(WORKER, { title: "I asked", body: "" }, CommandId.make("n2")),
          ];

          return [yield* readNotices(), echoes] as const;
        })
      ).pipe(Effect.provide(layer(join(dir, "state.sqlite"))))
    );

    expect(
      notifications.map((e) => [e.sessionId, e.notification.title, e.notification.automatic])
    ).toEqual([[LEAD, "A asks you", true]]);
    expect(outcomes).toEqual([NotifyOutcome.Collapsed(), NotifyOutcome.Collapsed()]);
  } finally {
    removeTempDir(dir);
  }
});

/** Seeds the sessions, starts the observer, and plans, dispatches and attaches the Navigator. */
const navigated = Effect.fn(function* (state: SessionState) {
  const store = yield* EventStore;
  yield* store.commit({
    commandId: CommandId.make("seed"),
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.WorkspaceRegistered.make({
          workspace: new Workspace({
            id: WS,
            path: "/tmp",
            name: "test",
            isGitRepo: true,
            worktreeRoot: "/tmp/trees",
            hidden: false,
            registeredAt: AT,
          }),
        }),
        DomainEvent.cases.SessionCreated.make({ session: session(LEAD) }),
        DomainEvent.cases.SessionCreated.make({ session: session(WORKER) }),
        DomainEvent.cases.SessionCreated.make({ session: session(NAV, state) }),
      ]),
  });
  const observed = yield* observeAttention(store);
  const graphs = yield* Constellations;
  yield* graphs.command(
    user,
    CommandId.make("plan"),
    C.Plan.make({
      constellationId: CID,
      start: {
        name: "Build",
        workspaceId: WS,
        leadSessionId: LEAD,
        settings: new ConstellationSettings({}),
      },
      operations: [PlanOperation.cases.Add.make({ task: task() })],
    })
  );
  yield* graphs.command(
    user,
    CommandId.make("dispatch"),
    C.Dispatch.make({ constellationId: CID })
  );
  yield* store.commit({
    commandId: CommandId.make("attach"),
    decide: (model) =>
      Effect.succeed([
        DomainEvent.cases.NavigatorAttached.make({
          constellationId: CID,
          revision: model.constellations.get(CID)!.graph.revision + 1,
          sessionId: NAV,
        }),
      ]),
  });

  return { graphs, observed };
});

/** One Daemon lifetime over the store at `file`. */
const lifetime = <A, E>(
  file: string,
  body: Effect.Effect<A, E, EventStore | Constellations | Scope.Scope>
) => Effect.runPromise(Effect.scoped(body).pipe(Effect.provide(layer(file))));

/** A dispatched Constellation whose Navigator session is in `state`; `body` runs with the observer on. */
const underNavigator = async (
  state: SessionState,
  body: (
    fixture: Effect.Success<ReturnType<typeof navigated>>
  ) => Effect.Effect<unknown, unknown, EventStore>
) => {
  const dir = newTempDir("attention-nav-");

  try {
    return await lifetime(
      join(dir, "state.sqlite"),
      Effect.gen(function* () {
        yield* body(yield* navigated(state));

        return yield* readNotices();
      })
    );
  } finally {
    removeTempDir(dir);
  }
};

const asWorker = { kind: "session" as const, sessionId: WORKER };

const asNav = { kind: "session" as const, sessionId: NAV };

const askText = (id: string, text: string) =>
  C.WorkerAsk.make({
    constellationId: CID,
    attemptId: draft().id,
    question: new ConstellationQuestion({ id, to: "user", text, blocking: true }),
  });

test("under a live Navigator, only the question it escalates notifies; one it holds or answers does not", async () => {
  const notices = await underNavigator("idle", ({ graphs, observed }) =>
    Effect.gen(function* () {
      const held = yield* graphs.command(
        asWorker,
        CommandId.make("ask1"),
        askText("base", "Which base?")
      );

      yield* observed(held.sequence);
      expect(yield* readNotices()).toEqual([]);

      const toAnswer = yield* graphs.command(
        asWorker,
        CommandId.make("ask2"),
        askText("name", "Which name?")
      );

      yield* observed(toAnswer.sequence);
      expect(yield* readNotices()).toEqual([]);

      const answered = yield* graphs.command(
        asNav,
        CommandId.make("answer2"),
        C.Answer.make({
          constellationId: CID,
          action: AnswerAction.cases.Question.make({
            attemptId: draft().id,
            questionId: "name",
            text: "importer",
          }),
        })
      );

      yield* observed(answered.sequence);
      expect(yield* readNotices()).toEqual([]);

      const toEscalate = yield* graphs.command(
        asWorker,
        CommandId.make("ask3"),
        askText("ship", "Ship on Friday?")
      );

      yield* observed(toEscalate.sequence);
      expect(yield* readNotices()).toEqual([]);

      const escalated = yield* graphs.command(
        asNav,
        CommandId.make("escalate3"),
        escalateIt("ship")
      );

      yield* observed(escalated.sequence);
    })
  );

  expect(notices).toMatchObject([
    {
      sessionId: LEAD,
      notification: {
        id: `attention:${CID}:question:a1:ship`,
        body: "Ship on Friday?",
        automatic: true,
      },
    },
  ]);
});

test("while the Navigator is Dormant, a question to the user notifies the user at once", async () => {
  const notices = await underNavigator("dormant", ({ graphs, observed }) =>
    Effect.gen(function* () {
      const asked = yield* graphs.command(
        asWorker,
        CommandId.make("ask1"),
        askText("base", "Which base?")
      );

      yield* observed(asked.sequence);
    })
  );

  expect(notices).toMatchObject([
    {
      sessionId: LEAD,
      notification: {
        id: `attention:${CID}:question:a1:base`,
        body: "Which base?",
        automatic: true,
      },
    },
  ]);
});

test("after the Daemon restarts, a routed question stays with the Navigator until it escalates it", async () => {
  const dir = newTempDir("attention-restart-");
  const file = join(dir, "state.sqlite");

  try {
    await lifetime(
      file,
      Effect.gen(function* () {
        const { graphs, observed } = yield* navigated("idle");

        const asked = yield* graphs.command(
          asWorker,
          CommandId.make("ask1"),
          askText("base", "Which base?")
        );

        yield* observed(asked.sequence);
      })
    );

    const [routed, beforeEscalation, afterEscalation] = await lifetime(
      file,
      Effect.gen(function* () {
        const store = yield* EventStore;
        const graphs = yield* Constellations;
        // Away after the restart: an observer that only remembered would now take "base" as the user's.
        yield* store.commit({
          commandId: CommandId.make("dormant"),
          decide: () =>
            Effect.succeed([
              DomainEvent.cases.SessionStateChanged.make({
                sessionId: NAV,
                state: "dormant",
                reason: null,
              }),
            ]),
        });
        const observed = yield* observeAttention(store);

        const open = (yield* store.model).constellations
          .get(CID)!
          .graph.openQuestions.map((q) => [q.question.id, q.routedTo]);

        // A graph event while the Navigator is away: the held question still raises nothing.
        const asked = yield* graphs.command(asWorker, CommandId.make("ask2"), ask("lead", "ship"));
        yield* observed(asked.sequence);
        const quiet = yield* readNotices();

        const escalated = yield* graphs.command(
          asNav,
          CommandId.make("escalate1"),
          escalateIt("base")
        );

        yield* observed(escalated.sequence);

        return [open, quiet, yield* readNotices()] as const;
      })
    );

    expect(routed).toEqual([["base", "navigator"]]);
    expect(beforeEscalation).toEqual([]);
    expect(afterEscalation).toMatchObject([
      {
        sessionId: LEAD,
        notification: {
          id: `attention:${CID}:question:a1:base`,
          body: "Which base?",
          automatic: true,
        },
      },
    ]);
  } finally {
    removeTempDir(dir);
  }
});
