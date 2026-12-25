/**
 * The real session decider against `packages/spec/turn-queue.qnt` (ENG-941): random Turns
 * from three people into a shared or unshared session, including explicit Queue, feedback, Harness starts,
 * cancels, edits, ends, losses and pauses of its Constellation, compared with a reference that transcribes the spec's `apply`.
 */
import { expect, test } from "bun:test";
import {
  Actor,
  AgentSession,
  Command,
  CommandId,
  DomainEvent,
  FeedbackBatch,
  FeedbackComment,
  feedbackPrompt,
  LineRange,
  PersonId,
  SessionId,
  SetConstellationStateAction,
  ShareId,
  TurnId,
  TurnTrigger,
  WorkspaceId,
} from "@polaris/protocol";
import { Effect, Exit, Predicate } from "effect";
import fc from "fast-check";
import { decide, type DecideContext } from "../engine/decider.ts";
import {
  A,
  apply as applyGraph,
  C,
  CID,
  dispatched,
  draft as attemptDraft,
  planned,
} from "../engine/constellation.testing.ts";
import { pausedInputRefusal } from "../engine/sessionBoundary.ts";
import { QUEUE_LIMIT } from "../engine/session.queue.ts";
import { decideSession, type SessionInput } from "../engine/session.ts";
import {
  emptyModel,
  foldSession,
  type ReadModel,
  type SessionRecord,
  workingTurn,
} from "../store/model.ts";
import { queueOf } from "../store/queuedTurns.ts";
import { pbtAssert, pbtRuns, pbtSeed, pbtTimeout } from "./pbt.ts";

const runs = pbtRuns(500);

const AT = "2026-11-16T00:00:00.000Z";

const S = SessionId.make("s-queue-model");

/** The spec's people: 0 is the owner, 1 and 2 Teammates holding the `turn` Grant. */
const PEOPLE = [0, 1, 2] as const;

const actorOf = (person: number): Actor =>
  person === 0
    ? Actor.cases.Client.make({})
    : Actor.cases.Teammate.make({
        shareId: ShareId.make(`share-${person}`),
        personId: PersonId.make(`person-${person}`),
        name: `Person ${person}`,
      });

const personOf = (actor: Actor | null | undefined): number =>
  actor == null || !Predicate.isTagged(actor, "Teammate")
    ? 0
    : Number(actor.personId.slice("person-".length));

interface Queued {
  readonly id: number;
  readonly by: number;
  readonly prompt: number;
  readonly review: boolean;
  readonly comments: ReadonlyArray<number>;
}

type Outcome = "started" | "queued" | "refused" | "changed" | "nothing";

/** The spec's `View`, without its ghosts. */
interface View {
  readonly state: "idle" | "working" | "stopped";
  readonly inFlight: number;
  readonly autonomous: boolean;
  readonly queue: ReadonlyArray<Queued>;
  readonly ran: ReadonlyArray<Queued>;
  readonly next: number;
  readonly last: Outcome;
  /** The owner holds the session's Constellation paused. */
  readonly held: boolean;
}

const EMPTY: View = {
  state: "stopped",
  inFlight: -1,
  autonomous: false,
  queue: [],
  ran: [],
  next: 0,
  last: "nothing",
  held: false,
};

type Step =
  | { readonly type: "send"; readonly by: number; readonly shared: boolean }
  | { readonly type: "queue" | "feedback"; readonly by: number }
  | { readonly type: "startFromHarness" }
  | { readonly type: "cancel"; readonly id: number; readonly by: number }
  | {
      readonly type: "edit";
      readonly id: number;
      readonly by: number;
      readonly shown: ReadonlyArray<number>;
    }
  | {
      readonly type: "end";
      readonly status: "completed" | "interrupted" | "failed";
      /** The Teammates whose Share ended by now (`EndBarring`); only a clean end reads it. */
      readonly barred: ReadonlyArray<number>;
    }
  | { readonly type: "resume"; readonly by: number; readonly barred: ReadonlyArray<number> }
  | { readonly type: "hold"; readonly on: boolean }
  | { readonly type: "lose"; readonly how: "exit" | "crash" | "restart" | "fail" };

const COMMENTS = [1, 2];

const message = (id: number, by: number): Queued => ({
  id,
  by,
  prompt: 0,
  review: false,
  comments: [],
});

const holds = (v: View, by: number) => v.held && by !== 0;

const send = (v: View, turn: Queued, shared: boolean, explicit: boolean): View => {
  if (holds(v, turn.by)) return { ...v, last: "refused" };

  if (v.autonomous && !explicit) return { ...v, last: "nothing" };
  const waits = v.inFlight < 0 ? v.queue.length > 0 : shared || explicit;

  if (v.inFlight < 0 && !waits)
    return {
      ...v,
      state: "working",
      inFlight: turn.id,
      ran: [...v.ran, turn],
      next: v.next + 1,
      last: "started",
    };

  return waits && v.queue.length < QUEUE_LIMIT
    ? { ...v, queue: [...v.queue, turn], next: v.next + 1, last: "queued" }
    : { ...v, last: "refused" };
};

