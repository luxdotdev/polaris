/**
 * Exposure over IPC (ENG-1091): an Agent Session's checkout's Services, and the user's own probe
 * of one. Each forwards the Daemon RPC of the same name (capability `exposure`).
 */
import {
  type ExposureService,
  type ExposureSnapshot,
  ProbeExposure,
  WatchExposure,
} from "@polaris/protocol";
import { Schema } from "effect";

const OnHost = { hostKey: Schema.String.check(Schema.isMinLength(1)) };

export const ExposureRequestInputs = {
  "exposure.probe": Schema.Struct({ ...OnHost, ...ProbeExposure.payloadSchema.fields }),
} as const;

export interface ExposureRequestOutputs {
  readonly "exposure.probe": ExposureService;
}

export const ExposureSubscriptionInputs = {
  /** The checkout's Services, then again whenever its code, env files or a probe change them. */
  "exposure.watch": Schema.Struct({ ...OnHost, ...WatchExposure.payloadSchema.fields }),
} as const;

export interface ExposureSubscriptionItems {
  readonly "exposure.watch": ExposureSnapshot;
}
