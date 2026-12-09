import type { PlanLimit } from "@polaris/protocol";

/** CodexBar can report a primary without a duration even when Claude Ultra has no such window. */
export const isUnmeasuredPrimary = (window: Pick<PlanLimit, "kind" | "scope" | "windowMinutes">) =>
  window.kind === "primary" && window.scope === null && window.windowMinutes === null;
