import type { Attempt, Constellation, SessionId, TaskDefinition, TaskId } from "@polaris/protocol";
import type { ConstellationRecord } from "../store/constellation.ts";

export type TextSources = ReadonlyArray<SessionId> | undefined;

export const localWorkerSources = (
  graph: Constellation,
  attempt: Attempt | undefined
): TextSources =>
  attempt === undefined ? undefined : attempt.hostId === graph.hostId ? [attempt.sessionId] : [];

/** Only the strings still in the Task's description are retained; identical text keeps its author on edit. */
export type TaskSources = ReadonlyMap<TaskId, ReadonlyMap<string, TextSources>>;

const description = (task: TaskDefinition) => [
  task.title,
  task.brief,
  ...task.criteria,
  ...task.area,
  ...(task.group === null ? [] : [task.group]),
];

export const combinedSources = (sources: ReadonlyArray<TextSources>): TextSources =>
  sources.some((ids) => ids === undefined)
    ? undefined
    : [...new Set(sources.flatMap((ids) => ids ?? []))];

export const updatedTaskSources = (
  current: TaskSources,
  task: TaskDefinition,
  author: TextSources
): TaskSources => {
  const previous = current.get(task.id);
  const next = new Map<string, TextSources>();

  for (const text of description(task))
    next.set(text, previous?.has(text) ? previous.get(text) : author);

  return new Map(current).set(task.id, next);
};

/** Old plan events did not record user vs Lead; only the event-time Lead was a possible local author. */
export const planSources = (graph: Constellation, by: "lead" | "user" | undefined) =>
  by === "user" ? [] : [graph.leadSessionId];

export const initialTaskSources = (graph: Constellation): TaskSources =>
  new Map(
    graph.tasks.map((task) => [
      task.id,
      new Map(description(task).map((text) => [text, [graph.leadSessionId]])),
    ])
  );

export const proposalSources = (record: ConstellationRecord, proposalId: string) => {
  const by = record.proposals.get(proposalId)?.by;

  return localWorkerSources(
    record.graph,
    record.graph.attempts.find((a) => a.id === by)
  );
};
