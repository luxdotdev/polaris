import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { Redacted } from "effect";
import { rejection } from "../testing/until.ts";
import { type FakeKms, fakeKms } from "./fakeKms.ts";
import { type KeyVault, localVault, vaultFor } from "./vault.ts";

const randomKey = () => crypto.getRandomValues(new Uint8Array(32));

const flip = (sealed: string, at: (bytes: Buffer) => number) => {
  const bytes = Buffer.from(sealed, "base64url");
  const index = at(bytes);
  bytes[index] = (bytes[index] ?? 0) ^ 1;

  return bytes.toString("base64url");
};

const failure = async (promise: Promise<unknown>) => (await rejection(promise))?.message ?? "";

describe("local key vault", () => {
  test("sealed keys open only under the link they were sealed for", async () => {
    const vault = await localVault(randomKey());
    const plain = crypto.getRandomValues(new Uint8Array(64));
    const sealed = await vault.seal(plain, "link A");

    expect(await vault.open(sealed, "link A")).toEqual(plain);
    expect(Buffer.from(sealed, "base64url").includes(Buffer.from(plain))).toBe(false);
    expect(await failure(vault.open(sealed, "link B"))).toContain("did not open");
  });

  test("another gateway key cannot open them", async () => {
    const sealed = await (await localVault(randomKey())).seal(new Uint8Array(64), "link");
    const other = await localVault(randomKey());

    expect(await failure(other.open(sealed, "link"))).toContain("did not open");
  });
});

describe("AWS KMS key vault", () => {
  let kms: FakeKms;

  beforeEach(async () => {
    kms = await fakeKms();
  });

  afterEach(() => kms.close());

  const kmsVault = (key = kms.aliasArn) => vaultFor(Redacted.make(key), kms.env);

  test("an alias ARN seals link keys that open only under their link", async () => {
    const vault = await kmsVault();
    const plain = crypto.getRandomValues(new Uint8Array(64));
    const sealed = await vault.seal(plain, "link A");

    expect(await vault.open(sealed, "link A")).toEqual(plain);
    expect(await (await kmsVault(kms.keyArn)).open(sealed, "link A")).toEqual(plain);
    expect(Buffer.from(sealed, "base64url").includes(Buffer.from(plain))).toBe(false);
    expect(await failure(vault.open(sealed, "link B"))).toContain("did not open");
  });

  test.each([
    ["the encrypted data key", () => 10],
    ["the ciphertext", (bytes: Buffer) => bytes.byteLength - 1],
  ])("a tampered %s does not open", async (_, at) => {
    const vault = await kmsVault();
    const sealed = await vault.seal(new Uint8Array(64), "link");

    expect(await failure(vault.open(flip(sealed, at), "link"))).toContain("did not open");
  });

  test("reopening a link's keys makes no further KMS call", async () => {
    const vault = await kmsVault();
    const sealed = await vault.seal(new Uint8Array(64), "link");
    await vault.open(sealed, "link");
    const calls = kms.calls.length;

    await vault.open(sealed, "link");
    expect(kms.calls.length).toBe(calls);
  });

  test("a KMS that does not answer fails an open within the timeout", async () => {
    const timer = new AbortController();
    const timeout = spyOn(AbortSignal, "timeout").mockReturnValue(timer.signal);

    try {
      const vault = await vaultFor(Redacted.make(kms.aliasArn), kms.env, { timeoutMs: 200 });
      const sealed = await vault.seal(new Uint8Array(64), "link");
      kms.hang = true;
      // The time runs out only once KMS holds the request.
      kms.onHeld = () => timer.abort(new DOMException("timed out", "TimeoutError"));

      expect(await failure(vault.open(sealed, "link"))).toContain(
        "did not answer kms:Decrypt within 0.2 s"
      );
      expect(timeout).toHaveBeenLastCalledWith(200);
    } finally {
      timeout.mockRestore();
    }
  });

  test("each vault says which vault sealed a blob it cannot open", async () => {
    const local = await vaultFor(Redacted.make(Buffer.from(randomKey()).toString("base64")), {});
    const aws: KeyVault = await kmsVault();
    const byLocal = await local.seal(new Uint8Array(64), "link");
    const byKms = await aws.seal(new Uint8Array(64), "link");

    expect(await failure(local.open(byKms, "link"))).toContain("sealed by AWS KMS");
    expect(await failure(aws.open(byLocal, "link"))).toContain("sealed by a local key");
  });

  test.each<[string, (kms: FakeKms) => void, string]>([
    ["DescribeKey is denied", (k) => k.deny.add("DescribeKey"), "kms:DescribeKey on arn:aws:kms"],
    [
      "GenerateDataKey is denied",
      (k) => k.deny.add("GenerateDataKey"),
      "Grant the gateway's IAM principal kms:GenerateDataKey",
    ],
    ["Decrypt is denied", (k) => k.deny.add("Decrypt"), "kms:Decrypt on arn:aws:kms"],
    ["the key is disabled", (k) => (k.keyState = "Disabled"), "is Disabled; enable it"],
  ])("startup fails when %s", async (_, arrange, message) => {
    arrange(kms);

    expect(await failure(kmsVault())).toContain(message);
  });

  test.each<[string, () => [string, FakeKms["env"]], string]>([
    [
      "the key does not exist",
      () => [kms.aliasArn.replace("polaris-gateway", "other"), kms.env],
      "has no key",
    ],
    [
      "the secret is wrong",
      () => [kms.aliasArn, { ...kms.env, AWS_SECRET_ACCESS_KEY: "wrong" }],
      "AWS_SECRET_ACCESS_KEY",
    ],
    [
      "credentials are missing",
      () => [kms.aliasArn, { AWS_ENDPOINT_URL_KMS: "http://127.0.0.1:1/" }],
      "needs AWS_ACCESS_KEY_ID",
    ],
  ])("startup fails when %s", async (_, arrange, message) => {
    const [key, env] = arrange();

    expect(await failure(vaultFor(Redacted.make(key), env))).toContain(message);
  });
});

test("POLARIS_GATEWAY_KMS_KEY is an AWS KMS ARN or 32 bytes of base64", async () => {
  expect(
    await failure(vaultFor(Redacted.make("projects/p/locations/l/keyRings/r/cryptoKeys/k"), {}))
  ).toContain("neither an AWS KMS key or alias ARN nor 32 bytes");
  expect(await failure(vaultFor(Redacted.make("arn:aws:s3:::bucket"), {}))).toContain(
    "not an AWS KMS key or alias ARN"
  );
});
