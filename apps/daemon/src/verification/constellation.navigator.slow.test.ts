/**
 * Model-based test of the Navigator (ADR 0124) through the store: its start, its Watch Turns as
 * `deliverWatch` commits them, and its release, against the reference fold and its own guards.
 */
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AnswerAction,
  AttemptId,
  CommandId,
  ConstellationEvent,
  ConstellationQuestion,
  ConstellationSettings,
  DomainEvent,
  MessageTarget,
  PlanOperation,
  SessionId,
  SetConstellationStateAction,
  type ConstellationCommand,
  type TaskId,
  type Turn,
  TurnItem,
  WorkerPlacement,
  Workspace,
  finalWatchTriggered,
  watchTriggered,
} from "@polaris/protocol";
import { Clock, Effect, Layer, Predicate } from "effect";
import { TestClock } from "effect/testing";
import fc from "fast-check";
import { session, signal } from "../constellation/delivery/testing.ts";
import { ConstellationSessionEffects } from "../constellation/delivery/inputs.ts";
import { deliverLocalInput } from "../constellation/delivery/local.ts";
import { pendingInputs } from "../constellation/delivery/messages.ts";
import { recoverFinalWatches } from "../constellation/delivery/watchFinal.ts";
import { newTurn } from "../constellation/delivery/turns.ts";
import { deliverWatch, type WatchMark } from "../constellation/delivery/watchTurn.ts";
import { navigatorLeadId } from "../constellation/navigator/index.ts";
import { ConstellationOwner, ConstellationRuntime } from "../constellation/runtime.ts";
import { Constellations } from "../constellation/service.ts";
import { A, AT, B, C, CID, HOST, WS, draft, task } from "../engine/constellation.testing.ts";
import { recoverSession } from "../engine/recovery.constellation.ts";
import { type CommitOptions, EventStore, type Rejection } from "../store/EventStore.ts";
import {
  emptyReference,
  foldReference,
  latest,
  observeFold,
  observeReference,
  referenceMayAnswer,
  referenceOpen,
  referenceQuestion,
  type RefCaller,
  type Reference,
} from "./constellation.reference.testing.ts";
import { pbtRuns, pbtSeed, pbtTimeout } from "./pbt.ts";

const NAV = SessionId.make("navigator");

/** The Lead a run starts with: the Navigator's own, or a seeded session without one. */
const PLAIN_LEAD = SessionId.make("lead");

const worker = (taskId: TaskId) => SessionId.make(`worker-${taskId}`);

const tasks = [A, B];

interface Batch {
  readonly hostId: string;
  readonly context: {
    readonly offlineSessionIds: ReadonlyArray<string>;
    readonly commanded: boolean;
  };
  readonly events: ReadonlyArray<DomainEvent>;
}

/** The real store, service and Watch Turn delivery; every commit is kept as one trace batch. */
const world = (canSteer: boolean) => {
  const batches: Array<Batch> = [];
  const ran: Array<Turn> = [];
  const steers: Array<string> = [];

  const store = Layer.effect(
    EventStore,
    Effect.gen(function* () {
      const inner = yield* EventStore;

      return {
        ...inner,
        commit: <E extends Rejection = never>(options: CommitOptions<E>) =>
          inner.commit(options).pipe(
            Effect.tap((result) =>
              Effect.sync(() => {
                if (Predicate.isTagged(result, "Committed") && result.envelopes.length > 0)
                  batches.push({
                    hostId: HOST,
                    context: { offlineSessionIds: [], commanded: options.commandId !== null },
                    events: result.envelopes.map((e) => e.event),
                  });
              })
            )
          ),
      };
    })
  ).pipe(Layer.provide(EventStore.layerSqlite(":memory:")));

  const effects = Layer.effect(
    ConstellationSessionEffects,
    Effect.gen(function* () {
      const committed = yield* EventStore;

      return {
        runTurn: (turn: Turn) =>
          signal(turn.sessionId, { type: "harness.opened" }).pipe(
            Effect.provideService(EventStore, committed),
            Effect.orDie,
            Effect.andThen(Effect.sync(() => void ran.push(turn)))
          ),
        canSteer: () => Effect.succeed(canSteer),
        steer: (_id: SessionId, text: string) =>
          Effect.sync(() => {
            steers.push(text);

            return true;
          }),
        interrupt: () => Effect.void,
        retire: () => Effect.void,
      };
    })
  );

  const runtime = Layer.succeed(ConstellationRuntime)({
    prepare: (_binding, command) =>
      Effect.succeed({
        attempts: Predicate.isTagged(command, "Dispatch")
          ? (command.tasks ?? []).map((t) => draft(t.taskId, `a-${t.taskId}`, worker(t.taskId)))
          : [],
        newLeadSessionId: null,
        claimProbe: null,
        recordedChecks: [],
        leadBranch: "main",
      }),
    afterCommit: () => Effect.void,
    resumeWorking: () => Effect.void,
  });

  const layer = Constellations.layer.pipe(
    Layer.provideMerge(effects),
    Layer.provideMerge(store),
    Layer.provideMerge(Layer.succeed(ConstellationOwner)(HOST)),
    Layer.provide(runtime)
  );

  return { batches, ran, steers, layer };
};

