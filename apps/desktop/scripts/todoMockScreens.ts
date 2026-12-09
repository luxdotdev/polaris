#!/usr/bin/env node
/**
 * Screenshots of the composer's to-do mock (`#todo-mock/states`, ENG-1373) in both themes.
 * Starts its own throwaway Daemon; never touches a running one.
 *
 *   node scripts/todoMockScreens.ts --out <dir> [--build]
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { scriptedElectron as electron, APP_DIR, electronBinary } from "./lib/electron.ts";
import { seenUserData } from "./lib/userData.ts";
import { startDaemon } from "./lib/daemon.ts";

const args = process.argv.slice(2);

const at = args.indexOf("--out");

const out = at === -1 ? null : (args[at + 1] ?? null);

if (out === null) throw new Error("--out <dir> is required");

if (args.includes("--build"))
  spawnSync("bun", [join(APP_DIR, "scripts/build.ts"), "--no-app"], { stdio: "inherit" });

const home = mkdtempSync(join(tmpdir(), "polaris-todo-"));

const daemon = await startDaemon({ home, benchHarness: false });

const app = await electron.launch({
  executablePath: electronBinary(),
  args: [APP_DIR],
  env: {
    ...process.env,
    POLARIS_DESKTOP_LOCAL_SOCKET: daemon.socketPath,
    POLARIS_DESKTOP_USER_DATA: seenUserData(join(home, "user-data")),
    POLARIS_DESKTOP_HIDDEN: "1",
  },
});

try {
  const page = await app.firstWindow();

  await page.setViewportSize({ width: 1600, height: 1100 });
  mkdirSync(out, { recursive: true });

  for (const theme of ["dark", "light"]) {
    await page.evaluate(
      `window.polaris.request("settings.setAppearance", { patch: { theme: "${theme}", density: "balanced" } })`
    );
    await page.evaluate(`location.hash = "#todo-mock/states"; location.reload()`);
    await page.waitForLoadState("domcontentloaded");
    await page.getByTestId("todo-mock").waitFor({ timeout: 20_000 });
    await page.locator(`html[data-theme="${theme}"]`).waitFor({ state: "attached" });
    await page.waitForTimeout(800);
    const path = join(out, `todo-states-${theme}.png`);

    await page.screenshot({ path, fullPage: true });
    console.log(`screens: ${path}`);
  }
} finally {
  await app.close();
  await daemon.stop();
  rmSync(home, { recursive: true, force: true });
}
