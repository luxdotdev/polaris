/**
 * Seals a Host link's private keys at rest (README: The link). Polaris Cloud puts AWS KMS behind
 * {@link KeyVault} ({@link awsKmsVault}); a self-hosted gateway may use {@link localVault}.
 */
import { Redacted } from "effect";
import { awsKmsVault } from "./awsKms.ts";
import { type KeyVault, KeyVaultError } from "./keyVault.ts";
import { type AwsEnv, type KmsOptions, parseKmsKeyArn } from "./kmsClient.ts";
import { localVault } from "./local.ts";

export { awsKmsVault } from "./awsKms.ts";

export { type KeyVault, KeyVaultError } from "./keyVault.ts";

export type { AwsEnv, KmsOptions } from "./kmsClient.ts";

export { localVault } from "./local.ts";

/**
 * The vault `POLARIS_GATEWAY_KMS_KEY` names: an AWS KMS key or alias ARN, with credentials from
 * `env`, or 32 bytes of base64 for a local key. Rejects when the key can't be used.
 */
export const vaultFor = async (
  setting: Redacted.Redacted,
  env: AwsEnv,
  options: KmsOptions = {}
): Promise<KeyVault> => {
  const value = Redacted.value(setting).trim();
  const arn = parseKmsKeyArn(value);

  if (arn !== null) return awsKmsVault(arn, env, options);

  if (value.startsWith("arn:"))
    throw new KeyVaultError({
      message:
        "POLARIS_GATEWAY_KMS_KEY is an ARN but not an AWS KMS key or alias ARN (arn:aws:kms:<region>:<account>:key/<id> or …:alias/<name>).",
    });

  const bytes = Buffer.from(value, "base64");

  if (bytes.byteLength === 32 && /^[A-Za-z0-9+/_-]+={0,2}$/.test(value))
    return localVault(new Uint8Array(bytes));

  throw new KeyVaultError({
    message:
      "POLARIS_GATEWAY_KMS_KEY is neither an AWS KMS key or alias ARN nor 32 bytes of base64 (`openssl rand -base64 32`).",
  });
};
