import { createHash } from "node:crypto";
import { WebAppAccessError } from "@polaris/protocol";
import { Effect, Fiber, Option, Semaphore } from "effect";
import { HostSecrets } from "../../secrets/index.ts";
import type { Fetch } from "../../shares/jwks.ts";
import { backoff, updateListing, valid } from "./issuer.ts";
import type { Binding, Removal, WebAppStore } from "./store.ts";

// A changed issuer or person must never pick up a capability saved for the previous binding.
export const secretKey = ({ account, id }: Binding) => {
  const key = createHash("sha256")
    .update(JSON.stringify([account.issuer, account.personId, id]))
    .digest("hex");

  return `web-app/${key}`;
};

const failed = () =>
  new WebAppAccessError({
    reason: "failed",
    message: "Couldn’t remove the old listing for this host. Try again.",
  });

/** Durable work belongs to the Daemon, not the binding or the RPC that retired it. */
export const removals = Effect.fn("WebAppAccess.removals")(function* (
  store: WebAppStore,
  request: Fetch
) {
  const secrets = yield* HostSecrets;
  const scope = yield* Effect.scope;
  const pending = new Map<string, Effect.Effect<void, WebAppAccessError>>();

  const forget = (prior: Binding) =>
    secrets.remove(secretKey(prior)).pipe(
      Effect.andThen(() => Effect.try(() => store.forgotten(prior.id))),
      Effect.retry(backoff),
      Effect.forkIn(scope, { startImmediately: true }),
      Effect.asVoid
    );

  const schedule = Effect.fnUntraced(function* ({ prior, hostId }: Removal) {
    if (hostId === null) return yield* forget(prior);
    const { id, account } = prior;
    const { issuer } = account;
    const lock = Semaphore.makeUnsafe(1);

    const remove = lock.withPermit(
      Effect.gen(function* () {
        if (!pending.has(id)) return;

        if (!valid(issuer)) return yield* failed();
        const stored = yield* secrets.get(secretKey(prior)).pipe(Effect.mapError(failed));

        if (Option.isNone(stored)) return yield* failed();
        const endpoint = { issuer, hostId, capability: stored.value, request };
        yield* Effect.tryPromise({
          try: (signal) => updateListing(endpoint, null, signal),
          catch: failed,
        });
        // Once the listing is gone, retry only local cleanup, even across a restart.
        yield* Effect.uninterruptible(
          Effect.gen(function* () {
            yield* Effect.try({ try: () => store.unlisted(id), catch: failed });
            pending.delete(id);
            yield* forget(prior);
          })
        );
      })
    );

    pending.set(id, remove);

    const worker = yield* remove.pipe(
      Effect.retry(backoff),
      Effect.forkIn(scope, { startImmediately: true })
    );

    if (pending.has(id)) pending.set(id, remove.pipe(Effect.andThen(Fiber.interrupt(worker))));
  });

  for (const removal of store.removals()) yield* schedule(removal);

  const beforePost = Effect.gen(function* () {
    for (const remove of pending.values()) yield* remove;
  });

  return { schedule, beforePost };
});
