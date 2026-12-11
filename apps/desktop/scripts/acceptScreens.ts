#!/usr/bin/env node
/**
 * The accept popover in every state of its view on fixtures (`#accept/states`), in Moonlit and
 * light at Balanced. Needs a built app.
 *
 *   node scripts/acceptScreens.ts <out dir>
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

const out = process.argv[2] ?? join(tmpdir(), "polaris-accept-screens");

mkdirSync(out, { recursive: true });

const home = mkdtempSync(join(tmpdir(), "polaris-accept-screens-"));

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

  await sizeWindow(app, 1340, 1500);

  for (const theme of ["dark", "light"] as const) {
    await page.evaluate(
      `window.polaris.request("settings.setAppearance", { patch: { theme: "${theme}", density: "balanced" } })`
    );
    await page.evaluate(`location.hash = "#accept/states"; location.reload()`);
    await page.getByTestId("accept-states").waitFor({ timeout: 20_000 });
    await page.locator(`html[data-theme="${theme}"]`).waitFor();
    await page.waitForTimeout(500);
    const name = `accept-states-${theme}.png`;

    await page.screenshot({ path: join(out, name), fullPage: true });
    console.log(`accept-screens: saved ${name}`);
  }
} finally {
  await app.close();
  rmSync(home, { recursive: true, force: true });
}
