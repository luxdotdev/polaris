/**
 * Worker facts from the app's store: the worker's session summary (Harness, Model, context,
 * approvals), its Host's Connection State, and what its open feed shows it running.
 */
import { Predicate } from "effect";
import type { SessionEntry } from "../../store/hostModel.ts";
import type { SessionData } from "../../store/plain.ts";
import { type AppState, hostKeyOf, sessionKey } from "../../store/store.ts";
import { slotHeldOf, slotQueueOf } from "../../store/hostResources.ts";
import type { TurnView } from "../../store/sessionModel.ts";
import {
  type Activity,
  type AttemptData,
  type ConstellationData,
  NO_FACTS,
  type ProjectionData,
  type ReceiptResult,
  stoppedWithoutClaiming,
  type WorkerFacts,
} from "./model/index.ts";
import type { Signals } from "./state.ts";

const percent = (used: number, window: number | null) =>
  window === null || window <= 0 ? null : Math.min(100, Math.round((used / window) * 100));

/** How full a session's context is, 0–100; null when its window is unknown. */
export const contextPercentOf = (session: SessionData | null): number | null => {
  const usage = session?.contextUsage ?? null;

  return usage === null ? null : percent(usage.usedTokens, usage.windowTokens);
};

export type SessionFacts = Pick<
  WorkerFacts,
  | "harness"
  | "model"
  | "contextPercent"
  | "approvalSince"
  | "approvalSecret"
  | "stoppedWithoutClaiming"
  | "subagents"
>;

/** What a worker's session summary tells: Harness, Model, context, its approval, a silent end. */
export const sessionFactsOf = (
  attempt: AttemptData,
  entry: SessionEntry | undefined,
  session: SessionData | null = entry?.session ?? null
): SessionFacts => ({
  harness: session?.harness ?? null,
  model: session?.model ?? null,
  contextPercent: contextPercentOf(session),
  approvalSince: entry?.pendingApprovals[0]?.openedAt ?? null,
  approvalSecret: entry?.pendingApprovals[0]?.kind === "secret",
  stoppedWithoutClaiming: stoppedWithoutClaiming(attempt, session),
  subagents: (entry?.subagents ?? []).map((s) => ({
    id: s.id,
    title: s.title,
    agent: s.agent,
    since: s.startedAt,
  })),
});

/** What the worker's Turn in flight is running, from its live items. */
const activityOf = (turn: TurnView | undefined): Activity | null => {
  if (turn === undefined || turn.turn.status !== "working") return null;

  for (const live of [...turn.live.values()].toReversed()) {
    const { item } = live;

    if (item === null) continue;

    if (Predicate.isTagged(item, "CommandExecution") && item.status === "running")
      return { kind: "command", text: item.command, since: turn.turn.startedAt };

    if (Predicate.isTagged(item, "ToolCall") && item.status === "running")
      return { kind: "tool", text: item.name, since: turn.turn.startedAt };
  }

  return null;
};

const AWAY = { reconnecting: "reconnecting", offline: "offline" } as const;

const iso = (epochMs: number) => new Date(epochMs).toISOString();

/** The Daemon's observations win field by field; a null one is unknown, so the session's stays. */
export const observedOver = (
  derived: WorkerFacts,
  observed: ProjectionData["liveness"]
): WorkerFacts => {
  if (observed === null) return derived;
  const { current } = observed;

  return {
    ...derived,
    activity:
      current === null
        ? derived.activity
        : { kind: "command", text: current.command, since: iso(current.startedAt) },
    contextPercent: observed.contextPercent ?? derived.contextPercent,
    queued: observed.queuedInput,
    quietSince: observed.lastOutputAt === null ? null : iso(observed.lastOutputAt),
    activeTurn: observed.activeTurn ?? derived.activeTurn,
    firstTurn: observed.firstTurn ?? derived.firstTurn,
    waiting: observed.waiting ?? null,
  };
};

/** How many first waiters load alone holds back, per Host key (`useLoadHeld`). */
export type LoadHeld = ReadonlyMap<string, number>;

export const NONE_HELD: LoadHeld = new Map();

export const workerFactsFrom = (
  state: AppState,
  c: ConstellationData,
  attempt: AttemptData,
  signals: Signals,
  observed: ProjectionData["liveness"] = null,
  loadHeld: LoadHeld = NONE_HELD
): WorkerFacts => {
  const hostKey = hostKeyOf(state.hosts, attempt.hostId);
  const host = state.hosts.find((h) => h.key === hostKey);

  const hostModel = hostKey === null ? undefined : state.hostModels[hostKey];
  const entry = hostModel?.sessions.get(attempt.sessionId);

  const open =
    hostKey === null ? undefined : state.sessions[sessionKey(hostKey, attempt.sessionId)];

  const session = entry?.session ?? open?.session ?? null;
  const lastTurn = open?.turns.at(-1);
  const status = host?.status.state;

  const slot = hostModel === undefined ? null : slotQueueOf(hostModel.resources, attempt);
  const remoteHost = attempt.hostId === c.hostId ? null : (host?.label ?? attempt.hostId);

  const derived: WorkerFacts = {
    ...NO_FACTS,
    ...sessionFactsOf(attempt, entry, session),
    remoteHost,
    hostAway: status === "reconnecting" || status === "offline" ? AWAY[status] : null,
    // A worker waiting for a slot isn't running anything yet.
    activity:
      slot === null
        ? activityOf(lastTurn)
        : {
            kind: "slot",
            host: remoteHost,
            since: slot.since,
            underLoad: hostKey !== null && slot.place < (loadHeld.get(hostKey) ?? 0),
          },
    slotHeldSince: hostModel === undefined ? null : slotHeldOf(hostModel.resources, attempt),
    // An open feed that shows the brief's Turn knows it started; otherwise only the Daemon does.
    firstTurn: open?.turns.some((t) => t.turn.id === `${attempt.id}:start`) === true ? true : null,
  };

  return { ...observedOver(derived, observed), ...signals.workers.get(attempt.id) };
};

/** A verified receipt's command and exit code, when the session that ran it is open. */
export const receiptFrom = (
  state: AppState,
  ref: {
    readonly hostId: string;
    readonly sessionId: string;
    readonly turnId: string;
    readonly itemId: string;
  },
  signals: Signals
): ReceiptResult | null => {
  const known = signals.receipts.get(ref.itemId);

  if (known !== undefined) return known;
  const hostKey = hostKeyOf(state.hosts, ref.hostId);
  const model = hostKey === null ? undefined : state.sessions[sessionKey(hostKey, ref.sessionId)];
  const turn = model?.turns.find((t) => t.turn.id === ref.turnId);
  const item = turn?.items.find((i) => i.id === ref.itemId);

  return item !== undefined && Predicate.isTagged(item, "CommandExecution")
    ? { command: item.command, exitCode: item.exitCode }
    : null;
};
