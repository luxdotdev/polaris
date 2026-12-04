#!/usr/bin/env node
/**
 * Screenshots of the model picker's gated security Models (ENG-1084) on fixtures
 * (`#preview/security*`): CVP badges and the Security filter on Claude Code, Daybreak Blue
 * granted and refused on Codex, and the filter still on after a reload. Both themes.
 *
 *   node scripts/securityPickerScreens.ts --out <dir> [--build]
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { startDaemon } from "./lib/daemon.ts";
import { scriptedElectron as electron, APP_DIR, electronBinary } from "./lib/electron.ts";

const args = process.argv.slice(2);

const at = args.indexOf("--out");

const out = at === -1 ? null : (args[at + 1] ?? null);

if (out === null) throw new Error("usage: node scripts/securityPickerScreens.ts --out <dir>");

if (args.includes("--build"))
  spawnSync("bun", [join(APP_DIR, "scripts/build.ts"), "--no-app"], { stdio: "inherit" });

mkdirSync(out, { recursive: true });

const home = mkdtempSync("/tmp/psec-");

const daemon = await startDaemon({ home, benchHarness: true });

const app = await electron.launch({
  executablePath: electronBinary(),
  // A mock Keychain: the screenshots need no secrets, and a background session can't unlock it.
  args: ["--use-mock-keychain", APP_DIR],
  env: {
    ...process.env,
    POLARIS_DESKTOP_LOCAL_SOCKET: daemon.socketPath,
    POLARIS_DESKTOP_BENCH_HARNESS: "1",
    POLARIS_DESKTOP_USER_DATA: join(home, "user-data"),
    POLARIS_DESKTOP_HIDDEN: "1",
  },
});

const appearance = async (page: Page, theme: "dark" | "light") => {
  await page.evaluate(
    `Promise.all([window.polaris.request("settings.setTheme", { theme: "${theme}" }), window.polaris.request("settings.setDensity", { density: "balanced" })])`
  );
  await page.locator(`html[data-theme="${theme}"]`).waitFor({ state: "attached" });
  await page.waitForTimeout(300);
};

/** The composer and its open picker, in both themes. */
const shoot = async (page: Page, name: string) => {
  for (const theme of ["dark", "light"] as const) {
    await appearance(page, theme);
    const card = await page.getByTestId("model-card").boundingBox();
    const chip = await page.getByTestId("model-picker").first().boundingBox();

    if (card === null || chip === null) throw new Error(`${name}: the picker isn't open`);
    const x = Math.max(0, Math.min(card.x, chip.x) - 24);
    const y = Math.max(0, Math.min(card.y, chip.y) - 24);
    const right = Math.max(card.x + card.width, chip.x + chip.width) + 24;
    const bottom = Math.max(card.y + card.height, chip.y + chip.height) + 24;
    const path = join(out, `${name}-${theme}.png`);

    await page.screenshot({ path, clip: { x, y, width: right - x, height: bottom - y } });
    console.log(`screens: ${path}`);
  }
};

const load = async (page: Page, scene: string, ready: string) => {
  await page.evaluate(`location.hash = "#preview/${scene}"; location.reload()`);
  await page.waitForLoadState("domcontentloaded");
  await page.getByTestId(ready).first().waitFor({ timeout: 60_000 });
};

const openPicker = async (page: Page) => {
  await page.getByTestId("model-picker").first().click();
  await page.getByTestId("model-card").waitFor();
  await page.waitForTimeout(300);
};

const filter = async (page: Page, to: "All" | "Security") => {
  await page.getByRole("radio", { name: to, exact: true }).click();
  await page.waitForTimeout(250);
};

try {
  const page = await app.firstWindow();

  await page.setViewportSize({ width: 1280, height: 860 });
  await page.evaluate(`localStorage.removeItem("polaris.modelPicker.filter")`);

  await load(page, "security", "session-panel");
  await openPicker(page);
  await shoot(page, "claude-cvp-all");
  await filter(page, "Security");
  await shoot(page, "claude-cvp-security");

  // Remembered: a reload opens on Security.
  await load(page, "security-new", "new-session");
  await page.getByTestId("harness-codex").click();
  await openPicker(page);
  await shoot(page, "codex-daybreak-granted-security");
  await filter(page, "All");
  await page.getByTestId("more-models").click();
  await shoot(page, "codex-daybreak-granted-all");

  await load(page, "security-denied", "new-session");
  await page.getByTestId("harness-codex").click();
  await openPicker(page);
  await page.getByTestId("more-models").click();
  await shoot(page, "codex-daybreak-denied-all");
  await filter(page, "Security");
  await shoot(page, "codex-daybreak-denied-security");
} finally {
  await app.close();
  await daemon.stop();
  rmSync(home, { recursive: true, force: true });
}
