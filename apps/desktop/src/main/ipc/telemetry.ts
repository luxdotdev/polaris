/** Product Telemetry (ENG-1384): each Host's RPCs and setting, each forwarding the Daemon's RPC. */
import type { LiveSession } from "@polaris/client";
import { PRODUCT_TELEMETRY_SETTING_KEY } from "@polaris/protocol";
import { Effect } from "effect";
import type { RequestInput } from "../../shared/contract.ts";
import { HostDirectory, toIpcError } from "../hosts.ts";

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
