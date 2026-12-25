/**
 * A test model over the Connection State machine for `xstate/graph`: abstract
 * Steps a test can drive against a real HostConnection with a scripted
 * connector and a TestClock (the next attempt connects or fails with a given
 * reason, the connection drops, the user retries, time passes). The model
 * also tracks what the connection loop is doing (waiting on an attempt's
 * outcome, waiting to retry, connected), which the machine leaves to its
 * runner. Not used in production.
 */
import { Record, Struct } from "effect";
import type { ActorLogic } from "xstate";
import { getAdjacencyMap, getShortestPaths, type TraversalOptions } from "xstate/graph";
import {
  type ConnectionSnapshot,
  connectionMachine,
  initialConnection,
  type ReconnectPolicy,
} from "./connection.ts";
import { ConnectFailure } from "./failures.ts";

/** Delays far apart, and no jitter, so each Step has one outcome. */
export const MODEL_POLICY: ReconnectPolicy = {
  initialDelayMs: 10_000,
  maxDelayMs: 80_000,
  factor: 2,
  jitter: 0,
  offlineAfterMs: 60_000,
  offlineRetryMs: 30_000,
  needsAttentionRetryMs: 20_000,
  helloTimeoutMs: 1_000_000_000,
  restartGraceMs: 5_000,
};

export const FAILURES = {
  timeout: new ConnectFailure({ kind: "transient", reason: "timeout", detail: "model" }),
  "daemon-not-running": new ConnectFailure({
    kind: "needs-attention",
    reason: "daemon-not-running",
    detail: "model",
  }),
  "auth-failed": new ConnectFailure({
    kind: "needs-attention",
    reason: "auth-failed",
    detail: "model",
  }),
  "polaris-not-installed": new ConnectFailure({
    kind: "needs-attention",
    reason: "polaris-not-installed",
    detail: "model",
  }),
} as const;

/** What a connection that was up reports once it drops. */
export const LOST = new ConnectFailure({
  kind: "transient",
  reason: "connection-lost",
  detail: "model",
});

export type ConnectionStep =
  /** The pending attempt reaches the Daemon. */
  | { readonly type: "connect" }
  /** The pending attempt fails. */
  | { readonly type: "fail"; readonly reason: keyof typeof FAILURES }
  /** The live connection ends. */
  | { readonly type: "drop" }
  /** The user asks to try now. */
  | { readonly type: "retry" }
  /** The wait before the next attempt runs out. */
  | { readonly type: "elapse" }
  /** Time passes: the restart grace. */
  | { readonly type: "tick" };

/** What a phone's app adds: it comes back to the front, whatever the Host is doing. */
export type AppStep = ConnectionStep | { readonly type: "resume" };

export const CONNECTION_STEPS: ReadonlyArray<ConnectionStep> = [
  { type: "connect" },
  ...Struct.keys(FAILURES).map((reason) => ({ type: "fail" as const, reason })),
  { type: "drop" },
  { type: "retry" },
  { type: "elapse" },
  { type: "tick" },
];

export const APP_STEPS: ReadonlyArray<AppStep> = [...CONNECTION_STEPS, { type: "resume" }];

export interface ConnectionModel {
  readonly status: "active";
  readonly output: undefined;
  readonly error: undefined;
  readonly machine: ConnectionSnapshot;
  /** What the connection loop is doing. */
  readonly phase: "attempting" | "waiting" | "live";
  /** The TestClock, in ms. */
  readonly clock: number;
  /** When the loop started waiting (the last failure). */
  readonly failedAt: number;
}

const initial: ConnectionModel = {
  status: "active",
  output: undefined,
  error: undefined,
  machine: initialConnection(MODEL_POLICY, 0),
  phase: "attempting",
  clock: 0,
  failedAt: 0,
};

export const initialConnectionModel = (): ConnectionModel => initial;

const failModel = (model: ConnectionModel, failure: ConnectFailure): ConnectionModel => {
  const [next] = connectionMachine.transition(model.machine, {
    type: "failed",
    failure,
    now: model.clock,
    jitter: 0.5,
  });

  return {
    ...model,
    machine: next,
    phase: next.context.delay === 0 ? "attempting" : "waiting",
    failedAt: model.clock,
  };
};

const connectModel = (model: ConnectionModel): ConnectionModel => {
  if (model.phase !== "attempting") return model;

  return {
    ...model,
    machine: connectionMachine.transition(model.machine, {
      type: "connected",
      epoch: model.machine.context.epoch + 1,
    })[0],
    phase: "live",
  };
};

const retryModel = (model: ConnectionModel): ConnectionModel => {
  if (model.phase !== "waiting") return model;

  return {
    ...model,
    machine: connectionMachine.transition(model.machine, { type: "retry" })[0],
    phase: "attempting",
  };
};

