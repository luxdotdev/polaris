import { LanguageLimits } from "@polaris/protocol";
import type {
  HostId,
  LanguageContextIdentity,
  LanguageCheckout,
  LanguageProviderCapabilities,
  LanguageRuntime,
  LanguageRequestFence,
} from "@polaris/protocol";
import type { DiscoveryFacts, DiscoveryInput } from "../discovery/index.ts";
import type { CanonicalCheckout } from "../trust/index.ts";
import type { OrderedConnection, ProcessPort } from "../transport/index.ts";
import type { ServerLogs } from "./logs.ts";
import type { ContextEvents } from "./events.ts";
import type { Documents } from "./documents.ts";
import type { ServerBridge } from "./server.ts";
import type { PrepareServerEdit } from "./serverPreparation.ts";
import type { lifecycleInitial, LifecycleEvent } from "./lifecycle.ts";
import type { Launch } from "./process.ts";

import type {
  LaunchAdmission,
  LaunchAdmissionRequest,
  LaunchSelectionLease,
} from "./launchAdmission.ts";

export type { LaunchAdmissionRequest, LaunchSelectionLease } from "./launchAdmission.ts";

export interface AcquireInput extends DiscoveryInput {
  clientId: string;
  contextId: string;
  interestId: string;
}

export interface BrokerOptions {
  hostId: HostId;
  processLimit?: number;
  discover: (input: DiscoveryInput) => Promise<DiscoveryFacts>;
  invalidateDiscovery: () => void;
  requireTrust: (checkout: LanguageCheckout, facts?: DiscoveryFacts) => Promise<CanonicalCheckout>;
  /** Resolve installed/version/prerequisite facts or fail with a distinct LanguageError. Never install here. */
  reserveLaunch?: (request: LaunchAdmissionRequest) => Promise<LaunchSelectionLease>;
  resolveLaunch: (
    facts: DiscoveryFacts,
    lease: LaunchSelectionLease,
    request: LaunchAdmissionRequest
  ) => Promise<Launch>;
  spawn?: (launch: Launch) => ProcessPort;
  prepareEdit?: PrepareServerEdit;
  supportsTreeEdits?: (request: LaunchAdmissionRequest) => boolean;
  observeLifecycle?:
    | ((record: { event: LifecycleEvent; phase: string; contextId: string }) => void)
    | undefined;
  observeConfiguration?:
    | ((event: "ready" | "refreshed", paths: readonly string[]) => void)
    | undefined;
  crashNow?: (() => number) | undefined;
  graceMs?: number;
  retryMs?: number;
  crashWindowMs?: number | undefined;
  changeDebounceMs?: number | undefined;
  /** How long admission waits for a retiring process before refusing; default 10 s. */
  retirementDeadlineMs?: number | undefined;
  /** How long `close` waits for owned teardown before returning; default 2.5 s. */
  closeDeadlineMs?: number | undefined;
  /** How long a language server connection's close may take before it fails; default 10 s. */
  connectionCloseDeadlineMs?: number | undefined;
}

export interface Entry {
  replacementSource?: LanguageContextIdentity;
  input: AcquireInput;
  facts: DiscoveryFacts;
  identity: LanguageContextIdentity;
  documents: Documents;
  interests: Set<string>;
  events: ContextEvents;
  logs?: ServerLogs | undefined;
  lifecycle: ReturnType<typeof lifecycleInitial>;
  runtime: typeof LanguageRuntime.Type;
  capabilities?: LanguageProviderCapabilities | undefined;
  connection?: OrderedConnection | undefined;
  launchAdmission?: LaunchAdmission | undefined;
  launchRetirement?: Promise<void> | undefined;
  stderrAbort?: AbortController | undefined;
  bridge?: ServerBridge | undefined;
  starting?: Promise<void> | undefined;
  timer?: ReturnType<typeof setTimeout> | undefined;
  attempts: number;
  crashes: number[];
  stderr: string;
  operations: Map<string, { id: number; fence: LanguageRequestFence }>;
  tail: Promise<void>;
  queued: number;
}

export const limits = LanguageLimits.make({
  messageBytes: 1048576,
  queuedMessages: 256,
  outstandingRequests: 64,
  documents: 1024,
  diagnosticsPerDocument: 2000,
  logBytes: 65536,
  requestTimeoutMs: 10000,
});
