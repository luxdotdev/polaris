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

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/** `mcp:<uuid>`: the shape remote delegation and the Desktop App's id parsing read. */
const WINDOW = new RegExp(`^mcp:${UUID}$`);

/**
 * An id that names one MCP tool call and its retries within the retry window, not a request
 * for good: a Dispatch under it holds only while its Tasks' Attempts stand (ENG-1224).
 */
export const windowCommandId = (uuid: string): CommandId => CommandId.make(`mcp:${uuid}`);

/** A window id's id for a later generation: the same `mcp:<uuid>` shape, derived so retries agree. */
const generation = (commandId: CommandId, ended: number): CommandId => {
  const hex = new Bun.CryptoHasher("sha256").update(`${commandId}:ended-${ended}`).digest("hex");

  return windowCommandId(
    [
      hex.slice(0, 8),
      hex.slice(8, 12),
      `5${hex.slice(13, 16)}`,
      `8${hex.slice(17, 20)}`,
      hex.slice(20, 32),
    ].join("-")
  );
};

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
 * The id a Dispatch commits under. A window id is re-derived from how many of its Tasks'
 * Attempts have ended, so a retry lands on its receipt and the same call a Round later acts; any other
 * id (an explicit `requestId`, the Desktop App's) stays as given and acts once.
 */
export const dispatchCommandId = (
  graph: Constellation | undefined,
  commandId: CommandId,
  command: ConstellationCommand
): CommandId => {
  if (graph === undefined || !WINDOW.test(commandId) || !Predicate.isTagged(command, "Dispatch"))
    return commandId;

  const tasks = counted(
    graph,
    command.tasks.map((t) => t.taskId)
  );

  const ended = graph.attempts.filter(
    (a) => (tasks.size === 0 || tasks.has(a.taskId)) && !LIVE.has(a.state)
  ).length;

  return ended === 0 ? commandId : generation(commandId, ended);
};
