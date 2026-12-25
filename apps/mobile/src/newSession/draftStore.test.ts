import { expect, test } from "bun:test";
import { storeKey } from "../runtime/storeKey.ts";
import { draftStore } from "./draftStore.ts";
import type { Target } from "./model.ts";

/** A Map as the phone's store keeps text, refusing the keys SecureStore refuses. */
const phone = () => {
  const kept = new Map<string, string>();

  const checked = (key: string) => {
    if (!/^[\w.-]+$/.test(key)) throw new Error(`SecureStore refuses ${key}`);

    return key;
  };

  const store = draftStore(async () => ({
    getItemAsync: async (key) => kept.get(checked(key)) ?? null,
    setItemAsync: async (key, text) => void kept.set(checked(key), text),
    deleteItemAsync: async (key) => void kept.delete(checked(key)),
  }));

  return { kept, store };
};

const at = (hostId: string, workspaceId = "polaris"): Target => ({ hostId, workspaceId });

// Two Host ids with one 32-bit FNV-1a hash.
const MINE = at("host-23zx");

const THEIRS = at("host-dpad");

const keyOf = ({ hostId, workspaceId }: Target) =>
  storeKey("polaris.newSession.draft", hostId, workspaceId);

test("each host and workspace keeps its own draft", async () => {
  const { store } = phone();
  const places = [at("mac/studio 1"), at("attic-rpi"), at("mac/studio 1", "dcai")];

  for (const [i, place] of places.entries()) await store.save(place, `Draft ${i}`);

  expect(await Promise.all(places.map(store.load))).toEqual(["Draft 0", "Draft 1", "Draft 2"]);
});

test("a host whose id hashes like another's never reads or forgets its draft (V-532)", async () => {
  const { store } = phone();

  expect(keyOf(THEIRS)).toBe(keyOf(MINE));
  await store.save(MINE, "Rotate the signing key");

  expect(await store.load(THEIRS)).toBeNull();
  await store.save(THEIRS, "");
  expect(await store.load(MINE)).toBe("Rotate the signing key");
});

test.each(["Fix the relay", "[]"])(
  "text kept without its ids is shown to no place and dropped on read: %s",
  async (text) => {
    for (const place of [MINE, THEIRS]) {
      const { kept, store } = phone();

      kept.set(keyOf(MINE), text);

      expect(await store.load(place)).toBeNull();
      expect(kept.size).toBe(0);
    }
  }
);

test("saving over text kept without its ids keeps only the new draft", async () => {
  const { kept, store } = phone();

  kept.set(keyOf(MINE), "Old text");
  await store.save(THEIRS, "Theirs");

  expect(await store.load(MINE)).toBeNull();
  expect(kept.get(keyOf(MINE))).not.toContain("Old text");
});

test("a tagged record from an earlier app still loads", async () => {
  const { kept, store } = phone();

  kept.set(keyOf(MINE), JSON.stringify({ ...MINE, text: "Mine" }));

  expect(await store.load(MINE)).toBe("Mine");
});

test("an emptied draft is forgotten, an earlier app's too", async () => {
  const { kept, store } = phone();

  await store.save(MINE, "Fix");
  await store.save(MINE, " ");
  expect(kept.size).toBe(0);

  kept.set(keyOf(MINE), "Old text");
  await store.save(MINE, "");
  expect(kept.size).toBe(0);
});

test("saving in a colliding place keeps both places' drafts, including a tagged legacy draft (V-532)", async () => {
  const { kept, store } = phone();
  kept.set(keyOf(MINE), JSON.stringify({ ...MINE, text: "Mine" }));

  await store.save(THEIRS, "Theirs");
  expect(await Promise.all([store.load(MINE), store.load(THEIRS)])).toEqual(["Mine", "Theirs"]);
  await store.save(MINE, "");
  expect(await Promise.all([store.load(MINE), store.load(THEIRS)])).toEqual([null, "Theirs"]);
});
