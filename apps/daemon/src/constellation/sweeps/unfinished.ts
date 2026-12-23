/** A pair's Sweep left running: what refuses its Claim, and what closes it at the end (ENG-1104). */
import {
  type Constellation,
  DomainEvent,
  type Sweep,
  SweepCoverage,
  type TaskId,
} from "@polaris/protocol";
import {
  type ConstellationRecord,
  foldConstellation,
  graphEvent,
} from "../../store/constellation.ts";
import type { VulnerabilityBooks } from "../../store/vulnerabilities.ts";
import { runningRounds } from "./visibility.ts";

const ABANDONED = "everything: the Sweep was closed unfinished when its session's Attempt ended";

/** `sweep` ended for a session that no longer works it: nothing it covered is known. */
export const closedUnfinished = (sweep: Sweep) =>
  DomainEvent.cases.SweepFinished.make({
    workspaceId: sweep.workspaceId,
    sweepId: sweep.id,
    coverage: new SweepCoverage({ clean: [], notChecked: [ABANDONED] }),
    noLongerFound: [],
  });

/** The Sweeps still running that the graph's pairs started. */
const runningIn = (
  books: VulnerabilityBooks | undefined,
  graph: Pick<Constellation, "id" | "workspaceId">
) =>
  [...(books?.get(graph.workspaceId)?.sweeps.values() ?? [])].filter(
    (sweep) => sweep.endedAt === null && sweep.pairing?.constellationId === graph.id
  );

/** The running Sweep `attemptId`'s own session started for its pair's worker Task, if any. */
export const claimantSweep = (
  books: VulnerabilityBooks | undefined,
  graph: Constellation,
  attemptId: string
): Sweep | undefined => {
  const attempt = graph.attempts.find((a) => a.id === attemptId);

  return attempt === undefined
    ? undefined
    : runningIn(books, graph).find(
        (sweep) => sweep.sessionId === attempt.sessionId && sweep.pairing?.worker === attempt.taskId
      );
};

const canceled = (graph: Constellation, id: TaskId) =>
  graph.tasks.find((task) => task.id === id)?.canceled === true;

/**
 * Finishes, for the commit of `events`, each pair's running Sweep nobody can finish now: its
 * worker Task is canceled, or its review Task no longer runs. A lost pair's stays until then,
 * since the Task may be taken over.
 */
export const closeUnfinished = (
  books: VulnerabilityBooks | undefined,
  record: ConstellationRecord | undefined,
  events: ReadonlyArray<DomainEvent>,
  at: string
): ReadonlyArray<DomainEvent> => {
  if (record === undefined) return [];
  const left = runningIn(books, record.graph);

  if (left.length === 0) return [];

  const after = events.reduce<ConstellationRecord>((next, event) => {
    const graph = graphEvent(event);

    return graph?.constellationId === record.graph.id
      ? (foldConstellation(next, graph, at) ?? next)
      : next;
  }, record);

  const rounds = runningRounds(new Map([[after.graph.id, after]]));

  return left
    .filter(
      (sweep) =>
        !rounds.sweep(sweep) ||
        (sweep.pairing != null && canceled(after.graph, sweep.pairing.worker))
    )
    .map(closedUnfinished);
};
