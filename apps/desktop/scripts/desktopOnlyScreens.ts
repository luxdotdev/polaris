#!/usr/bin/env node
/**
 * The Web App without Desktop App only surfaces (`#desktop-only/states`, ENG-1705): the title bar,
 * a Desktop App only view and Settings, in dark and light. Needs a built app; reaches no host.
 *
 *   node scripts/desktopOnlyScreens.ts <out dir>
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scriptedElectron as electron, APP_DIR, electronBinary } from "./lib/electron.ts";
import { seenUserData } from "./lib/userData.ts";

const out = process.argv[2] ?? join(tmpdir(), "polaris-desktop-only-screens");

mkdirSync(out, { recursive: true });

const home = mkdtempSync(join(tmpdir(), "polaris-desktop-only-screens-"));

const app = await electron.launch({
  executablePath: electronBinary(),
  args: ["--use-mock-keychain", APP_DIR],
  env: {
    ...process.env,
    POLARIS_DESKTOP_USER_DATA: seenUserData(join(home, "user-data")),
    POLARIS_DESKTOP_HIDDEN: "1",
  },
});

try {
  const page = await app.firstWindow();

  page.on("pageerror", (e) => console.error(`desktop-only-screens: ${e.message}`));
  await page.setViewportSize({ width: 1260, height: 1000 });

  for (const theme of ["dark", "light"] as const) {
    await page.evaluate(
      `window.polaris.request("settings.setAppearance", { patch: { theme: "${theme}", density: "calm" } })`
    );
    await page.evaluate(`location.hash = "#desktop-only/states"; location.reload()`);
    await page.getByTestId("desktop-only-preview").waitFor({ timeout: 20_000 });
    await page.locator(`html[data-theme="${theme}"]`).waitFor({ state: "attached" });
    await page.waitForTimeout(800);

    for (const part of ["title bar", "view", "settings", "views"] as const) {
      const name = `${part.replace(" ", "-")}-${theme}.png`;

      await page.getByTestId(`desktop-only-${part}`).screenshot({ path: join(out, name) });
      console.log(`desktop-only-screens: ${name}`);
    }
  }
} finally {
  await app.close();
  rmSync(home, { recursive: true, force: true });
}
