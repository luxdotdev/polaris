/** Which paired Sweeps a session's Sweep belongs to, and what a pair's worker may run on. */
import {
  type HarnessSelection,
  type Constellation,
  SweepPairing,
  type Task,
  type TaskId,
} from "@polaris/protocol";
import { Struct } from "effect";
import { pairedOf, pairOf, partitioned, selectionOf } from "./declare.ts";
import { pairWorkers } from "./dispatch.ts";

/** Stamp a pair's worker Task with the review's open Round, not an Attempt's Round. */
export const sweepPairingOf = (
  graph: Constellation,
  worker: TaskId,
  round: number | null
): SweepPairing | null => {
  const pair = pairOf(graph.tasks.find((task) => task.id === worker));
  const review = pair === null ? null : pairedOf(graph.tasks.find((task) => task.id === pair.of));

  if (pair === null || review === null) return null;

  const placement = {
    constellationId: graph.id,
    taskId: pair.of,
    worker,
    harness: pair.harness,
    model: pair.model,
    ...Struct.pick(pair, ["daybreak"]),
    pairs: pairWorkers(graph.tasks, pair.of).length,
    partitioned: partitioned(review),
  };

  return new SweepPairing(round === null ? placement : { ...placement, round });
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
