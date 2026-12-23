/** Daybreak on a Schedule's new sessions (ADR 0147): what a firing would refuse is refused on save. */
import { NotGranted, type ScheduleTarget } from "@polaris/protocol";
import { Predicate, Result } from "effect";
import { sessionPick } from "../engine/session.model.ts";

/** Why each firing of `target` would be refused: Daybreak Red, or Daybreak outside Codex. */
export const daybreakTargetRefusal = (target: ScheduleTarget, what: string): NotGranted | null => {
  if (!Predicate.isTagged(target, "NewSession")) return null;
  const { harness, model, daybreak } = target.start;
  const pick = sessionPick(harness, model, daybreak);

  return Result.isFailure(pick)
    ? new NotGranted({ what, needed: null, reason: pick.failure })
    : null;
};