const startFromHarness = (v: View): View => {
  if (v.state !== "idle") return { ...v, last: "nothing" };
  const turn = message(v.next, 0);

  return {
    ...v,
    state: "working",
    inFlight: turn.id,
    autonomous: true,
    ran: [...v.ran, turn],
    next: v.next + 1,
    last: "started",
  };
};

const edit = (q: Queued, shown: ReadonlyArray<number>): Queued => {
  const comments = q.comments.filter((id) => shown.includes(id));

  return { ...q, prompt: q.prompt + 1, review: comments.length > 0, comments };
};

const change = (v: View, id: number, by: number, shown?: ReadonlyArray<number>): View => {
  const entry = v.queue.find((q) => q.id === id);

  if (shown !== undefined && holds(v, by)) return { ...v, last: "refused" };

  if (entry === undefined || !(by === 0 || by === entry.by)) return { ...v, last: "refused" };

  return shown === undefined
    ? { ...v, queue: v.queue.filter((q) => q.id !== id), last: "changed" }
    : {
        ...v,
        queue: v.queue.map((q) => (q.id === id ? edit(q, shown) : q)),
        last: "changed",
      };
};

const drop = (v: View): View => ({
  ...v,
  state: "stopped",
  inFlight: -1,
  autonomous: false,
  queue: [],
  last: "nothing",
});

/** `advance`: barred people's queued Turns go; the first of the rest starts. */
const advance = (v: View, barred: ReadonlyArray<number>, idle: Outcome): View => {
  const [first, ...rest] = v.queue.filter((q) => !barred.includes(q.by) && !holds(v, q.by));

  return first === undefined
    ? { ...v, state: "idle", inFlight: -1, autonomous: false, queue: [], last: idle }
    : {
        ...v,
        state: "working",
        inFlight: first.id,
        autonomous: false,
        ran: [...v.ran, first],
        queue: rest,
        last: "started",
      };
};

const end = (v: View, status: string, barred: ReadonlyArray<number>): View => {
  if (v.inFlight < 0) return v;

  if (status === "failed") return drop(v);

  return status === "interrupted"
    ? { ...v, state: "idle", inFlight: -1, autonomous: false, last: "nothing" }
    : advance(v, barred, "nothing");
};

const resume = (v: View, by: number, barred: ReadonlyArray<number>): View => {
  if (holds(v, by) || v.inFlight >= 0 || v.queue.length === 0) return { ...v, last: "refused" };

  return advance(v, barred, "changed");
};

/** `apply` of turn-queue.qnt. */
const apply = (v: View, step: Step): View => {
  switch (step.type) {
    case "send":
      return send(v, message(v.next, step.by), step.shared, false);
    case "queue":
      return send(v, message(v.next, step.by), false, true);
    case "feedback":
      return send(
        v,
        { ...message(v.next, step.by), comments: COMMENTS, review: true },
        false,
        true
      );
    case "startFromHarness":
      return startFromHarness(v);
    case "cancel":
      return change(v, step.id, step.by);
    case "edit":
      return change(v, step.id, step.by, step.shown);
    case "end":
      return end(v, step.status, step.barred);
    case "resume":
      return resume(v, step.by, step.barred);
    case "hold":
      return { ...v, held: step.on, last: "nothing" };
    case "lose":
      return v.inFlight < 0 ? v : drop(v);
  }
};

// ── The real decider ────────────────────────────────────────────────────────

const turnId = (id: number) => TurnId.make(`t${id}`);

const idOf = (id: TurnId) => Number(id.slice(1));

const promptOf = (id: number, edits: number) => `${id}:${edits}`;

const draft = (id: number) =>
  new FeedbackComment({
    id: String(id),
    path: `line-${id}.ts`,
    lines: new LineRange({ start: 1, end: 1, side: "new" }),
    code: `const n = ${id};`,
    note: `Note ${id}`,
    findingId: null,
  });

const batch = (message: string, ids: ReadonlyArray<number>) =>
  new FeedbackBatch({ message, comments: ids.map(draft) });

const parse = (
  id: TurnId,
  prompt: string,
  actor: Actor | null | undefined,
  feedback: FeedbackBatch | null | undefined
): Queued => ({
  id: idOf(id),
  by: personOf(actor),
  prompt: Number(prompt.split("\n")[0]!.split(":")[1]),
  review: feedback != null,
  comments: feedback?.comments.map((comment) => Number(comment.id)) ?? [],
});

interface Real {
  readonly record: SessionRecord;
  readonly ran: ReadonlyArray<Queued>;
  readonly last: Outcome;
  readonly held: boolean;
}

