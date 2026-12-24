import { Schema } from "effect";
/**
 * A test model over the session machine for `xstate/graph`: abstract Steps a
 * test can also drive against the real Engine (a Client command, something
 * the fake Harness reports, a Daemon restart), each followed by what the
 * Engine then does on its own (opening the Harness for a Turn, resuming it
 * after the terminal, the fake's reply to an interrupt). Not used in production.
 */
import {
  AgentSession,
  type AttemptId,
  BackgroundTask,
  ApprovalDecision,
  ApprovalRequest,
  type HarnessKind,
  RequestId,
  SessionId,
  TurnTrigger,
  type SessionState,
  Turn,
  TurnId,
  WorkspaceId,
} from "@polaris/protocol";
import type { ActorLogic } from "xstate";
import {
  adjacencyMapToArray,
  getAdjacencyMap,
  getShortestPaths,
  type TraversalOptions,
} from "xstate/graph";
import { withTurnAttempt } from "../store/patch.ts";
import { lastTurn, type SessionRecord, workingTurn } from "../store/model.ts";
import { queueOf } from "../store/queuedTurns.ts";
import { usageLimitOf } from "./limits.ts";
import { isPaused } from "./session.queue.ts";
import {
  decideSession,
  type SessionInput,
  type SessionSnapshot,
  snapshotOf,
  stateOf,
} from "./session.ts";

export const AT = "2026-01-01T00:00:00.000Z";

export const SESSION = SessionId.make("s-model");

/** The background command the fake Harness reports. */
export const BACKGROUND_COMMAND = new BackgroundTask({
  id: "cmd1",
  kind: "command",
  description: "bun dev",
});

/** What a test can do to a session, in the terms of the Engine's public surface. */
type StepVariant =
  | { readonly type: "start" }
  | { readonly type: "fork" }
  | { readonly type: "send" }
  /** Queue a Turn behind the one in flight, as `ModelOptions.queues` says. */
  | { readonly type: "queue" }
  | { readonly type: "resumeQueue" }
  | { readonly type: "continue" }
  | { readonly type: "retry" }
  | { readonly type: "interrupt" }
  /** Interrupt a Turn whose Harness never ends it: the grace runs out and the Engine closes it. */
  | { readonly type: "interruptUnconfirmed" }
  | { readonly type: "interruptForced" }
  /** Stop every background task; the fake Harness answers by reporting none left. */
  | { readonly type: "stopBackground" }
  | { readonly type: "approve" }
  | { readonly type: "archive" }
  | { readonly type: "unarchive" }
  | { readonly type: "openTerminal" }
  | { readonly type: "returnTerminal" }
  /** Changes nothing the model observes; it is here for its refusals. */
  | { readonly type: "setModel" }
  /** The fake Harness (or, In Terminal, the followed terminal UI) reports… */
  | { readonly type: "requestApproval" }
  | { readonly type: "requestAttach" }
  | { readonly type: "requestGrant" }
  /** …an approval request for a Turn that already ended (a stale or misbehaving Harness). */
  | { readonly type: "lateApproval" }
  | { readonly type: "withdrawApproval" }
  | { readonly type: "terminalTurn" }
  | { readonly type: "backgroundTurn" }
  /** …a background command still running (it outlives its Turn). */
  | { readonly type: "reportBackground" }
  | { readonly type: "complete" }
  | { readonly type: "failTurn" }
  /** …the Turn stopped at a usage limit. */
  | { readonly type: "limitTurn" }
  | { readonly type: "stopAtLimit" }
  | { readonly type: "exit" }
  | { readonly type: "crash" }
  /** The Daemon restarts onto the same store. */
  | { readonly type: "restart" };

export type Step = { readonly type: StepVariant["type"] };

export const COMMAND_STEPS = [
  "send",
  "queue",
  "resumeQueue",
  "continue",
  "retry",
  "interrupt",
  "stopBackground",
  "approve",
  "archive",
  "unarchive",
  "openTerminal",
  "returnTerminal",
  "setModel",
] as const satisfies ReadonlyArray<Step["type"]>;

