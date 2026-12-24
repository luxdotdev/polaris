import { describe, expect, test } from "bun:test";
import {
  AnswerAction,
  AttemptId,
  ConstellationCommand,
  ConstellationEvent,
  ConstellationNotification,
  ConstellationQuestion,
  NotificationItem,
  PlanOperation,
  ReviewAction,
  SessionId,
  SetConstellationStateAction,
  WorkerPlacement,
  TaskDefinition,
  TaskId,
  TurnId,
  DomainEvent,
} from "@polaris/protocol";
import { Predicate } from "effect";
import fc from "fast-check";
import { session } from "../constellation/delivery/testing.ts";
import { decideNavigatorStart, withNavigatorRelease } from "../constellation/navigator/index.ts";
import { decideConstellation } from "../engine/constellation.ts";
import {
  A,
  B,
  C,
  CID,
  G,
  LEAD,
  ctx,
  draft,
  foldDecision,
  planned,
  report,
  task,
} from "../engine/constellation.testing.ts";
import { type ConstellationContext } from "../engine/constellation.inputs.ts";
import { type ConstellationRecord } from "../store/constellation.ts";
import { emptyModel, foldSession } from "../store/model.ts";
import {
  emptyReference,
  foldReference,
  latest,
  observeFold,
  observeReference,
  referenceDone,
  referenceDeps,
  referenceMayAnswer,
  referenceMayApprove,
  referenceOpen,
  referenceRoutedTo,
  referenceState,
  type RefCaller,
  type Reference,
} from "./constellation.reference.testing.ts";
import { taskData } from "../constellation/data.ts";
import { projectTasks } from "../constellation/projections.ts";
import { pbtAssert, pbtRuns, pbtSeed, pbtTimeout } from "./pbt.ts";
import { traceBatch, type TraceBatch, writeTrace } from "./constellationTrace.testing.ts";

interface Step {
  command: ConstellationCommand;
  context: ConstellationContext;
  allowed: boolean;
}

const X = TaskId.make("X");

const gateDeps = [TaskId.make("P"), X];

const choices = [A, B, X];

const active = (state: string | undefined) =>
  state === "working" || state === "blocked" || state === "review";

const metadataStep = (ref: Reference, op: number): Step => {
  const attempt = latest(ref, choices[op % 3]!);
  const approve = Math.floor(op / 3) === 8;
  const authorized = op % 2 === 0;

  return {
    command: C.Review.make({
      constellationId: CID,
      attemptId: AttemptId.make(attempt?.id ?? "missing"),
      revision: attempt?.revision ?? 0,
      action: approve
        ? ReviewAction.cases.Approve.make({})
        : ReviewAction.cases.HandUp.make({ reason: "Choose" }),
    }),
    context: ctx({
      binding: (approve ? authorized : !authorized)
        ? { kind: "user" }
        : { kind: "session", sessionId: SessionId.make(ref.lead) },
    }),
    allowed:
      (ref.state === "planning" || ref.state === "running" || ref.state === "paused") &&
      attempt?.state === "review" &&
      authorized,
  };
};

const dispatchStep = (ref: Reference, taskId: TaskId, index: number): Step => {
  const sessionId = SessionId.make(`worker-${taskId}`);

  return {
    command: C.Dispatch.make({
      constellationId: CID,
      tasks: [{ taskId, worker: WorkerPlacement.cases.Existing.make({ sessionId }) }],
    }),
    context: ctx({ attempts: [draft(taskId, `a-${index}`, sessionId)] }),
    allowed:
      (ref.state === "planning" || ref.state === "running") &&
      latest(ref, taskId) === undefined &&
      referenceDeps(ref, taskId).every((dep) => referenceDone(ref, dep)),
  };
};

