import {
  type Constellation,
  type ConstellationEvent,
  LoopReading,
  type NotificationItem,
  type TaskDefinition,
  type TaskId,
} from "@polaris/protocol";
import { Match } from "effect";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { combinedSources, planSources, proposalSources, type TextSources } from "../taskSources.ts";
import { loopOf } from "./model.ts";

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
  item: Extract<NotificationItem, { _tag: "Loop" }>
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

  return combinedSources(quoted.map((command) => commands?.get(command)));
};
