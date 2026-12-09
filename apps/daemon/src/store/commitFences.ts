import type { DomainEvent, SessionId } from "@polaris/protocol";
import { Effect } from "effect";
import type { SqlError } from "effect/sql";
import { hasTrustedStarter } from "../sharedMemory/trustedStarter.ts";
import type { MemoryPrivacyStore } from "./memoryPrivacy.ts";
import type { ReadModel } from "./model.ts";

export type ProtectTransfer = (source: SessionId, recipient: SessionId) => Effect.Effect<boolean>;

export const unprotectedTransfer: ProtectTransfer = () => Effect.succeed(true);

/** What a commit batch shares with its Shared Memory fences. */
export interface FenceBatch {
  readonly next: ReadModel;
  readonly writes: Array<Effect.Effect<unknown, SqlError.SqlError>>;
  readonly fences: Set<SessionId>;
}

/** The fences a commit batch stages, inherits and validates before it writes (ENG-1278). */
export const commitFences = (memoryPrivacy: MemoryPrivacyStore) => {
  const stageFence = (batch: FenceBatch, fences: Set<SessionId>, id: SessionId) => {
    if (fences.has(id)) return;
    fences.add(id);
    batch.writes.push(memoryPrivacy.persist(id));
  };

  const inheritFence = (
    batch: FenceBatch,
    fences: Set<SessionId> | undefined,
    event: DomainEvent,
    before: ReadModel
  ) => {
    if (fences === undefined) return;
    const id = memoryPrivacy.fenceOnTransfer(event, before, fences, batch.fences);

    if (id !== null) stageFence(batch, fences, id);
  };

  const deliveryFences = (batch: FenceBatch, transfers: ReadonlySet<SessionId> | undefined) => {
    if (!memoryPrivacy.hasExposures()) return undefined;
    const fences = new Set<SessionId>();

    for (const id of transfers ?? []) stageFence(batch, fences, id);

    return fences;
  };

  const protectInBatch = (
    batch: FenceBatch,
    current: ReadModel,
    transfers: Set<SessionId>
  ): ProtectTransfer => {
    const refused = new Set<SessionId>();

    return Effect.fnUntraced(function* (source, recipient) {
      if (source === recipient) return true;

      if (!memoryPrivacy.exposed(source) && !batch.fences.has(source) && !transfers.has(source))
        return true;

      if (transfers.has(recipient)) return true;

      if (refused.has(recipient)) return false;

      if (
        !hasTrustedStarter(current, recipient) ||
        !(yield* memoryPrivacy.privateIn(current, recipient))
      ) {
        refused.add(recipient);

        return false;
      }

      transfers.add(recipient);

      return true;
    });
  };

  const validateDelivery = Effect.fnUntraced(function* <E>(
    batch: FenceBatch,
    next: ReadModel,
    fences: Set<SessionId> | undefined,
    admit: ((protect: ProtectTransfer) => Effect.Effect<void, E>) | undefined
  ) {
    if (admit !== undefined && fences !== undefined) {
      const added = new Set<SessionId>();
      yield* admit(protectInBatch(batch, next, added));

      for (const id of added) stageFence(batch, fences, id);
    } else if (admit !== undefined) yield* admit(unprotectedTransfer);

    if (
      fences === undefined ||
      (fences.size === 0 && next.constellations === batch.next.constellations)
    )
      return;
    const refusal = yield* memoryPrivacy.validate(batch.next, next, fences, batch.fences);

    if (refusal !== null) return yield* refusal;
  });

  return { inheritFence, deliveryFences, protectInBatch, validateDelivery };
};
