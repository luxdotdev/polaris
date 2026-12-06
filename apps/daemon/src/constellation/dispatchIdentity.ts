import {
  type AttemptState,
  CommandId,
  type Constellation,
  type ConstellationCommand,
  type TaskId,
} from "@polaris/protocol";
import { Predicate } from "effect";
import { pairedOf, pairWorkers } from "./sweeps/index.ts";

const LIVE: ReadonlySet<AttemptState> = new Set(["working", "blocked", "review"]);

const WINDOW = "mcp:window:";

/**
 * An id that names one MCP tool call and its retries within the retry window, not a request
 * for good: a Dispatch under it holds only while its Tasks' Attempts stand (ENG-1224).
 */
export const windowCommandId = (call: string): CommandId => CommandId.make(`${WINDOW}${call}`);

/** The named Tasks, and the worker Tasks each paired review Task among them dispatches. */
const counted = (graph: Constellation, named: ReadonlyArray<TaskId>): ReadonlySet<TaskId> =>
  new Set(
    named.flatMap((id) => [
      id,
      ...(pairedOf(graph.tasks.find((t) => t.id === id)) === null
        ? []
        : pairWorkers(graph.tasks, id).map((w) => w.id)),
    ])
  );

/**
 * The id a Dispatch commits under. A window id is suffixed by how many of its Tasks' Attempts
 * have ended, so a retry lands on its receipt and the same call a Round later acts; any other
 * id (an explicit `requestId`, the Desktop App's) stays as given and acts once.
 */
export const dispatchCommandId = (
  graph: Constellation | undefined,
  commandId: CommandId,
  command: ConstellationCommand
): CommandId => {
  if (
    graph === undefined ||
    !commandId.startsWith(WINDOW) ||
    !Predicate.isTagged(command, "Dispatch")
  )
    return commandId;

  const tasks = counted(
    graph,
    command.tasks.map((t) => t.taskId)
  );

  const ended = graph.attempts.filter(
    (a) => (tasks.size === 0 || tasks.has(a.taskId)) && !LIVE.has(a.state)
  ).length;

  return ended === 0 ? commandId : CommandId.make(`${commandId}:ended-${ended}`);
};
