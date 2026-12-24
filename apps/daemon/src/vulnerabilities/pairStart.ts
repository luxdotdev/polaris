/** Whether a session may run a running pair's Sweep: only the one assigned to the pair now. */
import { VulnerabilityRefused } from "@polaris/protocol";
import type { PairedSweeps } from "../constellation/sweeps/index.ts";

const abandonedPair = (paired: PairedSweeps) =>
  new VulnerabilityRefused({
    code: "E-SWEEP-ABANDONED",
    message: `This session no longer works ${paired.pairing?.worker ?? "the pair"}`,
    fix: "Use the session currently assigned to the pair.",
  });

/**
 * Why the caller can't start, continue or import a Sweep for its pair; null when it can. A
 * session under the pair reads with the pair's view but is not the pair (V-401).
 */
export const pairStartRefusal = (paired: PairedSweeps): VulnerabilityRefused | null => {
  if (paired.under)
    return new VulnerabilityRefused({
      code: "E-SWEEP-INDEPENDENT",
      message:
        paired.pairing === null
          ? "Paired Sweeps are running and this session can't be shown to work outside them"
          : `This session works under a pair of ${paired.pairing.taskId}; only the pair's own session runs its Sweep`,
      fix: "Report what you found to the session that started you; it records it in its own Sweep.",
    });

  return paired.superseded ? abandonedPair(paired) : null;
};
