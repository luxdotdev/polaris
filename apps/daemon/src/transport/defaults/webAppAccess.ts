import { WebAppAccessNotImplemented, WebAppAccessRpcs } from "@polaris/protocol";
import { Effect, Stream } from "effect";

const notImplemented = (rpc: string) => new WebAppAccessNotImplemented({ rpc });

/** Typed stubs for the Web App access contract (ADR 0148); ENG-1703 mounts the real handlers. */
export const webAppAccessDefaults = WebAppAccessRpcs.toLayer({
  "webAppAccess.status": () => Effect.fail(notImplemented("webAppAccess.status")),
  "webAppAccess.prepare": () => Effect.fail(notImplemented("webAppAccess.prepare")),
  "webAppAccess.enable": () => Effect.fail(notImplemented("webAppAccess.enable")),
  "webAppAccess.disable": () => Effect.fail(notImplemented("webAppAccess.disable")),
  "webAppAccess.refreshStatement": () =>
    Effect.fail(notImplemented("webAppAccess.refreshStatement")),
  "webAppAccess.watchAnnouncements": () =>
    Stream.fail(notImplemented("webAppAccess.watchAnnouncements")),
  "webAppAccess.acknowledge": () => Effect.fail(notImplemented("webAppAccess.acknowledge")),
});