const RUNNING = dispatched(planned(), attemptDraft(A, "a1", S));

const PAUSED = applyGraph(
  RUNNING,
  C.SetState.make({
    constellationId: CID,
    action: SetConstellationStateAction.cases.Pause.make({}),
  })
);

/** The Host's model: the session works for a Constellation that is running or paused. */
const modelOf = ({ record, held }: Real): ReadModel => ({
  ...emptyModel,
  sessions: new Map([[S, record]]),
  constellations: new Map([[CID, held ? PAUSED : RUNNING]]),
});

const fresh = (): SessionRecord =>
  foldSession(
    S,
    undefined,
    decideSession(undefined, {
      type: "session.fork",
      session: new AgentSession({
        id: S,
        workspaceId: WorkspaceId.make("ws"),
        harness: "claude",
        title: "model",
        cwd: "/model",
        worktreeId: null,
        state: "dormant",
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
      }),
    }).events,
    AT
  )!;

/** The queued Turns of `people`, as the Host's check of Shares would list them, and the paused. */
const barredTurns = (real: Real, people: ReadonlyArray<number>) =>
  queueOf(real.record).flatMap((q) => {
    const reason = people.includes(personOf(q.actor))
      ? "Their share ended"
      : pausedInputRefusal(modelOf(real), S, q);

    return reason === null ? [] : [{ turnId: q.id, reason }];
  });

const context = (
  by: number,
  id: number,
  shared: boolean,
  barred: ReadonlyArray<{ turnId: TurnId; reason: string }> = []
): DecideContext => ({
  commandId: CommandId.make(`c${id}`),
  now: AT,
  deviceLabel: "model",
  actor: actorOf(by),
  shared,
  barred,
  newTurnId: turnId(id),
  newWorkspaceId: WorkspaceId.make("unused"),
  attachments: [],
  pathProbe: null,
  canSteer: false,
  canSwitchModel: false,
  canStopBackground: false,
  canBackgroundCommand: false,
  runningCommands: [],
  namedTurn: null,
  judgedSummary: null,
});

/** Fold what a step emitted, noting the Turns it started and what it did to the queue. */
const after = (real: Real, events: ReadonlyArray<DomainEvent>, refused: boolean): Real => {
  const started = events.flatMap((event) =>
    DomainEvent.guards.TurnStarted(event)
      ? [
          parse(
            event.turn.id,
            Predicate.isTagged(event.turn.trigger, "BackgroundTasksReported")
              ? "0:0"
              : event.turn.prompt,
            event.turn.actor,
            event.turn.feedback
          ),
        ]
      : []
  );

  const last: Outcome = refused
    ? "refused"
    : started.length > 0
      ? "started"
      : events.some(DomainEvent.guards.TurnQueued)
        ? "queued"
        : events.some(DomainEvent.isAnyOf(["QueuedTurnCancelled", "QueuedTurnEdited"]))
          ? "changed"
          : "nothing";

  return {
    ...real,
    record: foldSession(S, real.record, events, AT)!,
    ran: [...real.ran, ...started],
    last,
  };
};

/** An engine signal: it may start the head of the queue, and never answers a command. */
const signal = (real: Real, input: SessionInput): Real => {
  const next = after(real, decideSession(real.record, input).events, false);

  return { ...next, last: next.last === "started" ? "started" : "nothing" };
};

const command = (
  real: Real,
  by: number,
  id: number,
  shared: boolean,
  c: Command,
  barred: ReadonlyArray<{ turnId: TurnId; reason: string }> = []
): Real => {
  const exit = Effect.runSyncExit(decide(modelOf(real), c, context(by, id, shared, barred)));

  if (Exit.isFailure(exit)) return { ...real, last: "refused" };
  const next = after(real, exit.value, false);

  // The reactor opens (or reuses) the Harness for a Turn that started.
  return next.last === "started"
    ? { ...signal(next, { type: "harness.opened" }), last: "started" }
    : next;
};

const LOSSES = {
  exit: { type: "harness.exited", error: null, at: AT },
  crash: { type: "harness.exited", error: "boom", at: AT },
  restart: { type: "daemon.recover", cause: "restart", at: AT },
  fail: { type: "session.fail", message: "the Harness could not start", at: AT },
} satisfies Record<string, SessionInput>;

