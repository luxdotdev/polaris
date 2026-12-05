/**
 * Loops in the Task projections, as the Daemon's `projections.ts` reads them (ADR 0122): an
 * Attempt from another Round of a running Loop no longer settles its Task, and a Loop's own
 * state follows its status.
 */
import type { TaskId, TaskState } from "@polaris/protocol";
import { Match } from "effect";
import type { AttemptData, ConstellationData, LoopData, TaskData } from "../types.ts";

/** The Loop statuses whose Round still counts: an ended Loop reads as a plain parent. */
const COUNTING: ReadonlySet<LoopData["status"]> = new Set([
  "running",
  "exited",
  "capped",
  "unchecked",
]);

export interface LoopLookup {
  /** The Loop `taskId` declares, unless it ended. */
  readonly counting: (taskId: TaskId) => LoopData | undefined;
  /** The Attempt that settles `task` now: none when it is from another Round of its Loop. */
  readonly settling: (task: TaskData, attempt: AttemptData | null) => AttemptData | null;
}

export const loopLookup = (
  c: ConstellationData,
  byId: ReadonlyMap<TaskId, TaskData>
): LoopLookup => {
  const loops = new Map(
    (c.loops ?? []).filter((l) => COUNTING.has(l.status)).map((l) => [l.taskId, l])
  );

  const enclosing = (task: TaskData) => {
    const seen = new Set<TaskId>();

    for (let at = task.parent; at != null && !seen.has(at); at = byId.get(at)?.parent ?? null) {
      seen.add(at);
      const loop = loops.get(at);

      if (loop !== undefined) return loop;
    }

    return undefined;
  };

  return {
    counting: (taskId) => loops.get(taskId),
    settling: (task, attempt) => {
      if (attempt === null || loops.size === 0 || task.round != null) return attempt;
      const loop = enclosing(task);

      return loop === undefined || attempt.round === loop.round ? attempt : null;
    },
  };
};

/** A Loop's own state: done once exited, blocked while stopped, else its Round's roll-up. */
export const loopState = (status: LoopData["status"], rolled: TaskState): TaskState =>
  Match.value(status).pipe(
    Match.when("exited", (): TaskState => "done"),
    Match.whenOr("capped", "unchecked", (): TaskState => "blocked"),
    // A complete Round waits on the Daemon's check: the Loop is not done until it exits.
    Match.when("running", (): TaskState => (rolled === "done" ? "working" : rolled)),
    Match.when("ended", () => rolled),
    Match.exhaustive
  );
