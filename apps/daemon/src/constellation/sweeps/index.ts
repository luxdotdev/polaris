/** Paired Sweeps in a Constellation (ENG-1088, ADR 0123): see README.md. */
export {
  MAX_PAIRS,
  pairedOf,
  pairOf,
  pairTasks,
  validateSweepAdd,
  validateSweeps,
} from "./declare.ts";

export { dispatchable, expandPaired, pairWorkers } from "./dispatch.ts";

export { pairSelection, sameSweep, sweepPairingOf } from "./pairing.ts";

export { agreementLines, constellationAgreements } from "./status.ts";
