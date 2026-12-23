import { afterEach, beforeEach, expect } from "bun:test";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { posixTest } from "../../platform/testing.ts";
import { type Anchor, anchorOf, openBeneath } from "./anchor.ts";

const anchorTest = posixTest("roots are anchored through POSIX openat (ENG-1108)");

let dir = "";

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "polaris-anchor-")));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

const anchored = (root: string): Anchor => {
  const anchor = anchorOf(root);

  if (anchor === null) throw new Error(`${root} was not anchored`);

  return anchor;
};

const textBeneath = (anchor: Anchor, path: string) => {
  const fd = openBeneath(anchor, path);

  if (fd === null) return null;

  try {
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
};

anchorTest("an ancestor swapped after a root is anchored redirects nothing", () => {
  for (const [parent, text] of [
    ["parent", "ours"],
    ["other", "theirs"],
  ] as const) {
    mkdirSync(join(dir, parent, "root", "sub"), { recursive: true });
    writeFileSync(join(dir, parent, "root", "sub", "report.sarif"), text);
  }

  const anchor = anchored(join(dir, "parent", "root"));

  try {
    renameSync(join(dir, "parent"), join(dir, "moved"));
    renameSync(join(dir, "other"), join(dir, "parent"));

    expect(textBeneath(anchor, "sub/report.sarif")).toBe("ours");
  } finally {
    anchor.close();
  }
});

anchorTest("a user's symlink on the way to a root, relative or absolute, anchors nothing", () => {
  mkdirSync(join(dir, "real", "root"), { recursive: true });
  symlinkSync("real", join(dir, "relative"));
  symlinkSync(join(dir, "real"), join(dir, "absolute"));

  expect(anchorOf(join(dir, "relative", "root"))).toBeNull();
  expect(anchorOf(join(dir, "absolute", "root"))).toBeNull();
});

anchorTest("a FIFO on the way to a root anchors nothing, without waiting for a writer", () => {
  Bun.spawnSync(["mkfifo", join(dir, "pipe")]);

  expect(existsSync(join(dir, "pipe"))).toBe(true);
  expect(anchorOf(join(dir, "pipe", "root"))).toBeNull();
});

/** A symlink the superuser owns: macOS's `/var`, and `/var/run` on Linux. */
const SYSTEM_LINK = process.platform === "darwin" ? "/var" : "/var/run";

anchorTest("a root behind the system's own symlink is anchored at its real path", () => {
  const anchor = anchored(SYSTEM_LINK);
  anchor.close();

  expect(anchor.real).toBe(realpathSync(SYSTEM_LINK));
});

anchorTest("nothing outside a root is opened beneath it", () => {
  mkdirSync(join(dir, "root"));
  writeFileSync(join(dir, "outside"), "outside");
  symlinkSync("../outside", join(dir, "root", "link"));
  const anchor = anchored(join(dir, "root"));

  try {
    expect(textBeneath(anchor, "../outside")).toBeNull();
    expect(textBeneath(anchor, "..\0/outside")).toBeNull();
    expect(textBeneath(anchor, "link")).toBeNull();
  } finally {
    anchor.close();
  }
});