const referenceClosure = (ref: Reference, id: string) => {
  const pending = [id];
  const seen = new Set<string>();

  while (pending.length > 0) {
    const next = pending.pop()!;

    if (seen.has(next) || ref.tasks.get(next)?.canceled || referenceDone(ref, next)) continue;
    seen.add(next);
    pending.push(
      ...referenceDeps(ref, next),
      ...[...ref.attempts.values()].flatMap((a) =>
        a.taskId === next && a.state === "blocked" ? a.blockedOn : []
      ),
      ...[...ref.tasks.values()].flatMap((t) => (t.parent === next && !t.canceled ? [t.id] : []))
    );
  }

  return seen;
};

const blockStep = (ref: Reference, op: number): Step => {
  const taskId = choices[op % 3]!;
  const other = taskId === A ? B : A;
  const attempt = latest(ref, taskId);

  return {
    command: C.WorkerBlock.make({
      constellationId: CID,
      attemptId: AttemptId.make(attempt?.id ?? "missing"),
      on: [other],
      reason: "Wait",
    }),
    context: ctx({ binding: { kind: "session", sessionId: SessionId.make(`worker-${taskId}`) } }),
    allowed:
      (ref.state === "planning" || ref.state === "running" || ref.state === "paused") &&
      attempt?.state === "working" &&
      !referenceDone(ref, other) &&
      !referenceClosure(ref, other).has(taskId),
  };
};

const parentEditStep = (ref: Reference, index: number, mutable: boolean): Step => {
  const parent = ref.tasks.get("P")!;

  return {
    command: C.Plan.make({
      constellationId: CID,
      operations: [
        PlanOperation.cases.Edit.make({
          taskId: TaskId.make("P"),
          revision: parent.revision,
          task: task(TaskId.make("P"), index % 2 === 0 ? [X] : []),
        }),
      ],
    }),
    context: ctx(),
    allowed:
      mutable &&
      (index % 2 !== 0 || !["P", "Q", A, B].some((id) => referenceClosure(ref, X).has(id))),
  };
};

const claimStep = (ref: Reference, taskId: TaskId, index: number): Step => {
  const attempt = latest(ref, taskId);
  const attemptId = AttemptId.make(attempt?.id ?? "missing");

  const workerContext = ctx({
    binding: { kind: "session", sessionId: SessionId.make(`worker-${taskId}`) },
  });

  const base = { constellationId: CID, attemptId };

  const mutable = ref.state === "planning" || ref.state === "running" || ref.state === "paused";

  return {
    command: C.WorkerClaim.make({
      ...base,
      claim: report(`polaris/${taskId}`, index % 2 === 0 ? "head" : "revised-head"),
    }),
    context: ctx({
      ...workerContext,
      claimProbe: {
        dirtyPaths: [],
        branch: `polaris/${taskId}`,
        head: index % 2 === 0 ? "head" : "revised-head",
      },
    }),
    allowed:
      mutable &&
      (attempt?.state === "working" ||
        (attempt?.state === "review" &&
          attempt.head !== (index % 2 === 0 ? "head" : "revised-head"))) &&
      // A head an earlier Attempt on this Task had sent back needs a disposition; these Claims carry none.
      ![...ref.attempts.values()].some(
        (a) =>
          a.taskId === taskId &&
          a.id !== attempt?.id &&
          a.state === "rejected" &&
          a.head === (index % 2 === 0 ? "head" : "revised-head")
      ),
  };
};

/**
 * Stop past the Attempt's revision: read as a Constellation revision, the one after the latest
 * (never seen) or the latest itself, which saw a Claim recorded at or before it.
 */
const pastRevisionStep = (
  ref: Reference,
  attempt: ReturnType<typeof latest>,
  index: number,
  mutable: boolean
): Step => {
  const revision = index % 2 === 0 ? (attempt?.revision ?? 0) + 1 : ref.revision;
  const recorded = attempt?.claimConstellationRevision ?? null;

  return {
    command: C.Review.make({
      constellationId: CID,
      attemptId: AttemptId.make(attempt?.id ?? "missing"),
      revision,
      action: ReviewAction.cases.Stop.make({ reason: "stale command" }),
    }),
    context: ctx(),
    allowed:
      mutable &&
      active(attempt?.state) &&
      (revision === attempt?.revision ||
        (attempt?.state === "review" &&
          recorded !== null &&
          revision > attempt.revision &&
          revision >= recorded &&
          revision <= ref.revision)),
  };
};

