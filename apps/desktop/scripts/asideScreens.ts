#!/usr/bin/env node
/**
 * Output's Aside tab (ADR 0125) on fixtures (`#preview/aside-*`): every state in both themes,
 * the densities on the answered one, `/btw` in the session's `/` menu, and Bring into session
 * filling the composer.
 *
 *   node scripts/asideScreens.ts --out <dir> [--build]
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Page } from "playwright-core";
import { startDaemon } from "./lib/daemon.ts";
import {
  scriptedElectron as electron,
  APP_DIR,
  electronBinary,
  sizeWindow,
} from "./lib/electron.ts";
import { seenUserData } from "./lib/userData.ts";

const args = process.argv.slice(2);

const at = args.indexOf("--out");

const out = at === -1 ? null : (args[at + 1] ?? null);

if (out === null) throw new Error("--out <dir> is required");

mkdirSync(out, { recursive: true });

if (args.includes("--build"))
  spawnSync("bun", [join(APP_DIR, "scripts/build.ts"), "--no-app"], { stdio: "inherit" });

const home = mkdtempSync(join(tmpdir(), "polaris-aside-"));

const daemon = await startDaemon({ home, benchHarness: true });

const app = await electron.launch({
  executablePath: electronBinary(),
  // A mock Keychain: the screenshots need no secrets, and a background session can't unlock it.
  args: ["--use-mock-keychain", APP_DIR],
  env: {
    ...process.env,
    POLARIS_DESKTOP_LOCAL_SOCKET: daemon.socketPath,
    POLARIS_DESKTOP_BENCH_HARNESS: "1",
    POLARIS_DESKTOP_USER_DATA: seenUserData(join(home, "user-data")),
    POLARIS_DESKTOP_HIDDEN: "1",
  },
});

const STATES = [
  ["aside-empty", "aside-empty"],
  ["aside-answering", "aside-entry"],
  ["aside-answered", "aside-entry"],
  ["aside-failed", "aside-failed"],
  ["aside-stopped", "aside-entry"],
  ["aside-refused", "aside-refusal"],
  ["aside-away", "aside-entry"],
] as const;

const appearance = async (page: Page, theme: string, density: string) => {
  await page.evaluate(
    `window.polaris.request("settings.setAppearance", { patch: { theme: "${theme}", density: "${density}" } })`
  );
  await page
    .locator(`html[data-theme="${theme}"][data-density="${density}"]`)
    .waitFor({ state: "attached" });
  await page.waitForTimeout(500);
};

const shoot = async (page: Page, name: string) => {
  const path = join(out, `${name}.png`);

  await page.mouse.move(5, 5);
  await page.waitForTimeout(300);
  await page.screenshot({ path });
  console.log(`aside: ${path}`);
};

const open = async (page: Page, scene: string, testId: string) => {
  await page.evaluate(`location.hash = "#preview/${scene}"; location.reload()`);
  await page.waitForLoadState("domcontentloaded");
  await page.getByTestId(testId).first().waitFor({ timeout: 20_000 });
  await page.waitForTimeout(1000);
};

try {
  const page = await app.firstWindow();

  await sizeWindow(app, 1440, 900);

  for (const theme of ["dark", "light"])
    for (const [scene, testId] of STATES) {
      await open(page, scene, testId);
      await appearance(page, theme, "balanced");
      await shoot(page, `${scene}-${theme}`);
    }

  for (const density of ["calm", "compact"]) {
    await open(page, "aside-answered", "aside-entry");
    await appearance(page, "dark", density);
    await shoot(page, `aside-answered-dark-${density}`);
  }

  await appearance(page, "dark", "balanced");

  // `/btw` in the session's `/` menu, then typed through to a chip with its question.
  await open(page, "aside-answered", "aside-entry");
  await page.getByTestId("composer-input").click();
  await page.keyboard.type("/bt");
  await page.waitForTimeout(500);
  await shoot(page, "btw-menu");
  await page.keyboard.press("Escape");
  await page.keyboard.type("w Would a fake clock fix it?");
  await page.waitForTimeout(300);
  await shoot(page, "btw-typed");

  await open(page, "aside-answered", "aside-entry");
  await page.getByText("Bring into session").first().click();
  await page.waitForTimeout(500);
  await shoot(page, "bring-into-session");
} catch (cause) {
  const page = await app.firstWindow();

  await page.screenshot({ path: join(out, "failed.png") });
  console.log(`aside: FAILED ${String(cause)}`);
  process.exitCode = 1;
} finally {
  await app.close();
  await daemon.stop();
  rmSync(home, { recursive: true, force: true });
}
