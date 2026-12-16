import { rejects } from "node:assert/strict";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { newTempDir, removeTempDirSettled } from "../../platform/tempDir.testing.ts";
import { posixTest } from "../../platform/testing.ts";
import { createDirectoryReader } from "./directory.ts";
import { scanFolder } from "./tree.ts";

posixTest("Unix symlinks")(
  "an oversized flat directory exhausts the scan budget even when all paths are skipped",
  async () => {
    // Removed here, not in an afterEach hook, so 33k deletions get the test's timeout.
    const path = newTempDir();

    try {
      // More than 8 MiB of names, without enough entries to reach the separate count limit.
      for (let i = 0; i < 33_000; i++) {
        symlinkSync("missing", join(path, String(i).padStart(255, "x")));
      }

      const fallback = createDirectoryReader(() => {
        throw new Error("No native library");
      });

      for (const read of [undefined, fallback]) {
        await rejects(scanFolder(path, new AbortController().signal, read), {
          code: "EFBIG",
          path,
        });
      }
    } finally {
      await removeTempDirSettled(path);
    }
  },
  60_000
);