/** Accept as of the latest revision, the Claim's own revision, or just before the Claim. */
const acceptStep = (
  ref: Reference,
  attempt: ReturnType<typeof latest>,
  index: number,
  mutable: boolean
): Step => {
  const seen = index % 3;
  const claimRevision = attempt?.claimRevision ?? attempt?.revision ?? 0;
  const revisions = [attempt?.revision ?? 0, claimRevision, Math.max(0, claimRevision - 1)];

  return {
    command: C.Review.make({
      constellationId: CID,
      attemptId: AttemptId.make(attempt?.id ?? "missing"),
      revision: revisions[seen]!,
      action: ReviewAction.cases.Accept.make({ mergedHead: attempt?.head ?? "head", receipts: [] }),
    }),
    context: ctx(),
    allowed: mutable && attempt?.state === "review" && seen !== 2,
  };
};

/** A worker asks the user (even steps) or the Lead; the id is fresh each time. */
const askStep = (ref: Reference, taskId: TaskId, index: number): Step => {
  const attempt = latest(ref, taskId);

  return {
    command: C.WorkerAsk.make({
      constellationId: CID,
      attemptId: AttemptId.make(attempt?.id ?? "missing"),
      question: new ConstellationQuestion({
        id: `q${index}`,
        to: index % 2 === 0 ? "user" : "lead",
        text: "Which base?",
        blocking: false,
      }),
    }),
    // Every other question to the user finds the Navigator away and falls back.
    context: ctx({
      binding: { kind: "session", sessionId: SessionId.make(`worker-${taskId}`) },
      navigatorState: index % 4 === 0 ? "idle" : "dormant",
    }),
    allowed:
      (ref.state === "planning" || ref.state === "running" || ref.state === "paused") &&
      active(attempt?.state),
  };
};

/** The session that starts a navigated run; in any other run it is just another session. */
const NAVIGATOR = SessionId.make("navigator");

/** The user, the Lead and the Navigator's session; a Navigator's start names its own Lead. */
const callersOf = (lead: string): ReadonlyArray<RefCaller> => [
  { kind: "user" },
  { kind: "session", sessionId: lead },
  { kind: "session", sessionId: NAVIGATOR },
];

const callers = callersOf(LEAD);

/** The user, the Lead or the Navigator's session answers the Task's last question. */
const answerStep = (ref: Reference, taskId: TaskId, index: number): Step => {
  const caller = callersOf(ref.lead)[index % 3]!;

  const question = [...ref.questions.values()].findLast(
    (q) => ref.attempts.get(q.attemptId)?.taskId === taskId
  );

  return {
    command: C.Answer.make({
      constellationId: CID,
      action: AnswerAction.cases.Question.make({
        attemptId: AttemptId.make(question?.attemptId ?? "missing"),
        questionId: question?.id ?? "missing",
        text: "main",
      }),
    }),
    context: ctx({
      binding:
        caller.kind === "user"
          ? caller
          : { kind: "session", sessionId: SessionId.make(caller.sessionId) },
    }),
    allowed:
      (ref.state === "planning" || ref.state === "running" || ref.state === "paused") &&
      question !== undefined &&
      referenceOpen(ref, question) &&
      referenceMayAnswer(ref, question, caller),
  };
};

/** The user, the Lead or the Navigator's session escalates the Task's last question. */
const escalateStep = (ref: Reference, taskId: TaskId, index: number): Step => {
  const caller = callersOf(ref.lead)[index % 3]!;

  const question = [...ref.questions.values()].findLast(
    (q) => ref.attempts.get(q.attemptId)?.taskId === taskId
  );

  return {
    command: C.Escalate.make({
      constellationId: CID,
      attemptId: AttemptId.make(question?.attemptId ?? "missing"),
      questionId: question?.id ?? "missing",
    }),
    context: ctx({
      binding:
        caller.kind === "user"
          ? caller
          : { kind: "session", sessionId: SessionId.make(caller.sessionId) },
    }),
    // Only the attached Navigator escalates, once, an open question to the user.
    allowed:
      (ref.state === "planning" || ref.state === "running" || ref.state === "paused") &&
      question !== undefined &&
      referenceOpen(ref, question) &&
      question.to === "user" &&
      !question.escalated &&
      caller.kind === "session" &&
      ref.navigator !== null &&
      caller.sessionId === ref.navigator,
  };
};

