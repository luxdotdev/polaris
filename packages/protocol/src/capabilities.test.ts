import { expect, test } from "bun:test";
import { Schema } from "effect";
import { CapabilityList, permissionModeFor } from "./capabilities.ts";
import { rpcAllowed } from "./rpcCapabilities.ts";

test("a Client never asks a read-only older Daemon for a folder archive", () => {
  expect(rpcAllowed("files.archive", ["files.read"])).toBe(false);
  expect(rpcAllowed("files.archive", ["files.read", "files.archive"])).toBe(true);
});

test("unknown capability names are dropped, not rejected", () => {
  const decode = Schema.decodeUnknownSync(CapabilityList);
  expect(decode(["files.read", "session.from-the-future", "terminal"])).toEqual([
    "files.read",
    "terminal",
  ]);
});

test("a Client asks an older Daemon for supervised instead of plan", () => {
  expect(permissionModeFor("plan", ["session.steer"])).toBe("supervised");
  expect(permissionModeFor("plan", ["session.plan-mode"])).toBe("plan");
  expect(permissionModeFor("auto", [])).toBe("auto");
});
