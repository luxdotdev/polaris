/**
 * Per-record dismiss and reopen state (15-8, ENG-1524, ADR 0145): backed by `@polaris/view-state`'s
 * keyed `ActionStore` outside any component, so pending state outlives unmount, double submits and
 * proposal-vs-menu races are dropped, and one record's refusal never shows on another.
 */
import type {
  DismissalReason,
  Vulnerability,
  VulnerabilityBookKey,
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
    note: string | null,
    /** The record's home book (ADR 0146); null for a Daemon without books. */
    book: VulnerabilityBookKey | null
  ) => Promise<Option.Option<Outcome<Vulnerability, ChangeFailure>>>;
  readonly reopen: (
    api: Pick<VulnerabilitiesApi, "reopen">,
    at: VulnerabilitiesAt,
    id: VulnerabilityId,
    book: VulnerabilityBookKey | null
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
    dismiss: (api, at, id, reason, note, book) =>
      store.run(recordChangeKey(at, id), async () => {
        try {
          const input = { commandId: newCommandId(), vulnerabilityId: id, reason, note };
          const result = await api.dismiss(at, book === null ? input : { ...input, book });

          return result.ok
            ? { ok: true, value: result.value }
            : { ok: false, error: { action: "dismiss", message: refusal(result.error) } };
        } catch (cause) {
          return { ok: false, error: { action: "dismiss", message: String(cause) } };
        }
      }),
    reopen: (api, at, id, book) =>
      store.run(recordChangeKey(at, id), async () => {
        try {
          const input = { commandId: newCommandId(), vulnerabilityId: id };
          const result = await api.reopen(at, book === null ? input : { ...input, book });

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

/**
 * One record action: hidden when the record's status doesn't offer it, otherwise ready, pending
 * (a command for this record is in flight) or unavailable (its Host is away).
 */
export type ControlView = "hidden" | "ready" | "pending" | "unavailable";

export interface DetailActionView {
  readonly pending: boolean;
  /** Where any refusal for this record shows: never in both places, never once obsolete. */
  readonly alert: AlertView;
  readonly dismiss: ControlView;
  readonly acceptProposal: ControlView;
  readonly reopen: ControlView;
}

export interface DetailActionInput {
  readonly state: ActionState;
  readonly failure: ChangeFailure | null;
  readonly status: VulnerabilityStatus;
  readonly hasProposal: boolean;
  readonly menuOpen: boolean;
  readonly hostAway: boolean;
}

const relevantFailure = (failure: ChangeFailure | null, status: VulnerabilityStatus) => {
  if (failure === null) return null;

  if (failure.action === "dismiss" && status === "open") return failure.message;

  if (failure.action === "reopen" && status === "dismissed") return failure.message;

  return null;
};

const controlOf = (offered: boolean, pending: boolean, hostAway: boolean): ControlView => {
  if (!offered) return "hidden";

  if (pending) return "pending";

  return hostAway ? "unavailable" : "ready";
};

/** Pure view decider for record detail's dismiss/reopen controls and refusal placement. */
export const detailActionViewOf = ({
  state,
  failure,
  status,
  hasProposal,
  menuOpen,
  hostAway,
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
    dismiss: controlOf(status === "open", pending, hostAway),
    acceptProposal: controlOf(status === "open" && hasProposal, pending, hostAway),
    reopen: controlOf(status === "dismissed", pending, hostAway),
  };
};
