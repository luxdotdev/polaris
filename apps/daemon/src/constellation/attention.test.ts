import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  AgentSession,
  AnswerAction,
  CommandId,
  type ConstellationCommand,
  ConstellationEvent,
  ConstellationQuestion,
  ConstellationSettings,
  DomainEvent,
  PlanOperation,
  ReviewAction,
  SessionId,
  type SessionState,
  Workspace,
} from "@polaris/protocol";
import { Effect, Layer, Predicate } from "effect";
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
  task,
  WS,
} from "../engine/constellation.testing.ts";
import { notifier, NotifyOutcome } from "../mcp/sessions/index.ts";
import type { ConstellationRecord } from "../store/constellation.ts";
import { EventStore } from "../store/EventStore.ts";
import { attentionLedger, attentionOf, routedToNavigator, startAttention } from "./attention.ts";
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

const asked = (record: ConstellationRecord, id = "base") =>
  apply(record, ask("user", id), ctx({ binding: { kind: "session", sessionId: WORKER } }));

const titles = (record: ConstellationRecord, navigator?: Parameters<typeof attentionOf>[1]) =>
  attentionOf(record, navigator).map((n) => n.title);

describe("attention under a Navigator (ADR 0122)", () => {
  const record = asked(attached(dispatched()));
  const noticeId = `attention:${CID}:question:a1:base`;

  test("a question to the user raises no notice while the Navigator is live, and is routed to it", () => {
    expect(titles(record, { state: "idle" })).toEqual([]);
    expect(titles(record, { state: "working" })).toEqual([]);
    expect(routedToNavigator(record, { state: "idle" })).toEqual([noticeId]);
  });

  test("once the Navigator escalates it, the user is notified as without a Navigator", () => {
    const escalated = apply(record, escalateIt(), asNavigator);

    expect(attentionOf(escalated, { state: "idle", routed: new Set([noticeId]) })).toEqual(
      attentionOf(asked(dispatched()))
    );
    expect(routedToNavigator(escalated, { state: "idle" })).toEqual([]);
  });

  test.each(["dormant", "failed", "limited"] as const)(
    "a question asked while the Navigator is %s falls back to the user",
    (state) => {
      expect(titles(record, { state })).toEqual(["A asks you"]);
      expect(routedToNavigator(record, { state })).toEqual([]);
    }
  );

  test("a Navigator whose session is unknown holds no question", () => {
    expect(titles(record, {})).toEqual(["A asks you"]);
  });

  test("a question routed to the Navigator stays with it when it goes away", () => {
    expect(titles(record, { state: "dormant", routed: new Set([noticeId]) })).toEqual([]);
  });

  test("the ledger keeps a held question with a Navigator that goes Dormant; one asked then falls back", () => {
    const ledger = attentionLedger();
    const later = asked(record, "ship");

    const bodies = (state: SessionState, on: ConstellationRecord) =>
      ledger.due(on, state).map((n) => n.id);

    expect(bodies("idle", record)).toEqual([]);
    expect(bodies("dormant", later)).toEqual([`attention:${CID}:question:a1:ship`]);
    ledger.settle(`attention:${CID}:question:a1:ship`);
    expect(bodies("dormant", later)).toEqual([]);
    // Back and escalating the held one: it is due once; the settled one is not repeated.
    expect(bodies("idle", apply(later, escalateIt(), asNavigator))).toEqual([noticeId]);
  });

  test("a question that fell back to the user is not handed to a Navigator that returns", () => {
    const ledger = attentionLedger();

    for (const input of ledger.due(record, "limited")) ledger.settle(input.id);

    expect(ledger.due(record, "idle")).toEqual([]);
    expect(ledger.due(record, "limited")).toEqual([]);
    expect(ledger.due(asked(record, "ship"), "limited").map((n) => n.id)).toEqual([
      `attention:${CID}:question:a1:ship`,
    ]);
  });

  test("a released Navigator's question waits on the user", () => {
    const released = foldDecision(record, [
      ConstellationEvent.cases.NavigatorReleased.make({
        constellationId: CID,
        revision: record.graph.revision + 1,
        sessionId: NAV,
        reason: "archived",
      }),
    ]);

    expect(titles(released, { state: "idle", routed: new Set([noticeId]) })).toEqual([
      "A asks you",
    ]);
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
      ctx({ binding: { kind: "session", sessionId: LEAD } })
    );

    expect(titles(handedUp, { state: "idle" })).toEqual(["A's claim needs your review"]);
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
          const notes = notifier(store);
          yield* startAttention(store, notes);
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
          yield* graphs.command(
            { kind: "session", sessionId: WORKER },
            CommandId.make("ask"),
            ask("user")
          );

          const notified = Effect.gen(function* () {
            const model = yield* store.model;

            const events = yield* store.readEvents({
              after: 0,
              upTo: model.sequence,
              sessionId: null,
              eventTypes: ["SessionNotified"],
            });

            return events.flatMap((e) =>
              Predicate.isTagged(e.event, "SessionNotified") ? [e.event] : []
            );
          });

          for (let i = 0; i < 100 && (yield* notified).length === 0; i++)
            yield* Effect.sleep("20 millis");

          const echoes = [
            yield* notes.notify(
              LEAD,
              { title: "Question for you", body: "" },
              CommandId.make("n1")
            ),
            yield* notes.notify(WORKER, { title: "I asked", body: "" }, CommandId.make("n2")),
          ];

          return [yield* notified, echoes] as const;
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

/** A dispatched Constellation whose Navigator session is in `state`; `body` runs with the observer on. */
const underNavigator = async (
  state: SessionState,
  body: (graphs: Constellations["Service"]) => Effect.Effect<unknown, unknown>
) => {
  const dir = newTempDir("attention-nav-");

  try {
    return await Effect.runPromise(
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
                DomainEvent.cases.SessionCreated.make({ session: session(NAV, state) }),
              ]),
          });
          yield* startAttention(store, notifier(store));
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
          yield* body(graphs);

          const bodies = Effect.gen(function* () {
            const events = yield* store.readEvents({
              after: 0,
              upTo: (yield* store.model).sequence,
              sessionId: null,
              eventTypes: ["SessionNotified"],
            });

            return events.flatMap((e) =>
              Predicate.isTagged(e.event, "SessionNotified") ? [e.event.notification.body] : []
            );
          });

          for (let i = 0; i < 100 && (yield* bodies).length === 0; i++)
            yield* Effect.sleep("20 millis");
          // The observer takes events in order: a held question's wrong notice would be here already.

          return yield* bodies;
        })
      ).pipe(Effect.provide(layer(join(dir, "state.sqlite"))))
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
  const bodies = await underNavigator("idle", (graphs) =>
    Effect.gen(function* () {
      yield* graphs.command(asWorker, CommandId.make("ask1"), askText("base", "Which base?"));
      yield* graphs.command(asWorker, CommandId.make("ask2"), askText("name", "Which name?"));
      yield* graphs.command(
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
      yield* graphs.command(asWorker, CommandId.make("ask3"), askText("ship", "Ship on Friday?"));
      yield* graphs.command(asNav, CommandId.make("escalate3"), escalateIt("ship"));
    })
  );

  expect(bodies).toEqual(["Ship on Friday?"]);
});

test("while the Navigator is Dormant, a question to the user notifies the user at once", async () => {
  const bodies = await underNavigator("dormant", (graphs) =>
    graphs.command(asWorker, CommandId.make("ask1"), askText("base", "Which base?"))
  );

  expect(bodies).toEqual(["Which base?"]);
});
