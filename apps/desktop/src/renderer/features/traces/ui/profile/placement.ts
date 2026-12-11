/**
 * Where the open Profile sits (DESIGN.md, Traces → Profile, "Profile layout and scrubber"): it
 * owns the main area when no trace is open, when the open trace doesn't overlap it, or when the
 * user maximized it; otherwise it docks under the trace it shares time with (P2).
 */
import type { TraceDetail } from "@polaris/protocol";
import { useOpenTrace } from "../../model/openTrace.ts";
import { openTraceNs } from "../../model/profile/openTrace.ts";
import { overlap } from "../../model/profile/overlap.ts";
import { useProfileSelection } from "../../model/profile/store.ts";
import type { TracesSessionKey } from "../../model/session.ts";

export type ProfilePlace = "main" | "docked";

/** Whether the open trace shares time with the Profile; null while no trace is loaded. */
export const sharesTime = (
  profile: Parameters<typeof overlap>[0],
  trace: TraceDetail | null
): boolean | null => {
  if (trace === null) return null;
  const { startNs, endNs } = openTraceNs(trace);

  return overlap(profile, startNs, endNs) !== null;
};

/**
 * The Profile's place, or null with none open. A trace still loading keeps it docked, so the
 * waterfall that loads it stays mounted.
 */
export const useProfilePlace = (
  at: TracesSessionKey,
  traceId: string | null
): ProfilePlace | null => {
  const { profile, maximized } = useProfileSelection(at);
  const trace = useOpenTrace(at, traceId);

  if (profile === null) return null;

  if (traceId === null || maximized) return "main";

  return sharesTime(profile, trace) === false ? "main" : "docked";
};
