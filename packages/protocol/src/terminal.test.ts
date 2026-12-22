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

test("completion generation is mounted and requires its announced capability and Terminal input access", () => {
  expect(DaemonRpcs.requests.get(method)?.payloadSchema).toBe(rpc.payloadSchema);
  const old = Schema.decodeUnknownSync(CapabilityList)(["terminal", "terminal.binary"]);
  const upgraded = Schema.decodeUnknownSync(CapabilityList)([...old, "terminal.completion"]);

  expect(rpcAllowed(method, old)).toBe(false);
  expect(rpcAllowed(method, upgraded)).toBe(true);
  expect(accessFor(method, null).access).toBe(accessFor("terminal.input", null).access);
  expect(decideDeviceAccess(method, null)?.what).toBe(method);
  expect(decideUserAccess(method, null, false)?.what).toBe(method);
  expect(decideUserAccess(method, null, true)).toBeNull();
});
