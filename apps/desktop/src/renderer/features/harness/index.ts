/**
 * The Harness feature: which Harnesses a Host has (live availability, the
 * sign-in hand-off, the availability view), and the Harness and Model picker
 * every composer, the new-session page and Fork use. Polaris never installs one.
 */
export {
  refreshAvailability,
  useAvailability,
  useAvailabilityReports,
  useConnectedProviders,
  useHarnessModels,
  useHarnessRunning,
  useRunningHarnesses,
  keepPlanLimitHosts,
  setCodexBarOff,
  usePlanEvidence,
  usePlanLimits,
} from "./live.ts";

export { harnessBackgroundsCommands } from "./listings.ts";

export { connectModelGate, modelRefusal, whenGranted } from "./sendGate.ts";

export { limitAge, withoutCodexBar } from "./model/limits.ts";

export { AvailabilityCheck } from "./model/check.ts";

export { DaybreakRow, daybreakFor, daybreakRowOf, withDaybreak } from "./model/daybreak.ts";

export { useGrantedChoice, useModelGate } from "./granted.ts";

export {
  choose,
  defaultChoice,
  type ModelChange,
  modelChange,
  type ModelChoice,
  type ModelData,
  modelLabel,
  shortlist,
} from "./model/models.ts";

export {
  defaultHarness,
  type LastUsed,
  lastUsedOf,
  noneReady,
  reasonLine,
  type HarnessOption,
  listedOptions,
  olderThanTestedNote,
  STATUS_LABELS,
} from "./model/options.ts";

export {
  AvailabilityList,
  AvailabilitySheet,
  OtherHarnessesLink,
  SetupNote,
  useSignIn,
} from "./ui/Availability.tsx";

export { useHeldDefault } from "./heldDefault.ts";

export { HarnessChip, type HarnessChipProps, NoHarnessChip } from "./ui/HarnessChip.tsx";

export { type HarnessChoice, HarnessChoiceRow } from "./ui/HarnessCards.tsx";
