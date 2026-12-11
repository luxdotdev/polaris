/**
 * Record-scoped dismiss and reopen hook (15-8, ENG-1524): reads this record's snapshot from the
 * keyed `recordChanges` store so pending state outlives unmount and refusals stay on their record.
 */
import type { DismissalReason, VulnerabilityId } from "@polaris/protocol";
import type { ActionState } from "@polaris/view-state";
import { Option } from "effect";
import { useSyncExternalStore } from "react";
import { useVulnerabilitiesApi } from "../../data/hooks.tsx";
import { type ChangeFailure, recordChanges, refusal } from "../../model/changes.ts";
import type { VulnerabilitiesAt } from "../../model/feed.ts";

export { refusal };

export interface RecordChanges {
  readonly state: ActionState;
  readonly failure: ChangeFailure | null;
  /** True when the dismissal succeeded; false when refused or ignored because one is in flight. */
  readonly dismiss: (reason: DismissalReason, note: string | null) => Promise<boolean>;
  readonly reopen: () => Promise<boolean>;
  /** Clears a prior refusal back to idle (no-op while pending). */
  readonly clearError: () => void;
}

export const useRecordChanges = (at: VulnerabilitiesAt, id: VulnerabilityId): RecordChanges => {
  const api = useVulnerabilitiesApi();

  const snapshot = useSyncExternalStore(recordChanges.subscribe, () => recordChanges.get(at, id));

  return {
    state: snapshot.value,
    failure: Option.getOrNull(snapshot.context.error),
    dismiss: async (reason, note) => {
      const outcome = await recordChanges.dismiss(api, at, id, reason, note);

      return Option.isSome(outcome) && outcome.value.ok;
    },
    reopen: async () => {
      const outcome = await recordChanges.reopen(api, at, id);

      return Option.isSome(outcome) && outcome.value.ok;
    },
    clearError: () => {
      recordChanges.reset(at, id);
    },
  };
};
