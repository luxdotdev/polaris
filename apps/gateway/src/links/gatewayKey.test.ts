import { expect, test } from "bun:test";
import { gatewayKeyText, toBase64Url } from "@polaris/protocol/relay";
import { Option } from "effect";
import { newGatewayKey, parseGatewayKey } from "./gatewayKey.ts";

test("a new secret gives the key pair whose public half the relay is told to list", () => {
  const { secret, publicKey } = newGatewayKey();
  const parsed = Option.getOrThrow(parseGatewayKey(` ${secret}\n`));

  expect(gatewayKeyText(parsed.publicKey)).toBe(publicKey);
});

test("a secret without its algorithm, with another, or of the wrong length is refused", () => {
  const seed = toBase64Url(new Uint8Array(32).fill(7));

  for (const bad of [seed, `ml-dsa-65:${seed}`, `ed25519:${toBase64Url(new Uint8Array(31))}`])
    expect(Option.isNone(parseGatewayKey(bad))).toBe(true);
});
