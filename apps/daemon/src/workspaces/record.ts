/** The Trust write itself, imported only once a registration earns it (`startTrust.ts`). */
import { realpath } from "node:fs/promises";
import { type HostId, LanguageTrust, LanguageTrustScope, type Workspace } from "@polaris/protocol";
import {
  createFileTrustRepository,
  TrustRecord,
  trustDirectory,
  type TrustRepository,
} from "../languages/trust/index.ts";

/** Records Trust for a just-registered Workspace; a Workspace already decided keeps its record. */
export const recordStartTrust = async (
  repository: TrustRepository,
  hostId: HostId,
  workspace: Workspace
): Promise<void> => {
  const scope = LanguageTrustScope.cases.Workspace.make({ hostId, workspaceId: workspace.id });
  const current = await repository.read(scope);

  if (current !== null) return;

  const record = TrustRecord.make({
    canonicalRoot: await realpath(workspace.path),
    trust: LanguageTrust.make({
      scope,
      revision: 1,
      trusted: true,
      decision: "trusted",
      typescriptProvider: "project",
    }),
  });

  await repository.compareAndSet(record, 0);
};

/** One repository per Daemon, under its private directory, as the language services keep theirs. */
export const startTrustRecorder = async (environment: { hostId: HostId; root: string }) => {
  const repository = createFileTrustRepository(trustDirectory(await realpath(environment.root)));

  return (workspace: Workspace) => recordStartTrust(repository, environment.hostId, workspace);
};
