#!/usr/bin/env node
/**
 * Settings → Views and the title bar's mode switch (Paper "Polaris — View Presets", VP1–VP5),
 * dark and light: Full-stack, Security, Custom from Security, then Minimal with Traces opened
 * from the Command Palette. Each step goes through the real Client Setting.
 *
 *   node scripts/viewsScreens.ts --out <dir> [--build]
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { type Page } from "playwright-core";
import { scriptedElectron as electron, APP_DIR, electronBinary } from "./lib/electron.ts";
import { seenUserData } from "./lib/userData.ts";
import { startDaemon } from "./lib/daemon.ts";

const args = process.argv.slice(2);

const at = args.indexOf("--out");

const out = at === -1 ? null : (args[at + 1] ?? null);

if (out === null) throw new Error("--out <dir> is required");

if (args.includes("--build"))
  spawnSync("bun", [join(APP_DIR, "scripts/build.ts"), "--no-app"], { stdio: "inherit" });

// A short path: the Daemon's Unix socket lives under it.
const home = mkdtempSync("/tmp/pvw-");

const daemon = await startDaemon({ home, benchHarness: true });

const app = await electron.launch({
  executablePath: electronBinary(),
  args: ["--use-mock-keychain", APP_DIR],
  env: {
    ...process.env,
    POLARIS_DESKTOP_LOCAL_SOCKET: daemon.socketPath,
    POLARIS_DESKTOP_BENCH_HARNESS: "1",
    POLARIS_DESKTOP_USER_DATA: seenUserData(join(home, "user-data")),
    POLARIS_DESKTOP_HIDDEN: "1",
  },
});

const look = async (page: Page, theme: "dark" | "light") => {
  await page.evaluate(
    `window.polaris.request("settings.setAppearance", { patch: { theme: "${theme}" } })`
  );
  await page.locator(`html[data-theme="${theme}"]`).waitFor({ state: "attached" });
  await page.waitForTimeout(300);
};

const shot = async (page: Page, name: string) => {
  const path = join(out, `${name}.png`);

  await page.waitForTimeout(250);
  await page.screenshot({ path });
  console.log(`screens: ${path}`);
};

const openViews = async (page: Page) => {
  await page.keyboard.press("Meta+Comma");
  await page
    .getByRole("navigation", { name: "Settings" })
    .getByText("Views", { exact: true })
    .click();
  await page.getByRole("radiogroup", { name: "View preset" }).waitFor();
};

const preset = (page: Page, name: string) =>
  page.getByRole("radiogroup", { name: "View preset" }).getByRole("radio", { name }).click();

try {
  const page = await app.firstWindow();

  await page.setViewportSize({ width: 1440, height: 1000 });
  mkdirSync(out, { recursive: true });
  await page.getByRole("radiogroup", { name: "Mode" }).waitFor();

  for (const theme of ["dark", "light"] as const) {
    await look(page, theme);
    await openViews(page);
    await preset(page, "Full-stack");
    await shot(page, `vp1-full-stack-${theme}`);
    await preset(page, "Security");
    await shot(page, `vp3-security-${theme}`);
    await page.getByRole("switch", { name: "Traces" }).click();
    await shot(page, `vp4-custom-${theme}`);
    await preset(page, "Minimal");
    await shot(page, `vp2-minimal-${theme}`);
    // Minimal hides Traces; the Command Palette still opens it, dashed at the switch's end.
    await page.keyboard.press("Meta+Shift+P");
    await page.keyboard.type("Go to Traces");
    await page.keyboard.press("Enter");
    await shot(page, `vp5-minimal-traces-from-palette-${theme}`);
    await openViews(page);
    await preset(page, "Full-stack");
  }
} finally {
  await app.close();
  await daemon.stop();
  rmSync(home, { recursive: true, force: true });
}
