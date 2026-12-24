import { rejects } from "node:assert/strict";
import { lstatSync, realpathSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { tempDir, write } from "../../git/testing.ts";
import { posixTest } from "../../platform/testing.ts";
import { type Identify, isOpenedAt } from "./opened.ts";
import { type Entry, openEntry, scanFolder } from "./tree.ts";

/** What Windows reports about the file now at a path. */
const identify: Identify = (path) => {
  const { dev, ino } = lstatSync(path, { bigint: true });

  return { path: realpathSync(path), dev, ino };
};

const setup = async () => {
  const root = realpathSync(tempDir());
  write(root, "tree/sub/file", "public");
  write(root, "outside/file", "secret");
  const tree = join(root, "tree");
  const { entries } = await scanFolder(tree, new AbortController().signal);
  const entry = entries.find(({ name }) => name === "sub/file")!;

  return { root, tree, entry };
};

/** The entry as the walk records it while `sub` leads outside the tree. */
const outsideEntry = (root: string, entry: Entry): Entry => {
  const stat = lstatSync(join(root, "outside/file"), { bigint: true });

  return {
    ...entry,
    size: Number(stat.size),
    modified: Number(stat.mtimeMs),
    mtimeNs: stat.mtimeNs,
    ctimeNs: stat.ctimeNs,
    dev: stat.dev,
    ino: stat.ino,
  };
};

const posix = posixTest("links stand in for junctions");

posix("V-440: Windows refuses a file opened through a folder swapped out and back", async () => {
  const { root, tree, entry } = await setup();
  const sub = join(tree, "sub");
  renameSync(sub, join(root, "aside"));
  symlinkSync(join(root, "outside"), sub);

  const swapBack: Identify = (path) => {
    renameSync(sub, join(root, "link"));
    renameSync(join(root, "aside"), sub);

    return identify(path);
  };

  const opened = openEntry(tree, outsideEntry(root, entry), { os: "win32", identify: swapBack });
  await rejects(opened, { code: "ESTALE" });
});

posix("V-440: Windows refuses a file whose folder is still a link", async () => {
  const { root, tree, entry } = await setup();
  renameSync(join(tree, "sub"), join(root, "aside"));
  symlinkSync(join(root, "outside"), join(tree, "sub"));

  const opened = openEntry(tree, outsideEntry(root, entry), { os: "win32", identify });
  await rejects(opened, { code: "ESTALE" });
});

posix("V-440: a platform that can't identify the open file fails closed", async () => {
  const { tree, entry } = await setup();

  const broken: Identify = () => {
    throw new Error("kernel32 is not available");
  };

  for (const platform of [
    { os: "win32", identify: broken },
    { os: "freebsd", identify },
  ])
    await rejects(openEntry(tree, entry, platform), { code: "ESTALE" });
});

posix("Windows opens an ordinary file it can identify", async () => {
  const { tree, entry } = await setup();
  const handle = await openEntry(tree, entry, { os: "win32", identify });

  try {
    expect(await handle.readFile("utf8")).toBe("public");
  } finally {
    await handle.close();
  }
});

test("ENG-1781: Windows refuses another file whose id differs only past 2^53", async () => {
  const path = "C:\\tree\\file";
  const id = 2n ** 60n + 1n;

  const same = (found: bigint, opened: bigint) =>
    isOpenedAt({ os: "win32", identify: () => ({ path, dev: 7n, ino: found }) }, path, 3, {
      dev: 7n,
      ino: opened,
    });

  expect(await same(id, id)).toBe(true);
  expect(await same(id + 1n, id)).toBe(false);
  // A stat's signed reading of the same 64 bits.
  expect(await same(2n ** 64n - 5n, -5n)).toBe(true);
});
