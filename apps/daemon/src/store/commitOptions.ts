import type {
  AttemptId,
  CommandId,
  CommandRejected,
  ConstellationRejected,
  DomainEvent,
  EventEnvelope,
  NotFound,
  NotGranted,
  Sequence,
  SessionId,
  VulnerabilityRefused,
} from "@polaris/protocol";
import { Context, Data, type Effect } from "effect";
import type { ServiceError } from "../services.ts";
import type { ProtectTransfer } from "./commitFences.ts";
import type { ReadModel } from "./model.ts";
import type { ReceiptNamespace } from "./receiptNamespace.ts";

export type CommitResult =
  | {
      readonly _tag: "Committed";
      readonly envelopes: ReadonlyArray<EventEnvelope>;
      /** Sequence of the last event written; null when the command produced none. */
      readonly sequence: Sequence | null;
      readonly model: ReadModel;
    }
  | {
      /** The command id already has a receipt; nothing was written. */
      readonly _tag: "Duplicate";
      readonly sequence: Sequence | null;
    };

/** Constructors and matchers for `CommitResult`. */
export const CommitResult = Data.taggedEnum<CommitResult>();

export type Rejection =
  | CommandRejected
  | NotFound
  | NotGranted
  | ConstellationRejected
  | VulnerabilityRefused;

export interface CommitOptions<E extends Rejection> {
  /** Runs under the writer lock against committed privacy state, before even receipt replay. */
  readonly authorize?: Effect.Effect<void, E> | undefined;
  /** Admit text against the projected recipient before writing its events, fence or receipt. */
  readonly admitDelivery?: ((protect: ProtectTransfer) => Effect.Effect<void, E>) | undefined;
  /** Internal queued inputs retry a busy Session; successful receipts still deduplicate by commandId. */
  readonly recordRejection?: boolean;
  /** Idempotency key; null for commits that do not need a command receipt. */
  readonly commandId: CommandId | null;
  /**
   * A second id that gets the same successful receipt in the same transaction, also when
   * `commandId` was already receipted: a caller's id for a command keyed by something else.
   */
  readonly alsoReceipt?: CommandId | undefined;
  /** Daemon-generated commands must name the namespace of a reserved receipt. */
  readonly internalReceipt?: ReceiptNamespace | undefined;
  /** When requested, decide and any fresh Turn it starts share one assignment read. */
  readonly readTurnAssignment?: SessionId | undefined;
  /**
   * Use protectTransfer before including source text; a successful decision commits its fence.
   * Under the commit lock, staged events are already folded into model but not yet in SQL.
   */
  readonly decide: (
    model: ReadModel,
    protectTransfer?: ProtectTransfer,
    staged?: ReadonlyArray<EventEnvelope>,
    assigned?: AttemptId | null
  ) => Effect.Effect<ReadonlyArray<DomainEvent>, E | ServiceError>;
}

/** Test gates before the first take and after the final empty check, while the writer flag is held. */
export const DrainFixture = Context.Reference<
  | {
      readonly beforeTake?: Effect.Effect<void>;
      readonly afterEmpty?: Effect.Effect<void>;
    }
  | undefined
>("polaris/daemon/store/DrainFixture", { defaultValue: () => undefined });