export interface ModelSnapshot {
  readonly status: "active";
  readonly output: undefined;
  readonly error: undefined;
  readonly machine: SessionSnapshot;
  /** A Harness process of this session is running (the Engine's `live` map). */
  readonly live: boolean;
  /** Ids handed out so far, so every Turn and request is new. */
  readonly counter: number;
}

export interface ModelOptions {
  readonly harness: HarnessKind;
  /** Codex: the TUI co-attaches to the running Harness. Claude: sequential hand-off. */
  readonly liveCoAttach: boolean;
  /** The Harness can change Model mid-session; without it, `SetModel` is refused once it has a cursor. */
  readonly switchModel: boolean;
  /**
   * How a Turn queues behind one in flight: any send, in a session someone shares, or the `queue`
   * Step, a `SendTurn` with `queue: true` (the default) or a `SendFeedback`.
   */
  readonly queues?: "shared" | "feedback";
  /** The raw reset hint reported by the fake Harness; defaults to a future reset. */
  readonly resetHint?: string;
  /** The assignment at the first Turn and the eligible pin when the native Turn reports. */
  readonly nativeWorker?:
    | { readonly owner: AttemptId; readonly pinned: AttemptId | null }
    | { readonly owner: null; readonly assigned: AttemptId; readonly pinned: AttemptId | null };
}

const recordOf = (snapshot: ModelSnapshot): SessionRecord | undefined =>
  snapshot.machine.context.record ?? undefined;

export const stateOfModel = (snapshot: ModelSnapshot): SessionState | "new" =>
  stateOf(snapshot.machine);

/** Where the fake reports come from: the running Harness, or the followed terminal UI. */
export const channelOf = (
  snapshot: ModelSnapshot,
  options: ModelOptions
): "harness" | "follower" | null =>
  snapshot.live
    ? "harness"
    : stateOfModel(snapshot) === "in-terminal" && !options.liveCoAttach
      ? "follower"
      : null;

