import { availableParallelism, totalmem } from "node:os";
import { Option, Schema } from "effect";
import {
  AppVersion,
  performanceClass,
  TELEMETRY_SCHEMA_VERSION,
  TelemetryArch,
  type TelemetryChannel,
  TelemetryOs,
  toUtcHour,
} from "@polaris/telemetry/report";
import { HOUR_MS, type ReportDraft } from "./delivery.ts";

const decodeVersion = Schema.decodeUnknownOption(AppVersion);

const decodeOs = Schema.decodeUnknownOption(TelemetryOs);

const decodeArch = Schema.decodeUnknownOption(TelemetryArch);

export const heartbeatReport = (
  version: string,
  channel: TelemetryChannel,
  now: number
): ReportDraft | null => {
  const appVersion = decodeVersion(version);
  const os = decodeOs(process.platform === "win32" ? "windows" : process.platform);
  const arch = decodeArch(process.arch);

  if (Option.isNone(appVersion) || Option.isNone(os) || Option.isNone(arch)) return null;

  return {
    kind: "heartbeat",
    processKind: "daemon",
    schemaVersion: TELEMETRY_SCHEMA_VERSION,
    origin: "live",
    channel,
    appVersion: appVersion.value,
    hour: toUtcHour(now - HOUR_MS),
    environment: {
      os: os.value,
      arch: arch.value,
      performanceClass: performanceClass({
        cores: availableParallelism(),
        memGB: totalmem() / 2 ** 30,
      }),
      harnesses: [],
    },
  };
};
