#!/usr/bin/env node
/**
 * The composer's spellcheck in the real app (ENG-898, ENG-1159): types a misspelled prompt,
 * reports what Electron's spellchecker says, and screenshots the underlines in both themes.
 *
 *   node scripts/spellcheckScreens.ts --out <dir> [--build]
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDaemon } from "./lib/daemon.ts";
import {
  scriptedElectron as electron,
  APP_DIR,
  sizeWindow,
  stockElectronBinary,
} from "./lib/electron.ts";
import { seedSource } from "./lib/seed.ts";
import { seenUserData } from "./lib/userData.ts";

const args = process.argv.slice(2);

const at = args.indexOf("--out");

const out = at === -1 ? null : (args[at + 1] ?? null);

if (out === null) throw new Error("usage: node scripts/spellcheckScreens.ts --out <dir>");

if (args.includes("--build"))
  spawnSync("bun", [join(APP_DIR, "scripts/build.ts"), "--no-app"], { stdio: "inherit" });

mkdirSync(out, { recursive: true });

const home = realpathSync(mkdtempSync(join(tmpdir(), "polaris-spell-")));

const daemon = await startDaemon({ home, benchHarness: true });

const app = await electron.launch({
  executablePath: stockElectronBinary(),
  args: [APP_DIR, "--use-mock-keychain"],
  env: {
    ...process.env,
    POLARIS_DESKTOP_LOCAL_SOCKET: daemon.socketPath,
    POLARIS_DESKTOP_BENCH_HARNESS: "1",
    POLARIS_DESKTOP_USER_DATA: seenUserData(join(home, "user-data")),
  },
});

try {
  const page = await app.firstWindow();

  await sizeWindow(app, 1280, 800);
  await page.evaluate(
    seedSource([
      { hostKey: "local", name: "proof", sessions: [{ title: "Spelling proof", state: "idle" }] },
    ])
  );
  await page.locator('[data-slot="chip"]', { hasText: "proof" }).first().click();
  await page.getByText("Spelling proof", { exact: true }).first().click();

  const checker = await app.evaluate(({ session }) => ({
    enabled: session.defaultSession.isSpellCheckerEnabled(),
    languages: session.defaultSession.getSpellCheckerLanguages(),
  }));

  console.log(`spellchecker: ${JSON.stringify(checker)}`);

  const input = page.getByTestId("composer-input");

  await input.click();
  await page.keyboard.type("Plaese fix the recieve handler, it is definately broken ", {
    delay: 25,
  });
  console.log(`composer spellcheck attribute: ${await input.getAttribute("spellcheck")}`);
  // Chromium checks a typed word once the caret leaves it.
  await page.waitForTimeout(1500);

  for (const theme of ["dark", "light"]) {
    await page.evaluate(
      `window.polaris.request("settings.setAppearance", { patch: { theme: "${theme}" } })`
    );
    await page.locator(`html[data-theme="${theme}"]`).waitFor({ state: "attached" });
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(out, `composer-spelling-${theme}.png`) });
    console.log(`shot: composer-spelling-${theme}`);
  }
} finally {
  await app.close();
  await daemon.stop();
  rmSync(home, { recursive: true, force: true });
}