/** Actions 12 to 14: ask, answer and escalate a question. */
const questionStep = (ref: Reference, taskId: TaskId, index: number, action: number): Step => {
  if (action === 12) return askStep(ref, taskId, index);

  return action === 13 ? answerStep(ref, taskId, index) : escalateStep(ref, taskId, index);
};

/** Action 15: Complete (ops 45 and 47) and Archive (op 46), which close the Constellation. */
const closeStep = (ref: Reference, op: number): Step => {
  const archive = op % 3 === 1;

  return {
    command: C.SetState.make({
      constellationId: CID,
      action: archive
        ? SetConstellationStateAction.cases.Archive.make({})
        : SetConstellationStateAction.cases.Complete.make({}),
    }),
    context: ctx(),
    allowed: archive
      ? ref.state === "completed"
      : ref.state === "running" || ref.state === "paused",
  };
};

/** Actions 6 and 7 exercise both owner and Lead authority over the same pause. */
const pauseStep = (ref: Reference, op: number, change: "Pause" | "Resume"): Step => {
  const asLead = op % 3 === 1;

  return {
    command: C.SetState.make({
      constellationId: CID,
      action: SetConstellationStateAction.cases[change].make({}),
    }),
    context: asLead
      ? ctx({ binding: { kind: "session", sessionId: SessionId.make(ref.lead) } })
      : ctx(),
    allowed:
      change === "Pause"
        ? ref.state === "running" || (ref.state === "paused" && !asLead)
        : ref.state === "planning" ||
          (ref.state === "paused" && (!asLead || ref.pausedBy === "lead")),
  };
};

const step = (ref: Reference, op: number, index: number): Step => {
  const taskId = choices[op % 3]!;
  const attempt = latest(ref, taskId);
  const attemptId = AttemptId.make(attempt?.id ?? "missing");
  const sessionId = SessionId.make(`worker-${taskId}`);
  const mutable = ref.state === "planning" || ref.state === "running" || ref.state === "paused";
  const action = Math.floor(op / 3);
  const base = { constellationId: CID, attemptId };
  const workerContext = ctx({ binding: { kind: "session", sessionId } });

  if (action === 0) return dispatchStep(ref, taskId, index);

  if (action === 1)
    return {
      command: C.WorkerProgress.make({ ...base, note: "progress" }),
      context: workerContext,
      allowed: mutable && active(attempt?.state),
    };

  if (action === 2) return claimStep(ref, taskId, index);

  if (action === 3) return acceptStep(ref, attempt, index, mutable);

  if (action === 4)
    return {
      command: C.Review.make({
        ...base,
        revision: attempt?.revision ?? 0,
        action: ReviewAction.cases.SendBack.make({
          reason: `  fix ${index}\nλ keep both tests.  `,
          worker: WorkerPlacement.cases.Existing.make({ sessionId }),
        }),
      }),
      context: ctx({ attempts: [draft(taskId, `retry-${index}`, sessionId)] }),
      allowed: mutable && (attempt?.state === "review" || attempt?.state === "blocked"),
    };

  if (action === 5) return pastRevisionStep(ref, attempt, index, mutable);

  if (action === 6) return pauseStep(ref, op, "Pause");

  if (action === 10) return parentEditStep(ref, index, mutable);

  if (action === 15) return closeStep(ref, op);

  if (action >= 12) return questionStep(ref, taskId, index, action);

  if (action >= 8) return action === 11 ? blockStep(ref, op) : metadataStep(ref, op);

  return pauseStep(ref, op, "Resume");
};

let traceIndex = 0;

interface Outcome {
  codes: ReadonlyArray<string>;
  events: ReadonlyArray<DomainEvent>;
}