export const newSession = (harness: HarnessKind, state: SessionState): AgentSession =>
  new AgentSession({
    id: SESSION,
    workspaceId: WorkspaceId.make("ws-model"),
    harness,
    title: "model",
    cwd: "/model",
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

export const newTurn = (id: string, index: number): Turn =>
  new Turn({
    id: TurnId.make(id),
    sessionId: SESSION,
    index,
    prompt: "model",
    attachments: [],
    model: null,
    effort: null,
    status: "working",
    checkpointBefore: null,
    checkpointAfter: null,
    startedAt: AT,
    endedAt: null,
  });

/** Deferred lane input against the same folded model used by graph replay. */
export const deferredInput = (
  snapshot: ModelSnapshot,
  refusal: string | null = null
): SessionInput => ({
  type: "turn.deliver",
  turn: newTurn(`deferred${snapshot.counter}`, recordOf(snapshot)?.session.turnCount ?? 0),
  targetTurnId: recordOf(snapshot)?.turns.at(-1)?.id ?? TurnId.make("missing"),
  refusal,
});

/** What a Step's inputs are built from: the model's state before it. */
interface StepContext {
  readonly snapshot: ModelSnapshot;
  readonly options: ModelOptions;
  readonly record: SessionRecord | undefined;
  /** For fresh ids. */
  readonly n: number;
  readonly turnCount: number;
  readonly working: Turn | undefined;
  readonly channel: "harness" | "follower" | null;
}

type Inputs = ReadonlyArray<SessionInput>;

const approvalRequest = (id: string, turnId: TurnId, title: string) =>
  new ApprovalRequest({
    id: RequestId.make(id),
    sessionId: SESSION,
    turnId,
    kind: "command",
    title,
    detail: null,
    options: [],
    openedAt: AT,
  });

export const attachRequest = (id: string, turnId: TurnId) =>
  Schema.decodeUnknownSync(ApprovalRequest)({
    ...Schema.encodeSync(ApprovalRequest)(
      approvalRequest(id, turnId, "Profile Node process 42 for 5 s")
    ),
    kind: "tool",
    profileAttach: { pid: 42, command: "node server.mjs", runtime: "node", seconds: 5 },
    detail:
      "node server.mjs · pid 42 · Node · profile for 5 s\nCollects CPU samples without opening a network port.",
  });

export const grantRequest = (id: string, turnId: TurnId) =>
  new ApprovalRequest({
    id: RequestId.make(id),
    sessionId: SESSION,
    turnId,
    kind: "grant",
    title: "Start a session",
    detail: null,
    options: [],
    openedAt: AT,
    grant: {
      kind: "start",
      action: "dispatch:StartSession",
      targetSessionId: null,
      rememberable: true,
    },
  });

const firstPending = (record: SessionRecord | undefined) => {
  const [first] = record?.pending.keys() ?? [];

  return first;
};

/** When the model's usage limit resets. */
export const RESETS_AT = "2026-01-01T05:00:00.000Z";

export const REJECTED_RESET_HINTS = [
  ["past", "2025-12-31T23:00:00.000Z"],
  ["malformed", "not-a-reset"],
] as const;

export const resetHintOf = (options: ModelOptions) => ({
  resetsAt: options.resetHint ?? RESETS_AT,
});

const TURN_ERRORS = { complete: null, fail: "the Turn failed", limit: "usage limit" } as const;

const turnEnded = (c: StepContext, end: keyof typeof TURN_ERRORS): Inputs =>
  c.channel === null || c.working === undefined
    ? []
    : [
        {
          type: "harness.turnEnded",
          turnId: c.working.id,
          status: end === "complete" ? "completed" : "failed",
          error: TURN_ERRORS[end],
          checkpoint: null,
          limit:
            end === "limit"
              ? usageLimitOf({
                  error: TURN_ERRORS.limit,
                  hint: resetHintOf(c.options),
                  harness: c.options.harness,
                  limits: [],
                  now: AT,
                })
              : null,
          at: AT,
        },
      ];

/** One queued Turn is enough to see it start, wait, pause and drop; a second adds only states. */
const queueFull = (c: StepContext) => c.record !== undefined && queueOf(c.record).length > 0;

const send = (c: StepContext): Inputs => {
  const shared = c.options.queues === "shared";
  const joins = (shared && c.working !== undefined) || (c.record && isPaused(c.record));

  return joins === true && queueFull(c)
    ? []
    : [{ type: "turn.send", turn: newTurn(`t${c.n}`, c.turnCount), queue: shared }];
};

const exited = (c: StepContext, error: string | null): Inputs =>
  c.snapshot.live ? [{ type: "harness.exited", error, at: AT }] : [];

/** A Turn typed in the Harness's own UI: the co-attached TUI, or the followed one. */
const terminalTurn = (c: StepContext): Inputs => {
  const state = stateOfModel(c.snapshot);
  const typedThere = state === "in-terminal" || (c.options.liveCoAttach && state === "idle");

  return c.channel === null || c.working !== undefined || !typedThere
    ? []
    : [
        {
          type: "harness.turnStarted",
          trigger: null,
          turnId: TurnId.make(`tui${c.n}`),
          prompt: "tui",
          at: AT,
        },
      ];
};

/** The machine inputs of each Step, given the model's state; empty if the Step can't happen. */
const INPUTS = {
  start: (c) => [
    {
      type: "session.start",
      session: newSession(c.options.harness, "starting"),
      turn: newTurn(`t${c.n}`, 0),
    },
  ],
  fork: (c) => [{ type: "session.fork", session: newSession(c.options.harness, "dormant") }],
  send,
  queue: (c) =>
    c.options.queues === "shared" || c.working === undefined || queueFull(c)
      ? []
      : [
          {
            type: "turn.send",
            turn: newTurn(`t${c.n}`, c.turnCount),
            queueRequested: true,
          },
        ],
  resumeQueue: () => [{ type: "queue.resume", at: AT, barred: [] }],
  continue: () => [{ type: "turn.continue" }],
  retry: (c) => [{ type: "turn.retry", turn: newTurn(`t${c.n}`, c.turnCount) }],
  interrupt: () => [{ type: "turn.interrupt", force: false, at: AT }],
  interruptUnconfirmed: (c) =>
    c.snapshot.live && c.working !== undefined
      ? [{ type: "turn.interrupt", force: false, at: AT }]
      : [],
  interruptForced: (c) =>
    c.snapshot.live && c.working !== undefined
      ? [{ type: "turn.interrupt", force: false, at: AT }]
      : [],
  stopBackground: () => [{ type: "background.stop", taskIds: null, canStop: true }],
  approve: (c) => {
    const first = firstPending(c.record);

    return first === undefined
      ? []
      : [
          {
            type: "approval.respond",
            requestId: first,
            decision: ApprovalDecision.cases.Allow.make({ remember: false }),
            resolvedBy: "model",
          },
        ];
  },
  archive: () => [{ type: "session.archive", at: AT }],
  unarchive: () => [{ type: "session.unarchive", permissionCeiling: null }],
  openTerminal: () => [{ type: "terminal.open" }],
  returnTerminal: () => [{ type: "terminal.return" }],
  setModel: (c) => [
    {
      type: "model.set",
      model: `m${c.n}`,
      effort: null,
      serviceTier: c.record?.session.serviceTier ?? null,
      daybreak: c.record?.session.daybreak ?? false,
      daybreakRefusal: null,
      canSwitchModel: c.options.switchModel,
    },
  ],
  requestGrant: (c) =>
    c.channel === null || c.working === undefined || (c.record?.pending.size ?? 0) >= 2
      ? []
      : [{ type: "grant.approvalRequested", request: grantRequest(`r${c.n}`, c.working.id) }],
  requestAttach: (c) =>
    c.channel === null || c.working === undefined || (c.record?.pending.size ?? 0) >= 2
      ? []
      : [{ type: "inspector.approvalRequested", request: attachRequest(`r${c.n}`, c.working.id) }],
  requestApproval: (c) =>
    c.channel === null || c.working === undefined || (c.record?.pending.size ?? 0) >= 2
      ? []
      : [
          {
            type: "harness.approvalRequested",
            request: approvalRequest(`r${c.n}`, c.working.id, "model"),
          },
        ],
  lateApproval: (c) => {
    const ended = c.record?.turns.findLast((t) => t.status !== "working");

    return c.channel === null || ended === undefined
      ? []
      : [
          {
            type: "harness.approvalRequested",
            request: approvalRequest(`r${c.n}`, ended.id, "late"),
          },
        ];
  },
  withdrawApproval: (c) => {
    const first = firstPending(c.record);

    return c.channel === null || first === undefined
      ? []
      : [{ type: "harness.approvalWithdrawn", requestId: first }];
  },
  terminalTurn,
  backgroundTurn: (c) =>
    c.snapshot.live && ["idle", "limited"].includes(stateOfModel(c.snapshot))
      ? [
          {
            type: "harness.turnStarted",
            turnId: TurnId.make(`auto${c.n}`),
            pinnedAttemptId: c.options.nativeWorker?.pinned ?? null,
            assignedAttemptId:
              c.options.nativeWorker?.owner === null
                ? c.options.nativeWorker.assigned
                : (c.options.nativeWorker?.pinned ?? null),
            prompt: "",
            at: AT,
            trigger: TurnTrigger.cases.BackgroundTasksReported.make({
              tasks: [{ id: "sub1", kind: "subagent" }],
            }),
          },
        ]
      : [],
  reportBackground: (c) =>
    c.snapshot.live
      ? [{ type: "harness.backgroundTasksChanged", tasks: [BACKGROUND_COMMAND] }]
      : [],
  complete: (c) => turnEnded(c, "complete"),
  failTurn: (c) => turnEnded(c, "fail"),
  limitTurn: (c) => turnEnded(c, "limit"),
  stopAtLimit: (c) =>
    c.snapshot.live && c.working !== undefined
      ? [{ type: "turn.interrupt", force: false, at: AT }, ...turnEnded(c, "limit")]
      : [],
  exit: (c) => exited(c, null),
  crash: (c) => exited(c, "boom"),
  restart: (c) =>
    c.record === undefined ? [] : [{ type: "daemon.recover", cause: "restart", at: AT }],
} satisfies { readonly [K in Step["type"]]: (c: StepContext) => Inputs };

const inputsOf = (snapshot: ModelSnapshot, step: Step, options: ModelOptions): Inputs => {
  const record = recordOf(snapshot);

  if (record === undefined && step.type !== "start" && step.type !== "fork") return [];

  return INPUTS[step.type]({
    snapshot,
    options,
    record,
    n: snapshot.counter,
    turnCount: record?.session.turnCount ?? 0,
    working: record && workingTurn(record),
    channel: channelOf(snapshot, options),
  });
};

/** The model after a Step, or the reason the machine refused it. */
export interface ModelStep {
  readonly next: ModelSnapshot;
  readonly rejection: string | null;
}

/** A Step against the model: its inputs, then what the Engine does on its own. */
export const stepModel = (
  snapshot: ModelSnapshot,
  step: Step,
  options: ModelOptions
): ModelStep => {
  const inputs = inputsOf(snapshot, step, options);

  if (inputs.length === 0) return { next: snapshot, rejection: null };
  let machine = snapshot.machine;
  let live = snapshot.live;

  const run = (input: SessionInput) => {
    const before = machine.context.record;
    const decision = decideSession(before ?? undefined, input);
    machine = decision.next;
    const next = machine.context.record;

    // The store stamps each fresh Turn, including native Turns; Continue retains the first stamp.
    if (next && next.turns.length > (before?.turns.length ?? 0)) {
      const owner =
        input.type === "harness.turnStarted"
          ? options.nativeWorker?.pinned
          : options.nativeWorker?.owner;

      machine = snapshotOf({
        ...next,
        turns: [...next.turns.slice(0, -1), withTurnAttempt(lastTurn(next)!, owner ?? null)],
      });
    }

    return decision;
  };

  for (const input of inputs) {
    const decision = run(input);

    if (decision.rejection !== null) return { next: snapshot, rejection: decision.rejection };
  }

  const record = () => machine.context.record!;

  // What the Engine does after the step, on its own.
  switch (step.type) {
    case "start":
    case "send":
    case "continue":
    case "retry":
    case "resumeQueue":
      // A send that joined a paused queue started nothing.
      if (workingTurn(record()) === undefined) break;
      // The reactor opens (or reuses) the Harness and hands it the Turn.
      live = true;
      run({ type: "harness.opened" });
      break;
    case "interrupt":
      if (live) {
        // The fake Harness answers an interrupt by ending the Turn.
        run({
          type: "harness.turnEnded",
          turnId: workingTurn(record())!.id,
          status: "interrupted",
          error: null,
          checkpoint: null,
          at: AT,
        });
      } else {
        run({ type: "turn.interruptUnattended", at: AT });
      }

      break;
    case "interruptUnconfirmed":
      // The fake Harness says nothing: the grace runs out, the Turn ends and it is closed.
      run(expiry(workingTurn(record())!, true));
      live = false;
      break;
    case "interruptForced": {
      // A shared server that closing wouldn't stop: the Turn keeps working until Stop is forced.
      const turn = workingTurn(record())!;
      run(expiry(turn, false));
      run({ type: "turn.interrupt", force: true, at: AT });
      run(expiry(turn, true));
      live = false;
      break;
    }

    case "stopBackground":
      // The fake Harness stops them and reports none left.
      if (live) run({ type: "harness.backgroundTasksChanged", tasks: [] });

      break;
    case "openTerminal":
      // Codex's TUI co-attaches to the running Harness; Claude's takes over from it.
      live = options.liveCoAttach;
      break;
    case "returnTerminal":
      if (!options.liveCoAttach) run({ type: "terminal.closed", at: AT });
      live = true;
      run({ type: "harness.resumed" });
      break;
    case "archive":
    case "exit":
    case "crash":
    case "restart":
      live = false;
      break;
  }

  return { next: { ...snapshot, machine, live, counter: snapshot.counter + 1 }, rejection: null };
};

/** The expiry of the Stop the model asked of `turn` at `AT`. */
const expiry = (turn: Turn, stopped: boolean): SessionInput => ({
  type: "turn.interruptExpired",
  turnId: turn.id,
  requestedAt: turn.interruptRequestedAt ?? AT,
  stopped,
  at: AT,
});

export const ALL_STEPS: ReadonlyArray<Step> = [
  { type: "start" },
  { type: "fork" },
  ...COMMAND_STEPS.map((type) => ({ type })),
  { type: "interruptUnconfirmed" },
  { type: "interruptForced" },
  { type: "requestApproval" },
  { type: "requestAttach" },
  { type: "requestGrant" },
  { type: "lateApproval" },
  { type: "withdrawApproval" },
  { type: "terminalTurn" },
  { type: "backgroundTurn" },
  { type: "reportBackground" },
  { type: "complete" },
  { type: "failTurn" },
  { type: "limitTurn" },
  { type: "exit" },
  { type: "crash" },
  { type: "restart" },
];

/** The abstract state compared with the Engine: what a Client can see of the session. */
export interface Observed {
  readonly state: SessionState | "new";
  readonly working: boolean;
  readonly last: Turn["status"] | null;
  readonly limitResetsAt: string | null;
  readonly pending: number;
  /** Turns queued behind the one in flight, or paused with none. */
  readonly queued: number;
  /** Background tasks the session lists. */
  readonly background: number;
  readonly live: boolean;
}

export const observe = (record: SessionRecord | undefined, live: boolean): Observed => ({
  state: record?.session.state ?? "new",
  working: record !== undefined && workingTurn(record) !== undefined,
  last: (record && lastTurn(record)?.status) ?? null,
  limitResetsAt: record?.session.limitResetsAt ?? null,
  pending: record?.pending.size ?? 0,
  queued: record === undefined ? 0 : queueOf(record).length,
  background: record?.session.backgroundTasks.length ?? 0,
  live,
});

export const observeModel = (snapshot: ModelSnapshot): Observed =>
  observe(recordOf(snapshot), snapshot.live);

export const serialize = (snapshot: ModelSnapshot): string =>
  JSON.stringify(observeModel(snapshot));

const initialModel: ModelSnapshot = {
  status: "active",
  output: undefined,
  error: undefined,
  machine: snapshotOf(undefined),
  live: false,
  counter: 0,
};

export const initialSnapshot = (): ModelSnapshot => initialModel;

/** The model as actor logic, for `xstate/graph`'s traversals. */
export const modelLogic = (options: ModelOptions): ActorLogic<ModelSnapshot, Step> => ({
  transition: (snapshot: ModelSnapshot, step: Step) => [
    stepModel(snapshot, step, options).next,
    [],
  ],
  initialTransition: () => [initialModel, []],
  getInitialSnapshot: () => initialModel,
  getPersistedSnapshot: (snapshot: ModelSnapshot) => snapshot,
});

const traversal: TraversalOptions<ModelSnapshot, Step, unknown> = {
  events: [...ALL_STEPS],
  serializeState: serialize,
};

/**
 * The paths to test, generated from the model: one shortest path to every
 * state, and one path per state-changing transition (the shortest path to its
 * source, then the transition).
 */
export const pathsFor = (options: ModelOptions) => {
  const logic = modelLogic(options);

  const shortest = getShortestPaths(logic, traversal);

  // Steps start with xstate.init.
  const stepsOf = (path: (typeof shortest)[number]) => path.steps.slice(1).map((s) => s.event);
  const toState = new Map(shortest.map((path) => [serialize(path.state), stepsOf(path)]));

  const edges = adjacencyMapToArray(getAdjacencyMap(logic, traversal));
  const transitions: Array<ReadonlyArray<Step>> = [];

  for (const { state, event, nextState } of edges) {
    const key = serialize(state);

    if (serialize(nextState) !== key) transitions.push([...toState.get(key)!, event]);
  }

  return { states: shortest.map(stepsOf), transitions };
};