type World = ReturnType<typeof world>;

/** The Navigator's Session State as the steps move it; the real one is checked against it. */
type Presence = "idle" | "working" | "needs-you" | "dormant";

interface Sim {
  readonly w: World;
  readonly ref: Reference;
  readonly lead: SessionId;
  readonly canSteer: boolean;
  presence: Presence;
  folded: number;
  commands: number;
  mark: WatchMark | undefined;
  /** What each ended Lead Turn said last, for the Watch Turn's prompt. */
  readonly said: Map<string, string>;
}

const model = Effect.gen(function* () {
  return yield* (yield* EventStore).model;
});

/** Fold what was committed since the last step, then hold the real fold to the reference. */
const settle = Effect.fnUntraced(function* (sim: Sim) {
  const fresh = sim.w.batches.slice(sim.folded);

  for (const batch of fresh) foldReference(sim.ref, batch.events);
  sim.folded = sim.w.batches.length;
  const current = yield* model;
  const record = current.constellations.get(CID);

  if (record !== undefined) {
    expect(observeFold(record)).toEqual(observeReference(sim.ref));

    const replies = [...(record.watch?.pending ?? [])].flatMap(([id, end]) =>
      end.reply ? [id] : []
    );

    expect(replies).toEqual([...sim.ref.unwatched].flatMap(([id, end]) => (end.reply ? [id] : [])));
  }

  expect(current.sessions.get(NAV)?.session.state).toBe(sim.presence);

  return fresh;
});

/** A command through the service: null when it committed, its refusal codes otherwise. */
const command = Effect.fnUntraced(function* (
  sim: Sim,
  caller: RefCaller,
  input: ConstellationCommand
) {
  const binding =
    caller.kind === "user"
      ? caller
      : { kind: "session" as const, sessionId: SessionId.make(caller.sessionId) };

  return yield* (yield* Constellations)
    .command(binding, CommandId.make(`command-${sim.commands++}`), input)
    .pipe(
      Effect.as(null),
      Effect.catchTag("ConstellationRejected", (error) =>
        Effect.succeed(error.findings.map((f) => f.code))
      )
    );
});

const OPEN = new Set(["planning", "running", "paused"]);

const user: RefCaller = { kind: "user" };

const callers = (sim: Sim): ReadonlyArray<RefCaller> => [
  user,
  { kind: "session", sessionId: sim.lead },
  { kind: "session", sessionId: NAV },
];

const tagsOf = (batches: ReadonlyArray<Batch>) =>
  batches.flatMap((b) => b.events.map((e) => e._tag));

/** Decides `input` and holds the outcome to `allowed`; a refusal commits nothing. */
const decided = Effect.fnUntraced(function* (
  sim: Sim,
  caller: RefCaller,
  input: ConstellationCommand,
  allowed: boolean
) {
  const codes = yield* command(sim, caller, input);
  const fresh = yield* settle(sim);

  expect(codes === null, JSON.stringify({ input: input._tag, codes })).toBe(allowed);

  if (!allowed) expect(fresh).toEqual([]);

  return fresh;
});

const dispatch = (sim: Sim, taskId: TaskId) =>
  decided(
    sim,
    user,
    C.Dispatch.make({
      constellationId: CID,
      tasks: [
        { taskId, worker: WorkerPlacement.cases.Existing.make({ sessionId: worker(taskId) }) },
      ],
    }),
    (sim.ref.state === "planning" || sim.ref.state === "running") &&
      latest(sim.ref, taskId) === undefined
  );