/** The Navigator's session as the store folds it, which its start reads for the new Lead. */
const navigatorModel = {
  ...emptyModel,
  sessions: new Map([
    [
      NAVIGATOR,
      foldSession(
        NAVIGATOR,
        undefined,
        [DomainEvent.cases.SessionCreated.make({ session: session(NAVIGATOR) })],
        planned().graph.createdAt
      )!,
    ],
  ]),
};

/** `navigated` starts from the Navigator's session through its real start; its Lead then plans. */
const run = (operations: ReadonlyArray<number>, navigated = false): ReadonlyArray<Outcome> => {
  const begin = {
    name: "model",
    workspaceId: planned().graph.workspaceId,
    leadSessionId: navigated ? NAVIGATOR : planned().graph.leadSessionId,
    settings: planned().graph.settings,
  };

  const tasks = [
    task(X),
    task(TaskId.make("P"), [X]),
    new TaskDefinition({ ...taskData(task(TaskId.make("Q"))), parent: TaskId.make("P") }),
    new TaskDefinition({ ...taskData(task(A)), parent: TaskId.make("Q") }),
    new TaskDefinition({ ...taskData(task(B)), parent: TaskId.make("P") }),
    task(G, gateDeps, "gate"),
  ].map((t) => PlanOperation.cases.Add.make({ task: t }));

  const ref = emptyReference();
  let record: ConstellationRecord | undefined;
  const batches: Array<TraceBatch> = [];

  const commit = (decision: ReturnType<typeof decideConstellation>) => {
    expect(decision.rejection).toBeNull();
    const next = foldDecision(record, decision.events);
    foldReference(ref, decision.events);
    batches.push(traceBatch(decision.events));

    return next;
  };

  // A Navigator's start may not plan Tasks: it starts empty and its Lead adds them.
  if (navigated) {
    record = commit(
      decideNavigatorStart(
        navigatorModel,
        { ...C.Plan.make({ constellationId: CID, operations: [] }), start: begin },
        ctx()
      )
    );
    record = commit(
      decideConstellation(record, C.Plan.make({ constellationId: CID, operations: tasks }), ctx())
    );
  } else {
    record = commit(
      decideConstellation(
        undefined,
        C.Plan.make({ constellationId: CID, start: begin, operations: tasks }),
        ctx()
      )
    );
  }

  const outcomes: Array<Outcome> = [];

  for (const [index, op] of operations.entries()) {
    const input = step(ref, op, index);

    // As the service decides: a decision that closes the Constellation releases its Navigator.
    const decision = withNavigatorRelease(
      record,
      decideConstellation(record, input.command, input.context)
    );

    expect(
      decision.rejection === null,
      JSON.stringify({ op, findings: decision.rejection?.findings })
    ).toBe(input.allowed);
    outcomes.push({
      codes: decision.rejection?.findings.map((f) => f.code) ?? [],
      events: decision.events,
    });

    if (!input.allowed) expect(decision.events).toEqual([]);
    else {
      record = foldDecision(record, decision.events);
      foldReference(ref, decision.events);

      if (decision.events.length > 0)
        batches.push(traceBatch(decision.events, true, input.context.offlineSessionIds));
    }

    expect(observeFold(record)).toEqual(observeReference(ref));

    for (const projection of projectTasks(record))
      expect(projection.state).toBe(referenceState(ref, projection.taskId));

    if (gateDeps.every((dep) => referenceDone(ref, dep))) expect(record.promoted.has(G)).toBe(true);
    const sessions = record.graph.attempts.filter((a) => active(a.state)).map((a) => a.sessionId);
    expect(new Set(sessions).size).toBe(sessions.length);
  }

  writeTrace(`constellation-${traceIndex++}`, batches);

  return outcomes;
};

const RUNS = pbtRuns(100);

/** How a run ends: left open, completed (resumed first, or as it stands) or archived. */
const closings = [[], [45], [21, 45], [21, 45, 46], [45, 46, 46]];

