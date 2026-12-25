import { describe, expect, test } from "bun:test";
import { createPushKeys, type PushKeys } from "./pushKeys.ts";
import { memoryKeys } from "./pushKeys.testing.ts";

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The key each Host in `hosts` is sent now. */
const lendTo = async (keys: PushKeys, hosts: ReadonlyArray<string>) => {
  const key = keys.current();

  if (key === null) throw new Error("no key to send");

  for (const host of hosts) expect(await keys.lend(host, key)).toBe(true);

  return key;
};

const linkedTo = async (io: ReturnType<typeof memoryKeys>["io"], hosts: ReadonlyArray<string>) => {
  const keys = createPushKeys(io);

  keys.linked(hosts);
  await settled();

  return keys;
};

describe("the push key after an unlink (V-555)", () => {
  test("unlinking a Host that holds it replaces the key; linking one keeps it", async () => {
    const { io, phone } = memoryKeys();
    const keys = await linkedTo(io, ["studio", "rpi"]);
    const first = await lendTo(keys, ["studio", "rpi"]);

    keys.linked(["studio", "rpi", "devbox"]);
    await settled();
    expect(keys.current()).toBe(first);

    keys.linked(["studio", "devbox"]);
    await settled();
    expect(keys.current()).not.toBe(first);
    expect(keys.current()).toBe(phone.key);
  });

  test("the app closed before the key was replaced: the next launch replaces it", async () => {
    const { io, phone } = memoryKeys();
    const first = await lendTo(await linkedTo(io, ["studio", "rpi"]), ["studio", "rpi"]);

    const relaunched = await linkedTo(io, ["studio"]);

    expect(relaunched.current()).not.toBe(first);
    const second = await lendTo(relaunched, ["studio"]);

    // Replaced once: a later launch with the same Hosts keeps it.
    expect((await linkedTo(io, ["studio"])).current()).toBe(second);
    expect(phone.key).toBe(second);
  });

  test.each([
    ["no record, from before it was kept", null],
    ["a damaged record", "{not json"],
  ])("%s: the key is replaced once", async (_, stored) => {
    const { io, phone } = memoryKeys(stored);
    phone.key = "key-from-before";
    const keys = await linkedTo(io, ["studio"]);

    expect(keys.current()).not.toBe("key-from-before");
    const key = await lendTo(keys, ["studio"]);

    expect((await linkedTo(io, ["studio"])).current()).toBe(key);
  });

  test("a refused replacement gives out no key, and a retry finishes it", async () => {
    const { io, phone } = memoryKeys();
    const keys = await linkedTo(io, ["studio", "rpi"]);
    const first = await lendTo(keys, ["studio", "rpi"]);

    phone.refuse.add("rotate");
    keys.linked(["studio"]);
    await settled();
    expect(keys.current()).toBeNull();
    expect(await keys.lend("studio", first)).toBe(false);

    phone.refuse.clear();
    keys.retry();
    await settled();
    expect(keys.current()).toBe(phone.key);
    expect(keys.current()).not.toBe(first);
  });

  test("a Host that can't be recorded isn't sent the key", async () => {
    const { io, phone } = memoryKeys();
    const keys = await linkedTo(io, ["studio"]);

    phone.refuse.add("save");
    const sent = keys.lend("studio", keys.current() ?? "");

    await Promise.resolve(expect(sent).rejects.toThrow("errSecInteractionNotAllowed"));
  });

  test("a phone never linked makes no key", async () => {
    const { io, phone } = memoryKeys();

    expect((await linkedTo(io, [])).current()).toBeNull();
    expect(phone.key).toBeNull();
  });
});
