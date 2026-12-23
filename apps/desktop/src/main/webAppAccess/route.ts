/**
 * A Host's Web App access route from the Desktop App (ENG-1704; apps/accounts/README.md, Bound
 * Hosts): the Host signs a registration, the Account Server takes it with this app's session and
 * answers a capability, and the Host turns the route on with it. Off is the Host's alone.
 */
import { createHash } from "node:crypto";
import {
  type AccountsError,
  Accounts,
  type BoundWebAppHost,
  isPolarisCloud,
} from "@polaris/client/accounts";
import {
  PersonId,
  type SignedWebAppHostRegistration,
  WEB_APP_HOST_REGISTRATION_LIFETIME_S,
  type WebAppAccessStatus,
  type WebAppAccount,
  WebAppHostRegistration,
} from "@polaris/protocol";
import { Clock, Deferred, Effect, Option, Redacted, Schema } from "effect";
import type { IpcError } from "../../shared/api.ts";
import {
  APPROVAL_CANCELLED,
  APPROVAL_EXPIRED,
  PASSKEY_REQUIRED,
  type WebAppAccessView,
  type WebAppEnableStep,
} from "../../shared/webAppAccessContract.ts";
import { toIpcError } from "../hosts.ts";

/** The Host's route RPCs, each failing with what the user reads. */
export interface WebAppHost {
  readonly status: Effect.Effect<WebAppAccessStatus, IpcError>;
  readonly prepare: (
    issuer: string,
    personId: PersonId
  ) => Effect.Effect<SignedWebAppHostRegistration, IpcError>;
  readonly enable: (
    account: WebAppAccount,
    hostCapability: Redacted.Redacted<string>
  ) => Effect.Effect<WebAppAccessStatus, IpcError>;
  readonly disable: Effect.Effect<WebAppAccessStatus, IpcError>;
  readonly acknowledge: (id: string) => Effect.Effect<void, IpcError>;
}

const serverLabel = (server: string) =>
  isPolarisCloud(server) ? "Polaris Cloud" : new URL(server).host;

/** The id of the Account signed in here that `status` is bound to, or null. */
const boundHere = (status: WebAppAccessStatus) =>
  Effect.gen(function* () {
    const bound = status.account;

    if (bound === null) return null;
    const list = yield* (yield* Accounts).list;

    return (
      list.find(
        (a) => a.server === bound.issuer && a.personId === bound.personId && a.signedOutAt === null
      )?.id ?? null
    );
  });

export const viewOf = (status: WebAppAccessStatus) =>
  Effect.map(boundHere(status), (accountId): WebAppAccessView => ({
    state: status.state,
    connected: status.connected,
    account:
      status.account === null
        ? null
        : {
            issuer: status.account.issuer,
            personId: status.account.personId,
            login: status.account.login,
            serverLabel: serverLabel(status.account.issuer),
          },
    accountId,
    bindingGone: status.state === "on" && status.needsAttention === "binding-gone",
  }));

const signedIn = (accountId: string) =>
  Effect.gen(function* () {
    const list = yield* (yield* Accounts).list;
    const account = list.find((a) => a.id === accountId && a.signedOutAt === null);

    if (account !== undefined) return account;

    return yield* Effect.fail<IpcError>({
      code: "SignedOut",
      message: "Sign in to your Polaris account to turn on Web App access.",
    });
  });

/** What the user reads when the Account Server refuses the bind. */
const bindRefusal =
  (login: string) =>
  (error: AccountsError): IpcError => {
    if (error.serverTag === PASSKEY_REQUIRED)
      return {
        code: PASSKEY_REQUIRED,
        message: `Add a passkey to @${login} in Account Settings first.`,
      };

    if (error.serverTag === "HostLimit")
      return { code: "HostLimit", message: `@${login} already opens 16 hosts in the Web App.` };

    return toIpcError(error);
  };

/** The Account Server's answer while the person hasn't approved this registration with a passkey. */
const HOST_APPROVAL_REQUIRED = "HostApprovalRequired";

/** How often a bind waiting for its approval asks again. */
export const APPROVAL_POLL_MS = 2_000;

/** Waits before ask `n` (from 0): from `pollMs`, half again each time, up to five times `pollMs`. */
export const approvalDelay = (n: number, pollMs: number = APPROVAL_POLL_MS): number =>
  Math.min(pollMs * 1.5 ** n, pollMs * 5);

/** A bind waiting for a passkey in Account Settings: it retries this exact signed registration. */
export interface PendingBind {
  readonly accountId: string;
  readonly signed: SignedWebAppHostRegistration;
  readonly url: string;
  readonly expiresAt: Date;
  readonly cancelled: Deferred.Deferred<void>;
}

const readIssuedAt = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ issuedAt: WebAppHostRegistration.fields.issuedAt }))
);