/** A question is routed as it is asked: to a Navigator that is not Dormant, else to the user. */
const ask = Effect.fnUntraced(function* (sim: Sim, taskId: TaskId, variant: number) {
  const attempt = latest(sim.ref, taskId);
  const to = variant % 2 === 0 ? "user" : "lead";
  const id = `q-${sim.commands}`;

  const fresh = yield* decided(
    sim,
    { kind: "session", sessionId: worker(taskId) },
    C.WorkerAsk.make({
      constellationId: CID,
      attemptId: AttemptId.make(attempt?.id ?? "missing"),
      question: new ConstellationQuestion({
        id,
        to,
        text: "Which base?",
        blocking: variant % 4 >= 2,
      }),
    }),
    OPEN.has(sim.ref.state) && attempt?.state === "working"
  );

  const routed = fresh.flatMap((b) =>
    b.events.flatMap((e) =>
      Predicate.isTagged(e, "NotificationQueued") &&
      Predicate.isTagged(e.notification.item, "Question")
        ? [e.notification.item.routedTo]
        : []
    )
  );

  if (fresh.length === 0) return;

  const attached = sim.ref.navigator !== null && to === "user";
  const live = sim.presence !== "dormant";

  expect(routed).toEqual([attached ? (live ? "navigator" : "user") : null]);
});

const lastQuestion = (sim: Sim, taskId: TaskId) =>
  [...sim.ref.questions.values()].findLast(
    (q) => sim.ref.attempts.get(q.attemptId)?.taskId === taskId
  );

const answer = (sim: Sim, taskId: TaskId, variant: number) => {
  const caller = callers(sim)[variant % 3]!;
  const question = lastQuestion(sim, taskId);

  return decided(
    sim,
    caller,
    C.Answer.make({
      constellationId: CID,
      action: AnswerAction.cases.Question.make({
        attemptId: AttemptId.make(question?.attemptId ?? "missing"),
        questionId: question?.id ?? "missing",
        text: "main",
      }),
    }),
    OPEN.has(sim.ref.state) &&
      question !== undefined &&
      referenceOpen(sim.ref, question) &&
      referenceMayAnswer(sim.ref, question, caller)
  );
};

const escalate = (sim: Sim, taskId: TaskId, variant: number) => {
  const caller = callers(sim)[variant % 3]!;
  const question = lastQuestion(sim, taskId);

  return decided(
    sim,
    caller,
    C.Escalate.make({
      constellationId: CID,
      attemptId: AttemptId.make(question?.attemptId ?? "missing"),
      questionId: question?.id ?? "missing",
    }),
    OPEN.has(sim.ref.state) &&
      question !== undefined &&
      referenceOpen(sim.ref, question) &&
      question.to === "user" &&
      !question.escalated &&
      sim.ref.navigator !== null &&
      caller.kind === "session" &&
      caller.sessionId === sim.ref.navigator
  );
};

const LIFECYCLE = {
  Resume: ["planning", "paused"],
  Pause: ["running"],
  Complete: ["running", "paused"],
  Archive: ["completed"],
} as const;

/** A state change; one that closes the Constellation releases the Navigator in the same commit. */
const setState = Effect.fnUntraced(function* (sim: Sim, action: keyof typeof LIFECYCLE) {
  const navigated = sim.ref.navigator !== null;
  const from: ReadonlyArray<string> = LIFECYCLE[action];

  const fresh = yield* decided(
    sim,
    user,
    C.SetState.make({
      constellationId: CID,
      action: SetConstellationStateAction.cases[action].make({}),
    }),
    from.includes(sim.ref.state)
  );

  if (fresh.length === 0) return;
  expect(fresh).toHaveLength(1);

  const released = fresh[0]!.events.flatMap((e) =>
    Predicate.isTagged(e, "NavigatorReleased") ? [[e.sessionId, e.reason]] : []
  );

  expect(released).toEqual(navigated && action === "Complete" ? [[NAV, "completed"]] : []);
});

