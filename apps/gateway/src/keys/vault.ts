/**
 * Seals a Host link's private keys at rest (README: The link). Production puts a KMS behind
 * {@link KeyVault}; a self-hosted gateway uses {@link localVault} with 32 bytes of its own.
 */
import { Option, Redacted, Schema } from "effect";
import { fromBase64Url, toBase64Url } from "@polaris/protocol/relay";

export interface KeyVault {
  /** `context` binds the sealed bytes to one link: opening them under another fails. */
  readonly seal: (plain: Uint8Array, context: string) => Promise<string>;
  readonly open: (sealed: string, context: string) => Promise<Uint8Array>;
}

export class KeyVaultError extends Schema.TaggedError<KeyVaultError>()("KeyVaultError", {
  message: Schema.String,
}) {}

const VERSION = 1;

const IV_BYTES = 12;

const encoder = new TextEncoder();

const owned = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(bytes);

/** AES-256-GCM under a key the gateway holds itself; the context is the associated data. */
export const localVault = async (rawKey: Uint8Array): Promise<KeyVault> => {
  if (rawKey.byteLength !== 32)
    throw new KeyVaultError({ message: "the local vault key must be 32 bytes" });

  const key = await crypto.subtle.importKey("raw", owned(rawKey), "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);

  return {
    seal: async (plain, context) => {
      const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));

      const sealed = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: encoder.encode(context) },
        key,
        owned(plain)
      );

      const out = new Uint8Array(1 + IV_BYTES + sealed.byteLength);
      out[0] = VERSION;
      out.set(iv, 1);
      out.set(new Uint8Array(sealed), 1 + IV_BYTES);

      return toBase64Url(out);
    },
    open: async (sealed, context) => {
      const bytes = Option.getOrNull(fromBase64Url(sealed));

      if (bytes === null || bytes[0] !== VERSION || bytes.byteLength <= 1 + IV_BYTES)
        throw new KeyVaultError({ message: "sealed link keys are malformed" });

      try {
        const plain = await crypto.subtle.decrypt(
          {
            name: "AES-GCM",
            iv: owned(bytes.subarray(1, 1 + IV_BYTES)),
            additionalData: encoder.encode(context),
          },
          key,
          owned(bytes.subarray(1 + IV_BYTES))
        );

        return new Uint8Array(plain);
      } catch {
        throw new KeyVaultError({ message: "sealed link keys did not open under this key" });
      }
    },
  };
};

/**
 * The vault `POLARIS_GATEWAY_KMS_KEY` names. 32 bytes of base64 is a local key; anything else is
 * a KMS reference, which needs a KMS adapter this build does not have.
 */
export const vaultFor = async (setting: Redacted.Redacted): Promise<KeyVault> => {
  const value = Redacted.value(setting).trim();
  const bytes = Buffer.from(value, "base64");

  if (bytes.byteLength === 32 && /^[A-Za-z0-9+/_-]+={0,2}$/.test(value))
    return localVault(new Uint8Array(bytes));

  throw new KeyVaultError({
    message:
      "POLARIS_GATEWAY_KMS_KEY is not 32 bytes of base64, and this gateway has no KMS adapter yet. Give it `openssl rand -base64 32`.",
  });
};
