/** The interface every vault meets, and the version byte that says which vault sealed a blob. */
import { Schema } from "effect";

export interface KeyVault {
  /** `context` binds the sealed bytes to one link: opening them under another fails. */
  readonly seal: (plain: Uint8Array, context: string) => Promise<string>;
  readonly open: (sealed: string, context: string) => Promise<Uint8Array>;
}

export class KeyVaultError extends Schema.TaggedError<KeyVaultError>()("KeyVaultError", {
  message: Schema.String,
}) {}

/** The first byte of every sealed blob. */
export const SealedVersion = { local: 1, awsKms: 2 } as const;

const VAULT_NAMES = new Map<number, string>([
  [SealedVersion.local, "a local key"],
  [SealedVersion.awsKms, "AWS KMS"],
]);

/** The error for a blob another kind of vault sealed, or for bytes no vault made. */
export const wrongVault = (version: number | undefined, mine: number): KeyVaultError => {
  const theirs = version === undefined || version === mine ? undefined : VAULT_NAMES.get(version);

  return new KeyVaultError({
    message:
      theirs === undefined
        ? "sealed link keys are malformed"
        : `sealed link keys were sealed by ${theirs}, but this gateway's POLARIS_GATEWAY_KMS_KEY is ${VAULT_NAMES.get(mine) ?? ""}; give it the key they were sealed under`,
  });
};

export const owned = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(bytes);

export const didNotOpen = () =>
  new KeyVaultError({ message: "sealed link keys did not open under this key" });
