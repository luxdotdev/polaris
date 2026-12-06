import type { Constellation, Task, TaskId } from "@polaris/protocol";
import { Predicate } from "effect";
import type { GraphDecision } from "./decision.ts";
import { childTasks, effectiveDeps } from "./parents.ts";
import { accepted, latestAttempt } from "./projections.ts";

/**
 * The final Task (ENG-1226): one Task per Constellation that waits on every other Task, the
 * ones added later too (`effectiveDeps`), and whose acceptance completes the Constellation.
 */
export const finalTask = (tasks: ReadonlyArray<Task>) =>
  tasks.find((task) => task.final && !task.canceled);

/** What the final Task still waits on: its dependencies not yet accepted. */
export const finalOpen = (graph: Constellation, task: Task): ReadonlyArray<TaskId> =>
  task.final ? effectiveDeps(graph.tasks, task.id).filter((id) => !accepted(graph, id)) : [];

const listed = (ids: ReadonlyArray<TaskId>) =>
  ids.length <= 8 ? ids.join(", ") : `${ids.slice(0, 8).join(", ")} and ${ids.length - 8} more`;

/** Refuse starting or accepting the final Task while another Task is open (`E-FINAL-WAITING`). */
export const refuseFinalWaiting = (
  d: Pick<GraphDecision, "record" | "reject">,
  task: Task,
  verb: "dispatched" | "accepted"
) => {
  const open = finalOpen(d.record.graph, task);

  if (open.length > 0)
    d.reject(
      "E-FINAL-WAITING",
      `${task.id} is the final Task and can't be ${verb} while ${listed(open)} ${open.length === 1 ? "is" : "are"} not accepted`,
      `Accept ${listed(open)} first, or cancel what is no longer needed; accepting ${task.id} completes the Constellation.`
    );
};

const refuseSecondFinal = (d: GraphDecision, finals: ReadonlyArray<Task>) => {
  const existing = finals.find((task) => finalTask(d.record.graph.tasks)?.id === task.id);
  const kept = existing ?? finals[0];

  if (finals.length < 2 || kept === undefined) return;
  const others = finals.flatMap((task) => (task.id === kept.id ? [] : [task.id]));

  d.reject(
    "E-FINAL-EXISTS",
    `${kept.id} is already the final Task; a Constellation has one`,
    existing === undefined
      ? `Mark only one of ${finals.map((task) => task.id).join(", ")} final.`
      : `Leave final off ${others.join(", ")}, or edit ${kept.id} with final: false in the same batch.`
  );
};

const refuseMisplacedFinal = (d: GraphDecision, tasks: ReadonlyArray<Task>, task: Task) => {
  if (task.parent !== null)
    d.reject(
      "E-FINAL-PARENT",
      `Final Task ${task.id} can't sit under parent ${task.parent}`,
      `Remove parent from ${task.id}: the final Task waits on every other Task itself.`
    );

  if (childTasks(tasks, task.id).some((child) => !child.canceled))
    d.reject(
      "E-FINAL-PARENT",
      `Final Task ${task.id} can't be a parent`,
      `Mark a Task without children final, or move ${task.id}'s children out.`
    );

  for (const other of tasks)
    if (!other.canceled && other.id !== task.id && other.deps.includes(task.id))
      d.reject(
        "E-FINAL-DEPENDENT",
        `${other.id} depends on the final Task ${task.id}`,
        `Remove ${task.id} from ${other.id}'s dependencies: the final Task runs last.`
      );

  const before = d.record.graph.tasks.find((t) => t.id === task.id);

  if (before?.final !== true && latestAttempt(d.record.graph, task.id)?.state === "accepted")
    d.reject(
      "E-FINAL-ACCEPTED",
      `${task.id} is already accepted, so marking it final would end nothing`,
      "Add a new final Task, or complete the Constellation with set_state { action: { _tag: Complete } }."
    );
};

/** At most one final Task, top-level, with no children and nothing depending on it. */
export const validateFinal = (d: GraphDecision, tasks: ReadonlyArray<Task>) => {
  const finals = tasks.filter((task) => task.final && !task.canceled);

  refuseSecondFinal(d, finals);

  for (const task of finals) refuseMisplacedFinal(d, tasks, task);
};

/** Whether this decision accepted the final Task, so the Constellation completes with it. */
export const finalAccepted = (d: GraphDecision) => {
  const task = finalTask(d.record.graph.tasks);

  if (task === undefined || !accepted(d.record.graph, task.id)) return false;

  return d.events.some(
    (event) =>
      Predicate.isTagged(event, "AttemptAccepted") &&
      d.record.graph.attempts.find((attempt) => attempt.id === event.attemptId)?.taskId === task.id
  );
};
