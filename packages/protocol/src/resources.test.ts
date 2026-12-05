import { expect, test } from "bun:test";
import { Schema } from "effect";
import { DomainEvent } from "./events.ts";
import { ResourceEvent } from "./constellation/events.ts";
import { DaemonRpcs } from "./rpc.ts";
import {
  AcquireHostResource,
  DeclareHostResource,
  ResourceRpcs,
  SetHostWorkerCap,
} from "./resources.ts";

test("older resource events decode without the additive process fields", () => {
  const lease = Schema.decodeUnknownSync(Schema.fromJsonString(DomainEvent))(
    '{"_tag":"ResourceLeased","lease":{"id":"old","hostId":"host","resource":"bench","sessionId":null,"attemptId":null,"command":[],"processId":123,"acquiredAt":"2026-10-01T00:00:00.000Z"}}'
  );

  expect(lease._tag).toBe("ResourceLeased");

  const queued = Schema.decodeUnknownSync(Schema.fromJsonString(ResourceEvent))(
    '{"_tag":"ResourceLeaseQueued","hostId":"host","resource":"bench","requestId":"old","sessionId":null}'
  );

  expect(queued._tag).toBe("ResourceLeaseQueued");
});

test("Settings RPCs are mounted and validate capacities and defaults", () => {
  // The user gate wraps the settings RPCs, so the mounted one is a copy with the same payload.
  for (const [tag, rpc] of ResourceRpcs.requests)
    expect(DaemonRpcs.requests.get(tag)?.payloadSchema).toBe(rpc.payloadSchema);
  expect(() =>
    Schema.decodeUnknownSync(DeclareHostResource.payloadSchema)({
      commandId: "c",
      name: "bench",
      capacity: 0,
    })
  ).toThrow();
  expect(
    Schema.decodeUnknownSync(DeclareHostResource.payloadSchema)({
      commandId: "c",
      name: "bench",
    }).capacity
  ).toBeUndefined();
  expect(
    Schema.decodeUnknownSync(SetHostWorkerCap.payloadSchema)({ commandId: "c", cap: null }).cap
  ).toBeNull();
});

test("a Grant refusal of a lease decodes with the Daemon's reason (ENG-1079)", () => {
  // What the Daemon sent `polaris lease` inside an Agent Session; it failed to decode before.
  const refusal = Schema.decodeUnknownSync(Schema.fromJsonString(AcquireHostResource.errorSchema))(
    '{"_tag":"NotGranted","what":"host.resources.acquire","needed":null,"reason":"Only the user can perform this action; session Grants cannot allow it."}'
  );

  expect(refusal.message).toBe(
    "Only the user can perform this action; session Grants cannot allow it."
  );
});
