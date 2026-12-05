import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ConstellationSettings } from "@polaris/protocol";
import { Effect } from "effect";
import {
  ConstellationDefaultsPath,
  getDefaults,
  navigatorOnStart,
  setDefaults,
} from "./defaults.ts";
import { hostSettings, storeForLegacy } from "../settings/index.ts";
import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";

test("Host defaults round-trip atomically and ignore changes to migrated files", async () => {
  const dir = newTempDir("c1-defaults-");
  const path = join(dir, "settings.json");

  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        expect((yield* getDefaults).branchPrefix).toBeUndefined();
        const settings = ConstellationSettings.make({ branchPrefix: "team", transfer: "bundle" });
        yield* setDefaults(settings);
        expect(yield* getDefaults).toEqual(settings);
        writeFileSync(path, "broken");
        expect((yield* getDefaults).branchPrefix).toBe("team");
      }).pipe(Effect.provideService(ConstellationDefaultsPath, path))
    );
  } finally {
    removeTempDir(dir);
  }
});

test("the navigator switch round-trips between the defaults and the generic settings", async () => {
  const dir = newTempDir("c1-navigator-", { short: true });
  const path = join(dir, "constellation-settings.json");
  const store = hostSettings(storeForLegacy(path));

  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        expect(yield* navigatorOnStart).toBe(false);
        expect(store.get("constellation.navigator").value).toBeNull();

        yield* setDefaults(ConstellationSettings.make({ branchPrefix: "team", navigator: true }));
        expect((yield* getDefaults).navigator).toBe(true);
        expect(yield* navigatorOnStart).toBe(true);
        expect(store.get("constellation.navigator").value).toBe(true);

        store.set("constellation.navigator", false);
        expect(yield* navigatorOnStart).toBe(false);
        expect((yield* getDefaults).branchPrefix).toBe("team");
        expect(() => store.set("constellation.navigator", "on")).toThrow();
        expect((yield* getDefaults).navigator).toBe(false);
      }).pipe(Effect.provideService(ConstellationDefaultsPath, path))
    );
  } finally {
    removeTempDir(dir);
  }
});
