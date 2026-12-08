/** Which paired Sweeps a session's Sweep belongs to, and what a pair's worker may run on. */
import {
  type HarnessSelection,
  type Constellation,
  type ConstellationId,
  type SessionId,
  SweepPairing,
  type Task,
  type TaskId,
} from "@polaris/protocol";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { activeAttempt } from "../projections.ts";
import { pairedOf, pairOf, partitioned, selectionOf } from "./declare.ts";
import { pairWorkers } from "./dispatch.ts";

const stampRound = (round: number | null | undefined) => (round == null ? {} : { round });

/**
 * The pairing of a Sweep `sessionId` starts now: set while the session works an Attempt on a
 * pair's worker Task. It comes from the graph alone, so no agent can claim or shed it.
 */
export const sweepPairingOf = (
  constellations: ReadonlyMap<ConstellationId, ConstellationRecord>,
  sessionId: SessionId
): SweepPairing | null => {
  for (const { graph } of constellations.values()) {
    const attempt = graph.attempts.find((a) => a.sessionId === sessionId && activeAttempt(a));
    const task = graph.tasks.find((t) => t.id === attempt?.taskId);
    const pair = pairOf(task);
    const review = pair === null ? null : pairedOf(graph.tasks.find((t) => t.id === pair.of));

    if (task === undefined || pair === null || review === null) continue;

    return new SweepPairing({
      constellationId: graph.id,
      taskId: pair.of,
      worker: task.id,
      ...stampRound(attempt?.round),
      harness: pair.harness,
      model: pair.model,
      pairs: pairWorkers(graph.tasks, pair.of).length,
      partitioned: partitioned(review),
    });
  }

  return null;
};

/** A pair's Harness, Model and effort, which outrank whatever the Dispatch chose; null otherwise. */
export const pairSelection = (task: Pick<Task, "sweep">): HarnessSelection | null => {
  const pair = pairOf(task);

  return pair === null ? null : selectionOf(pair);
};

/** Two Tasks are workers of one paired Sweeps review Task: they sweep without hearing each other. */
export const sameSweep = (graph: Constellation, a: TaskId, b: TaskId): TaskId | null => {
  const of = (id: TaskId) => pairOf(graph.tasks.find((t) => t.id === id))?.of ?? null;
  const review = of(a);

  return a !== b && review !== null && review === of(b) ? review : null;
};
