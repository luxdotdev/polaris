/** Which Harness reads the words: the `schedules.timeReader` choice, then Suggested Reply's picks. */
import {
  AUTO_SCHEDULE_TIME_READERS,
  type HostHarnesses,
  type PlanLimit,
  type ScheduleTimeReaderChoice,
} from "@polaris/protocol";
import {
  asked,
  atPlanLimit,
  runnableOf,
  type RunnableFallback,
} from "../../suggestedReply/rules.ts";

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

  for (const pick of [...(choice === null ? [] : [choice]), ...AUTO_SCHEDULE_TIME_READERS]) {
    const next = runnableOf(pick, report);

    if (next !== null && !asked(found, next) && !atPlanLimit(next.harness, limits))
      found.push(next);
  }

  return found;
};
