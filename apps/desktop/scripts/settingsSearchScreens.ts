#!/usr/bin/env node
/**
 * Settings' nav search on fixtures, driven by real keys, in every theme and density, at the
 * 760px minimum window and at 1440px.
 *
 *   node scripts/settingsSearchScreens.ts --out <dir> [--build]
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

const THEMES = [
  { name: "moonlit", theme: "dark", darkTheme: "moonlit" },
  { name: "midnight", theme: "dark", darkTheme: "midnight" },
  { name: "light", theme: "light", darkTheme: "moonlit" },
] as const;

const DENSITIES = ["calm", "balanced", "compact"] as const;

const SIZES = [
  { width: 760, height: 560 },
  { width: 1440, height: 900 },
] as const;

const QUERIES = [
  { name: "empty", query: "" },
  { name: "results", query: "model" },
  { name: "none", query: "a setting that Polaris does not have anywhere" },
] as const;

const home = mkdtempSync(join(tmpdir(), "pss-"));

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

const appearance = async (
  page: Page,
  { theme, darkTheme }: (typeof THEMES)[number],
  density: string
) => {
  await page.evaluate(
    `window.polaris.request("settings.setAppearance", { patch: ${JSON.stringify({ theme, darkTheme, density })} })`
  );
  await page
    .locator(
      `html[data-theme="${theme}"][data-theme-dark="${darkTheme}"][data-density="${density}"]`
    )
    .waitFor({ state: "attached" });
};

const field = (page: Page) => page.getByRole("combobox", { name: "Search settings" });

const open = async (page: Page) => {
  await page.evaluate(`location.hash = "#settings/appearance"; location.reload()`);
  await page.waitForLoadState("domcontentloaded");
  await field(page).waitFor({ timeout: 20_000 });
};

const shown = (page: Page) => page.locator("[data-section]").getAttribute("data-section");

const expectSection = async (page: Page, wanted: string | null) => {
  const got = (await page.getByTestId("settings").count()) === 0 ? null : await shown(page);

  if (got !== wanted) throw new Error(`expected section ${wanted}, got ${got}`);
};

/** ⌘F, type, ↵ opens; esc clears, then closes. */
const keys = async (page: Page) => {
  await open(page);
  await page.keyboard.press("ControlOrMeta+f");
  await page.keyboard.type("vim");
  await page.keyboard.press("Enter");
  await expectSection(page, "editor");
  await page.keyboard.press("Escape");
  await expectSection(page, "editor");

  if ((await field(page).inputValue()) !== "") throw new Error("esc left the query");
  await page.keyboard.press("Escape");
  await expectSection(page, null);
  console.log("screens: keys ok");
};

try {
  const page = await app.firstWindow();

  await keys(page);

  for (const theme of THEMES)
    for (const density of DENSITIES)
      for (const size of SIZES) {
        await page.setViewportSize(size);
        await appearance(page, theme, density);
        await open(page);

        for (const { name, query } of QUERIES) {
          await field(page).fill(query);
          await page.waitForTimeout(150);
          const path = join(out, `${name}-${theme.name}-${density}-${size.width}.png`);

          await page.screenshot({ path });
          console.log(`screens: ${path}`);
        }
      }
} finally {
  await app.close();
  rmSync(home, { recursive: true, force: true });
}
