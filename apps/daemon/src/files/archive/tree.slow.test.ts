import { rejects } from "node:assert/strict";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "../../git/testing.ts";
import { posixTest } from "../../platform/testing.ts";
import { createDirectoryReader, directoryEntries } from "./directory.ts";
import { scanFolder } from "./tree.ts";

posixTest("Unix symlinks")(
  "an oversized flat directory exhausts the scan budget even when all paths are skipped",
  async () => {
    const path = tempDir();

    // More than 8 MiB of names, without enough entries to reach the separate count limit.
    for (let i = 0; i < 33_000; i++) {
      symlinkSync("missing", join(path, String(i).padStart(255, "x")));
    }

    const fallback = createDirectoryReader(() => {
      throw new Error("No native library");
    });

    for (const read of [directoryEntries, fallback]) {
      await rejects(scanFolder(path, new AbortController().signal, read), {
        code: "EFBIG",
        path,
      });
    }
  },
  60_000
);
