/** The `webAppAccess.*` requests behind the typed bridge (ENG-1704); session tokens never cross it. */
import type { LiveSession } from "@polaris/client";
import { Deferred, Effect, Redacted } from "effect";
import type { IpcError } from "../../shared/api.ts";
import {
  APPROVAL_CANCELLED,
  type WebAppAccessRequestInputs,
} from "../../shared/webAppAccessContract.ts";
import { HostDirectory, toIpcError } from "../hosts.ts";
import type { Handler } from "../ipc/requests.ts";
import {
  disable,
  enable,
  finishEnable,
  type PendingBind,
  viewOf,
  type WebAppHost,
} from "./route.ts";

const webAppHost = (session: LiveSession): WebAppHost => ({
  status: session.client["webAppAccess.status"]().pipe(Effect.mapError(toIpcError)),
  prepare: (issuer, personId) =>
    session.client["webAppAccess.prepare"]({ issuer, personId }).pipe(Effect.mapError(toIpcError)),
  enable: (account, hostCapability) =>
    session.client["webAppAccess.enable"]({ account, hostCapability }).pipe(
      Effect.mapError(toIpcError)
    ),
  disable: session.client["webAppAccess.disable"]().pipe(Effect.mapError(toIpcError)),
  acknowledge: (id) =>
    session.client["webAppAccess.acknowledge"]({ id }).pipe(Effect.mapError(toIpcError)),
});

const sessionAt = (hostKey: string) =>
  HostDirectory.use((dir) => dir.connection(hostKey)).pipe(
    Effect.flatMap((c) => c.session),
    Effect.mapError(toIpcError)
  );

const hostAt = (hostKey: string) => Effect.map(sessionAt(hostKey), webAppHost);

/** Binds waiting for their passkey approval, by Host; a newer enable replaces (and cancels) one. */
const pendingBinds = new Map<string, PendingBind>();

const cancelPending = (hostKey: string) =>
  Effect.suspend(() => {
    const pending = pendingBinds.get(hostKey);

    pendingBinds.delete(hostKey);

    return pending === undefined ? Effect.void : Deferred.succeed(pending.cancelled, undefined);
  });

const noPending: IpcError = {
  code: APPROVAL_CANCELLED,
  message: "No passkey approval is waiting on this host. Turn Web App access on again.",
};

type WebAppAccessHandlers = { readonly [M in keyof typeof WebAppAccessRequestInputs]: Handler<M> };

export const webAppAccessHandlers: WebAppAccessHandlers = {
  "webAppAccess.status": ({ hostKey }) =>
    Effect.flatMap(hostAt(hostKey), (host) => Effect.flatMap(host.status, viewOf)),
  "webAppAccess.approveRecovery": ({ hostKey, code }) =>
    Effect.flatMap(sessionAt(hostKey), (session) =>
      session.client["webAppAccess.approveRecovery"]({ code: Redacted.make(code) }).pipe(
        Effect.mapError(toIpcError),
        Effect.as(null)
      )
    ),
  "webAppAccess.enable": ({ hostKey, accountId }) =>
    Effect.gen(function* () {
      yield* cancelPending(hostKey);
      const { step, pending } = yield* enable(yield* hostAt(hostKey), accountId);

      if (pending !== null) pendingBinds.set(hostKey, pending);

      return step;
    }),
  "webAppAccess.finishEnable": ({ hostKey }) =>
    Effect.gen(function* () {
      const pending = pendingBinds.get(hostKey);

      if (pending === undefined) return yield* Effect.fail(noPending);

      return yield* finishEnable(yield* hostAt(hostKey), pending).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (pendingBinds.get(hostKey) === pending) pendingBinds.delete(hostKey);
          })
        )
      );
    }),
  "webAppAccess.cancelEnable": ({ hostKey }) => Effect.as(cancelPending(hostKey), null),
  "webAppAccess.disable": ({ hostKey }) => Effect.flatMap(hostAt(hostKey), disable),
  "webAppAccess.acknowledge": ({ hostKey, id }) =>
    Effect.flatMap(hostAt(hostKey), (host) => Effect.as(host.acknowledge(id), null)),
};
