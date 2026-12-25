import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { HostId } from "@polaris/protocol";
import { Option, Redacted, Result } from "effect";
import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";
import { userAccessRegistry } from "./registry.ts";

let root = "";

afterEach(() => removeTempDir(root));

const key = (n: number) => Redacted.make(n.toString(16).padStart(64, "0"));

/** One enrolled app, and requests from other keys until two of them share a one-character id. */
const colliding = () => {
  root = newTempDir("user-access-");

  const registry = userAccessRegistry({
    hostId: HostId.make("host-1"),
    file: join(root, "user-access.json"),
    maxRequests: 64,
    idLength: 1,
  });

  const owner = { id: 0 };
  registry.present(owner, { key: key(0), label: "Studio" });
  const requests = () => registry.stateFor(owner).requests;
  const seen = new Set<string>();

  for (let n = 1; n <= 17; n += 1) {
    registry.present({ id: n }, { key: key(n), label: `App ${n}` });
    const id = requests().at(-1)!.id;

    if (seen.has(id)) return { registry, owner, requests, id };
    seen.add(id);
  }

  throw new Error("17 keys over 16 ids always share one");
};

test("an id two requests share allows and denies neither", () => {
  const { registry, requests, id } = colliding();
  const before = requests().length;

  expect(Option.isNone(registry.allow(id))).toBe(true);
  expect(registry.deny(id)).toBe(false);
  expect(requests()).toHaveLength(before);
});

test("an id only one request has still allows it, and then revokes it", () => {
  const { registry, owner, requests, id } = colliding();
  const self = registry.stateFor(owner).enrolled[0]!.id;
  const single = requests().find((r) => r.id !== id && r.id !== self)!;

  expect(Option.getOrThrow(registry.allow(single.id)).label).toBe(single.label);
  expect(Result.isSuccess(registry.revoke(single.id))).toBe(true);
  expect(registry.stateFor(owner).enrolled.map((app) => app.label)).toEqual(["Studio"]);
});
