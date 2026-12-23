import { expect, test } from "bun:test";
import {
  createInstallationIdentity,
  generateInstallationIdentity,
  type InstallationIdentityStore,
  type InstallationKeyPair,
  loadInstallationIdentity,
  resetInstallationIdentity,
  toInstallationIdentityPublic,
  verifyIdentity,
} from "./index.ts";

// Deterministic 32-byte keygen seeds whose real 17-bit SHA3-256 PoW lands at nonces 29 and 33.
const DETERMINISTIC_SEEDS = [
  "6500000000000000000000000000000000000000000000000000000000000011",
  "6500000000000000000000000000000000000000000000000000000000000022",
  "a104000000000000000000000000000000000000000000000000000000000011",
  "a104000000000000000000000000000000000000000000000000000000000022",
] as const;

const bytesFromHex = (hex: string): Uint8Array => {
  const out = new Uint8Array(hex.length / 2);

  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);

  return out;
};

const withSeededCrypto = async <T>(
  seeds: ReadonlyArray<string>,
  run: () => Promise<T>
): Promise<T> => {
  const queue = seeds.map(bytesFromHex);
  const cryptoObj = globalThis.crypto;
  const ownDescriptor = Reflect.getOwnPropertyDescriptor(cryptoObj, "getRandomValues");

  Reflect.defineProperty(cryptoObj, "getRandomValues", {
    configurable: true,
    writable: true,
    value: <A extends ArrayBufferView>(target: A): A => {
      const view = new Uint8Array(target.buffer, target.byteOffset, target.byteLength);

      if (target.byteLength !== 32) {
        view.fill(0x5a);

        return target;
      }

      const next = queue.shift();

      if (!next) throw new Error("exhausted deterministic keygen seeds");

      view.set(next);

      return target;
    },
  });

  try {
    return await run();
  } finally {
    if (ownDescriptor) Reflect.defineProperty(cryptoObj, "getRandomValues", ownDescriptor);
    else Reflect.deleteProperty(cryptoObj, "getRandomValues");
  }
};

const memoryStore = (): InstallationIdentityStore => {
  let saved: InstallationKeyPair | undefined;

  return {
    load: async () => structuredClone(saved),
    save: async (identity) => {
      saved = structuredClone(identity);
    },
  };
};

test("persists one identity per store, coalesces concurrent creation and rotates both keys", async () => {
  await withSeededCrypto(DETERMINISTIC_SEEDS, async () => {
    const daemon = memoryStore();
    const client = memoryStore();

    expect(await loadInstallationIdentity(daemon)).toBeUndefined();

    const [first, concurrent] = await Promise.all([
      createInstallationIdentity(daemon),
      createInstallationIdentity(daemon),
    ]);

    expect(concurrent).toEqual(first);
    expect(await loadInstallationIdentity(daemon)).toEqual(first);
    expect(verifyIdentity(toInstallationIdentityPublic(first))).toBe(true);
    expect(await loadInstallationIdentity(client)).toBeUndefined();

    const rotated = await resetInstallationIdentity(daemon);

    expect(await loadInstallationIdentity(daemon)).toEqual(rotated);
    expect(rotated.installationId).not.toBe(first.installationId);
    expect(rotated.publicKeys.ed25519).not.toBe(first.publicKeys.ed25519);
    expect(rotated.publicKeys.mlDsa44).not.toBe(first.publicKeys.mlDsa44);
    expect(verifyIdentity(toInstallationIdentityPublic(rotated))).toBe(true);
  });
});

test("runtime callers cannot mint an Installation ID below the protocol difficulty", async () => {
  await withSeededCrypto(DETERMINISTIC_SEEDS.slice(0, 2), async () => {
    const generateWithUntrustedOptions: (options: {
      difficultyBits: number;
    }) => Promise<InstallationKeyPair> = generateInstallationIdentity;

    const identity = await generateWithUntrustedOptions({ difficultyBits: 0 });

    expect(verifyIdentity(toInstallationIdentityPublic(identity))).toBe(true);
  });
});