/** Where Account Settings approves `signed`: `#bindHost=` the hex SHA-256 of its registration text. */
export const approvalUrl = (server: string, signed: SignedWebAppHostRegistration) =>
  `${new URL("/account", server).toString()}#bindHost=${createHash("sha256").update(signed.registration, "utf8").digest("hex")}`;

/** The registration's five minutes from `issuedAt`; a registration that won't parse has none left. */
const expiryOf = (signed: SignedWebAppHostRegistration) =>
  Option.match(readIssuedAt(signed.registration), {
    onNone: () => new Date(0),
    onSome: ({ issuedAt }) =>
      new Date(Date.parse(issuedAt) + WEB_APP_HOST_REGISTRATION_LIFETIME_S * 1000),
  });

const awaitingApproval = (error: AccountsError) => error.serverTag === HOST_APPROVAL_REQUIRED;

type Account = Effect.Success<ReturnType<typeof signedIn>>;

/** Hands the capability to the Host; a Host that refuses leaves no listing behind. */
const turnOn = (host: WebAppHost, account: Account, bound: BoundWebAppHost) =>
  Effect.gen(function* () {
    const accounts = yield* Accounts;

    const next = yield* host
      .enable(
        {
          issuer: account.server,
          personId: PersonId.make(account.personId),
          login: account.login,
          name: account.name ?? account.login,
        },
        Redacted.make(bound.hostCapability)
      )
      .pipe(Effect.tapError(() => Effect.ignore(accounts.unbindWebAppHost(account.id, bound))));

    return yield* viewOf(next);
  });

/** One `POST /v1/hosts`: bound, still waiting for the approval (None), or refused. */
const bindOnce = (account: Account, signed: SignedWebAppHostRegistration) =>
  Effect.gen(function* () {
    const accounts = yield* Accounts;

    return yield* accounts.bindWebAppHost(account.id, signed).pipe(
      Effect.map(Option.some),
      Effect.catch((error) =>
        awaitingApproval(error)
          ? Effect.succeed(Option.none<BoundWebAppHost>())
          : Effect.fail(bindRefusal(account.login)(error))
      )
    );
  });

/**
 * Binds the Host to `accountId` and turns the route on, or stops at the passkey approval binding
 * now asks for (`approve`), handing back the bind for `finishEnable` to wait on.
 */
export const enable = Effect.fn("WebAppAccess.enable")(function* (
  host: WebAppHost,
  accountId: string
) {
  const account = yield* signedIn(accountId);
  const signed = yield* host.prepare(account.server, PersonId.make(account.personId));
  const bound = yield* bindOnce(account, signed);

  if (Option.isSome(bound)) {
    const step: WebAppEnableStep = { kind: "on", view: yield* turnOn(host, account, bound.value) };

    return { step, pending: null };
  }

  const pending: PendingBind = {
    accountId,
    signed,
    url: approvalUrl(account.server, signed),
    expiresAt: expiryOf(signed),
    cancelled: yield* Deferred.make<void>(),
  };

  const step: WebAppEnableStep = {
    kind: "approve",
    url: pending.url,
    expiresAt: pending.expiresAt.toISOString(),
    login: account.login,
  };

  return { step, pending };
});

const expired = (login: string): IpcError => ({
  code: APPROVAL_EXPIRED,
  message: `The passkey approval for @${login} wasn't given within five minutes. Turn Web App access on to try again.`,
});

/** Asks again, backing off from `pollMs`, with the same registration until bound, refused, expired or cancelled. */
export const finishEnable = Effect.fn("WebAppAccess.finishEnable")(function* (
  host: WebAppHost,
  pending: PendingBind,
  pollMs: number = APPROVAL_POLL_MS
) {
  const account = yield* signedIn(pending.accountId);

  const wait = (n: number): Effect.Effect<BoundWebAppHost, IpcError, Accounts> =>
    Effect.gen(function* () {
      if ((yield* Clock.currentTimeMillis) >= pending.expiresAt.getTime())
        return yield* Effect.fail(expired(account.login));

      const bound = yield* bindOnce(account, pending.signed);

      if (Option.isSome(bound)) return bound.value;

      yield* Effect.sleep(approvalDelay(n, pollMs));

      return yield* wait(n + 1);
    });

  const cancelled = Effect.flatMap(Deferred.await(pending.cancelled), () =>
    Effect.fail<IpcError>({ code: APPROVAL_CANCELLED, message: "Cancelled." })
  );

  const bound = yield* Effect.raceFirst(wait(0), cancelled);

  return yield* turnOn(host, account, bound);
});

/** The Host unlinks every browser and leaves the Account's list itself, with its capability. */
export const disable = Effect.fn("WebAppAccess.disable")(function* (host: WebAppHost) {
  return yield* viewOf(yield* host.disable);
});
