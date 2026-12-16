/**
 * A Host's Web App access route from the Desktop App (ENG-1704; apps/accounts/README.md, Bound
 * Hosts): the Host signs a registration, the Account Server takes it with this app's session and
 * answers a capability, and the Host turns the route on with it. Off is the Host's alone.
 */
import { type AccountsError, Accounts, isPolarisCloud } from "@polaris/client/accounts";
import {
  PersonId,
  type SignedWebAppHostRegistration,
  type WebAppAccessStatus,
  type WebAppAccount,
} from "@polaris/protocol";
import { Effect, Redacted } from "effect";
import type { IpcError } from "../../shared/api.ts";
import { PASSKEY_REQUIRED, type WebAppAccessView } from "../../shared/webAppAccessContract.ts";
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

export const enable = Effect.fn("WebAppAccess.enable")(function* (
  host: WebAppHost,
  accountId: string
) {
  const account = yield* signedIn(accountId);
  const accounts = yield* Accounts;
  const personId = PersonId.make(account.personId);
  const signed = yield* host.prepare(account.server, personId);

  const bound = yield* accounts
    .bindWebAppHost(account.id, signed)
    .pipe(Effect.mapError(bindRefusal(account.login)));

  const next = yield* host
    .enable(
      {
        issuer: account.server,
        personId,
        login: account.login,
        name: account.name ?? account.login,
      },
      Redacted.make(bound.hostCapability)
    )
    .pipe(
      Effect.tapError(() => Effect.ignore(accounts.unbindWebAppHost(account.id, bound.hostId)))
    );

  return yield* viewOf(next);
});

/** The Host unlinks every browser and leaves the Account's list itself, with its capability. */
export const disable = Effect.fn("WebAppAccess.disable")(function* (host: WebAppHost) {
  return yield* viewOf(yield* host.disable);
});
