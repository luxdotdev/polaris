import { Context, Deferred, Effect, Schema, type Scope } from "effect";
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
  /** The polls holding this signal; the last to leave takes the listener with it. */
  polls: number;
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
     * their devices); take it before reading, then await it. Held until the scope closes.
     */
    readonly next: (
      inviteId: string,
      inviteeId: string
    ) => Effect.Effect<Deferred.Deferred<void>, never, Scope.Scope>;
    readonly changed: (inviteId: string) => Effect.Effect<void>;
  }
>()("@polaris/accounts/ShareChanges") {
  /** `people` dispatches an event named by a person's id when their sessions end. */
  static readonly make = (people: EventTarget): ShareChanges["Service"] => {
    const waiting = new Map<string, Waiting>();

    const drop = (inviteId: string, entry: Waiting) => {
      if (waiting.get(inviteId) !== entry) return;
      waiting.delete(inviteId);
      entry.stop();
    };

    const wake = (inviteId: string) => {
      const entry = waiting.get(inviteId);

      if (entry === undefined) return;
      drop(inviteId, entry);
      Deferred.doneUnsafe(entry.signal, Effect.void);
    };

    const listen = (inviteId: string, inviteeId: string): Waiting => {
      const onEnded = () => wake(inviteId);
      people.addEventListener(inviteeId, onEnded);

      const entry: Waiting = {
        signal: Deferred.makeUnsafe<void>(),
        stop: () => people.removeEventListener(inviteeId, onEnded),
        polls: 0,
      };

      waiting.set(inviteId, entry);

      return entry;
    };

    return {
      next: (inviteId, inviteeId) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const entry = waiting.get(inviteId) ?? listen(inviteId, inviteeId);
            entry.polls += 1;

            return entry;
          }),
          (entry) =>
            Effect.sync(() => {
              entry.polls -= 1;

              if (entry.polls === 0) drop(inviteId, entry);
            })
        ).pipe(Effect.map(({ signal }) => signal)),
      changed: (inviteId) => Effect.sync(() => wake(inviteId)),
    };
  };
}
