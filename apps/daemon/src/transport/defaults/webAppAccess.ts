import { WebAppAccessRpcs } from "@polaris/protocol";
import { Effect, Stream } from "effect";
import { deviceOf } from "../../linkedDevices/connection.ts";
import { WebAppAccess } from "../../linkedDevices/webApp/index.ts";

export const webAppAccessDefaults = WebAppAccessRpcs.toLayer({
  "webAppAccess.status": () => Effect.flatMap(WebAppAccess, (route) => route.status),
  "webAppAccess.prepare": (account) =>
    Effect.flatMap(WebAppAccess, (route) => route.prepare(account)),
  "webAppAccess.approveRecovery": ({ code }) =>
    Effect.flatMap(WebAppAccess, (route) => route.approveRecovery(code)),
  "webAppAccess.enable": ({ account, hostCapability }) =>
    Effect.flatMap(WebAppAccess, (route) => route.enable(account, hostCapability)),
  "webAppAccess.disable": () => Effect.flatMap(WebAppAccess, (route) => route.disable),
  "webAppAccess.refreshStatement": ({ statement }, { client }) =>
    Effect.flatMap(WebAppAccess, (route) => route.refresh(deviceOf(client), statement)),
  "webAppAccess.watchAnnouncements": () =>
    Stream.unwrap(Effect.map(WebAppAccess, (route) => route.watch)),
  "webAppAccess.acknowledge": ({ id }, { client }) =>
    Effect.flatMap(WebAppAccess, (route) => route.acknowledge(id, deviceOf(client))),
});