/** One step against the real decider; `expected` is the reference before it, for fresh ids. */
const run = (real: Real, step: Step, expected: View): Real => {
  const working = workingTurn(real.record);

  switch (step.type) {
    case "send":
    case "queue": {
      const turn = { sessionId: S, prompt: promptOf(expected.next, 0), attachments: [] };
      const payload = step.type === "queue" ? { ...turn, queue: true } : turn;

      return command(
        real,
        step.by,
        expected.next,
        step.type === "send" && step.shared,
        Command.cases.SendTurn.make(payload)
      );
    }

    case "feedback":
      return command(
        real,
        step.by,
        expected.next,
        false,
        Command.cases.SendFeedback.make({
          sessionId: S,
          feedback: batch(promptOf(expected.next, 0), COMMENTS),
          attachments: [],
        })
      );
    case "startFromHarness":
      return signal(real, {
        type: "harness.turnStarted",
        turnId: turnId(expected.next),
        prompt: "",
        trigger: TurnTrigger.cases.BackgroundTasksReported.make({ tasks: [] }),
        at: AT,
      });
    case "cancel":
      return command(
        real,
        step.by,
        0,
        false,
        Command.cases.CancelQueuedTurn.make({ sessionId: S, turnId: turnId(step.id) })
      );
    case "edit": {
      const edits = expected.queue.find((q) => q.id === step.id)?.prompt ?? 0;

      return command(
        real,
        step.by,
        0,
        false,
        Command.cases.EditQueuedTurn.make({
          sessionId: S,
          turnId: turnId(step.id),
          prompt: feedbackPrompt(batch(promptOf(step.id, edits + 1), step.shown)),
        })
      );
    }

    case "end":
      return working === undefined
        ? real
        : signal(real, {
            type: "harness.turnEnded",
            turnId: working.id,
            status: step.status,
            error: step.status === "failed" ? "the Turn failed" : null,
            checkpoint: null,
            barred: barredTurns(real, step.barred),
            at: AT,
          });
    case "resume":
      return command(
        real,
        step.by,
        0,
        false,
        Command.cases.ResumeQueue.make({ sessionId: S }),
        barredTurns(real, step.barred)
      );
    case "hold":
      return { ...real, held: step.on, last: "nothing" };
    case "lose":
      return working === undefined ? real : { ...signal(real, LOSSES[step.how]), last: "nothing" };
  }
};

const observe = (real: Real): Omit<View, "next"> => {
  const working = workingTurn(real.record);

  return {
    state:
      working !== undefined ? "working" : real.record.session.state === "idle" ? "idle" : "stopped",
    inFlight: working === undefined ? -1 : idOf(working.id),
    autonomous: Predicate.isTagged(working?.trigger, "BackgroundTasksReported"),
    queue: queueOf(real.record).map((q) => parse(q.id, q.prompt, q.actor, q.feedback)),
    ran: real.ran,
    last: real.last,
    held: real.held,
  };
};

const person = fc.constantFrom(...PEOPLE);

/** An id near the ones handed out, so cancels and edits often name a queued Turn. */
const near = fc.integer({ min: 0, max: 12 });

const step: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 5,
    arbitrary: fc.record({ type: fc.constant("send" as const), by: person, shared: fc.boolean() }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      type: fc.constantFrom("queue" as const, "feedback" as const),
      by: person,
    }),
  },
  { weight: 2, arbitrary: fc.constant({ type: "startFromHarness" as const }) },
  {
    weight: 2,
    arbitrary: fc.record({ type: fc.constant("cancel" as const), id: near, by: person }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      type: fc.constant("edit" as const),
      id: near,
      by: person,
      shown: fc.constantFrom<ReadonlyArray<number>>([], [1], [2], COMMENTS),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      type: fc.constant("end" as const),
      status: fc.constantFrom(
        "completed" as const,
        "completed" as const,
        "interrupted" as const,
        "failed" as const
      ),
      barred: fc.constantFrom<ReadonlyArray<number>>([], [], [], [1], [2], [1, 2]),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      type: fc.constant("resume" as const),
      by: person,
      barred: fc.constantFrom<ReadonlyArray<number>>([], [], [1], [2]),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({ type: fc.constant("hold" as const), on: fc.boolean() }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      type: fc.constant("lose" as const),
      how: fc.constantFrom("exit" as const, "crash" as const, "restart" as const, "fail" as const),
    }),
  }
);

test(
  "the session decider queues, starts, cancels and drops Turns as turn-queue.qnt's apply does",
  () => {
    pbtAssert(
      import.meta.path,
      fc.property(fc.array(step, { maxLength: 28 }), (steps) => {
        let expected = EMPTY;
        let real: Real = { record: fresh(), ran: [], last: "nothing", held: false };

        for (const next of steps) {
          const before = expected;
          expected = apply(before, next);
          real = run(real, next, before);

          const { next: _next, ...view } = expected;
          expect(observe(real)).toEqual(view);
          // `queueNeedsATurn`: a Turn waits behind one in flight, or paused in an Idle session.
          expect(
            queueOf(real.record).length === 0 ||
              workingTurn(real.record) !== undefined ||
              real.record.session.state === "idle"
          ).toBe(true);
        }
      }),
      { numRuns: runs, ...pbtSeed() }
    );
  },
  pbtTimeout(runs, 100)
);
