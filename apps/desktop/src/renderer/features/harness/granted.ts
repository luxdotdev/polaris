/**
 * The new-session page's Model, checked against the Harness account's gated access
 * (ENG-1084): a saved or remembered Model it can't run gives way to the default, with a note.
 */
import type { HarnessKind } from "@polaris/protocol";
import { useHarnessModels } from "./live.ts";
import type { ModelChoice } from "./model/models.ts";
import { type GrantedChoice, grantedChoice } from "./model/security.ts";

export const useGrantedChoice = (
  hostKey: string,
  harness: HarnessKind | null,
  choice: ModelChoice | null
): GrantedChoice => {
  const models = useHarnessModels(hostKey, harness ?? "claude", harness !== null);

  return harness === null
    ? { choice, note: null }
    : grantedChoice(harness, choice, models.models, models.access);
};
