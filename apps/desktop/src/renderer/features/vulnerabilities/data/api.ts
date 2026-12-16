/**
 * Vulnerabilities' boundary: the `vulnerabilities.*` calls this view makes over IPC
 * (shared/vulnerabilitiesContract.ts). Fixtures swap in only in previews and tests.
 */
import type {
  CommandId,
  DismissalReason,
  Vulnerability,
  VulnerabilityBookKey,
  VulnerabilityBooks,
  VulnerabilityCheckout,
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
  /** The record's home book (ADR 0146); left out for a Daemon without books. */
  readonly book?: VulnerabilityBookKey;
}

export interface ReopenInput {
  readonly commandId: CommandId;
  readonly vulnerabilityId: VulnerabilityId;
  readonly book?: VulnerabilityBookKey;
}

export interface VulnerabilitiesApi {
  /**
   * The selected books' list, then each changed record; the returned function stops watching.
   * `checkout` null is the Workspace directory's book as before books (an older Daemon).
   */
  readonly watch: (
    at: VulnerabilitiesAt,
    checkout: VulnerabilityCheckout | null,
    on: Watch<VulnerabilityFeedItem>
  ) => () => void;
  /** One page of the Workspace's books and Loops with their open counts; `cursor` is a `next`. */
  readonly books: (
    at: VulnerabilitiesAt,
    cursor: string | null
  ) => Promise<Result<VulnerabilityBooks>>;
  /** The user's own dismissal; agents can only propose one. */
  readonly dismiss: (at: VulnerabilitiesAt, input: DismissInput) => Promise<Result<Vulnerability>>;
  readonly reopen: (at: VulnerabilitiesAt, input: ReopenInput) => Promise<Result<Vulnerability>>;
}

export const liveVulnerabilitiesApi: VulnerabilitiesApi = {
  watch: (at, checkout, on) => {
    const where = { hostKey: at.hostKey, workspaceId: at.workspaceId };

    return polaris().subscribe(
      "vulnerabilities.watch",
      checkout === null ? where : { ...where, checkout },
      {
        items: (items) => {
          for (const item of items) on.next(item);
        },
        end: (error) => on.end?.(error),
      }
    );
  },
  books: (at, cursor) => {
    const where = { hostKey: at.hostKey, workspaceId: at.workspaceId };

    return polaris().request(
      "vulnerabilities.books",
      cursor === null ? where : { ...where, cursor }
    );
  },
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
