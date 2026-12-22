import { expect, test } from "bun:test";
import { Option, Schema } from "effect";
import { DEVICE_RPCS } from "./deviceGrants.ts";
import { RPC_GRANTS } from "./grants.ts";
import { decodeLinkRequest, encodeLinkRequest, LinkedDevice } from "./linkedDevices.ts";
import { DaemonRpcDefinitions } from "./rpc.ts";
import { RPC_CAPABILITIES } from "./rpcCapabilities.ts";
import { decodeTeammateInit, encodeTeammateInit } from "./shares.ts";
import { USER_RPCS } from "./userAccess.ts";
import {
  decodeWebAppInit,
  encodeWebAppInit,
  WEB_APP_ACCESS_RPC_ACCESS,
  WEB_APP_INIT_MAX_BYTES,
  WEB_APP_PASSKEY_MAX_AGE_S,
  WEB_APP_REQUIRED_CAPABILITIES,
  WebAppAccessRpcs,
  WebAppHostSupport,
  webAppHostSupport,
  webAppPasskeyStale,
} from "./webAppAccess.ts";

const KEY = "A".repeat(43);

const ADDRESS = "B".repeat(22);

// The example in apps/accounts/README.md, Web App statements.
const claims = {
  iss: "https://auth.polaris.lux.dev",
  aud: "https://auth.polaris.lux.dev",
  sub: "person_1",
  iat: 1794862973,
  exp: 1794863873,
  auth_time: 1794862000,
  amr: ["passkey"],
  cnf: { noiseKey: KEY, relayAddress: ADDRESS },
  deviceName: "Chrome on macOS",
};

test("every Web App access RPC is served, with the contract's access in every table", () => {
  const served = new Set(DaemonRpcDefinitions.requests.keys());

  expect([...WebAppAccessRpcs.requests.keys()].filter((tag) => !served.has(tag))).toEqual([]);

  for (const [tag, row] of Object.entries(WEB_APP_ACCESS_RPC_ACCESS)) {
    // SAFETY: the keys of WEB_APP_ACCESS_RPC_ACCESS are Web App access RPC tags, all in DaemonRpcs.
    const rpc = tag as keyof typeof WEB_APP_ACCESS_RPC_ACCESS;

    expect([RPC_GRANTS[rpc], USER_RPCS[rpc], DEVICE_RPCS[rpc], RPC_CAPABILITIES[rpc]]).toEqual([
      row.grant,
      row.user,
      row.device,
      "web-app-access",
    ]);
  }
});

test("no Linked Device, a browser included, may turn the route on, off or sign for it", () => {
  expect([
    DEVICE_RPCS["webAppAccess.prepare"],
    DEVICE_RPCS["webAppAccess.enable"],
    DEVICE_RPCS["webAppAccess.disable"],
    DEVICE_RPCS["webAppAccess.approveRecovery"],
  ]).toEqual(["local", "local", "local", "local"]);
  expect(USER_RPCS["webAppAccess.approveRecovery"]).toBe("user");
});

test("a statement is refused once its passkey ceremony is over 30 days old, or dated ahead", () => {
  const now = claims.auth_time + 30 * 24 * 60 * 60;

  expect(WEB_APP_PASSKEY_MAX_AGE_S).toBe(2_592_000);
  expect(webAppPasskeyStale(claims, now)).toBe(false);
  expect(webAppPasskeyStale(claims, now + 1)).toBe(true);
  expect(webAppPasskeyStale(claims, claims.auth_time - 30)).toBe(false);
  expect(webAppPasskeyStale(claims, claims.auth_time - 31)).toBe(true);
});

test("a browser's init carries its statement, within the size a Host reads", () => {
  expect(decodeWebAppInit(encodeWebAppInit("a.b.c"))).toEqual(
    Option.some({ v: 1, statement: "a.b.c" })
  );
  expect(decodeWebAppInit(encodeWebAppInit("x".repeat(WEB_APP_INIT_MAX_BYTES)))).toEqual(
    Option.none()
  );
  expect(decodeWebAppInit(new Uint8Array())).toEqual(Option.none());
});

test("a Host tells a browser's init from a linking device's and a Teammate's", () => {
  const browser = encodeWebAppInit("a.b.c");

  const teammate = encodeTeammateInit({
    issuer: "https://auth.polaris.lux.dev",
    // SAFETY: any string is a person ID in this test.
    personId: "person_1" as never,
  });

  const link = new TextEncoder().encode(
    // SAFETY: the address has a relay address's shape.
    encodeLinkRequest({ v: 1, address: ADDRESS as never, name: "Phone", proof: KEY })
  );

  expect(Option.isNone(decodeTeammateInit(browser))).toBe(true);
  expect(Option.isNone(decodeLinkRequest(new TextDecoder().decode(browser)))).toBe(true);
  expect(Option.isNone(decodeWebAppInit(teammate))).toBe(true);
  expect(Option.isNone(decodeWebAppInit(link))).toBe(true);
});

test("a Linked Device from a Daemon without Web App access still decodes, with no kind", () => {
  const device = Schema.decodeUnknownSync(LinkedDevice)({
    id: "device_1",
    name: "Phone",
    relayAddress: ADDRESS,
    noiseKey: KEY,
    createdAt: "2026-12-16T00:00:00.000Z",
    lastUsedAt: null,
    unlinkedAt: null,
  });

  expect(device.kind).toBeUndefined();
});

test("the Web App opens a Host only with the protocol and capabilities it needs", () => {
  const capabilities = [...WEB_APP_REQUIRED_CAPABILITIES, "settings"];

  expect(webAppHostSupport({ protocolVersion: 1, capabilities })).toEqual(
    WebAppHostSupport.cases.Supported.make({})
  );
  expect(
    webAppHostSupport({ protocolVersion: 1, capabilities: ["linked-devices", "settings"] })
  ).toEqual(
    WebAppHostSupport.cases.HostTooOld.make({
      protocolVersion: 1,
      missing: ["web-app-access"],
    })
  );
  expect(webAppHostSupport({ protocolVersion: 0, capabilities })).toEqual(
    WebAppHostSupport.cases.HostTooOld.make({ protocolVersion: 0, missing: [] })
  );
  expect(webAppHostSupport({ protocolVersion: 2, capabilities })).toEqual(
    WebAppHostSupport.cases.WebAppTooOld.make({ protocolVersion: 2 })
  );
});
