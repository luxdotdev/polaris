import {
  CommandId,
  ConstellationCommand,
  type ConstellationFinding,
  type ConstellationRejected,
  ReviewAction,
  WorkerPlacement,
} from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import type { ReadModel } from "../store/model.ts";
import { frameLine } from "./delivery/framing.ts";
import { currentBranch, ownLeadPath } from "./leadCheckout.ts";

export const MERGE_CONFLICT = "E-MERGE-CONFLICT";

/** The conflict finding an Accept's merge refused with, if that is why it refused. */
export const mergeConflictOf = (
  command: ConstellationCommand,
  rejection: ConstellationRejected
): ConstellationFinding | undefined =>
  Predicate.isTagged(command, "Review") && Predicate.isTagged(command.action, "Accept")
    ? rejection.findings.find((finding) => finding.code === MERGE_CONFLICT)
    : undefined;

/** The conflict's code and message as one row; merged file text never breaks the line. */
const conflictRow = (conflict: ConstellationFinding) =>
  `${frameLine(conflict.code)}: ${frameLine(conflict.message)}`;

/** The branch an Accept merges into: the recorded lead branch, else the Lead checkout's own. */
const mergeBase = (model: ReadModel, command: ConstellationCommand) =>
  Effect.promise(async () => {
    const graph = model.constellations.get(command.constellationId)?.graph;

    if (graph === undefined) return null;

    if (graph.leadBranch !== undefined) return graph.leadBranch;

    const path = await ownLeadPath(graph, model.sessions.get(graph.leadSessionId)?.session.cwd);

    return path === undefined ? null : await currentBranch(path).catch(() => null);
  });

/**
 * The SendBack that replaces an Accept whose merge conflicted (ENG-1149): the same worker
 * session merges the base first; the reason carries the conflict's code. Null when it can't.
 */
export const conflictSendBack = Effect.fnUntraced(function* (
  model: ReadModel,
  command: ConstellationCommand,
  commandId: CommandId,
  conflict: ConstellationFinding
) {
  if (!Predicate.isTagged(command, "Review")) return null;

  const attempt = model.constellations
    .get(command.constellationId)
    ?.graph.attempts.find((a) => a.id === command.attemptId);

  const base = yield* mergeBase(model, command);

  if (attempt === undefined || base === null) return null;

  return {
    commandId: CommandId.make(`${commandId}:merge-conflict`),
    taskId: attempt.taskId,
    base,
    command: ConstellationCommand.cases.Review.make({
      constellationId: command.constellationId,
      attemptId: command.attemptId,
      revision: command.revision,
      action: ReviewAction.cases.SendBack.make({
        reason: `${conflictRow(conflict)}.`,
        worker: WorkerPlacement.cases.Existing.make({ sessionId: attempt.sessionId }),
        mergeConflictBase: base,
      }),
    }),
  };
});

/** What the reviewer reads instead of the refusal, once the send-back committed. */
export const conflictNote = (taskId: string, base: string, conflict: ConstellationFinding) =>
  `${conflictRow(conflict)}. Polaris sent ${frameLine(taskId)} back to its worker to merge ${frameLine(base)} first and claim again.`;
