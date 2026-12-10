#!/usr/bin/env node
/**
 * Settings → Product telemetry (Paper T1/T1L) and its transcript notice (T2/T2L) on fixture
 * Daemons, in Moonlit and light at every density, at the 760px minimum window and at 1440px:
 * every scene in `#settings/telemetry…`.
 *
 *   node scripts/telemetryScreens.ts --out <dir> [--build]
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { type Page } from "playwright-core";
import { scriptedElectron as electron, APP_DIR, electronBinary } from "./lib/electron.ts";

const args = process.argv.slice(2);

const at = args.indexOf("--out");

const out = at === -1 ? null : (args[at + 1] ?? null);

if (out === null) throw new Error("--out <dir> is required");

if (args.includes("--build"))
  spawnSync("bun", [join(APP_DIR, "scripts/build.ts"), "--no-app"], { stdio: "inherit" });

const THEMES = ["dark", "light"] as const;

const DENSITIES = ["calm", "balanced", "compact"] as const;

const WIDTHS = [760, 1440] as const;

const SCENES = [
  { scene: "telemetry", ready: '[data-testid="telemetry-map"]', height: 1800 },
  { scene: "telemetry-new", ready: '[data-testid="telemetry-map"]', height: 1800 },
  { scene: "telemetry-error", ready: '[data-testid="telemetry-map"]', height: 1800 },
  { scene: "telemetry-notice", ready: '[data-testid="telemetry-notice"]', height: 460 },
] as const;

const home = mkdtempSync(join(tmpdir(), "ptl-"));

const userData = join(home, "user-data");

mkdirSync(userData, { recursive: true });

mkdirSync(out, { recursive: true });

writeFileSync(
  join(userData, "settings.json"),
  JSON.stringify({ welcomeSeen: true, local: { enabled: false } })
);

const app = await electron.launch({
  executablePath: electronBinary(),
  args: ["--use-mock-keychain", APP_DIR],
  env: { ...process.env, POLARIS_DESKTOP_USER_DATA: userData, POLARIS_DESKTOP_HIDDEN: "1" },
});

const appearance = async (page: Page, theme: string, density: string) => {
  await page.evaluate(
    `window.polaris.request("settings.setAppearance", { patch: { theme: "${theme}", density: "${density}" } })`
  );
  await page
    .locator(`html[data-theme="${theme}"][data-density="${density}"]`)
    .waitFor({ state: "attached" });
};

try {
  const page = await app.firstWindow();

  for (const { scene, ready, height } of SCENES)
    for (const theme of THEMES)
      for (const density of DENSITIES)
        for (const width of WIDTHS) {
          await page.setViewportSize({
            width: scene === "telemetry-notice" ? Math.min(width, 960) : width,
            height,
          });
          await appearance(page, theme, density);
          await page.evaluate(`location.hash = "#settings/${scene}"; location.reload()`);
          await page.waitForLoadState("domcontentloaded");
          await page.locator(ready).first().waitFor({ timeout: 20_000 });
          await page.waitForTimeout(700);
          const path = join(out, `${scene}-${theme}-${density}-${width}.png`);

          await page.screenshot({ path });
          console.log(`screens: ${path}`);
        }
} finally {
  await app.close();
  rmSync(home, { recursive: true, force: true });
}
