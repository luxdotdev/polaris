import { expect, test } from "bun:test";
import { generateDeviceSecrets } from "@polaris/client/relay";
import { SharedHost } from "@polaris/protocol";
import { Schema } from "effect";
import { createLinkStore } from "./linkStore.ts";

const host = Schema.decodeUnknownSync(SharedHost)({
  hostId: "studio",
  hostName: "Studio",
  relayUrl: "wss://relay.test/v1",
  hostAddress: "h".repeat(22),
  hostNoiseKey: "A".repeat(43),
});

/** A phone's Keychain that refuses to delete the items in `refuse`. */
const phone = async () => {
  const items = new Map<string, string>();
  const refuse = new Set<string>();

  const keychain = {
    get: async (key: string) => items.get(key) ?? null,
    set: async (key: string, value: string) => void items.set(key, value),
    delete: async (key: string) => {
      if (refuse.has(key)) throw new Error("errSecInteractionNotAllowed");
      items.delete(key);
    },
  };

  const store = createLinkStore(keychain, keychain);

  await store.saveLink(generateDeviceSecrets(), [host]);

  return { items, refuse, store };
};

test.each(["polaris.relay.identity-seed", "polaris.relay.noise-secret"])(
  "a forget refused at %s keeps the Hosts, so the next launch deletes all that is left",
  async (key) => {
    const { items, refuse, store } = await phone();

    refuse.add(key);
    expect(
      await store.forgetLink().then(
        () => "forgotten",
        () => "refused"
      )
    ).toBe("refused");
    expect(items.has("polaris.relay.hosts")).toBe(true);

    refuse.clear();

    expect(await store.loadLink()).toEqual({ secrets: null, hosts: [], revoked: new Set() });
    expect([...items.keys()]).toEqual([]);
  }
);

test("a mark outlives a relaunch until it is cleared", async () => {
  const { store } = await phone();

  await store.markRevoked(["studio"]);
  expect((await store.loadLink()).revoked).toEqual(new Set(["studio"]));

  await store.markRevoked([]);
  expect((await store.loadLink()).revoked).toEqual(new Set());
});

test("a Teammate's keys with no Host linked are kept at launch", async () => {
  const { store } = await phone();

  await store.forgetLink();
  const keys = await store.ensureSecrets();

  expect((await store.loadLink()).secrets).toEqual(keys);
});
