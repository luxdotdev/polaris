/**
 * Access tokens per account, refreshed ahead of expiry and after a 401. GitHub
 * rotates both tokens on each refresh and voids the old pair, so refreshes are
 * serialized per account and the new pair is written before it is used. Only
 * GitHub's own refusal signs an account out: a refresh that can't reach GitHub
 * (offline, a captive portal, a 5xx) fails as a request error and leaves the pair.
 */
import { Clock, Effect, Option, Semaphore } from "effect";
import type { HostAccess } from "./accounts.ts";
import { GitHubAuthError, GitHubRequestError, GitHubStorageError } from "./errors.ts";
import type { Store, TokenPair } from "./store.ts";
import type { Transport } from "./transport.ts";
import { TokenResponse } from "./wire.ts";

/** Refresh this long before the 8-hour token expires. */
export const REFRESH_AHEAD_MS = 30 * 60 * 1000;

export interface CredentialsInput {
  readonly store: Store;
  readonly transport: Transport;
  /** The refresh token is dead or missing: the account must sign in again. */
  readonly signedOut: (accountId: number) => Effect.Effect<void>;
  /** The account's host: refreshes go to its OAuth App. */
  readonly accessOf: (accountId: number) => Effect.Effect<HostAccess, GitHubAuthError>;
}

export const tokenPairFrom = (response: TokenResponse, now: number): TokenPair | null =>
  response.access_token === undefined
    ? null
    : {
        accessToken: response.access_token,
        refreshToken: response.refresh_token ?? null,
        expiresAt: response.expires_in === undefined ? null : now + response.expires_in * 1000,
        refreshExpiresAt:
          response.refresh_token_expires_in === undefined
            ? null
            : now + response.refresh_token_expires_in * 1000,
      };

