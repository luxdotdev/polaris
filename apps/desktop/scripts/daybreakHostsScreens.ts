#!/usr/bin/env node
/**
 * Settings → Reviewer and Sessions with a Daybreak pick that one of two hosts can't save (ADR
 * 0147), dark and light, at the 760px minimum window and at 1440px.
 *
 *   node scripts/daybreakHostsScreens.ts --out <dir> [--build]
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

const WIDTHS = [760, 1440] as const;

const SCENES = [
  { scene: "daybreak-reviewer", height: 900 },
  { scene: "daybreak-replies", height: 1600 },
] as const;

const home = mkdtempSync(join(tmpdir(), "pdh-"));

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

const appearance = async (page: Page, theme: string) => {
  await page.evaluate(
    `window.polaris.request("settings.setAppearance", { patch: { theme: "${theme}" } })`
  );
  await page.locator(`html[data-theme="${theme}"]`).waitFor({ state: "attached" });
};

try {
  const page = await app.firstWindow();

  for (const { scene, height } of SCENES)
    for (const theme of THEMES)
      for (const width of WIDTHS) {
        await page.setViewportSize({
          width,
          height,
        });
        await appearance(page, theme);
        await page.evaluate(`location.hash = "#settings/${scene}"; location.reload()`);
        await page.waitForLoadState("domcontentloaded");
        await page.getByTestId("left-out").waitFor({ timeout: 20_000 });
        await page.waitForTimeout(700);
        const path = join(out, `${scene}-${theme}-${width}.png`);

        await page.screenshot({ path });
        console.log(`screens: ${path}`);
      }
} finally {
  await app.close();
  rmSync(home, { recursive: true, force: true });
}
