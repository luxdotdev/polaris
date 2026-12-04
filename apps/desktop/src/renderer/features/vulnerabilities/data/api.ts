/**
 * Vulnerabilities' boundary: the `vulnerabilities.*` calls this view makes over IPC
 * (shared/vulnerabilitiesContract.ts). Fixtures swap in only in previews and tests.
 */
import type {
  CommandId,
  DismissalReason,
  Vulnerability,
  VulnerabilityFeedItem,
  VulnerabilityId,
} from "@polaris/protocol";
import type { IpcError, Result } from "../../../../shared/api.ts";
import { polaris } from "../../bridge.ts";
import type { VulnerabilitiesAt } from "../model/feed.ts";

export interface Watch<A> {
  readonly next: (item: A) => void;
  readonly end?: (error: IpcError | null) => void;
}

export interface DismissInput {
  readonly commandId: CommandId;
  readonly vulnerabilityId: VulnerabilityId;
  readonly reason: DismissalReason;
  readonly note: string | null;
}

export interface VulnerabilitiesApi {
  /** The Workspace's list, then each changed record; the returned function stops watching. */
  readonly watch: (at: VulnerabilitiesAt, on: Watch<VulnerabilityFeedItem>) => () => void;
  /** The user's own dismissal; agents can only propose one. */
  readonly dismiss: (at: VulnerabilitiesAt, input: DismissInput) => Promise<Result<Vulnerability>>;
  readonly reopen: (
    at: VulnerabilitiesAt,
    input: { readonly commandId: CommandId; readonly vulnerabilityId: VulnerabilityId }
  ) => Promise<Result<Vulnerability>>;
}

export const liveVulnerabilitiesApi: VulnerabilitiesApi = {
  watch: (at, on) =>
    polaris().subscribe(
      "vulnerabilities.watch",
      { hostKey: at.hostKey, workspaceId: at.workspaceId },
      {
        items: (items) => {
          for (const item of items) on.next(item);
        },
        end: (error) => on.end?.(error),
      }
    ),
  dismiss: (at, input) =>
    polaris().request("vulnerabilities.dismiss", {
      hostKey: at.hostKey,
      workspaceId: at.workspaceId,
      ...input,
    }),
  reopen: (at, input) =>
    polaris().request("vulnerabilities.reopen", {
      hostKey: at.hostKey,
      workspaceId: at.workspaceId,
      ...input,
    }),
};
