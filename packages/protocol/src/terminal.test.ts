import { expect, test } from "bun:test";
import { Schema } from "effect";
import { CapabilityList } from "./capabilities.ts";
import { decideDeviceAccess } from "./deviceGrants.ts";
import { accessFor } from "./grants.ts";
import { DaemonRpcs } from "./rpc.ts";
import { rpcAllowed } from "./rpcCapabilities.ts";
import { TerminalCompletionGenerate as rpc } from "./terminal.ts";
import { decideUserAccess } from "./userAccess.ts";

const method = "terminal.completionGenerate";

const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));

const roundTrip = <S extends Schema.Codec<unknown>>(schema: S, wire: Schema.Json) => {
  const json = Schema.fromJsonString(Schema.toCodecJson(schema));

  return decodeJson(Schema.encodeSync(json)(Schema.decodeUnknownSync(json)(JSON.stringify(wire))));
};

test("completion generation preserves both script forms, optional arguments, results and errors on the wire", () => {
  expect(DaemonRpcs.requests.get(method)?.payloadSchema).toBe(rpc.payloadSchema);

  const minimal = { terminalId: "term-1", cwd: "/repo", script: "printf '%s' ref" };

  const full = {
    ...minimal,
    script: ["git", "branch", "--list"],
    timeoutMs: 250,
    cacheKey: "branches",
  };

  const result = { stdout: "main\nfeature\n", exitCode: 7, truncated: true, cached: false };

  const errors = [
    '{"_tag":"TerminalCompletionError","message":"Generator timed out"}',
    '{"_tag":"NotFound","what":"terminal","id":"term-1"}',
    '{"_tag":"Unsupported","capability":"terminal.completion"}',
  ].map((wire) => decodeJson(wire));

  expect(roundTrip(rpc.payloadSchema, minimal)).toEqual(minimal);
  expect(roundTrip(rpc.payloadSchema, full)).toEqual(full);
  expect(roundTrip(rpc.successSchema, result)).toEqual(result);

  for (const error of errors) expect(roundTrip(rpc.errorSchema, error)).toEqual(error);
});

test("completion generation requires its announced capability and Terminal input access", () => {
  const old = Schema.decodeUnknownSync(CapabilityList)(["terminal", "terminal.binary"]);
  const upgraded = Schema.decodeUnknownSync(CapabilityList)([...old, "terminal.completion"]);

  expect(rpcAllowed(method, old)).toBe(false);
  expect(rpcAllowed(method, upgraded)).toBe(true);
  expect(accessFor(method, null).access).toBe(accessFor("terminal.input", null).access);
  expect(decideDeviceAccess(method, null)?.what).toBe(method);
  expect(decideUserAccess(method, null, false)?.what).toBe(method);
  expect(decideUserAccess(method, null, true)).toBeNull();
});