/** A wait ends unless only the user can fix the failure; an attempt in flight goes on. */
const resumeModel = (model: ConnectionModel): ConnectionModel => {
  if (model.phase === "live") return model;

  const [machine] = connectionMachine.transition(model.machine, {
    type: "resumed",
    now: model.clock,
  });

  return {
    ...model,
    machine,
    phase: machine.value === "needs-attention" ? "waiting" : "attempting",
  };
};

const elapseModel = (model: ConnectionModel): ConnectionModel => {
  const delay = model.machine.context.delay;

  if (model.phase !== "waiting" || delay === null) return model;

  return { ...model, phase: "attempting", clock: model.clock + delay };
};

const tickModel = (model: ConnectionModel): ConnectionModel => {
  if (model.phase !== "waiting") return model;
  const delay = model.machine.context.delay;
  const passed = MODEL_POLICY.restartGraceMs;

  return {
    ...model,
    clock: model.clock + passed,
    phase: delay !== null && passed >= delay ? "attempting" : "waiting",
  };
};

/** The model after `step`; the same snapshot when the step can't happen. */
export const stepConnection = (model: ConnectionModel, step: AppStep): ConnectionModel => {
  switch (step.type) {
    case "connect":
      return connectModel(model);
    case "fail":
      return model.phase === "attempting" ? failModel(model, FAILURES[step.reason]) : model;
    case "drop":
      return model.phase === "live" ? failModel(model, LOST) : model;
    case "retry":
      return retryModel(model);
    case "elapse":
      return elapseModel(model);
    case "tick":
      return tickModel(model);
    case "resume":
      return resumeModel(model);
  }
};

/** What the test compares with a real HostConnection. */
export interface ObservedConnection {
  readonly state: ConnectionSnapshot["value"];
  readonly attempt: number;
  readonly failure: string | null;
  /** ms from now until the next automatic attempt; null if none. */
  readonly nextAttemptIn: number | null;
  readonly phase: ConnectionModel["phase"];
}

export const observeConnectionModel = (model: ConnectionModel): ObservedConnection => ({
  state: model.machine.value,
  attempt: model.machine.context.attempt,
  failure: model.machine.context.failure?.reason ?? null,
  nextAttemptIn:
    model.phase === "waiting" && model.machine.context.delay !== null
      ? model.machine.context.delay - (model.clock - model.failedAt)
      : null,
  phase: model.phase,
});

/** Serialize with bounded buckets, so the traversal is finite. */
export const serializeConnection = (model: ConnectionModel): string => {
  const { context, value } = model.machine;
  const sinceLost = context.lostAt === null ? "never" : model.clock - context.lostAt;

  return JSON.stringify({
    value,
    phase: model.phase,
    attempt: Math.min(context.attempt, 4),
    failure: context.failure?.reason ?? null,
    delay: context.delay,
    lost:
      sinceLost === "never"
        ? "never"
        : sinceLost < MODEL_POLICY.restartGraceMs
          ? "in-grace"
          : "after-grace",
    offline: model.clock - context.failingSince >= MODEL_POLICY.offlineAfterMs,
  });
};

const connectionModelLogic = <S extends AppStep>(): ActorLogic<ConnectionModel, S> => ({
  transition: (model, step) => [stepConnection(model, step), []],
  initialTransition: () => [initial, []],
  getInitialSnapshot: () => initial,
  getPersistedSnapshot: (model) => model,
});

const stepsOf = <S extends AppStep>(path: {
  readonly steps: ReadonlyArray<{ readonly event: S }>;
}): ReadonlyArray<S> => path.steps.slice(1).map((s) => s.event);

/**
 * The paths to test: one shortest path to every state, and one per
 * state-changing transition (the shortest path to its source, then it).
 * Simple paths (no state twice) are too many here to enumerate.
 */
const pathsOver = <S extends AppStep>(events: ReadonlyArray<S>) => {
  const logic = connectionModelLogic<S>();

  const traversal: TraversalOptions<ConnectionModel, S, unknown> = {
    events,
    serializeState: serializeConnection,
  };

  const shortest = getShortestPaths(logic, traversal);

  const toState = new Map(shortest.map((path) => [serializeConnection(path.state), stepsOf(path)]));

  const adjacency = getAdjacencyMap(logic, traversal);

  const transitions: Array<ReadonlyArray<S>> = [];

  for (const [key, vertex] of Record.toEntries(adjacency)) {
    for (const edge of Record.values(vertex.transitions)) {
      if (serializeConnection(edge.state) !== key) {
        transitions.push([...toState.get(key)!, edge.event]);
      }
    }
  }

  return { states: shortest.map(stepsOf), transitions };
};

/** The paths a Client that is never suspended can take (the Desktop App). */
export const connectionPaths = () => pathsOver(CONNECTION_STEPS);

/** The same with the app coming back to the front at any point (the Mobile App). */
export const appPaths = () => pathsOver(APP_STEPS);
