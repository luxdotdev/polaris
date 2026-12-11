/** Which Harness reads the words: the `schedules.timeReader` choice, then Suggested Reply's picks. */
import {
  AUTO_SCHEDULE_TIME_READERS,
  type HostHarnesses,
  type PlanLimit,
  type ScheduleTimeReaderChoice,
} from "@polaris/protocol";
import { atPlanLimit, isInlineHarness, type RunnableFallback } from "../../suggestedReply/rules.ts";

/**
 * The readers to try now, in order. Kept only when an inline runner drives it, its Harness is
 * ready and hasn't reached a Plan Limit; a model is never asked twice.
 */
export const readerCandidates = (
  choice: ScheduleTimeReaderChoice | null,
  report: HostHarnesses,
  limits: ReadonlyArray<PlanLimit> = []
): ReadonlyArray<RunnableFallback> => {
  const found: Array<RunnableFallback> = [];

  for (const { harness, model, effort } of [
    ...(choice === null ? [] : [choice]),
    ...AUTO_SCHEDULE_TIME_READERS,
  ]) {
    const ready = report.harnesses.some((e) => e.harness === harness && e.status === "ready");
    const seen = found.some((f) => f.harness === harness && f.model === model);

    if (isInlineHarness(harness) && ready && !seen && !atPlanLimit(harness, limits))
      found.push({ harness, model, effort });
  }

  return found;
};
