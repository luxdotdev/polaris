import { expect, test } from "bun:test";
import { worktreeIdentity } from "./checkoutIdentity.ts";

const made = {
  name: "feature",
  ino: 13n,
  birthtimeNs: 1_798_139_718_368_434_603n,
  commondirMtimeNs: 1_798_139_718_369_000_000n,
};

/** `touch` on `commondir`, and what a backdated one does to a creation time on APFS. */
const touched = { ...made, commondirMtimeNs: 1_900_000_000_000_000_000n };

const backdated = { ...made, birthtimeNs: 1_000_000_000_000_000_000n };

const identity = (facts: typeof made, platform: NodeJS.Platform) =>
  worktreeIdentity(facts, platform).identity;

test.each(["darwin", "linux", "win32"] as const)(
  "touching commondir keeps a Worktree's identity on %s (V-549)",
  (platform) => {
    expect(identity(touched, platform)).toBe(identity(made, platform));
  }
);

test.each(["darwin", "win32"] as const)(
  "a creation time moved back keeps the identity on %s, where the inode is enough",
  (platform) => {
    expect(identity(backdated, platform)).toBe(identity(made, platform));
    expect(identity({ ...made, ino: 14n }, platform)).not.toBe(identity(made, platform));
  }
);

test("on Linux a recreated directory given the same inode is another Worktree", () => {
  const again = { ...made, birthtimeNs: made.birthtimeNs + 1n };

  expect(identity(again, "linux")).not.toBe(identity(made, "linux"));

  // No creation time to tell them apart: commondir's mtime does.
  const old = { ...made, birthtimeNs: 0n };

  expect(identity({ ...old, commondirMtimeNs: old.commondirMtimeNs + 1n }, "linux")).not.toBe(
    identity(old, "linux")
  );
});
