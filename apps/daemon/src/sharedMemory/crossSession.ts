import { NotFound, type SessionId } from "@polaris/protocol";
import { Effect } from "effect";
import type { EventStore } from "../store/EventStore.ts";
import type { MemoryPrivacyBoundary } from "../store/memoryPrivacy.ts";
import { hasTrustedStarter } from "./trustedStarter.ts";

type Store = Pick<EventStore["Service"], "memoryPrivacy" | "model">;

/** Null is the external Remote Agent, not an owner Client. */
type Caller = SessionId | null;

const restricted = Effect.fnUntraced(function* (store: Store, caller: Caller) {
  if (caller === null || !hasTrustedStarter(yield* store.model, caller)) return true;

  return !(yield* store.memoryPrivacy.isPrivate(caller));
});

const fencedTarget = (privacy: MemoryPrivacyBoundary, caller: Caller, target: SessionId) =>
  target !== caller && privacy.exposed(target);

/** Check under the EventStore/Share boundary. Owner actions do not pass through this gate. */
export const admitSessionControl = Effect.fnUntraced(function* (
  store: Store,
  caller: Caller,
  target: SessionId
) {
  if (fencedTarget(store.memoryPrivacy, caller, target) && (yield* restricted(store, caller)))
    return yield* new NotFound({ what: "session", id: target });
});

export interface SessionReadAccess {
  readonly hides: (target: SessionId) => boolean;
  /** Mark session content actually included in the answer, not metadata alone. */
  readonly copies: (target: SessionId) => void;
}

const readAccess = (privacy: MemoryPrivacyBoundary, caller: Caller, shared: boolean) => {
  const seen = new Set<SessionId>();
  const shown = new Set<SessionId>();
  const fenced = (target: SessionId) => fencedTarget(privacy, caller, target);

  const hides = (target: SessionId) => {
    if (shared && fenced(target)) return true;

    if (target !== caller) seen.add(target);

    return false;
  };

  return { hides, copies: (target: SessionId) => shown.add(target), seen, shown, fenced };
};

/** Build outside the writer lock; revalidate before releasing any result derived from a fence. */
export const readWithSessionPrivacy = <A, E>(
  store: Store,
  caller: Caller,
  read: (access: SessionReadAccess) => Effect.Effect<A, E>
): Effect.Effect<A, E> =>
  Effect.gen(function* () {
    const privacy = store.memoryPrivacy;

    let shared =
      caller === null ||
      (privacy.hasExposures() && (yield* privacy.serialize(restricted(store, caller))));

    while (true) {
      const access = readAccess(privacy, caller, shared);
      const answer = yield* read(access);

      if (![...access.seen].some(access.fenced)) return answer;

      if (yield* privacy.serialize(canDeliver(store, caller, access))) return answer;
      shared = true;
    }
  });

const canDeliver = Effect.fnUntraced(function* (
  store: Store,
  caller: Caller,
  access: ReturnType<typeof readAccess>
) {
  if (caller === null || (yield* restricted(store, caller))) return false;

  if (![...access.shown].some(access.fenced)) return true;

  // A successful private read can enter the caller's transcript before its next Share.
  return yield* store.memoryPrivacy.recordExposure(caller).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false)
  );
});
