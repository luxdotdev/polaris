import { dirname } from "node:path";
import type { ResolvedConsent } from "@polaris/telemetry/consent";
import {
  createDelivery as createSender,
  type DeliveryOptions as SenderOptions,
  identityFiles,
} from "@polaris/telemetry/send";

export { HOUR_MS, type ReportDraft, type ReportSource } from "@polaris/telemetry/send";

export type DeliveryOptions = Omit<SenderOptions, "identity">;

/** The Daemon's sender: its Installation ID is a private file beside the queue. */
export const createDelivery = (options: DeliveryOptions, initial: ResolvedConsent) =>
  createSender(
    { ...options, identity: identityFiles(dirname(options.queuePath), options.now) },
    initial
  );
