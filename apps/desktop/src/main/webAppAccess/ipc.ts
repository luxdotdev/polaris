/** The `webAppAccess.*` requests behind the typed bridge (ENG-1704); session tokens never cross it. */
import type { LiveSession } from "@polaris/client";
import { Effect } from "effect";
import type { WebAppAccessRequestInputs } from "../../shared/webAppAccessContract.ts";
import { HostDirectory, toIpcError } from "../hosts.ts";
import type { Handler } from "../ipc/requests.ts";
import { disable, enable, viewOf, type WebAppHost } from "./route.ts";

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

const hostAt = (hostKey: string) =>
  HostDirectory.use((dir) => dir.connection(hostKey)).pipe(
    Effect.flatMap((c) => c.session),
    Effect.map(webAppHost),
    Effect.mapError(toIpcError)
  );

type WebAppAccessHandlers = { readonly [M in keyof typeof WebAppAccessRequestInputs]: Handler<M> };

export const webAppAccessHandlers: WebAppAccessHandlers = {
  "webAppAccess.status": ({ hostKey }) =>
    Effect.flatMap(hostAt(hostKey), (host) => Effect.flatMap(host.status, viewOf)),
  "webAppAccess.enable": ({ hostKey, accountId }) =>
    Effect.flatMap(hostAt(hostKey), (host) => enable(host, accountId)),
  "webAppAccess.disable": ({ hostKey }) => Effect.flatMap(hostAt(hostKey), disable),
  "webAppAccess.acknowledge": ({ hostKey, id }) =>
    Effect.flatMap(hostAt(hostKey), (host) => Effect.as(host.acknowledge(id), null)),
};
