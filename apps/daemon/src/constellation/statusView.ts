import type { LeadNames, ListedDismissal } from "./loop/format.ts";
import {
  Constellation,
  type ConstellationId,
  ConstellationResult,
  type ConstellationEvent,
  type Loop,
  type SessionId,
  type TaskId,
} from "@polaris/protocol";
import type { ConstellationRecord } from "../store/constellation.ts";
import { graphData } from "./data.ts";
import { childTasks } from "./parents.ts";
import { projectTask } from "./projections.ts";
import type { WorkerText } from "./statusPrivacy.ts";

/** What a status read covers (ENG-281): changes since a revision, one Task's subtree, open Tasks only. */
export interface StatusView {
  readonly since?: number;
  readonly task?: TaskId;
  readonly openOnly?: boolean;
  /** Set by the service for a pair's worker of running paired Sweeps, never by the caller. */
  readonly held?: StatusHeld;
  /** The reading session, set by the service: a worker's Next line names its own steps. */
  readonly reader?: SessionId | undefined;
  /** Internal metadata lookups do not copy Worker prose to the caller. */
  readonly metadataOnly?: boolean;
  /** Set by the service for the authenticated reader. */
  readonly workerText?: WorkerText | undefined;
  /** Set by the service once the Constellation completed: its Lead's dismissals (ADR 0146). */
  readonly leadDismissed?: ReadonlyArray<ListedDismissal> | undefined;
  /** Set by the service: the Host's Constellations, to name another whose Lead dismissed a record. */
  readonly constellations?: ReadonlyMap<ConstellationId, ConstellationRecord> | undefined;
}

/** Whose names this view's reader may have (`leadConstellation`). */
export const leadNamesOf = (view: StatusView): LeadNames | undefined =>
  view.constellations === undefined
    ? undefined
    : { constellations: view.constellations, allow: view.workerText };

/** What a status read keeps from its reader (`pairingVisibility`, ENG-1102). */
export interface StatusHeld {
  /** Its sibling pairs' worker Tasks: listed with their state, nothing of their work. */
  readonly tasks: ReadonlySet<TaskId>;
  /** A review Task it is a pair of: what the pairs agree on is not its to read. */
  readonly agreement: (review: TaskId) => boolean;
  /** Its readings are held too (ENG-1089); absent when the read holds no Loop's. */
  readonly readings?: (loop: Pick<Loop, "until">) => boolean;
}

export interface StatusScope {
  /** In the requested subtree: its events, questions, proposals and review state. */
  readonly inScope: (id: TaskId) => boolean;
  /** Listed in the tree: in scope, and open or a parent of an open Task when openOnly. */
  readonly shown: (id: TaskId) => boolean;
}

const subtree = (record: ConstellationRecord, id: TaskId): ReadonlyArray<TaskId> => [
  id,
  ...childTasks(record.graph.tasks, id).flatMap((child) => subtree(record, child.id)),
];

/** Null when the view filters nothing. */
export const statusScope = (record: ConstellationRecord, view: StatusView): StatusScope | null => {
  if (view.task === undefined && view.openOnly !== true) return null;

  const { tasks } = record.graph;

  const scope = new Set(
    view.task === undefined ? tasks.map((t) => t.id) : subtree(record, view.task)
  );

  const inScope = (id: TaskId) => scope.has(id);

  if (view.openOnly !== true) return { inScope, shown: inScope };

  const closed = new Set(
    tasks
      .filter((t) => t.canceled || ["done", "canceled"].includes(projectTask(record, t).state))
      .map((t) => t.id)
  );

  const open = (id: TaskId): boolean =>
    !closed.has(id) || childTasks(tasks, id).some((child) => open(child.id));

  return { inScope, shown: (id) => scope.has(id) && open(id) };
};

const attemptTask = (record: ConstellationRecord, attemptId: string) =>
  record.graph.attempts.find((a) => a.id === attemptId)?.taskId ?? null;

/** The Task an event is about, for `since` lines; null for Constellation-wide events. */
export const eventTask = (record: ConstellationRecord, e: ConstellationEvent): TaskId | null => {
  if ("taskId" in e) return e.taskId;

  if ("attempt" in e) return e.attempt.taskId;

  if ("attemptId" in e) return attemptTask(record, e.attemptId);

  if ("by" in e && "proposalId" in e) return attemptTask(record, e.by);

  if ("task" in e) return e.task.id;

  if ("from" in e && "to" in e && "text" in e) return attemptTask(record, e.from);

  return null;
};

/** The JSON a filtered status returns: shown Tasks with their Attempts, questions and projections. */
export const scopedResult = (
  record: ConstellationRecord,
  result: ConstellationResult,
  scope: StatusScope | null
): ConstellationResult => {
  const graph = result.constellation;

  if (scope === null || graph === null) return result;

  const inScope = (attemptId: string) => {
    const task = attemptTask(record, attemptId);

    return task !== null && scope.inScope(task);
  };

  return new ConstellationResult({
    summary: result.summary,
    next: result.next,
    revision: result.revision,
    sequence: result.sequence,
    leaderless: result.leaderless,
    constellation: new Constellation({
      ...graphData(graph),
      tasks: graph.tasks.filter((t) => scope.shown(t.id)),
      attempts: graph.attempts.filter((a) => scope.shown(a.taskId)),
      openQuestions: graph.openQuestions.filter((q) => inScope(q.attemptId)),
    }),
    projections: result.projections.filter((p) => scope.shown(p.taskId)),
    proposals: result.proposals.filter((p) => inScope(p.by)),
  });
};

/** The result with its summary (and, given one, its next step) restated as the call's outcome. */
export const restated = (result: ConstellationResult, summary: string, next = result.next) =>
  new ConstellationResult({
    summary,
    next,
    revision: result.revision,
    sequence: result.sequence,
    leaderless: result.leaderless,
    constellation: result.constellation,
    projections: result.projections,
    proposals: result.proposals,
  });