test(
  "model sequences compare the real decider and fold with independent command guards and reference fold",
  () => {
    pbtAssert(
      import.meta.path,
      fc.property(
        fc.array(fc.integer({ min: 0, max: 44 }), { minLength: 20, maxLength: 100 }),
        fc.boolean(),
        fc.constantFrom(...closings),
        (operations, navigated, closing) => {
          run([...operations, ...closing], navigated);
        }
      ),
      { numRuns: RUNS, ...pbtSeed() }
    );
  },
  pbtTimeout(RUNS, 100)
);

test("model parent dependency edits preserve active rollup and gate descendants until acceptance", () => {
  run([30, 30, 0, 6, 30, 9, 1, 2, 8, 11, 1, 7, 10]);
});

const tags = (outcome: Outcome | undefined) => outcome?.events.map((event) => event._tag) ?? [];

test("the model promotes a fan-in Gate only after its Task and parent dependencies finish", () => {
  // Clear P's dependency on X, then accept X while P still needs both A and B.
  const outcomes = run([30, 30, 2, 0, 1, 8, 11, 6, 7, 9, 10]);

  expect(tags(outcomes[6])).toContain("AttemptAccepted");
  expect(tags(outcomes[6])).not.toContain("GatePromoted");
  expect(tags(outcomes[9])).not.toContain("GatePromoted");
  expect(tags(outcomes[10])).toContain("GatePromoted");
});

test("blocked SendBack is modeled and emitted in a complete committed trace", () => {
  // Clear P's dependency on X, dispatch A, block it on B, then send it back while blocked.
  const outcomes = run([30, 30, 0, 33, 12]);

  expect(tags(outcomes[2])).toContain("AttemptStarted");
  expect(tags(outcomes[3])).toContain("AttemptBlocked");
  expect(tags(outcomes[4])).toContain("AttemptRejected");
  expect(tags(outcomes[4])).toContain("AttemptStarted");
});

test("a blocked Attempt cannot be accepted without a Claim after a parent dependency edit", () => {
  // X is blocked on A when the Accept arrives at the latest revision (index % 3 === 0).
  const outcomes = run([0, 30, 2, 35, 0, 0, 11]);

  expect(tags(outcomes[3])).toContain("AttemptBlocked");
  expect(outcomes[6]?.codes).toEqual(["E-REVIEW"]);
});

test("model rejects mutual blocks through sibling Attempts", () => {
  run([30, 30, 0, 1, 33, 34]);
});

test("model rejects a parent edit that closes a live block through inherited dependencies", () => {
  run([30, 30, 2, 0, 35, 6, 30]);
});

test("model ignores a blocked target's accepted wait edges during a parent edit", () => {
  // X waits on A; A is claimed and accepted (i21, at the latest revision); P then depends on X.
  const outcomes = run([
    0, 30, 2, 0, 35, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 6, 0, 0, 0, 0, 9, 0, 0, 30,
  ]);

  expect(tags(outcomes[4])).toContain("AttemptBlocked");
  expect(tags(outcomes[21])).toContain("AttemptAccepted");
  expect(outcomes[24]?.codes).toEqual([]);
  expect(tags(outcomes[24])).toContain("TaskEdited");
});

test("a question to the user is answered by the user alone while no Navigator is attached", () => {
  // Dispatch X, ask the user (i2), then the Navigator's session (i5), the Lead (i4) and the user (i6) answer.
  const outcomes = run([2, 2, 38, 2, 41, 41, 41, 41]);

  expect(tags(outcomes[2])).toContain("NotificationQueued");
  expect(outcomes[4]?.codes).toEqual(["E-AUTHORITY"]);
  expect(outcomes[5]?.codes).toEqual(["E-AUTHORITY"]);
  expect(tags(outcomes[6])).toContain("OperatorMessageSent");
  expect(outcomes[7]?.codes).toEqual(["E-QUESTION"]);
});

