import { TelemetryRpcs } from "@polaris/protocol";
import { Effect } from "effect";
import { deviceOf } from "../linkedDevices/connection.ts";
import { DaemonTelemetry } from "../telemetry/send/index.ts";
import { ConnectionBlobs } from "../transport/rpcs.ts";

export const TelemetryRpcHandlers = TelemetryRpcs.middleware(ConnectionBlobs).toLayer(
  Effect.map(DaemonTelemetry, (telemetry) => ({
    "telemetry.status": () => telemetry.status,
    "telemetry.lastReport": (_, { client }) => telemetry.lastReport(deviceOf(client) === null),
    "telemetry.installationIds": () => telemetry.installationIds,
    "telemetry.resetInstallationIds": () => telemetry.resetInstallationIds,
  }))
);
