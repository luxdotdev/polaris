/**
 * Per-record dismiss and reopen state (15-8, ENG-1524, ADR 0145): backed by `@polaris/view-state`'s
 * keyed `ActionStore` outside any component, so pending state outlives unmount, double submits and
 * proposal-vs-menu races are dropped, and one record's refusal never shows on another.
 */
import type {
  DismissalReason,
  Vulnerability,
  VulnerabilityId,
  VulnerabilityStatus,
} from "@polaris/protocol";
import {
  type ActionSnapshot,
  type ActionState,
  createActionStore,
  type Outcome,
} from "@polaris/view-state";
import { Data, Option } from "effect";
import type { IpcError } from "../../../../shared/api.ts";
import { newCommandId } from "../../../commands.ts";
import type { VulnerabilitiesApi } from "../data/api.ts";
import type { VulnerabilitiesAt } from "./feed.ts";

export type ChangeAction = "dismiss" | "reopen";

export interface ChangeFailure {
  readonly action: ChangeAction;
  readonly message: string;
}

export type ChangeSnapshot = ActionSnapshot<Vulnerability, ChangeFailure>;

export const recordChangeKey = (at: VulnerabilitiesAt, id: VulnerabilityId) =>
  `${at.hostKey}\u0000${at.workspaceId}\u0000${id}`;

export const refusal = (error: IpcError) =>
  error.fix === undefined ? error.message : `${error.message} ${error.fix}`;

export interface RecordChangesStore {
  readonly get: (at: VulnerabilitiesAt, id: VulnerabilityId) => ChangeSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  /** Returns `Some(outcome)` when this call ran and settled; `None` if already pending or dropped. */
  readonly dismiss: (
    api: Pick<VulnerabilitiesApi, "dismiss">,
    at: VulnerabilitiesAt,
    id: VulnerabilityId,
    reason: DismissalReason,
    note: string | null
  ) => Promise<Option.Option<Outcome<Vulnerability, ChangeFailure>>>;
  readonly reopen: (
    api: Pick<VulnerabilitiesApi, "reopen">,
    at: VulnerabilitiesAt,
    id: VulnerabilityId
  ) => Promise<Option.Option<Outcome<Vulnerability, ChangeFailure>>>;
  /** Clears a finished or refused state back to idle; no-op while pending. */
  readonly reset: (at: VulnerabilitiesAt, id: VulnerabilityId) => boolean;
  readonly clear: () => void;
}

export const createRecordChangesStore = (): RecordChangesStore => {
  const store = createActionStore<Vulnerability, ChangeFailure>({
    defect: (cause) => ({ action: "dismiss", message: String(cause) }),
  });

  return {
    get: (at, id) => store.get(recordChangeKey(at, id)),
    subscribe: store.subscribe,
    dismiss: (api, at, id, reason, note) =>
      store.run(recordChangeKey(at, id), async () => {
        try {
          const result = await api.dismiss(at, {
            commandId: newCommandId(),
            vulnerabilityId: id,
            reason,
            note,
          });

          return result.ok
            ? { ok: true, value: result.value }
            : { ok: false, error: { action: "dismiss", message: refusal(result.error) } };
        } catch (cause) {
          return { ok: false, error: { action: "dismiss", message: String(cause) } };
        }
      }),
    reopen: (api, at, id) =>
      store.run(recordChangeKey(at, id), async () => {
        try {
          const result = await api.reopen(at, {
            commandId: newCommandId(),
            vulnerabilityId: id,
          });

          return result.ok
            ? { ok: true, value: result.value }
            : { ok: false, error: { action: "reopen", message: refusal(result.error) } };
        } catch (cause) {
          return { ok: false, error: { action: "reopen", message: String(cause) } };
        }
      }),
    reset: (at, id) => store.reset(recordChangeKey(at, id)),
    clear: store.clear,
  };
};

export const recordChanges = createRecordChangesStore();

export const resetChanges = () => recordChanges.clear();

export type AlertView = Data.TaggedEnum<{
  None: Record<never, never>;
  InMenu: { readonly message: string };
  UnderActions: { readonly message: string };
}>;

export const AlertView = Data.taggedEnum<AlertView>();

export interface DetailActionView {
  readonly pending: boolean;
  /** Where any refusal for this record shows: never in both places, never once obsolete. */
  readonly alert: AlertView;
  readonly canDismiss: boolean;
  readonly canAcceptProposal: boolean;
  readonly canReopen: boolean;
}

export interface DetailActionInput {
  readonly state: ActionState;
  readonly failure: ChangeFailure | null;
  readonly status: VulnerabilityStatus;
  readonly hasProposal: boolean;
  readonly menuOpen: boolean;
}

const relevantFailure = (failure: ChangeFailure | null, status: VulnerabilityStatus) => {
  if (failure === null) return null;

  if (failure.action === "dismiss" && status === "open") return failure.message;

  if (failure.action === "reopen" && status === "dismissed") return failure.message;

  return null;
};

/** Pure view decider for record detail's dismiss/reopen controls and refusal placement. */
export const detailActionViewOf = ({
  state,
  failure,
  status,
  hasProposal,
  menuOpen,
}: DetailActionInput): DetailActionView => {
  const pending = state === "pending";
  const message = state === "failed" ? relevantFailure(failure, status) : null;

  const alert =
    message === null
      ? AlertView.None()
      : menuOpen && status === "open"
        ? AlertView.InMenu({ message })
        : AlertView.UnderActions({ message });

  return {
    pending,
    alert,
    canDismiss: status === "open" && !pending,
    canAcceptProposal: status === "open" && hasProposal && !pending,
    canReopen: status === "dismissed" && !pending,
  };
};
