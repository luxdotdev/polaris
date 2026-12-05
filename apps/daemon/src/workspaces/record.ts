/** The Trust write itself, imported only once a registration earns it (`startTrust.ts`). */
import { realpath } from "node:fs/promises";
import { type HostId, LanguageTrust, LanguageTrustScope, type Workspace } from "@polaris/protocol";
import {
  type ClaimOutcome,
  type FileTrustRepository,
  sharedFileTrustRepository,
  TrustRecord,
  trustDirectory,
} from "../languages/trust/index.ts";

/**
 * Trusts a just-registered Workspace's directory unless a record already names it, under any
 * Workspace id: an earlier decision (an alias path, a removed Workspace) always stands.
 */
export const recordStartTrust = async (
  repository: FileTrustRepository,
  hostId: HostId,
  workspace: Workspace
): Promise<ClaimOutcome> => {
  const scope = LanguageTrustScope.cases.Workspace.make({ hostId, workspaceId: workspace.id });

  return repository.claimUndecidedRoot(
    TrustRecord.make({
      canonicalRoot: await realpath(workspace.path),
      trust: LanguageTrust.make({
        scope,
        revision: 1,
        trusted: true,
        decision: "trusted",
        typescriptProvider: "project",
      }),
    })
  );
};

/** The language services' own repository for this Daemon, so both share one writer. */
export const startTrustRecorder = async (environment: { hostId: HostId; root: string }) => {
  const repository = sharedFileTrustRepository(trustDirectory(await realpath(environment.root)));

  return (workspace: Workspace) => recordStartTrust(repository, environment.hostId, workspace);
};
