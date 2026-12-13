/**
 * A session confined by paired-Sweep confinement leads nothing (V-422, V-428, V-429): every
 * Lead command from it gets one fixed refusal, whatever its target. Pure.
 */
import type { ConstellationCommand, SessionId, TaskId, WorkerPlacement } from "@polaris/protocol";
import { Match, Predicate } from "effect";
import type { ConstellationBinding } from "../../engine/constellation.inputs.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { activeAttempt } from "../projections.ts";
import { pairedOf, pairOf } from "./declare.ts";
import { pairingVisibility, sessionChain, type VisibilitySource } from "./visibility.ts";

export interface LeadRefusal {
  readonly code: "E-SWEEP-INDEPENDENT";
  readonly message: string;
  readonly fix: string;
}

/** The one answer: it names no Task, Attempt, review or session, so it reveals none. */
export const CONFINED_LEAD_REFUSAL: LeadRefusal = {
  code: "E-SWEEP-INDEPENDENT",
  message:
    "This session is confined by a running paired Sweeps Round: it leads nothing until that Round settles",
  fix: "Finish your own pair's work and claim it; the user leads the Constellation meanwhile.",
};

/** Whether `command` is the Lead's (or Navigator's, or the user's), not a worker's own report. */
export const isLeadCommand = (command: ConstellationCommand): boolean =>
  Match.valueTags(command, {
    Plan: () => true,
    Dispatch: () => true,
    Review: () => true,
    Answer: () => true,
    LeadAsk: () => true,
    Escalate: () => true,
    Message: () => true,
    SetState: () => true,
    Retarget: () => true,
    Note: () => true,
    Loop: () => true,
    Inspect: () => true,
    WorkerBlock: () => false,
    WorkerClaim: () => false,
    WorkerAsk: () => false,
    WorkerProgress: () => false,
    WorkerPropose: () => false,
    WorkerMessage: () => false,
  });

/**
 * Whether `binding` is confined: a pair of a running Round, or a Subagent under one, by the
 * same chain rule as visibility; an unfollowable chain counts as confined while any Round runs.
 */
export const confinedBinding = (source: VisibilitySource, binding: ConstellationBinding) =>
  binding.kind === "session" && pairingVisibility(source, binding.sessionId).sides.length > 0;

const recordsOf = (source: VisibilitySource) =>
  "sessions" in source ? source.constellations : source;

/**
 * A worker's `logbook_note` on its own Task, the one Note a confined session writes: that Task is
 * its own Attempt's, so the answer tells it nothing it didn't hold.
 */
const ownNote = (
  source: VisibilitySource,
  command: ConstellationCommand,
  binding: ConstellationBinding
) =>
  Predicate.isTagged(command, "Note") &&
  binding.kind === "session" &&
  (recordsOf(source)
    .get(command.constellationId)
    ?.graph.attempts.some(
      (attempt) =>
        attempt.sessionId === binding.sessionId &&
        attempt.taskId === command.taskId &&
        activeAttempt(attempt)
    ) ??
    false);

/**
 * The entry rule of `Constellations.command`: before any preparation, resolve, disk or store
 * read that depends on the target.
 */
export const confinedCommandRefusal = (
  source: VisibilitySource,
  command: ConstellationCommand,
  binding: ConstellationBinding
): LeadRefusal | null =>
  isLeadCommand(command) && !ownNote(source, command, binding) && confinedBinding(source, binding)
    ? CONFINED_LEAD_REFUSAL
    : null;

/**
 * The same rule inside the decider, over the one graph it folds: the commit's own check, so a
 * session made a pair after the entry check still leads nothing.
 */
export const confinedLeadRefusal = (
  record: ConstellationRecord,
  command: ConstellationCommand,
  binding: ConstellationBinding
): LeadRefusal | null =>
  confinedCommandRefusal(new Map([[record.graph.id, record]]), command, binding);

/**
 * A pair Task dispatched onto the Lead's own session, or onto a Subagent under it (`sessions`
 * given): the Lead sees every pair, so its pair would not work alone.
 */
export const leadAsPairRefusal = (
  record: ConstellationRecord,
  command: ConstellationCommand,
  sessions?: VisibilitySource
): LeadRefusal | null => {
  if (!Predicate.isTagged(command, "Dispatch")) return null;
  const { graph } = record;

  const underLead = (sessionId: SessionId) =>
    sessionId === graph.leadSessionId ||
    (sessions !== undefined &&
      "sessions" in sessions &&
      (sessionChain(sessions.sessions, sessionId)?.includes(graph.leadSessionId) ?? false));

  const lead = (placement: WorkerPlacement | null | undefined) =>
    placement != null &&
    Predicate.isTagged(placement, "Existing") &&
    underLead(placement.sessionId);

  const pairTask = (taskId: TaskId) => {
    const task = graph.tasks.find((t) => t.id === taskId);

    return pairOf(task) !== null || pairedOf(task) !== null;
  };

  // An omitted `tasks` decodes as none: every ready Task, each on `defaultWorker`.
  const named: ReadonlyArray<{ readonly taskId: TaskId; readonly worker: WorkerPlacement | null }> =
    command.tasks === undefined || command.tasks.length === 0
      ? graph.tasks.map((task) => ({ taskId: task.id, worker: null }))
      : command.tasks;

  const reused = named.some(
    ({ taskId, worker }) => pairTask(taskId) && lead(worker ?? command.defaultWorker)
  );

  return reused
    ? {
        code: "E-SWEEP-INDEPENDENT",
        message: "The Lead's own session can't sweep as a pair: each pair works alone",
        fix: "Dispatch the pair Task to a new session.",
      }
    : null;
};