/** The Lead's working Turn, or a new one, says something and ends. */
const leadTurn = Effect.fnUntraced(function* (sim: Sim, index: number) {
  const store = yield* EventStore;
  const before = (yield* model).sessions.get(sim.lead)!;

  if (!before.turns.some((t) => t.status === "working"))
    yield* signal(sim.lead, {
      type: "turn.send",
      turn: newTurn(before.session, "Continue", new Date().toISOString()),
    });

  const turn = (yield* model).sessions.get(sim.lead)!.turns.find((t) => t.status === "working")!;
  const text = `The Lead's message ${index}.`;
  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.TurnItemCompleted.make({
          sessionId: sim.lead,
          turnId: turn.id,
          subagentId: null,
          item: TurnItem.cases.AssistantMessage.make({ id: `said-${index}`, text }),
        }),
      ]),
  });
  yield* signal(sim.lead, { type: "harness.opened" });
  const at = yield* Clock.currentTimeMillis;
  yield* signal(sim.lead, {
    type: "harness.turnEnded",
    turnId: turn.id,
    status: "completed",
    at: new Date(at).toISOString(),
    checkpoint: null,
    error: null,
  });
  sim.said.set(turn.id, text);
  yield* settle(sim);
});

/** The user sends the Navigator a Turn, which is how an away Navigator returns. */
const navigatorTurn = Effect.fnUntraced(function* (sim: Sim) {
  if (sim.presence === "working") return;
  const record = (yield* model).sessions.get(NAV)!;
  yield* signal(NAV, {
    type: "turn.send",
    turn: newTurn(record.session, "Back", new Date().toISOString()),
  });
  yield* signal(NAV, { type: "harness.opened" });
  sim.presence = "working";
  yield* settle(sim);
});

const navigatorEnds = Effect.fnUntraced(function* (sim: Sim) {
  if (sim.presence !== "working") return;
  const turn = (yield* model).sessions.get(NAV)!.turns.find((t) => t.status === "working")!;
  yield* signal(NAV, {
    type: "harness.turnEnded",
    turnId: turn.id,
    status: "completed",
    at: new Date().toISOString(),
    checkpoint: null,
    error: null,
  });
  sim.presence = "idle";
  yield* settle(sim);
});

/** A Daemon restart leaves an Idle Navigator Dormant and a working one in Needs You. */
const navigatorLost = Effect.fnUntraced(function* (sim: Sim) {
  if (sim.presence === "dormant" || sim.presence === "needs-you") return;
  yield* signal(NAV, { type: "daemon.recover", cause: "restart", at: new Date().toISOString() });
  sim.presence = sim.presence === "idle" ? "dormant" : "needs-you";
  yield* settle(sim);
});

/** What a Watch Turn would cover: the reference's window, and its routed questions still open. */
const pending = (sim: Sim) => {
  const questions = [...sim.ref.routed].filter((key) => {
    // SAFETY: `routed` holds the reference's own keys, each a JSON pair of Attempt and question id.
    const [attemptId, questionId] = JSON.parse(key) as [string, string];
    const question = referenceQuestion(sim.ref, attemptId, questionId);

    return question !== undefined && referenceOpen(sim.ref, question);
  });

  return { turns: [...sim.ref.unwatched.keys()], questions };
};

const route = (sim: Sim, final: boolean): "turn" | "steer" | null => {
  if (sim.presence === "idle") return "turn";

  return !final && sim.presence === "working" && sim.canSteer ? "steer" : null;
};

const isWatchReceipt = (
  event: DomainEvent
): event is Extract<DomainEvent, { _tag: "NavigatorWatched" }> =>
  Predicate.isTagged(event, "NavigatorWatched") && event.phase === undefined;

