import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { directory, sessionDirectories } from "./commandNotes.ts";

test("a command in the session's own directory has no note, whichever way the Harness spells it", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "polaris-notes-")));

  try {
    const real = join(root, "real");
    const link = join(root, "link");
    mkdirSync(real);
    symlinkSync(real, link, "junction");
    const noteOf = directory(sessionDirectories(link));

    expect([link, real, `${link}/`, "."].map(noteOf)).toEqual([null, null, null, null]);
    expect(noteOf(join(link, "src"))).toBe(`Runs in ${join(link, "src")}.`);
    expect(noteOf("src")).toBe("Runs in src.");
    // `out` may link elsewhere, whose parent isn't the session's directory.
    expect(noteOf("out/..")).toBe("Runs in out/...");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