export const newCredentials = ({ store, transport, signedOut, accessOf }: CredentialsInput) => {
  const cache = new Map<number, TokenPair>();
  const locks = new Map<number, Semaphore.Semaphore>();

  const lockOf = (accountId: number) =>
    Effect.sync(() => {
      const lock = locks.get(accountId) ?? Semaphore.makeUnsafe(1);

      locks.set(accountId, lock);

      return lock;
    });

  const authError = (accountId: number, message: string) =>
    Effect.andThen(signedOut(accountId), Effect.fail(new GitHubAuthError({ accountId, message })));

  /** Bumped on every cache change, so a store read that raced one is discarded. */
  const versions = new Map<number, number>();

  const versionOf = (accountId: number) => versions.get(accountId) ?? 0;

  const remember = (accountId: number, pair: TokenPair) =>
    Effect.sync(() => {
      cache.set(accountId, pair);
      versions.set(accountId, versionOf(accountId) + 1);
    });

  const evict = (accountId: number) =>
    Effect.sync(() => {
      cache.delete(accountId);
      versions.set(accountId, versionOf(accountId) + 1);
    });

  /**
   * Bumped by every sign-in and removal: a call holds the generation it started with,
   * and never takes a token from a later one (V-239).
   */
  const generations = new Map<number, number>();

  const generationOf = (accountId: number) => generations.get(accountId) ?? 0;

  const nextGeneration = (accountId: number) =>
    Effect.sync(() => generations.set(accountId, generationOf(accountId) + 1));

  const replaced = (accountId: number, generation: number) =>
    generationOf(accountId) === generation
      ? Effect.void
      : Effect.fail(
          new GitHubAuthError({ accountId, message: "the account was removed or replaced" })
        );

  const save = (accountId: number, pair: TokenPair) =>
    Effect.andThen(store.writeTokens(accountId, pair), remember(accountId, pair));

  const drop = (accountId: number) =>
    Effect.andThen(store.removeTokens(accountId), evict(accountId));

  /**
   * A new sign-in's pair. Cached at once, so callers stop refreshing the old pair while
   * it is sealed; written under the lock, so no refresh interleaves with the write.
   */
  const put = (accountId: number, pair: TokenPair) =>
    Effect.gen(function* () {
      yield* nextGeneration(accountId);
      yield* remember(accountId, pair);
      const lock = yield* lockOf(accountId);

      yield* lock.withPermit(save(accountId, pair));
    });

  /** Waits out a refresh in flight, so its new pair can't outlive the removal. */
  const forget = (accountId: number) =>
    Effect.andThen(
      nextGeneration(accountId),
      Effect.flatMap(lockOf(accountId), (lock) => lock.withPermit(drop(accountId)))
    );

  /** The cached pair, else the stored one; a read that raced a cache change is retried. */
  const current = (accountId: number): Effect.Effect<TokenPair, CredentialsError> =>
    Effect.gen(function* () {
      const cached = cache.get(accountId);

      if (cached !== undefined) return cached;

      const before = versionOf(accountId);
      const stored = yield* store.readTokens(accountId);

      if (versionOf(accountId) !== before) return yield* current(accountId);

      if (Option.isNone(stored)) return yield* authError(accountId, "no token stored");
      cache.set(accountId, stored.value);

      return stored.value;
    });

  /**
   * GitHub refused the pair: drop it, so nothing tries it again, and sign the account out.
   * A refused pair is void at GitHub, so a failed delete still signs the account out.
   */
  const refused = (accountId: number, message: string) =>
    drop(accountId).pipe(
      Effect.ignore,
      Effect.andThen(evict(accountId)),
      Effect.andThen(authError(accountId, message))
    );

  /** One refresh call. A failure that isn't GitHub's refusal is a `GitHubRequestError`. */
  const exchange = (accountId: number, refreshToken: string) =>
    Effect.gen(function* () {
      const host = yield* accessOf(accountId);

      const response = yield* transport.oauth(
        host.endpoints,
        "/login/oauth/access_token",
        TokenResponse,
        { client_id: host.clientId, grant_type: "refresh_token", refresh_token: refreshToken }
      );

      const next = tokenPairFrom(response, yield* Clock.currentTimeMillis);

      if (next !== null) return next;

      if (response.error !== undefined) {
        return yield* refused(accountId, response.error_description ?? response.error);
      }

      return yield* Effect.fail(
        new GitHubRequestError({ status: 0, message: "GitHub's token answer had no token" })
      );
    });

  const refresh = (accountId: number, pair: TokenPair) =>
    Effect.gen(function* () {
      if (pair.refreshToken === null) return yield* authError(accountId, "the token expired");

      const next = yield* exchange(accountId, pair.refreshToken);

      yield* save(accountId, next);

      return next;
    });

  const due = (pair: TokenPair, now: number) =>
    pair.expiresAt !== null && pair.expiresAt - now < REFRESH_AHEAD_MS;

  /** The account's generation now: what a call passes to `token` and `renew`. */
  const generation = (accountId: number) => Effect.sync(() => generationOf(accountId));

  /** A usable access token, refreshed first when it is close to expiring. */
  const fresh = (accountId: number) =>
    Effect.gen(function* () {
      const pair = yield* current(accountId);

      if (!due(pair, yield* Clock.currentTimeMillis)) return pair.accessToken;

      const lock = yield* lockOf(accountId);

      return yield* lock.withPermit(
        Effect.gen(function* () {
          // Another caller may have refreshed while this one waited.
          const latest = yield* current(accountId);

          if (!due(latest, yield* Clock.currentTimeMillis)) return latest.accessToken;

          return (yield* refresh(accountId, latest)).accessToken;
        })
      );
    });

  /** A usable access token of `generation`; an auth error once the account changed. */
  const token = (accountId: number, generation: number) =>
    Effect.gen(function* () {
      yield* replaced(accountId, generation);
      const accessToken = yield* fresh(accountId);

      yield* replaced(accountId, generation);

      return accessToken;
    });

  /**
   * After a 401 with `stale`: refresh once, unless another caller already did. A call whose
   * account was removed or replaced since `generation` fails instead.
   */
  const renew = (accountId: number, stale: string, generation: number) =>
    Effect.gen(function* () {
      const lock = yield* lockOf(accountId);

      return yield* lock.withPermit(
        Effect.gen(function* () {
          yield* replaced(accountId, generation);
          const latest = yield* current(accountId);
          const renewed = latest.accessToken !== stale ? latest : yield* refresh(accountId, latest);

          yield* replaced(accountId, generation);

          return renewed.accessToken;
        })
      );
    });

  /**
   * Signs a signed-out account back in when its stored refresh token still works:
   * true when it did. Unreachable GitHub leaves it for the next try.
   */
  const revive = (accountId: number) =>
    Effect.gen(function* () {
      const lock = yield* lockOf(accountId);

      return yield* lock.withPermit(
        Effect.gen(function* () {
          const stored = yield* store.readTokens(accountId);
          const now = yield* Clock.currentTimeMillis;

          if (Option.isNone(stored)) return false;

          const { refreshToken, refreshExpiresAt } = stored.value;

          if (refreshToken === null || (refreshExpiresAt !== null && refreshExpiresAt <= now)) {
            return false;
          }

          yield* save(accountId, yield* exchange(accountId, refreshToken));

          return true;
        })
      );
    });

  return { generation, token, renew, put, forget, revive };
};

export type Credentials = ReturnType<typeof newCredentials>;

export type CredentialsError = GitHubAuthError | GitHubRequestError | GitHubStorageError;
