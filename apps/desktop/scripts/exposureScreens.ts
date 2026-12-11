#!/usr/bin/env node
/**
 * Exposure on fixtures (`#exposure/<scene>`, DESIGN.md Exposure) in Moonlit and light at
 * Balanced, or every density with `--densities`: Paper E1–E4 and E3's states. Needs a built app.
 *
 *   node scripts/exposureScreens.ts <out dir> [--densities]
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  scriptedElectron as electron,
  APP_DIR,
  electronBinary,
  sizeWindow,
} from "./lib/electron.ts";
import { seenUserData } from "./lib/userData.ts";

const out = process.argv[2] ?? join(tmpdir(), "polaris-exposure-screens");

const densities = process.argv.includes("--densities")
  ? (["calm", "balanced", "compact"] as const)
  : (["balanced"] as const);

mkdirSync(out, { recursive: true });

const home = mkdtempSync(join(tmpdir(), "polaris-exposure-screens-"));

const app = await electron.launch({
  executablePath: electronBinary(),
  // A mock Keychain: the screenshots need no secrets, and a background session can't unlock it.
  args: ["--use-mock-keychain", APP_DIR],
  env: {
    ...process.env,
    POLARIS_DESKTOP_USER_DATA: seenUserData(join(home, "user-data")),
    POLARIS_DESKTOP_HIDDEN: "1",
  },
});

const READY = {
  e1: "exposure-route-detail",
  e4: "exposure-route-detail",
  none: "exposure-no-services",
  worker: "exposure-no-routes",
  offline: "exposure-host-away",
  unlinked: "exposure-route-detail",
  failed: "exposure-unavailable",
} as const;

const SCENES = ["e1", "e4", "none", "worker", "offline", "unlinked", "failed"] as const;

try {
  const page = await app.firstWindow();

  await sizeWindow(app, 1440, 900);

  for (const theme of ["dark", "light"] as const) {
    for (const density of densities) {
      await page.evaluate(
        `window.polaris.request("settings.setAppearance", { patch: { theme: "${theme}", density: "${density}" } })`
      );

      for (const scene of SCENES) {
        await page.evaluate(`location.hash = "#exposure/${scene}"; location.reload()`);
        await page.getByTestId(READY[scene]).waitFor({ timeout: 20_000 });
        await page.locator(`html[data-theme="${theme}"]`).waitFor();
        await page.mouse.move(1300, 860);
        await page.waitForTimeout(500);
        const name = `exposure-${scene}-${theme}-${density}.png`;

        await page.screenshot({ path: join(out, name) });
        console.log(`exposure-screens: saved ${name}`);
      }
    }
  }
} finally {
  await app.close();
  rmSync(home, { recursive: true, force: true });
}
