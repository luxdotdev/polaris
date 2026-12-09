/**
 * A constellation row's seven-segment bar (Paper H4): done tasks lit, working ones faint, the
 * rest dark, scaled to seven whatever the task count.
 */
import type { SessionState } from "@polaris/protocol";
import type { TaskBar } from "../../constellation/model.ts";

export type Segment = "done" | "working" | "rest";

export const SEGMENTS = 7;

export interface ConstellationProgress {
  readonly done: number;
  readonly working: number;
  readonly total: number;
}

export const sevenSegments = ({
  done,
  working,
  total,
}: ConstellationProgress): ReadonlyArray<Segment> => {
  if (total <= 0) return Array.from({ length: SEGMENTS }, () => "rest");
  const lit = Math.round((Math.min(done, total) / total) * SEGMENTS);

  const faint = Math.min(
    SEGMENTS - lit,
    working > 0 ? Math.max(1, Math.round((working / total) * SEGMENTS)) : 0
  );

  return Array.from({ length: SEGMENTS }, (_, index) =>
    index < lit ? "done" : index < lit + faint ? "working" : "rest"
  );
};

const leadStateText: Record<SessionState, string> = {
  starting: "starting",
  working: "working",
  "needs-you": "needs you",
  idle: "idle",
  dormant: "dormant",
  limited: "at its usage limit",
  failed: "failed",
  archived: "archived",
  "in-terminal": "in the terminal",
};

/** The Lead's actual state, independent of which requests count toward the Needs You badge. */
export const progressLine = (
  progress: ConstellationProgress | null,
  state?: SessionState
): string => {
  const lead = state === undefined ? "lead" : `lead ${leadStateText[state]}`;

  if (progress === null) return lead;
  const tasks = `${progress.done} of ${progress.total} ${progress.total === 1 ? "task" : "tasks"}`;

  return state === undefined ? `${tasks} · ${lead}` : `${lead} · ${tasks}`;
};

/** Home's seven segments light by done and working; review and failed tasks count in the total. */
export const progressOf = (bar: TaskBar): ConstellationProgress => ({
  done: bar.done,
  working: bar.segments.filter((tone) => tone === "working").length,
  total: bar.total,
});
