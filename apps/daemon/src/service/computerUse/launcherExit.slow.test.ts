import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { suiteTempDir } from "../../platform/tempDir.testing.ts";
import { launcherRuns, MAC_ONLY } from "./helper.testing.ts";

const createDir = suiteTempDir("polaris-launcher-exit-");

const fixture = join(import.meta.dir, "fixtures", "launcher-exit.c");

describe.skipIf(!launcherRuns)(`the launcher reaps an exiting tool${MAC_ONLY}`, () => {
  let probe = "";

  beforeAll(() => {
    probe = join(createDir(), "launcher-exit");

    const built = Bun.spawnSync(
      [
        "/usr/bin/clang",
        "-Wall",
        "-Wextra",
        "-Werror",
        "-framework",
        "Security",
        "-framework",
        "CoreFoundation",
        fixture,
        "-o",
        probe,
      ],
      { timeout: 20_000 }
    );

    expect(built.exitCode, built.stderr.toString()).toBe(0);
  }, 60_000);

  test.each(["notification", "registration"])(
    "reaps correctly when exit races %s",
    (ordering) => {
      const result = Bun.spawnSync([probe, ordering], { timeout: 10_000 });

      expect(result.exitCode, result.stderr.toString()).toBe(0);
    },
    60_000
  );
});
