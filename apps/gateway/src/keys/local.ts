/** AES-256-GCM under 32 bytes the gateway holds itself, for a self-hosted gateway. */
import { Option } from "effect";
import { fromBase64Url, toBase64Url } from "@polaris/protocol/relay";
import {
  didNotOpen,
  type KeyVault,
  KeyVaultError,
  owned,
  SealedVersion,
  wrongVault,
} from "./keyVault.ts";

const IV_BYTES = 12;

const encoder = new TextEncoder();

/** The context is the associated data. */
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
      out[0] = SealedVersion.local;
      out.set(iv, 1);
      out.set(new Uint8Array(sealed), 1 + IV_BYTES);

      return toBase64Url(out);
    },
    open: async (sealed, context) => {
      const bytes = Option.getOrNull(fromBase64Url(sealed));

      if (bytes === null || bytes[0] !== SealedVersion.local || bytes.byteLength <= 1 + IV_BYTES)
        throw wrongVault(bytes?.[0], SealedVersion.local);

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
        throw didNotOpen();
      }
    },
  };
};
