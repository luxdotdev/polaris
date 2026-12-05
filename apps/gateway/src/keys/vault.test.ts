import { describe, expect, test } from "bun:test";
import { Redacted } from "effect";
import { rejection } from "../testing/until.ts";
import { localVault, vaultFor } from "./vault.ts";

describe("local key vault", () => {
  test("sealed keys open only under the link they were sealed for", async () => {
    const vault = await localVault(crypto.getRandomValues(new Uint8Array(32)));
    const plain = crypto.getRandomValues(new Uint8Array(64));
    const sealed = await vault.seal(plain, "link A");

    expect(await vault.open(sealed, "link A")).toEqual(plain);
    expect(Buffer.from(sealed, "base64url").includes(Buffer.from(plain))).toBe(false);
    expect((await rejection(vault.open(sealed, "link B")))?.message).toContain("did not open");
  });

  test("another gateway key cannot open them", async () => {
    const sealed = await (
      await localVault(crypto.getRandomValues(new Uint8Array(32)))
    ).seal(new Uint8Array(64), "link");

    const other = await localVault(crypto.getRandomValues(new Uint8Array(32)));

    expect((await rejection(other.open(sealed, "link")))?.message).toContain("did not open");
  });

  test("POLARIS_GATEWAY_KMS_KEY must be 32 bytes of base64 until a KMS adapter exists", async () => {
    const key = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64");

    expect(await vaultFor(Redacted.make(key))).toHaveProperty("seal");
    const kms = vaultFor(Redacted.make("projects/p/locations/l/keyRings/r/cryptoKeys/k"));
    expect((await rejection(kms))?.message).toContain("no KMS adapter");
  });
});
