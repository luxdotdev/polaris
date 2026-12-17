/**
 * Maps Daemon RPC, Effect and Relay errors into Desktop `IpcError` values so the renderer's
 * existing error handling works identically in the Web App.
 */
import {
  BOOK_REFUSALS,
  type ConstellationRejected,
  DataError,
  NotGranted,
  ExposureError,
  ProfileError,
  RequestsError,
  SCHEDULE_ERROR_CODES,
  SharedMemoryError,
  TraceError,
  TraceSettingsError,
  TraceSkillError,
  Unsupported,
  VulnerabilityRefused,
  scrubCredentials,
} from "@polaris/protocol";
import { Data, Predicate, Schema } from "effect";
import type { IpcError } from "../../../desktop/src/shared/api.ts";

export interface TaggedFailure {
  readonly _tag: string;
  readonly message: string;
  readonly reason?: unknown;
}

export class ImageUnavailableError extends Data.TaggedError("ImageUnavailable")<{
  readonly message: string;
}> {}

export class HostChangedError extends Data.TaggedError("NotConnected")<{
  readonly message: string;
}> {}

export class InvalidSettingError extends Data.TaggedError("InvalidSetting")<{
  readonly message: string;
}> {}

export type BridgeFailure = TaggedFailure | Error | string | number | boolean | null | undefined;

const isTaggedFailure = (error: BridgeFailure): error is TaggedFailure =>
  Predicate.isObject(error) && "_tag" in error && Predicate.isString(error._tag);

export const toIpcError = (error: BridgeFailure): IpcError => {
  if (error instanceof NotGranted && error.reason === undefined && error.needed === null)
    return { code: error._tag, message: unsupportedError(error.what).message };

  if (isTaggedFailure(error)) {
    const message = Predicate.isString(error.message) ? error.message : "";
    const reason = Predicate.isString(error.reason) ? error.reason : null;

    return { code: error._tag, message: reason !== null && message === "" ? reason : message };
  }

  if (error instanceof Error) return { code: "BridgeError", message: error.message };

  return { code: "BridgeError", message: String(error) };
};

export const unsupportedError = (method: string): IpcError => ({
  code: "Unsupported",
  message: `${method} is not available in the Web App`,
});

export const constellationError = (error: TaggedFailure | ConstellationRejected): IpcError =>
  Predicate.isTagged(error, "ConstellationRejected") && "findings" in error
    ? {
        code: "ConstellationRejected",
        message: error.findings.map((f) => `${f.message.replace(/\.$/, "")}. ${f.fix}`).join("\n"),
        findings: error.findings.map(({ code, message, fix }) => ({ code, message, fix })),
      }
    : toIpcError(error);

type MutableIpcError = { -readonly [K in keyof IpcError]: IpcError[K] };

export const toDataIpcError = (error: TaggedFailure): IpcError => {
  if (Schema.is(DataError)(error)) {
    const mapped: MutableIpcError = {
      code: error.code,
      message: scrubCredentials(error.message),
      fix: scrubCredentials(error.fix),
    };

    if (error.position !== undefined) mapped.position = error.position;

    if (error.sqlLine !== undefined) mapped.line = error.sqlLine;

    if (error.conflicts !== undefined) mapped.conflicts = error.conflicts;

    if (error.row !== undefined) mapped.row = error.row;

    return mapped;
  }

  if (Schema.is(Unsupported)(error))
    return {
      code: "Unsupported",
      message: "Data is unavailable on this Host. Upgrade the Daemon to use Data.",
    };

  return toIpcError(error);
};

export const toTracesIpcError = (error: TaggedFailure): IpcError => {
  if (
    Schema.is(TraceError)(error) ||
    Schema.is(TraceSettingsError)(error) ||
    Schema.is(TraceSkillError)(error) ||
    Schema.is(ProfileError)(error)
  )
    return { code: error.code, message: error.message, fix: error.fix };

  if (Schema.is(Unsupported)(error))
    return { code: "Unsupported", message: "Traces need a newer daemon on this host" };

  return toIpcError(error);
};

export const toRequestsIpcError = (error: TaggedFailure): IpcError => {
  if (Schema.is(RequestsError)(error))
    return { code: error.code, message: error.message, fix: error.fix };

  if (Schema.is(Unsupported)(error))
    return { code: "Unsupported", message: "Requests need a newer daemon on this host" };

  return toIpcError(error);
};

const VULNERABILITY_USER_REFUSALS = new Map([
  [
    BOOK_REFUSALS.unknownCheckout,
    {
      message: "That checkout is no longer in this workspace",
      fix: "Pick another checkout, or show all checkouts.",
    },
  ],
  [
    BOOK_REFUSALS.otherCheckout,
    { message: "That record lives in another checkout", fix: "Show all checkouts and try again." },
  ],
  [
    "E-CURSOR",
    {
      message: "Polaris lost its place reading this workspace",
      fix: "Retry to read it again from the start.",
    },
  ],
  [
    "E-WRITE-UNAVAILABLE",
    {
      message: "The change couldn’t be applied, and nothing was recorded",
      fix: "Wait for the sweep under way to finish, then try again.",
    },
  ],
]);

export const toVulnerabilitiesIpcError = (error: TaggedFailure): IpcError => {
  if (Schema.is(VulnerabilityRefused)(error)) {
    const copy = VULNERABILITY_USER_REFUSALS.get(error.code);

    return copy === undefined
      ? { code: error.code, message: error.message, fix: error.fix }
      : { code: error.code, ...copy };
  }

  if (Schema.is(Unsupported)(error))
    return { code: "Unsupported", message: "Vulnerabilities need a newer daemon on this host" };

  return toIpcError(error);
};

const isScheduleRefusal = (tag: string): tag is keyof typeof SCHEDULE_ERROR_CODES =>
  Object.hasOwn(SCHEDULE_ERROR_CODES, tag);

export const toSchedulesIpcError = (error: TaggedFailure): IpcError => {
  if (Schema.is(Unsupported)(error))
    return { code: "Unsupported", message: "Schedules need a newer daemon on this host" };

  if (isScheduleRefusal(error._tag))
    return { code: error._tag, message: error.message, fix: SCHEDULE_ERROR_CODES[error._tag] };

  return toIpcError(error);
};

export const toExposureIpcError = (error: TaggedFailure): IpcError => {
  if (Schema.is(ExposureError)(error))
    return { code: error.code, message: error.message, fix: error.fix };

  if (Schema.is(Unsupported)(error))
    return { code: "Unsupported", message: "Exposure needs a newer daemon on this host" };

  return toIpcError(error);
};

/** As main's `ipc/memory.ts`: the bridge's own failures keep their words, a Host's refusal is generic. */
export const toMemoryIpcError = (error: TaggedFailure): IpcError => {
  if (Schema.is(Unsupported)(error))
    return { code: "Unsupported", message: "Shared memory needs a newer daemon on this host." };

  if (error instanceof HostChangedError || error instanceof InvalidSettingError)
    return { code: error._tag, message: error.message };

  return {
    code: Schema.is(SharedMemoryError)(error) ? `memory.${error.reason}` : error._tag,
    message: "The host refused the shared memory request.",
  };
};
