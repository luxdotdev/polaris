/** When the Daemon writes a fallback Suggested Reply (ADR 0106), and with which Harness. */
import {
  AUTO_SUGGESTED_REPLY_FALLBACKS,
  type HarnessKind,
  type HostHarnesses,
  normalizeDaybreak,
  type PlanLimit,
  type SuggestedReplyFallback,
  type SuggestedReplySettings,
  type Turn,
} from "@polaris/protocol";
import { Result } from "effect";
import { isActiveHarnessLimit } from "../usage/service.ts";
import { lastTurn, type SessionRecord } from "../store/model.ts";

/**
 * Harnesses that write their own Suggested Replies; the fallback never runs for them. Empty:
 * Claude Code sends none through the SDK yet, so it gets the fallback too (ENG-891).
 */
export const NATIVE_SUGGESTIONS: ReadonlySet<HarnessKind> = new Set<HarnessKind>();

/** The Harnesses an inline runner can drive. */
export type InlineHarness = "claude" | "codex";

export const isInlineHarness = (harness: HarnessKind): harness is InlineHarness =>
  harness === "claude" || harness === "codex";

/**
 * A window of the Harness that has reached its limit. Not `warning`, which Claude also sends
 * for a fast pace at low use; and a suggestion is one small request.
 */
export const atPlanLimit = (harness: HarnessKind, limits: ReadonlyArray<PlanLimit>) =>
  limits.some((limit) => isActiveHarnessLimit(harness, limit) && limit.status === "reached");

/**
 * The ended Turn this session is due a fallback suggestion for, or null: the user's own
 * session, on a Harness without its own, after a completed Turn (the first too), out of plan mode.
 */
export const suggestionDue = (record: SessionRecord | undefined): Turn | null => {
  const turn = record && lastTurn(record);

  if (record === undefined || turn === undefined) return null;
  const { session } = record;

  if (
    NATIVE_SUGGESTIONS.has(session.harness) ||
    session.origin != null ||
    session.permissionMode === "plan" ||
    session.state === "limited" ||
    turn.status !== "completed" ||
    turn.idleCompaction === true ||
    turn.shellCommand != null
  )
    return null;

  return turn;
};

/** A fallback an inline runner drives. */
export interface RunnableFallback {
  readonly harness: InlineHarness;
  readonly model: SuggestedReplyFallback["model"];
  readonly effort: SuggestedReplyFallback["effort"];
  /** Codex's Daybreak Blue (ADR 0147). */
  readonly daybreak: boolean;
}

const ready = (report: HostHarnesses, harness: HarnessKind) =>
  report.harnesses.some((entry) => entry.harness === harness && entry.status === "ready");

/**
 * A pick an inline runner can take now, its retired Daybreak id mapped forward; null when its
 * Harness has no runner or isn't ready, or it asks for Daybreak Red or for Daybreak off Codex.
 */
export const runnableOf = (
  pick: Pick<SuggestedReplyFallback, "harness" | "model" | "effort" | "daybreak">,
  report: HostHarnesses
): RunnableFallback | null => {
  const { harness, effort } = pick;
  const choice = normalizeDaybreak(pick);

  if (!isInlineHarness(harness) || !ready(report, harness) || Result.isFailure(choice)) return null;
  const { model, daybreak } = choice.success;

  return daybreak && harness !== "codex" ? null : { harness, model, effort, daybreak };
};

/** `next` asks a model already in `found`, with the same Daybreak. */
export const asked = (found: ReadonlyArray<RunnableFallback>, next: RunnableFallback) =>
  found.some(
    (f) => f.harness === next.harness && f.model === next.model && f.daybreak === next.daybreak
  );

/**
 * The fallbacks to try now, in order: the Settings choice, then each automatic pick. Kept only
 * when an inline runner can drive it and its Harness is ready; a model is never asked twice.
 */
export const fallbackCandidates = (
  settings: SuggestedReplySettings,
  report: HostHarnesses
): ReadonlyArray<RunnableFallback> => {
  const picks = settings.fallback === null ? [] : [settings.fallback];
  const found: Array<RunnableFallback> = [];

  for (const pick of [...picks, ...AUTO_SUGGESTED_REPLY_FALLBACKS]) {
    const next = runnableOf(pick, report);

    if (next !== null && !asked(found, next)) found.push(next);
  }

  return found;
};
