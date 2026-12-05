/**
 * Envelope encryption under an AWS KMS key: one GenerateDataKey per seal, AES-256-GCM here, and
 * the KMS-encrypted data key stored beside the ciphertext. Sealed as version 2:
 * `[2][data key length, u16 BE][encrypted data key][IV, 12][AES-GCM ciphertext and tag]`.
 */
import { fromBase64Url, toBase64Url } from "@polaris/protocol/relay";
import { Option, Schema } from "effect";
import {
  didNotOpen,
  type KeyVault,
  KeyVaultError,
  owned,
  SealedVersion,
  wrongVault,
} from "./keyVault.ts";
import {
  type AwsEnv,
  kmsClient,
  type KmsClient,
  type KmsKeyArn,
  type KmsOptions,
} from "./kmsClient.ts";

const IV_BYTES = 12;

/** Opened data keys kept per process, so reopening a link costs no KMS call. */
const CACHED_DATA_KEYS = 1024;

const encoder = new TextEncoder();

const DescribeKeyReply = Schema.Struct({
  KeyMetadata: Schema.Struct({
    KeyState: Schema.String,
    KeyUsage: Schema.String,
    KeySpec: Schema.optionalKey(Schema.String),
  }),
});

const DataKeyReply = Schema.Struct({
  CiphertextBlob: Schema.String,
  Plaintext: Schema.String,
});

const DecryptReply = Schema.Struct({ Plaintext: Schema.String });

/**
 * KMS logs the EncryptionContext in CloudTrail in the clear, so it carries a digest of the link
 * context; the AES associated data carries the context itself.
 */
const encryptionContext = async (context: string) => ({
  "polaris:link": toBase64Url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(context)))
  ),
});

const aesKey = async (raw: Uint8Array) => {
  const key = await crypto.subtle.importKey("raw", owned(raw), "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);

  raw.fill(0);

  return key;
};

const concat = (...parts: ReadonlyArray<Uint8Array>) => {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.byteLength, 0));
  let at = 0;

  for (const part of parts) {
    out.set(part, at);
    at += part.byteLength;
  }

  return out;
};

/** The version and the encrypted data key, which the AES associated data also covers. */
const headerOf = (dataKey: Uint8Array) => {
  const header = new Uint8Array(3 + dataKey.byteLength);
  header[0] = SealedVersion.awsKms;
  new DataView(header.buffer).setUint16(1, dataKey.byteLength);
  header.set(dataKey, 3);

  return header;
};

interface Parsed {
  readonly header: Uint8Array;
  readonly dataKey: Uint8Array;
  readonly iv: Uint8Array;
  readonly ciphertext: Uint8Array;
}

const parse = (sealed: string): Parsed => {
  const bytes = Option.getOrNull(fromBase64Url(sealed));

  if (bytes === null || bytes[0] !== SealedVersion.awsKms || bytes.byteLength < 3)
    throw wrongVault(bytes?.[0], SealedVersion.awsKms);

  const length = new DataView(bytes.buffer, bytes.byteOffset).getUint16(1);
  const body = 3 + length;

  if (length === 0 || bytes.byteLength <= body + IV_BYTES)
    throw wrongVault(SealedVersion.awsKms, SealedVersion.awsKms);

  return {
    header: bytes.subarray(0, body),
    dataKey: bytes.subarray(3, body),
    iv: bytes.subarray(body, body + IV_BYTES),
    ciphertext: bytes.subarray(body + IV_BYTES),
  };
};

const envelopeVault = (kms: KmsClient): KeyVault => {
  const opened = new Map<string, CryptoKey>();

  const dataKeyFor = async (parsed: Parsed, context: string) => {
    const blob = Buffer.from(parsed.dataKey).toString("base64");
    const cacheKey = `${blob}\0${context}`;
    const cached = opened.get(cacheKey);

    if (cached !== undefined) return cached;

    const reply = await kms.call(
      "Decrypt",
      {
        KeyId: kms.key.arn,
        CiphertextBlob: blob,
        EncryptionContext: await encryptionContext(context),
      },
      DecryptReply
    );

    const key = await aesKey(Buffer.from(reply.Plaintext, "base64"));

    if (opened.size >= CACHED_DATA_KEYS) opened.delete(opened.keys().next().value ?? "");
    opened.set(cacheKey, key);

    return key;
  };

  return {
    seal: async (plain, context) => {
      const reply = await kms.call(
        "GenerateDataKey",
        {
          KeyId: kms.key.arn,
          KeySpec: "AES_256",
          EncryptionContext: await encryptionContext(context),
        },
        DataKeyReply
      );

      const key = await aesKey(Buffer.from(reply.Plaintext, "base64"));
      const header = headerOf(Buffer.from(reply.CiphertextBlob, "base64"));
      const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));

      const ciphertext = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: owned(concat(header, encoder.encode(context))) },
        key,
        owned(plain)
      );

      return toBase64Url(concat(header, iv, new Uint8Array(ciphertext)));
    },
    open: async (sealed, context) => {
      const parsed = parse(sealed);
      const key = await dataKeyFor(parsed, context);

      try {
        const plain = await crypto.subtle.decrypt(
          {
            name: "AES-GCM",
            iv: owned(parsed.iv),
            additionalData: owned(concat(parsed.header, encoder.encode(context))),
          },
          key,
          owned(parsed.ciphertext)
        );

        return new Uint8Array(plain);
      } catch {
        throw didNotOpen();
      }
    },
  };
};

/** Checks the key is a usable symmetric encryption key, as far as DescribeKey can tell. */
const describe = async (kms: KmsClient) => {
  const { KeyMetadata: key } = await kms.call(
    "DescribeKey",
    { KeyId: kms.key.arn },
    DescribeKeyReply
  );

  const spec = key.KeySpec ?? "SYMMETRIC_DEFAULT";

  if (key.KeyState !== "Enabled")
    throw new KeyVaultError({
      message: `AWS KMS key ${kms.key.arn} is ${key.KeyState}; enable it.`,
    });

  if (key.KeyUsage !== "ENCRYPT_DECRYPT" || spec !== "SYMMETRIC_DEFAULT")
    throw new KeyVaultError({
      message: `AWS KMS key ${kms.key.arn} is ${spec} for ${key.KeyUsage}; give POLARIS_GATEWAY_KMS_KEY a symmetric ENCRYPT_DECRYPT key.`,
    });
};

/**
 * The vault for an AWS KMS key or alias ARN. It fails fast: a DescribeKey and one seal and open
 * prove the key and the permissions before the gateway serves.
 */
export const awsKmsVault = async (
  key: KmsKeyArn,
  env: AwsEnv,
  options: KmsOptions = {}
): Promise<KeyVault> => {
  const kms = kmsClient(key, env, options);
  await describe(kms);

  const vault = envelopeVault(kms);
  const probe = crypto.getRandomValues(new Uint8Array(32));
  const sealed = await vault.seal(probe, "polaris-gateway-start");
  const opened = await vault.open(sealed, "polaris-gateway-start");

  if (!Buffer.from(opened).equals(Buffer.from(probe)))
    throw new KeyVaultError({ message: `AWS KMS key ${key.arn} did not round-trip a test seal.` });

  return vault;
};
