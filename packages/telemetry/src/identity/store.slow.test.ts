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
}, 30_000);

test("runtime callers cannot mint an Installation ID below the protocol difficulty", async () => {
  const generateWithUntrustedOptions: (options: {
    difficultyBits: number;
  }) => Promise<InstallationKeyPair> = generateInstallationIdentity;

  const identity = await generateWithUntrustedOptions({ difficultyBits: 0 });

  expect(verifyIdentity(toInstallationIdentityPublic(identity))).toBe(true);
}, 30_000);
