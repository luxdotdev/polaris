import { expect, test } from "bun:test";
import { encodePairingString, HostId, Pairing, PairingId } from "@polaris/protocol";
import { type ExtensionCommand, formatPaired, formatPairings, parseExtensionArgs } from "./cli.ts";

test("a terminal still prints the pairing string when it exceeds QR capacity", () => {
  const name = "Phone shortcuts ".repeat(400);

  const pairing = new Pairing({
    id: PairingId.make("pair_1"),
    name,
    grant: ["read"],
    createdAt: "2026-10-01T00:00:00.000Z",
    lastUsedAt: null,
    revokedAt: null,
  });

  const pairingString = encodePairingString({
    hostId: HostId.make("h1"),
    hostName: "mac-studio",
    url: null,
    token: "pol_ext_token",
    name,
  });

  expect(formatPaired({ pairing, pairingString }, true).split("\n").at(-1)).toBe(pairingString);
});

test("list escapes terminal controls and bidirectional formatting in Pairing names", () => {
  const output = formatPairings([
    new Pairing({
      id: PairingId.make("pair_1"),
      name: "Raycast\u001b]52;c;clipboard\u0007\n\u202eevil",
      grant: ["read"],
      createdAt: "2026-10-01T00:00:00.000Z",
      lastUsedAt: null,
      revokedAt: null,
    }),
  ]);

  expect(output).toBe(
    "pair_1  ·  Raycast\\u001b]52;c;clipboard\\u0007\\u000a\\u202eevil  ·  read  ·  not used yet"
  );
});

test.each<[ReadonlyArray<string>, ExtensionCommand | string]>([
  [
    ["pair", "--name", "Raycast", "--allow", "read,approve,turn"],
    { kind: "pair", name: "Raycast", grant: ["read", "approve", "turn"] },
  ],
  [
    ["pair", "--allow", "voice", "--name", "Even G2"],
    { kind: "pair", name: "Even G2", grant: ["voice"] },
  ],
  [["list"], { kind: "list" }],
  [["revoke", "pair_1"], { kind: "revoke", id: PairingId.make("pair_1") }],
  [["pair", "--name", "Raycast", "--allow", "read,write"], 'unknown grant "write"'],
  [
    ["pair", "--name", "Raycast", "--allow", "read,schedule"],
    'grant "schedule" is for agent sessions only',
  ],
  [["pair", "--name", "Raycast"], "--allow is required"],
  [["pair", "--allow", "read"], "--name is required"],
  [["pair", "--name", "Raycast", "--allow", "read", "--force"], "unexpected --force"],
  [["revoke"], "revoke takes one pairing id"],
  [["remove", "pair_1"], 'unknown command "remove"'],
])("polaris extension %j", (args, expected) => {
  expect(parseExtensionArgs(args)).toEqual(expected);
});
