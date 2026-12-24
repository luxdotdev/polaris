import { sep } from "node:path";
import type { DomainEvent, SessionId, SessionState } from "@polaris/protocol";
import { Deferred, Effect, Match, Schema } from "effect";
import type { SqlError } from "effect/sql";
import { canonicalPath } from "../git/WorktreeTracker.ts";
import type { ServiceError } from "../services.ts";
import { hasTrustedStarter } from "../sharedMemory/trustedStarter.ts";
import type { CommitOptions, CommitResult, Rejection } from "./commitOptions.ts";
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

/** Session States in which a Turn is running, about to, or a terminal holds the session. */
export const ACTIVE_STATES: ReadonlySet<SessionState | "new"> = new Set([
  "starting",
  "working",
  "needs-you",
  "in-terminal",
]);

export const insideDirectory = (path: string, root: string) =>
  path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);

/** Not written: the commit starts work in a worktree being removed, and is decided again after. */
export class WorktreeFenced extends Schema.TaggedError<WorktreeFenced>()("WorktreeFenced", {
  released: Schema.declare((value): value is Deferred.Deferred<void> => Deferred.isDeferred(value)),
}) {}

/** The directory an event starts work in, or undefined when it starts none. */
const startsIn = (model: ReadModel, event: DomainEvent) => {
  const cwdOf = (id: Parameters<ReadModel["sessions"]["get"]>[0]) =>
    model.sessions.get(id)?.session.cwd;

  return Match.value(event).pipe(
    Match.tag("SessionCreated", (e) => e.session.cwd),
    Match.tag("TurnStarted", (e) => cwdOf(e.turn.sessionId)),
    Match.tag("SessionStateChanged", (e) =>
      ACTIVE_STATES.has(e.state) ? cwdOf(e.sessionId) : undefined
    ),
    Match.orElse(() => undefined)
  );
};

interface Fence {
  readonly root: string;
  readonly released: Deferred.Deferred<void>;
}

/** Worktrees being removed: no commit starts a Turn or an Agent Session in one meanwhile (V-6). */
export const worktreeFences = () => {
  const fences = new Set<Fence>();

  return {
    /** The fence `events`, decided on `model`, must wait for. */
    blocking: (model: ReadModel, events: ReadonlyArray<DomainEvent>) => {
      if (fences.size === 0) return undefined;

      for (const event of events) {
        const cwd = startsIn(model, event);

        if (cwd === undefined) continue;
        const path = canonicalPath(cwd);

        for (const fence of fences)
          if (insideDirectory(path, fence.root))
            return new WorktreeFenced({ released: fence.released });
      }

      return undefined;
    },
    /** Runs `removal` behind a fence; `settled` first waits out commits decided before it. */
    whileRemoving: <A, E, R, E2>(
      worktree: string,
      settled: Effect.Effect<unknown, E2>,
      removal: Effect.Effect<A, E, R>
    ) =>
      Effect.acquireUseRelease(
        Effect.sync((): Fence => {
          const fence = { root: canonicalPath(worktree), released: Deferred.makeUnsafe<void>() };
          fences.add(fence);

          return fence;
        }),
        () => Effect.andThen(settled, removal),
        (fence) =>
          Effect.suspend(() => {
            fences.delete(fence);

            return Deferred.succeed(fence.released, undefined);
          })
      ),
  };
};

/** Nothing was written behind a fence, so once it is down the command is decided afresh. */
export const decidedAfterRelease = (
  submit: <E extends Rejection>(
    options: CommitOptions<E>
  ) => Effect.Effect<CommitResult, E | ServiceError | WorktreeFenced>
) => {
  const commit = <E extends Rejection>(
    options: CommitOptions<E>
  ): Effect.Effect<CommitResult, E | ServiceError> =>
    Effect.catchIf(
      submit(options),
      (error): error is WorktreeFenced => error instanceof WorktreeFenced,
      ({ released }) => Effect.andThen(Deferred.await(released), commit(options))
    );

  return commit;
};
