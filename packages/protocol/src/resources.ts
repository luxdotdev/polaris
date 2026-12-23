import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { HostResource, ResourceLease } from "./constellation/domain.ts";
import { NotGranted } from "./extensions.ts";
import { CommandId, SessionId } from "./ids.ts";

const positive = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

export class ResourceError extends Schema.TaggedError<ResourceError>()("ResourceError", {
  message: Schema.String,
}) {}

export class HostResourcesSnapshot extends Schema.Class<HostResourcesSnapshot>(
  "HostResourcesSnapshot"
)({
  resources: Schema.Array(HostResource),
  resourceLeases: Schema.Array(ResourceLease),
  waiting: Schema.Array(Schema.Struct({ resource: Schema.String, requestId: Schema.String })),
  overdueLeaseIds: Schema.Array(Schema.String),
  workerCap: Schema.Struct({
    cap: positive,
    default: positive,
    working: Schema.Int,
    waiting: Schema.Int,
    /** While load holds the cap back (ENG-1258): the slots granted now, under `cap`. */
    effective: Schema.optional(positive),
    /** While held back: the one-minute load average and the cores it is measured against. */
    load: Schema.optional(
      Schema.Struct({
        average: Schema.Number,
        cores: positive,
        /** The load average under which the cap is restored; absent from an older Daemon. */
        restoreBelow: Schema.optional(Schema.Number),
      })
    ),
  }),
}) {}

/**
 * How many waiting workers, first in line, only load keeps from a slot: the slots free under the
 * configured cap while a smaller `effective` one is in force. The rest wait for a slot either way.
 */
export const loadHeldWaiters = (workerCap: {
  readonly cap: number;
  readonly working: number;
  readonly effective?: number | undefined;
}): number =>
  workerCap.effective === undefined ? 0 : Math.max(0, workerCap.cap - workerCap.working);

const mutation = { success: HostResourcesSnapshot, error: ResourceError };

export const GetHostResources = Rpc.make("host.resources.get", {
  ...mutation,
  payload: {},
});

export const DeclareHostResource = Rpc.make("host.resources.declare", {
  ...mutation,
  payload: {
    commandId: CommandId,
    name: Schema.NonEmptyString,
    capacity: Schema.optionalKey(positive),
    holdLimitMs: Schema.optionalKey(positive),
  },
});

export const RemoveHostResource = Rpc.make("host.resources.remove", {
  ...mutation,
  payload: { commandId: CommandId, name: Schema.NonEmptyString },
});

/**
 * What `polaris lease` calls. Any local process may, an Agent Session's too (ADR 0119); a
 * refusal from another gate still decodes, so the CLI shows its reason (ENG-1079).
 */
export const PROCESS_LEASE_RPCS: ReadonlySet<string> = new Set([
  "host.resources.acquire",
  "host.resources.release",
]);

const leaseError = Schema.Union([ResourceError, NotGranted]);

export const ReleaseHostResource = Rpc.make("host.resources.release", {
  success: HostResourcesSnapshot,
  error: leaseError,
  payload: { commandId: CommandId, leaseId: Schema.NonEmptyString },
});

export const SetHostWorkerCap = Rpc.make("host.workers.setCap", {
  ...mutation,
  payload: { commandId: CommandId, cap: Schema.NullOr(positive) },
});

export const AcquireHostResource = Rpc.make("host.resources.acquire", {
  success: ResourceLease,
  error: leaseError,
  payload: {
    requestId: Schema.NonEmptyString,
    name: Schema.NonEmptyString,
    processId: positive,
    processIdentity: Schema.NonEmptyString,
    command: Schema.Array(Schema.String),
    sessionId: Schema.NullOr(SessionId),
  },
});

export class ResourceRpcs extends RpcGroup.make(
  GetHostResources,
  DeclareHostResource,
  RemoveHostResource,
  ReleaseHostResource,
  SetHostWorkerCap,
  AcquireHostResource
) {}
