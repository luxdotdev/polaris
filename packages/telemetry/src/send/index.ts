/**
 * The transport-agnostic sender every process shares (ADR 0142): the private Report queue
 * (7 days, 1 MiB), Installation ID storage, hybrid signing, and the POST with backoff.
 */
export {
  createDelivery,
  type DeliveryOptions,
  HOUR_MS,
  nextReports,
  type ReportDraft,
  type ReportSource,
} from "./delivery.ts";

export { readPrivateFile, replacePrivateFile } from "./files.ts";

export {
  type DeliveryResult,
  postRegistration,
  postTelemetry,
  type TelemetryFetch,
} from "./http.ts";

export {
  identityFiles,
  type IdentityOptions,
  type IdentityRecord,
  type SenderIdentity,
  senderIdentity,
} from "./identity.ts";

export { QueuedReport, reportQueue } from "./queue.ts";

export {
  queuedRegistration,
  type RegisteringIdentity,
  registerInstallation,
  type RegistrationWork,
  registrationWork,
} from "./registration.ts";