const watch = Effect.fnUntraced(function* (sim: Sim, expire: boolean) {
  yield* TestClock.adjust(expire ? 30 * 60_000 : 2000);
  const now = yield* Clock.currentTimeMillis;
  const due = pending(sim);
  const attached = sim.ref.navigator !== null;
  const final = sim.ref.finalNavigator !== null;
  const how = route(sim, final);

  const dueLead = [...sim.ref.unwatched.values()].some(
    ({ endedAt, reply }) => now - Date.parse(endedAt) >= (reply ? 2000 : 30 * 60_000)
  );

  const expected =
    how !== null &&
    (final || (attached && (dueLead || due.questions.length > 0 || sim.ref.navigatorSignal)));

  const [ran, steers] = [sim.w.ran.length, sim.w.steers.length];
  const lastSaid = sim.said.get(due.turns.at(-1) ?? "");

  const mark = yield* deliverWatch(CID, sim.mark);

  if (expected && how === "turn") sim.presence = "working";
  const fresh = yield* settle(sim);

  expect(mark !== null, JSON.stringify({ due, how, attached })).toBe(expected);

  if (!expected) {
    expect(fresh).toEqual([]);
    expect([sim.w.ran.length, sim.w.steers.length]).toEqual([ran, steers]);

    return;
  }

  sim.mark = mark ?? undefined;
  const receipt = fresh.find(({ events }) => events.some(isWatchReceipt));
  const watched = receipt?.events.find(isWatchReceipt);

  if (watched === undefined || receipt === undefined) throw new Error("No Watch Turn receipt");
  expect(fresh.flatMap(({ events }) => events.filter(isWatchReceipt))).toEqual([watched]);
  expect(watched).toMatchObject({ navigatorSessionId: NAV, steered: how === "steer" });
  expect(new Set<string>(watched.leadTurnIds)).toEqual(new Set(due.turns));

  const started = receipt.events.flatMap((e) =>
    Predicate.isTagged(e, "TurnStarted") ? [e.turn] : []
  );

  // A Watch Turn starts in the commit that records it; a steered watch starts none.
  expect(started.map((t) => [t.id, t.sessionId, watchTriggered(t.trigger)])).toEqual(
    how === "turn" ? [[watched.turnId, NAV, true]] : []
  );
  expect([sim.w.ran.length - ran, sim.w.steers.length - steers]).toEqual(
    how === "turn" ? [1, 0] : [0, 1]
  );

  const prompt = how === "turn" ? sim.w.ran.at(-1)!.prompt : sim.w.steers.at(-1)!;

  if (lastSaid !== undefined) expect(prompt).toContain(`The Lead's last message:\n${lastSaid}`);

  if (final) {
    expect(prompt).toContain("The Constellation ended.");
    expect(finalWatchTriggered(started[0]?.trigger ?? null)).toBe(true);
  }
});

const replyModes = ["exact", "exact-late", "legacy", "legacy-late"] as const;

const leadReply = Effect.fnUntraced(function* (
  sim: Sim,
  index: number,
  receipt: (typeof replyModes)[number]
) {
  const store = yield* EventStore;
  const working = (yield* model).sessions.get(sim.lead)?.turns.find((t) => t.status === "working");

  if (
    working === undefined ||
    !sim.canSteer ||
    sim.ref.navigator === null ||
    sim.ref.state === "paused"
  )
    return;

  yield* decided(
    sim,
    { kind: "session", sessionId: NAV },
    C.Message.make({
      constellationId: CID,
      target: MessageTarget.cases.Lead.make({}),
      text: "Check the result.",
    }),
    true
  );

  const record = (yield* model).constellations.get(CID)!;
  const [input] = pendingInputs(record);

  if (input === undefined) throw new Error("No queued Navigator input");

  if (receipt === "legacy" || receipt === "legacy-late") {
    if (receipt === "legacy-late") yield* leadTurn(sim, index);
    yield* store.commit({
      commandId: null,
      decide: () =>
        Effect.succeed([
          ConstellationEvent.cases.WorkerInputDelivered.make({
            constellationId: CID,
            revision: record.graph.revision + 1,
            id: input.id,
            sessionId: sim.lead,
            at: working.startedAt,
          }),
        ]),
    });
  } else {
    const effects = yield* ConstellationSessionEffects;
    const end = leadTurn(sim, index).pipe(Effect.provideService(EventStore, store), Effect.orDie);

    const steer: ConstellationSessionEffects["Service"]["steer"] = (id, text, turnId) =>
      effects
        .steer(id, text, turnId)
        .pipe(Effect.tap((ok) => (ok && receipt === "exact-late" ? end : Effect.void)));

    yield* deliverLocalInput(CID, input).pipe(
      Effect.provideService(ConstellationSessionEffects, { ...effects, steer })
    );
  }

  yield* settle(sim);

  if (receipt === "exact" || receipt === "legacy") yield* leadTurn(sim, index);
});

const finishFinalWatch = Effect.fnUntraced(function* (sim: Sim) {
  const store = yield* EventStore;
  const final = sim.w.ran.at(-1)!;

  const at = new Date(yield* Clock.currentTimeMillis).toISOString();

  yield* recoverSession({ store }, NAV, "restart", at);
  sim.presence = "needs-you";
  yield* settle(sim);
  yield* recoverFinalWatches();
  sim.presence = "working";
  yield* settle(sim);
  yield* recoverFinalWatches();
  expect(sim.w.ran.slice(-2).map(({ id }) => id)).toEqual([final.id, final.id]);
  yield* navigatorEnds(sim);
  yield* setState(sim, "Archive");
  yield* watch(sim, true);
});