test("under a Navigator, a question to the user is the Navigator's to answer, and only it escalates", () => {
  // Dispatch X, ask the user (i2); the Navigator answers (i5); its escalation then finds nothing open (i8).
  const outcomes = run([2, 2, 38, 2, 2, 41, 2, 2, 44], true);

  expect(
    outcomes[5]?.events.flatMap((e) => (Predicate.isTagged(e, "OperatorMessageSent") ? [e.by] : []))
  ).toEqual(["navigator"]);
  expect(outcomes[8]?.codes).toEqual(["E-QUESTION"]);
});

test("once the Navigator escalates a question, the user alone answers it", () => {
  // Ask the user (i2); the user (i3) and the Lead (i4) may not escalate, the Navigator does (i5),
  // once (i8, i11); the Navigator's answer is refused (i14) and the user's is taken (i15).
  const outcomes = run([2, 2, 38, 44, 44, 44, 2, 2, 44, 2, 2, 44, 2, 2, 41, 41], true);

  expect([3, 4].map((i) => outcomes[i]?.codes)).toEqual([["E-AUTHORITY"], ["E-AUTHORITY"]]);
  expect(tags(outcomes[5])).toEqual(["QuestionEscalated"]);
  expect([8, 11].map((i) => outcomes[i]?.codes)).toEqual([["E-ESCALATED"], ["E-ESCALATED"]]);
  expect(outcomes[14]?.codes).toEqual(["E-AUTHORITY"]);
  expect(tags(outcomes[15])).toContain("OperatorMessageSent");
});

test("a question to the Lead is never the Navigator's to answer or escalate", () => {
  // Dispatch X, ask the Lead (i1); the Navigator escalates (i2) and answers (i5); the Lead answers (i7).
  const outcomes = run([2, 38, 44, 2, 2, 41, 2, 41], true);

  expect([2, 5].map((i) => outcomes[i]?.codes)).toEqual([["E-AUTHORITY"], ["E-AUTHORITY"]]);
  expect(tags(outcomes[7])).toContain("OperatorMessageSent");
});

test("without a Navigator, no one escalates", () => {
  const outcomes = run([2, 2, 38, 44, 44, 44]);

  expect([3, 4, 5].flatMap((i) => outcomes[i]?.codes ?? [])).toEqual([
    "E-AUTHORITY",
    "E-AUTHORITY",
    "E-AUTHORITY",
  ]);
});

const releases = (outcome: Outcome | undefined) =>
  outcome?.events.flatMap((e) => (Predicate.isTagged(e, "NavigatorReleased") ? [e.reason] : []));

test("completing releases the Navigator in the same decision, once, with Tasks still unaccepted", () => {
  // Dispatch X (i0, which starts it running), complete (i1), archive (i2).
  const outcomes = run([2, 45, 46], true);

  expect(tags(outcomes[1])).toEqual(["ConstellationStateChanged", "NavigatorReleased"]);
  expect(releases(outcomes[1])).toEqual(["completed"]);
  expect(tags(outcomes[2])).toEqual(["ConstellationStateChanged"]);
});

test("a Constellation without a Navigator completes and archives with no release", () => {
  const outcomes = run([2, 45, 46]);

  expect([1, 2].map((i) => tags(outcomes[i]))).toEqual([
    ["ConstellationStateChanged"],
    ["ConstellationStateChanged"],
  ]);
});

test("a released Navigator answers nothing: a completed Constellation takes no answer", () => {
  // Dispatch X, ask the user (i2), complete (i3); the Navigator's answer (i5) is refused.
  const outcomes = run([2, 2, 38, 45, 2, 41], true);

  expect(releases(outcomes[3])).toEqual(["completed"]);
  expect(outcomes[5]?.events).toEqual([]);
  expect(outcomes[5]?.codes.length).toBeGreaterThan(0);
});

