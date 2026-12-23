/** Which Harness and Model answer a session's Asides (ADR 0125), or that none can. */
import {
  type AgentSession,
  type HarnessKind,
  type HostHarnesses,
  type SuggestedReplySettings,
} from "@polaris/protocol";
import {
  fallbackCandidates,
  isInlineHarness,
  type RunnableFallback,
} from "../suggestedReply/rules.ts";

/** The session's own Harness and Model, when a runner drives it (Claude Code, Codex). */
export const ownAnswerer = (
  session: Pick<AgentSession, "harness" | "model" | "effort">
): RunnableFallback | null =>
  isInlineHarness(session.harness)
    ? {
        harness: session.harness,
        model: session.model,
        effort: session.effort ?? null,
        daybreak: false,
      }
    : null;

/** The first ready Suggested Reply fallback, whether or not suggestions are on; null with none. */
export const fallbackAnswerer = (
  settings: SuggestedReplySettings,
  report: HostHarnesses
): RunnableFallback | null => fallbackCandidates(settings, report)[0] ?? null;

/** Whether a session on `harness` can ask an Aside at all: `/btw` is listed only then. */
export const asideAvailable = (
  harness: HarnessKind,
  settings: SuggestedReplySettings,
  report: HostHarnesses
): boolean => isInlineHarness(harness) || fallbackAnswerer(settings, report) !== null;
