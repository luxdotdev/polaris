import {
  type Attempt,
  type Constellation,
  type ConstellationId,
  type ConstellationEvent,
  LoopReading,
  type NotificationItem,
  type SessionId,
  type TaskDefinition,
  type TaskId,
  TaskSweep,
} from "@polaris/protocol";
import { Match } from "effect";
import type { ConstellationRecord } from "../store/constellation.ts";
import { loopOf } from "./loop/model.ts";

export type TextSources = ReadonlyArray<SessionId> | undefined;

export const localWorkerSources = (
  graph: Constellation,
  attempt: Attempt | undefined
): TextSources =>
  attempt === undefined ? undefined : attempt.hostId === graph.hostId ? [attempt.sessionId] : [];

/** Only the strings still in the Task's description are retained; identical text keeps its author on edit. */
export type TaskSources = ReadonlyMap<TaskId, ReadonlyMap<string, TextSources>>;

/** A review Task's scope, and each pair's part of it. */
const sweepScopes = (sweep: TaskSweep | null) =>
  sweep === null
    ? []
    : TaskSweep.match(sweep, {
        Paired: ({ scope, pairs }) => [
          scope,
          ...pairs.flatMap((pair) => (pair.scope === undefined ? [] : [pair.scope])),
        ],
        Pair: ({ scope }) => [scope],
      });

const description = (task: TaskDefinition) => [
  task.title,
  task.brief,
  ...task.criteria,
  ...task.area,
  ...(task.group === null ? [] : [task.group]),
  ...sweepScopes(task.sweep),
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

/** Who wrote a Loop's prose: every exit command it has had, since old readings keep theirs. */
export interface LoopSources {
  readonly commands: ReadonlyMap<string, TextSources>;
  /** The author of its hand-up or end reason; a Loop holds one of them at a time. */
  readonly reason: TextSources;
}

type LoopSourceMap = ReadonlyMap<TaskId, LoopSources>;

const withCommand = (
  current: LoopSourceMap,
  task: TaskDefinition,
  author: TextSources
): LoopSourceMap => {
  const until = task.loop?.until;

  if (until === undefined || !("command" in until)) return current;
  const loop = current.get(task.id) ?? { commands: new Map(), reason: undefined };

  return loop.commands.has(until.command)
    ? current
    : new Map(current).set(task.id, {
        ...loop,
        commands: new Map(loop.commands).set(until.command, author),
      });
};

const withReason = (current: LoopSourceMap, id: TaskId, reason: TextSources): LoopSourceMap =>
  new Map(current).set(id, { commands: current.get(id)?.commands ?? new Map(), reason });

export const initialLoopSources = (graph: Constellation): LoopSourceMap =>
  graph.tasks.reduce<LoopSourceMap>(
    (sources, task) => withCommand(sources, task, [graph.leadSessionId]),
    new Map()
  );

/** The sources after `event`, attributed against the record just before it. */
export const foldLoopSources = (
  record: ConstellationRecord,
  event: ConstellationEvent
): LoopSourceMap => {
  const { loopSources: current, graph } = record;

  return Match.value(event).pipe(
    Match.tag("TaskDeclared", "TaskEdited", (e) =>
      withCommand(current, e.task, planSources(graph, e.by))
    ),
    Match.tag("ProposalAccepted", (e) =>
      withCommand(current, e.task, proposalSources(record, e.proposalId))
    ),
    Match.tag("LoopEnded", (e) => withReason(current, e.taskId, planSources(graph, e.by))),
    Match.tag("LoopHandedUp", (e) => withReason(current, e.taskId, [graph.leadSessionId])),
    Match.orElse(() => current)
  );
};

/** The authors of the commands a Loop's Lead update quotes: its condition and two readings. */
export const loopNotificationSources = (
  record: ConstellationRecord,
  item: Extract<NotificationItem, { _tag: "Loop" }>,
  constellations?: ReadonlyMap<ConstellationId, ConstellationRecord>
): TextSources => {
  const loop = loopOf(record.graph, item.taskId);

  if (loop === undefined) return [];
  const commands = record.loopSources.get(item.taskId)?.commands;

  const read = loop.rounds.flatMap(({ round, reading }) =>
    (round === item.round || round === item.round - 1) &&
    reading !== null &&
    LoopReading.guards.Command(reading)
      ? [reading.command]
      : []
  );

  const quoted = "command" in loop.until ? [loop.until.command, ...read] : read;

  // An exit line names each other Constellation whose Lead dismissed a record.
  const reading = loop.rounds.find((r) => r.round === item.round)?.reading;

  const named =
    item.outcome === "exited" && reading != null && LoopReading.guards.Count(reading)
      ? (reading.leadDismissed ?? []).flatMap(({ by }) => {
          const other = by === undefined ? undefined : constellations?.get(by);

          return other === undefined ? [] : [other.nameSources];
        })
      : [];

  return combinedSources([...quoted.map((command) => commands?.get(command)), ...named]);
};
