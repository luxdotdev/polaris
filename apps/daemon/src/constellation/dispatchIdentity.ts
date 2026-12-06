import {
  type AttemptState,
  CommandId,
  type Constellation,
  type ConstellationCommand,
} from "@polaris/protocol";
import { Predicate } from "effect";

const LIVE: ReadonlySet<AttemptState> = new Set(["working", "blocked", "review"]);

/**
 * The id a Dispatch commits under: the caller's id, suffixed by how many of its Tasks' Attempts
 * have ended. A retry still lands on its receipt and placement; the same call a Round later acts.
 */
export const dispatchCommandId = (
  graph: Constellation | undefined,
  commandId: CommandId,
  command: ConstellationCommand
): CommandId => {
  if (graph === undefined || !Predicate.isTagged(command, "Dispatch")) return commandId;
  const named = new Set(command.tasks.map((t) => t.taskId));

  const ended = graph.attempts.filter(
    (a) => (named.size === 0 || named.has(a.taskId)) && !LIVE.has(a.state)
  ).length;

  return ended === 0 ? commandId : CommandId.make(`${commandId}:ended-${ended}`);
};
