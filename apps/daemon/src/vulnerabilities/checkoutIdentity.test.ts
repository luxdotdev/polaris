import { expect, test } from "bun:test";
import { sameWorktree, worktreeIdentity } from "./checkoutIdentity.ts";

const made = {
  name: "feature",
  ino: 13n,
  birthtimeNs: 1_798_139_718_368_434_603n,
  commondirMtimeNs: 1_798_139_718_369_000_000n,
};

/** `touch` on `commondir`, and what a backdated one does to a creation time on APFS. */
const touched = { ...made, commondirMtimeNs: 1_900_000_000_000_000_000n };

const backdated = { ...made, birthtimeNs: 1_000_000_000_000_000_000n };

const tree = { ino: 90n, birthtimeNs: 1_798_139_718_368_000_000n };

const both = (
  from: typeof tree,
  admin: typeof made | undefined,
  platform: NodeJS.Platform
): string => worktreeIdentity({ tree: from, admin }, platform)?.identity ?? "none";

const identity = (facts: typeof made, platform: NodeJS.Platform) => both(tree, facts, platform);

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

const renamed = { ...made, name: "feature2" };

const copied = {
  ...renamed,
  ino: 70n,
  birthtimeNs: made.birthtimeNs + 9n,
  commondirMtimeNs: made.commondirMtimeNs + 9n,
};

const remade = { ino: 91n, birthtimeNs: tree.birthtimeNs + 9n };

test.each(["darwin", "linux", "win32"] as const)(
  "on %s either directory is enough, and two new ones are another Worktree (ENG-1806)",
  (platform) => {
    const first = both(tree, made, platform);

    for (const admin of [renamed, copied, { ...copied, name: made.name }, undefined])
      expect(sameWorktree(first, both(tree, admin, platform))).toBe(true);
    expect(sameWorktree(first, both(remade, made, platform))).toBe(true);
    expect(sameWorktree(first, both(remade, copied, platform))).toBe(false);
  }
);

test("on Linux a working tree given a removed one's inode is another Worktree", () => {
  const first = both(tree, made, "linux");
  const undated = { ino: tree.ino, birthtimeNs: 0n };

  expect(sameWorktree(first, both({ ...remade, ino: tree.ino }, copied, "linux"))).toBe(false);
  // No creation time to tell them apart: the inode alone says nothing.
  expect(sameWorktree(both(undated, made, "linux"), both(undated, copied, "linux"))).toBe(false);
});
