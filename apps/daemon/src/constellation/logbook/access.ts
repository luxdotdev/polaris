/** Who writes to and reads a Task's Logbook (ADR 0119). Pure: the fold and a binding in, an answer out. */
import type { LogbookNoteAuthor, TaskId } from "@polaris/protocol";
import type { ConstellationBinding } from "../../engine/constellation.inputs.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import type { ReadModel } from "../../store/model.ts";
import { effectiveDeps } from "../parents.ts";
import { activeAttempt, latestAttempt } from "../projections.ts";
import { pairingVisibility } from "../sweeps/index.ts";

/** The session working a Task now: its latest Attempt's, while that Attempt is active. */
const workerOf = (record: ConstellationRecord, taskId: TaskId) => {
  const attempt = latestAttempt(record.graph, taskId);

  return attempt !== undefined && activeAttempt(attempt) ? attempt.sessionId : null;
};

/** The role a binding writes a Task's Logbook as, or null when it may not write. */
export const logbookWriter = (
  binding: ConstellationBinding,
  record: ConstellationRecord,
  taskId: TaskId
): LogbookNoteAuthor | null => {
  if (binding.kind === "user") return "you";

  if (binding.sessionId === record.graph.leadSessionId) return "lead";

  return workerOf(record, taskId) === binding.sessionId ? "worker" : null;
};

const logbookVisibility = (
  binding: Extract<ConstellationBinding, { readonly kind: "session" }>,
  record: ConstellationRecord,
  sessions?: ReadModel["sessions"]
) => {
  const constellations = new Map([[record.graph.id, record]]);

  return pairingVisibility(
    sessions === undefined ? constellations : { constellations, sessions },
    binding.sessionId
  );
};

/** A sibling pair's Logbook is its work: no dependency opens it while their review Task runs. */
const siblingPair = (
  binding: ConstellationBinding,
  record: ConstellationRecord,
  taskId: TaskId,
  sessions?: ReadModel["sessions"]
) =>
  binding.kind === "session" &&
  logbookVisibility(binding, record, sessions).hidesTask(record.graph.id, taskId);

/** The Lead and the user read every Task's Logbook, unless confined by running paired Sweeps. */
export const readsEveryLogbook = (
  binding: ConstellationBinding,
  record: ConstellationRecord,
  sessions?: ReadModel["sessions"]
) =>
  binding.kind === "user" ||
  (binding.sessionId === record.graph.leadSessionId &&
    !record.graph.tasks.some((task) => siblingPair(binding, record, task.id, sessions)));

/** A Task's writers read it, and so does the worker of each Task that depends on it. */
export const canReadLogbook = (
  binding: ConstellationBinding,
  record: ConstellationRecord,
  taskId: TaskId,
  sessions?: ReadModel["sessions"]
): boolean =>
  !siblingPair(binding, record, taskId, sessions) &&
  (logbookWriter(binding, record, taskId) !== null ||
    (binding.kind === "session" &&
      record.graph.tasks.some(
        (task) =>
          !task.canceled &&
          workerOf(record, task.id) === binding.sessionId &&
          effectiveDeps(record.graph.tasks, task.id).includes(taskId)
      )));