describe("the Navigator reference (ADR 0124) that D1, D3 and D4 fold their events into", () => {
  const graph = { constellationId: CID, revision: 1 };
  const E = ConstellationEvent.cases;
  const attached = E.NavigatorAttached.make({ ...graph, sessionId: NAVIGATOR });
  const closed = E.ConstellationStateChanged.make({ ...graph, state: "completed" });

  const navigated = () => {
    const ref = emptyReference();
    foldReference(ref, [attached]);

    return ref;
  };

  const question = (to: "user" | "lead", escalated: boolean) => ({
    attemptId: "a",
    id: "q",
    to,
    answeredBy: null,
    escalated,
  });

  test("a question to the user is the user's or the attached Navigator's, and the user's alone once escalated", () => {
    const [user, lead, navigator] = callers;
    const ref = navigated();

    const may = (to: "user" | "lead", escalated: boolean, caller: RefCaller, on = ref) =>
      referenceMayAnswer(on, question(to, escalated), caller);

    expect([user, lead, navigator].map((c) => may("user", false, c!))).toEqual([true, false, true]);
    expect([user, lead, navigator].map((c) => may("user", true, c!))).toEqual([true, false, false]);
    expect([user, lead, navigator].map((c) => may("lead", false, c!))).toEqual([true, true, false]);
    expect(may("user", false, navigator!, emptyReference())).toBe(false);
    expect([user, lead, navigator].map((c) => referenceMayApprove(c!))).toEqual([
      true,
      false,
      false,
    ]);
  });

  test("a question to the user goes to a live Navigator, and to the user when it is away or has escalated", () => {
    const ref = navigated();

    expect(referenceRoutedTo(ref, question("user", false), true)).toBe("navigator");
    expect(referenceRoutedTo(ref, question("user", false), false)).toBe("user");
    expect(referenceRoutedTo(ref, question("user", true), true)).toBe("user");
    expect(referenceRoutedTo(emptyReference(), question("user", false), true)).toBe("user");
    expect(referenceRoutedTo(ref, question("lead", false), true)).toBe("lead");
  });

  test("the fold refuses a second Navigator, one that leads, a closed graph that keeps one and the reserved reason", () => {
    expect(() => foldReference(navigated(), [attached])).toThrow("a second Navigator");
    expect(() =>
      foldReference(emptyReference(), [E.NavigatorAttached.make({ ...graph, sessionId: LEAD })])
    ).toThrow("the Navigator is the Lead");
    expect(() => foldReference(navigated(), [closed])).toThrow("kept its Navigator");

    const released = navigated();

    foldReference(released, [
      closed,
      E.NavigatorReleased.make({ ...graph, sessionId: NAVIGATOR, reason: "completed" }),
    ]);
    expect(released.navigator).toBeNull();
  });

  test("a Watch Turn with no ended Lead Turn needs a question asked under the Navigator", () => {
    const watched = E.NavigatorWatched.make({
      ...graph,
      navigatorSessionId: NAVIGATOR,
      turnId: TurnId.make("watch"),
      leadTurnIds: [],
      steered: false,
    });

    const asked = (routedTo: "navigator" | "user" | null) =>
      E.NotificationQueued.make({
        ...graph,
        notification: new ConstellationNotification({
          id: "n",
          queuedAt: "2026-10-01T00:00:00.000Z",
          item: NotificationItem.cases.Question.make({
            attemptId: AttemptId.make("a"),
            question: new ConstellationQuestion({
              id: "q1",
              to: "user",
              text: "?",
              blocking: false,
            }),
            routedTo,
          }),
        }),
      });

    expect(() => foldReference(navigated(), [watched])).toThrow("nothing pending");
    // One that fell back to the user is not the Navigator's to wake for.
    expect(() => foldReference(navigated(), [asked("user"), watched])).toThrow("nothing pending");
    expect(() => foldReference(navigated(), [asked(null)])).toThrow("routing does not match");

    const ref = navigated();

    foldReference(ref, [asked("navigator"), watched]);
    expect(ref.routed.size).toBe(0);
    expect(() => foldReference(ref, [watched])).toThrow("nothing pending");
    expect(() =>
      foldReference(navigated(), [
        closed,
        E.NavigatorReleased.make({ ...graph, sessionId: NAVIGATOR, reason: "canceled" }),
      ])
    ).toThrow("release reason is not the closing state");
  });

  // Attach, release, answers and escalation are steps of `run`; Watch Turns are delivered
  // through the store in constellation.navigator.slow.test.ts.
});
