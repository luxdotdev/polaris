import { Context, Deferred, Effect, Schema } from "effect";
import type { Auth } from "../auth/index.ts";
import type { AccountsConfig } from "../config.ts";
import type { Database } from "../db/index.ts";

/** The running server's config, database and Better Auth instance. */
export class Accounts extends Context.Service<
  Accounts,
  { readonly config: AccountsConfig; readonly db: Database; readonly auth: Auth }
>()("@polaris/accounts/Accounts") {}

export class StoreError extends Schema.TaggedError<StoreError>()("StoreError", {
  cause: Schema.Defect(),
}) {}

/** Runs a database or Better Auth call; a failure is a {@link StoreError}. */
export const store = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => new StoreError({ cause }) });

interface Waiting {
  readonly signal: Deferred.Deferred<void>;
  readonly stop: () => void;
}

/**
 * Wakes long-polls when a Share's devices change. In-process only: a long-poll on another
 * instance sees the change at its next recheck.
 */
export class ShareChanges extends Context.Service<
  ShareChanges,
  {
    /**
     * The signal for the next change to `inviteId`, or to `inviteeId`'s sessions (a sign-out drops
     * their devices); take it before reading, then await it.
     */
    readonly next: (inviteId: string, inviteeId: string) => Effect.Effect<Deferred.Deferred<void>>;
    readonly changed: (inviteId: string) => Effect.Effect<void>;
  }
>()("@polaris/accounts/ShareChanges") {
  /** `people` dispatches an event named by a person's id when their sessions end. */
  static readonly make = (people: EventTarget): ShareChanges["Service"] => {
    const waiting = new Map<string, Waiting>();

    const wake = (inviteId: string) => {
      const entry = waiting.get(inviteId);

      if (entry === undefined) return;
      waiting.delete(inviteId);
      entry.stop();
      Deferred.doneUnsafe(entry.signal, Effect.void);
    };

    return {
      next: (inviteId, inviteeId) =>
        Effect.sync(() => {
          const existing = waiting.get(inviteId);

          if (existing !== undefined) return existing.signal;
          const signal = Deferred.makeUnsafe<void>();
          const onEnded = () => wake(inviteId);
          people.addEventListener(inviteeId, onEnded);
          waiting.set(inviteId, {
            signal,
            stop: () => people.removeEventListener(inviteeId, onEnded),
          });

          return signal;
        }),
      changed: (inviteId) => Effect.sync(() => wake(inviteId)),
    };
  };
}
