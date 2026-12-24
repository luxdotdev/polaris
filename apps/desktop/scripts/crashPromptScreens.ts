#!/usr/bin/env node
/**
 * The crash prompt (DESIGN.md, Feedback, F3) in the real app, dark and light: a Daemon crash
 * main sends for a synthetic Host, then a crash thrown in the renderer, then "Tell us".
 *
 *   node scripts/crashPromptScreens.ts --out <dir> [--build]
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Page } from "playwright-core";
import { scriptedElectron as electron, APP_DIR, electronBinary } from "./lib/electron.ts";

const args = process.argv.slice(2);

const at = args.indexOf("--out");

const out = at === -1 ? null : (args[at + 1] ?? null);

if (out === null) throw new Error("--out <dir> is required");

if (args.includes("--build"))
  spawnSync("bun", [join(APP_DIR, "scripts/build.ts"), "--no-app"], { stdio: "inherit" });

const home = mkdtempSync(join(tmpdir(), "pcp-"));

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

const theme = async (page: Page, name: "dark" | "light") => {
  await page.evaluate(
    `window.polaris.request("settings.setAppearance", { patch: { theme: "${name}" } })`
  );
  await page.locator(`html[data-theme="${name}"]`).waitFor({ state: "attached" });
};

const shot = async (page: Page, name: string) => {
  await page.waitForTimeout(600);
  const path = join(out, `${name}.png`);

  await page.screenshot({ path });
  console.log(`screens: ${path}`);
};

try {
  const page = await app.firstWindow();

  await page.setViewportSize({ width: 1280, height: 800 });

  for (const name of ["dark", "light"] as const) {
    await theme(page, name);
    await app.evaluate(({ BrowserWindow }, theme) => {
      const prompt = {
        hostLabel: theme === "dark" ? "Linux VM" : "Build box",
        process: "daemon",
        signature: "7f3ac21e0011223344556677889900aa",
        origin: "host",
        crashReports: theme === "dark",
      };

      for (const win of BrowserWindow.getAllWindows())
        win.webContents.send("polaris:app", { kind: "crash-prompt", prompt });
    }, name);
    await page.getByRole("button", { name: "Tell us" }).first().waitFor({ timeout: 20_000 });
    await shot(page, `daemon-${name}`);

    await page.getByRole("button", { name: "Tell us" }).first().click();
    await page.getByLabel("What's sent").waitFor({ timeout: 10_000 });
    await shot(page, `tell-us-${name}`);
    await page.keyboard.press("Escape");
  }

  // A real renderer crash: main's throttle lets one prompt through per signature.
  await page.evaluate(`setTimeout(() => { throw new Error("synthetic crash prompt check"); })`);
  const client = page.getByText("The Desktop App hit an error");

  const shown = await client
    .waitFor({ timeout: 5_000 })
    .then(() => true)
    .catch(() => false);

  console.log(`screens: a renderer error ${shown ? "prompted" : "did not prompt"}`);

  if (shown) await shot(page, "client-light");
} finally {
  await app.close();
  rmSync(home, { recursive: true, force: true });
}
