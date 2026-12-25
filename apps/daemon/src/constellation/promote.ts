import { ConstellationEvent } from "@polaris/protocol";
import type { GraphDecision } from "./decision.ts";
import { effectiveDeps } from "./parents.ts";
import { accepted } from "./projections.ts";

/** Promote every Gate whose dependencies are all accepted and that was not promoted before. */
export const promote = (d: GraphDecision) => {
  if (d.record.graph.state === "paused") return;

  for (const task of d.record.graph.tasks) {
    if (
      task.kind === "gate" &&
      !task.canceled &&
      !d.record.promoted.has(task.id) &&
      effectiveDeps(d.record.graph.tasks, task.id).every((id) => accepted(d.record.graph, id))
    )
      d.emit(
        ConstellationEvent.cases.GatePromoted.make({
          ...d.fields(),
          taskId: task.id,
          taskRevision: task.revision + 1,
        })
      );
  }
};
