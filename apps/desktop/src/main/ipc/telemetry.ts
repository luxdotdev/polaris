/** Product Telemetry (ENG-1384): each Host's RPCs and setting, each forwarding the Daemon's RPC. */
import type { LiveSession } from "@polaris/client";
import { PRODUCT_TELEMETRY_SETTING_KEY } from "@polaris/protocol";
import { Effect } from "effect";
import type { IpcError } from "../../shared/api.ts";
import type { RequestInput } from "../../shared/contract.ts";
import { HostDirectory, toIpcError } from "../hosts.ts";
import type { ClientTelemetry } from "../telemetry/index.ts";

const onHost = <A, E extends { readonly _tag: string; readonly message: string }>(
  hostKey: string,
  call: (session: LiveSession) => Effect.Effect<A, E>
) =>
  HostDirectory.use((dir) => dir.connection(hostKey)).pipe(
    Effect.flatMap((connection) => connection.session),
    Effect.flatMap(call),
    Effect.mapError(toIpcError)
  );

export const telemetryHandlers = {
  "telemetry.status": ({ hostKey }: RequestInput<"telemetry.status">) =>
    onHost(hostKey, (s) => s.client["telemetry.status"]({})),
  "telemetry.lastReport": ({ hostKey }: RequestInput<"telemetry.lastReport">) =>
    onHost(hostKey, (s) => s.client["telemetry.lastReport"]({})),
  "telemetry.installationIds": ({ hostKey }: RequestInput<"telemetry.installationIds">) =>
    onHost(hostKey, (s) => s.client["telemetry.installationIds"]({})),
  "telemetry.resetInstallationIds": ({ hostKey }: RequestInput<"telemetry.resetInstallationIds">) =>
    onHost(hostKey, (s) => s.client["telemetry.resetInstallationIds"]({})),
  "telemetry.hostSetting": ({ hostKey }: RequestInput<"telemetry.hostSetting">) =>
    onHost(hostKey, (s) =>
      s.client["settings.get"]({ key: PRODUCT_TELEMETRY_SETTING_KEY, scope: "host" })
    ).pipe(Effect.map((setting) => setting.value)),
  "telemetry.setHostSetting": ({ hostKey, value }: RequestInput<"telemetry.setHostSetting">) =>
    onHost(hostKey, (s) =>
      s.client["settings.set"]({ key: PRODUCT_TELEMETRY_SETTING_KEY, scope: "host", value })
    ).pipe(Effect.as(null)),
};

const clientCall = <A>(
  telemetry: ClientTelemetry | undefined,
  call: (t: ClientTelemetry) => A | Promise<A>
) =>
  Effect.tryPromise({
    try: async () => {
      if (telemetry === undefined) throw new Error("This app's Product telemetry isn't running.");

      return await call(telemetry);
    },
    catch: (error): IpcError => ({
      code: "TelemetryUnavailable",
      message: error instanceof Error ? error.message : String(error),
    }),
  });

/** The Desktop App's own Reports (process kind `client`); unavailable where it isn't started. */
export const clientTelemetryHandlers = (telemetry: ClientTelemetry | undefined) => ({
  "telemetry.client.status": () => clientCall(telemetry, (t) => t.status()),
  "telemetry.client.lastReport": () => clientCall(telemetry, (t) => t.lastReport()),
  "telemetry.client.installationIds": () => clientCall(telemetry, (t) => t.installationIds()),
  "telemetry.client.resetInstallationIds": () =>
    clientCall(telemetry, (t) => t.resetInstallationIds()),
  "telemetry.client.record": (batch: RequestInput<"telemetry.client.record">) =>
    clientCall(telemetry, (t) => t.record(batch)).pipe(Effect.as(null)),
});
