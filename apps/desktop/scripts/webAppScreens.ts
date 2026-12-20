#!/usr/bin/env node
/**
 * Web App access on fixtures (`#web-app/states`, ENG-1704): the Remote access row in each state,
 * the open bind menu, browsers in Linked devices, the new-browser toast and the row in the real host
 * page (`#web-app/host`, measured in each density), in dark and light.
 * Needs a built app; reaches no host.
 *
 *   node scripts/webAppScreens.ts <out dir>
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scriptedElectron as electron, APP_DIR, electronBinary } from "./lib/electron.ts";
import { seenUserData } from "./lib/userData.ts";

const out = process.argv[2] ?? join(tmpdir(), "polaris-web-app-screens");

mkdirSync(out, { recursive: true });

const home = mkdtempSync(join(tmpdir(), "polaris-web-app-screens-"));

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

  page.on("pageerror", (e) => console.error(`web-app-screens: ${e.message}`));

  await page.setViewportSize({ width: 1340, height: 1000 });

  for (const theme of ["dark", "light"] as const) {
    await page.evaluate(
      `window.polaris.request("settings.setAppearance", { patch: { theme: "${theme}", density: "calm" } })`
    );
    await page.evaluate(`location.hash = "#web-app/states"; location.reload()`);
    await page.getByTestId("web-app-preview").waitFor({ timeout: 20_000 });
    await page.locator(`html[data-theme="${theme}"]`).waitFor({ state: "attached" });
    await page.waitForTimeout(800);

    const shot = async (name: string, target = page.locator("body")) => {
      await target.screenshot({ path: join(out, `${name}-${theme}.png`) });
      console.log(`web-app-screens: ${name}-${theme}.png`);
    };

    await page.screenshot({ path: join(out, `states-${theme}.png`), fullPage: true });
    await shot("devices", page.getByTestId("web-app-devices"));
    await shot("toast", page.locator("[data-sonner-toast]").first());

    await page
      .getByTestId("web-app-state-off, account chosen")
      .getByRole("combobox", { name: "Polaris account" })
      .click();
    await page.getByRole("listbox").waitFor();
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(out, `menu-${theme}.png`) });
    console.log(`web-app-screens: menu-${theme}.png`);
    await page.keyboard.press("Escape");

    // The real host page: its Remote access card beside the Daemon card in the two-column grid.
    for (const density of ["calm", "balanced", "compact"] as const) {
      await page.evaluate(
        `window.polaris.request("settings.setAppearance", { patch: { theme: "${theme}", density: "${density}" } })`
      );
      await page.evaluate(`location.hash = "#web-app/host"; location.reload()`);
      await page.getByTestId("web-app-account").waitFor({ timeout: 20_000 });
      await page.locator(`html[data-theme="${theme}"]`).waitFor({ state: "attached" });
      await page.waitForTimeout(800);

      const well = page.getByTestId("web-app-account");
      const caption = await well.locator("span.text-caption").first().boundingBox();
      const box = await well.boundingBox();

      // A consent caption squeezed by a fixed inset reads 0px wide and stretches the well (RDT P1).
      if (caption === null || box === null || caption.width < 200 || box.height > 200)
        throw new Error(
          `web-app-screens: host ${theme}/${density}: caption ${caption?.width ?? "?"}px wide, well ${box?.height ?? "?"}px tall`
        );
      console.log(
        `web-app-screens: host ${theme}/${density}: caption ${Math.round(caption.width)}px, well ${Math.round(box.height)}px`
      );

      if (density === "calm") await shot("host", page.getByTestId("web-app-preview"));
    }
  }
} finally {
  await app.close();
  rmSync(home, { recursive: true, force: true });
}
