/**
 * Whether a revoke beats an answer sent for the user (V-380). Without REVOKE_WITHDRAWS a Host may
 * still take one sent as the user revokes, so there nothing answers for them: `decide` refuses it from any path.
 */
import type { HostView } from "../../../../shared/api.ts";
import { useApp } from "../../../shell/hooks.ts";

/** The Host withdraws what a revoke covers, so an answer sent for the user can't undo it. */
export const REVOKE_WITHDRAWS = "data.revoke-withdraws";

export const revokeWinsOn = (host: HostView | undefined): boolean =>
  host?.status.capabilities.includes(REVOKE_WITHDRAWS) ?? false;

export const useRevokeWins = (hostKey: string): boolean =>
  useApp((s) =>
    revokeWinsOn(
      s.hosts.find((h) => h.key === hostKey) ?? s.sharedHosts.find((h) => h.key === hostKey)
    )
  );
