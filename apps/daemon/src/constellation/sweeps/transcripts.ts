/**
 * Whose Turns no agent reads while paired Sweeps run (V-403, ADR 0146): the sessions working a
 * running Round's pairs and every session under or forked from one, the Lead's reads included.
 * Their Session State stays readable. The user is never asked.
 */
import {
  AgentSession,
  BackgroundTask,
  type SessionId,
  type TaskId,
  WorktreeSetupRun,
} from "@polaris/protocol";
import { Struct } from "effect";
import type { ReadModel } from "../../store/model.ts";
import { pairOf } from "./declare.ts";
import {
  type ConstellationRecords,
  currentRound,
  type HeldRefusal,
  hostRecordsHeld,
  isPublishedRound,
  type PairingVisibility,
  reviewRunning,
  workChain,
} from "./visibility.ts";

/** The review Tasks a session's Turns wait for, as text; null when the reader may read them. */
export type TranscriptHold = (sessionId: SessionId) => string | null;

type HeldSessions = ReadonlyMap<SessionId, ReadonlySet<TaskId>>;

const cache = new WeakMap<ConstellationRecords, HeldSessions>();

/** The sessions that worked a pair in a Round still running, with their review Tasks. */
const heldSessions = (records: ConstellationRecords): HeldSessions => {
  const cached = cache.get(records);

  if (cached !== undefined) return cached;
  const held = new Map<SessionId, Set<TaskId>>();

  for (const record of records.values())
    for (const attempt of record.graph.attempts) {
      const pair = pairOf(record.graph.tasks.find((task) => task.id === attempt.taskId));

      if (
        pair === null ||
        !reviewRunning(record, pair.of) ||
        isPublishedRound(attempt.round, currentRound(record, pair.of))
      )
        continue;

      held.set(attempt.sessionId, (held.get(attempt.sessionId) ?? new Set<TaskId>()).add(pair.of));
    }

  cache.set(records, held);

  return held;
};

const named = (reviews: Iterable<TaskId>) => [...new Set(reviews)].join(", ");

const roundsHoldingTranscripts = (records: ConstellationRecords): string | null => {
  const held = heldSessions(records);

  return held.size === 0 ? null : named([...held.values()].flatMap((reviews) => [...reviews]));
};

/** `hostRecordsHeld` for a record that can show any session's Turns: while a Round runs, no agent. */
export const turnRecordsHeld = (
  model: Pick<ReadModel, "constellations" | "sessions">,
  caller: SessionId,
  what: string
): HeldRefusal | null => {
  const held = hostRecordsHeld(model, caller, what);
  const reviews = roundsHoldingTranscripts(model.constellations);

  if (held !== null || reviews === null) return held;

  return {
    message: `${reviews}'s paired Sweeps are running, and ${what} can show their Turns, which no agent reads until ${reviews} settles.`,
    fix: `Use another tool, ask the user to look, or try again when ${reviews} settles.`,
  };
};

/**
 * What `caller` may not read of other sessions' Turns, given its `visibility`. A pair keeps its
 * own rule. For anyone else a session is held with the pair it works for or continues, and one
 * whose chain can't be followed is held while any Round runs. A null caller is a Remote Agent.
 */
export const transcriptHold = (
  model: Pick<ReadModel, "constellations" | "sessions">,
  visibility: PairingVisibility,
  caller: SessionId | null
): TranscriptHold => {
  if (visibility.sides.length > 0) {
    const reviews = named(visibility.sides.map((side) => side.review));

    return (id) => (visibility.hidesSession(id) ? reviews : null);
  }

  const held = heldSessions(model.constellations);

  if (held.size === 0) return () => null;

  return (id) => {
    if (id === caller) return null;
    const own = held.get(id);

    if (own !== undefined) return named(own);

    if (!model.sessions.has(id)) return null;
    const chain = workChain(model.sessions, id);

    if (chain === null) return roundsHoldingTranscripts(model.constellations);
    const reviews = chain.flatMap((link) => [...(held.get(link) ?? [])]);

    return reviews.length === 0 ? null : named(reviews);
  };
};

/** Background work with its kind and id only: a description is the pair's own words. */
export const wordlessTasks = (tasks: ReadonlyArray<BackgroundTask>) =>
  tasks.map((task) => new BackgroundTask({ id: task.id, kind: task.kind, description: "" }));

/** A setup run by its state only: what it ran, where and what it printed stay held (V-519). */
export const wordlessSetup = (setup: WorktreeSetupRun) =>
  new WorktreeSetupRun(
    Struct.assign(setup, { command: "", cwd: "", fingerprint: null, output: "" })
  );

/** A held session's name to an agent: its Harness or its own agent may have retitled it. */
const heldTitle = (reviews: string) => `Paired Sweep for ${reviews}`;

/** The title an agent `caller` may find a session by; null for one it may not see (V-522). */
export const shownTitle = (
  model: Pick<ReadModel, "constellations" | "sessions">,
  visibility: PairingVisibility,
  caller: SessionId
) => {
  const holds = transcriptHold(model, visibility, caller);

  return (session: AgentSession): string | null => {
    if (visibility.hidesSession(session.id)) return null;
    const reviews = holds(session.id);

    return reviews === null ? session.title : heldTitle(reviews);
  };
};

/** A held session's row: its state, without the words its Turns left on it. */
export const withoutWords = (session: AgentSession, reviews: string) =>
  new AgentSession(
    Struct.assign(session, {
      title: heldTitle(reviews),
      lastError: null,
      lastReplyPreview: null,
      suggestedReply: null,
      // The Harness's own transcript opens by its cursor.
      harnessCursor: null,
      worktreeSetup: session.worktreeSetup === null ? null : wordlessSetup(session.worktreeSetup),
      ...(session.subagent === undefined
        ? undefined
        : { subagent: { ...session.subagent, name: heldTitle(reviews) } }),
      ...(session.backgroundTasks === undefined
        ? undefined
        : { backgroundTasks: wordlessTasks(session.backgroundTasks) }),
    })
  );
