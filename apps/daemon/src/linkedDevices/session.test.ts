import { expect, test } from "bun:test";
import { RelayAddress } from "@polaris/protocol/relay";
import { RelaySession } from "@polaris/protocol/relay/party";
import { DeviceSession } from "./session.ts";

test("a device session that ends leaves no transport key behind (V-11)", () => {
  const keys = [new Uint8Array(32).fill(1), new Uint8Array(32).fill(2)] as const;
  const key = new Uint8Array(32);
  const channel = new RelaySession(new Uint8Array(8), key, key, ...keys);

  const session = new DeviceSession(RelayAddress.make("d".repeat(22)), channel, {
    send: () => Promise.resolve(),
    ended: () => {},
  });

  session.end();

  expect(keys.map((held) => held.every((byte) => byte === 0))).toEqual([true, true]);
});