const messageNavigator = (sim: Sim) =>
  decided(
    sim,
    { kind: "session", sessionId: sim.lead },
    C.Message.make({
      constellationId: CID,
      target: MessageTarget.cases.Navigator.make({}),
      text: "Decide how to read the result.",
    }),
    sim.ref.navigator !== null && OPEN.has(sim.ref.state)
  );

const askFromLead = (sim: Sim) =>
  decided(
    sim,
    { kind: "session", sessionId: sim.lead },
    C.LeadAsk.make({ constellationId: CID, text: "Which format should we use?", blocking: true }),
    sim.ref.navigator !== null && OPEN.has(sim.ref.state)
  );

const step = (sim: Sim, op: number, index: number) => {
  const kind = op % 10;
  const variant = Math.floor(op / 10);
  const taskId = tasks[variant % 2]!;

  if (kind === 0) return dispatch(sim, taskId);

  if (kind === 1) return ask(sim, taskId, Math.floor(variant / 2));

  if (kind === 2) return answer(sim, taskId, Math.floor(variant / 2));

  if (kind === 3) return escalate(sim, taskId, Math.floor(variant / 2));

  if (kind === 4) return leadTurn(sim, index);

  if (kind === 5) return navigatorTurn(sim);

  if (kind === 6) return navigatorEnds(sim);

  if (kind === 7) return navigatorLost(sim);

  if (kind === 8) {
    if (variant >= 6) return leadReply(sim, index, replyModes[variant - 6]!);

    if (variant === 5) return askFromLead(sim);

    if (variant === 4) return messageNavigator(sim);

    return watch(sim, variant % 2 === 1);
  }

  return setState(sim, (["Resume", "Pause", "Complete", "Archive"] as const)[variant % 4]!);
};

const OPEN_OPS = [...Array(60).keys(), 68].filter((op) => op !== 29 && op !== 39);

let traceIndex = 0;

const writeTrace = (w: World) => {
  if (process.env.POLARIS_TRACE_DIR === undefined) return;
  mkdirSync(process.env.POLARIS_TRACE_DIR, { recursive: true });
  writeFileSync(
    join(process.env.POLARIS_TRACE_DIR, `constellation-navigator-${traceIndex++}.json`),
    JSON.stringify({ version: 1, ownerHostId: HOST, batches: w.batches })
  );
};

const seed = Effect.gen(function* () {
  yield* (yield* EventStore).commit({
    commandId: null,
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
        ...[NAV, PLAIN_LEAD, ...tasks.map(worker)].map((id) =>
          DomainEvent.cases.SessionCreated.make({ session: session(id) })
        ),
      ]),
  });
});

/**
 * Starts from the Navigator's session (its start creates the Lead and attaches it), or as the
 * user with no Navigator; the Lead then plans two Tasks and the steps run.
 */
const play = (
  operations: ReadonlyArray<number>,
  options: { readonly canSteer?: boolean; readonly navigated?: boolean } = {}
) => {
  const navigated = options.navigated ?? true;
  const w = world(options.canSteer ?? false);

  const sim: Sim = {
    w,
    ref: emptyReference(),
    lead: navigated ? navigatorLeadId(CID) : PLAIN_LEAD,
    canSteer: options.canSteer ?? false,
    presence: "idle",
    folded: 0,
    commands: 0,
    mark: undefined,
    said: new Map(),
  };

  const body = Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(AT));
    yield* seed;

    const started = yield* command(
      sim,
      navigated ? { kind: "session", sessionId: NAV } : user,
      C.Plan.make({
        constellationId: CID,
        start: {
          name: "model",
          workspaceId: WS,
          leadSessionId: navigated ? NAV : PLAIN_LEAD,
          settings: new ConstellationSettings({ navigator: navigated }),
        },
        operations: [],
      })
    );

    expect(started).toBeNull();
    const start = (yield* settle(sim)).find((b) => tagsOf([b]).includes("ConstellationStarted"))!;

    // One commit holds the start, the attach and the new Lead's first Turn, which then runs.
    if (navigated) {
      const tags = new Set<string>(tagsOf([start]));

      expect(
        ["SessionCreated", "TurnStarted", "ConstellationStarted", "NavigatorAttached"].filter(
          (tag) => !tags.has(tag)
        )
      ).toEqual([]);
      expect(w.ran.map((t) => t.sessionId)).toEqual([sim.lead]);
    } else expect(tagsOf([start])).not.toContain("NavigatorAttached");

    yield* decided(
      sim,
      { kind: "session", sessionId: sim.lead },
      C.Plan.make({
        constellationId: CID,
        operations: tasks.map((id) => PlanOperation.cases.Add.make({ task: task(id) })),
      }),
      true
    );

    for (const [index, op] of operations.entries())
      yield* op === 70 ? finishFinalWatch(sim) : step(sim, op, index);

    writeTrace(w);

    return sim;
  });

  return Effect.runPromise(
    body.pipe(Effect.provide(w.layer), Effect.provide(TestClock.layer({ warningDelay: "1 hour" })))
  );
};

