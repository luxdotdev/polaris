/**
 * The user's changes to a Vulnerability: dismiss and reopen, each with a fresh command id so a
 * retry applies once. A refusal comes back as its message and fix.
 */
import type { DismissalReason, Vulnerability } from "@polaris/protocol";
import { useState } from "react";
import type { IpcError } from "../../../../../shared/api.ts";
import { newCommandId } from "../../../../commands.ts";
import { useVulnerabilitiesApi } from "../../data/hooks.tsx";
import type { VulnerabilitiesAt } from "../../model/feed.ts";

export interface Changes {
  /** Null once dismissed; else what went wrong. */
  readonly dismiss: (
    v: Vulnerability,
    reason: DismissalReason,
    note: string | null
  ) => Promise<string | null>;
  readonly reopen: (v: Vulnerability) => Promise<void>;
  /** The last refusal, shown under the actions. */
  readonly error: string | null;
}

export const refusal = (error: IpcError) =>
  error.fix === undefined ? error.message : `${error.message} ${error.fix}`;

export const useChanges = (at: VulnerabilitiesAt): Changes => {
  const api = useVulnerabilitiesApi();
  const [error, setError] = useState<string | null>(null);

  return {
    error,
    dismiss: async (v, reason, note) => {
      const result = await api.dismiss(at, {
        commandId: newCommandId(),
        vulnerabilityId: v.id,
        reason,
        note,
      });

      const failed = result.ok ? null : refusal(result.error);

      setError(failed);

      return failed;
    },
    reopen: async (v) => {
      const result = await api.reopen(at, { commandId: newCommandId(), vulnerabilityId: v.id });

      setError(result.ok ? null : refusal(result.error));
    },
  };
};