const RUNS = pbtRuns(40);

/** How a run ends: open, or completed and then archived with a Lead Turn and a window after it. */
const closings = [[], [9, 29, 4, 8], [9, 4, 29, 8, 39, 4, 8]];

test(
  "model sequences start, watch and release a Navigator through the store, service and delivery",
  async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom(...OPEN_OPS), { minLength: 10, maxLength: 60 }),
        fc.boolean(),
        fc.constantFrom(...closings),
        async (operations, canSteer, closing) => {
          await play([...operations, ...closing], { canSteer });
        }
      ),
      { numRuns: RUNS, ...pbtSeed() }
    );
  },
  pbtTimeout(RUNS, 2000)
);

const watches = (sim: Sim) => sim.w.batches.flatMap((b) => b.events.filter(isWatchReceipt));

test("Lead Turns that end while the Navigator is Dormant reach it as one Watch Turn on its return", async () => {
  // Dormant (7); two Lead Turns end (4, 4), each window held (8); it returns (5, 6); one wake (8, 8).
  const sim = await play([7, 4, 8, 4, 18, 5, 6, 8, 8]);

  expect(watches(sim).map((e) => e.leadTurnIds.length)).toEqual([2]);
});

test("a question asked while the Navigator is Dormant is the user's and never wakes it", async () => {
  // Dispatch A (0); Dormant (7); A asks the user (1); it returns (5, 6); nothing is pending (8).
  const sim = await play([0, 7, 1, 5, 6, 8]);

  expect(sim.ref.questions.size).toBe(1);
  expect(watches(sim)).toEqual([]);
});

test("a question routed to the Navigator wakes it alone, and not once it has answered", async () => {
  // Dispatch A (0), end the brief (4) and watch it (8, 6); A asks the user (1): one wake (8, 6).
  // A second question (1) the Navigator answers (42) before the window fires wakes no one (8).
  const sim = await play([0, 4, 18, 6, 1, 8, 6, 1, 42, 8]);

  expect(watches(sim).map((e) => e.leadTurnIds.length)).toEqual([1, 0]);
});

test("the attached Lead can file a typed question without first ending its Turn", async () => {
  const sim = await play([58, 8]);

  expect(watches(sim).map((e) => e.leadTurnIds)).toEqual([[]]);
  expect(sim.w.ran.at(-1)?.prompt).toContain("Which format should we use?");
});

test("a working Navigator that can be steered hears the window inside its Turn", async () => {
  const sim = await play([5, 4, 8, 18, 8], { canSteer: true });

  expect(watches(sim).map((e) => e.steered)).toEqual([true]);
});

test("without a Navigator a Lead Turn's end opens no window", async () => {
  const sim = await play([4, 8, 9, 29, 8], { navigated: false });

  expect(sim.ref.state).toBe("completed");
  expect(watches(sim)).toEqual([]);
});

test.each([68, 78, 88, 98])(
  "Navigator reply trace %i follows its wire correlation rule",
  async (op) => {
    const sim = await play([op, 8], { canSteer: true });
    const turns = watches(sim).flatMap((e) => e.leadTurnIds.map(String));

    expect(turns).toEqual(op === 98 ? [] : [`${sim.lead}:brief`]);
  }
);

test("a completed Constellation delivers and recovers the same final Watch Turn", async () => {
  // Complete while the Navigator is working; an end after release does not join the final digest.
  const sim = await play([4, 9, 5, 29, 4, 8, 6, 8, 70], { canSteer: true });

  expect(sim.ref.state).toBe("archived");
  expect(watches(sim).map((e) => e.leadTurnIds.length)).toEqual([1]);
});
