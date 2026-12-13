#!/usr/bin/env node
/**
 * Vulnerabilities on fixtures (`#vulnerabilities/<scene>`, DESIGN.md Vulnerabilities) in Moonlit
 * and light, each in Calm, Balanced and Compact: Paper V1–V5, with V2's dismiss menu open on
 * Mitigated, a link's missing record and stale Workspace, and books (ADR 0146): all checkouts,
 * the picker open, a removed Worktree selected, a Lead's dismissal. Needs a built app.
 *
 *   node scripts/vulnerabilitiesScreens.ts <out dir> [--scenes found,v1]
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  scriptedElectron as electron,
  APP_DIR,
  electronBinary,
  sizeWindow,
} from "./lib/electron.ts";
import { seenUserData } from "./lib/userData.ts";

const out = process.argv[2] ?? join(tmpdir(), "polaris-vulnerabilities-screens");

mkdirSync(out, { recursive: true });

const home = mkdtempSync(join(tmpdir(), "polaris-vulnerabilities-screens-"));

const app = await electron.launch({
  executablePath: electronBinary(),
  // A mock Keychain: the screenshots need no secrets, and a background session can't unlock it.
  args: ["--use-mock-keychain", APP_DIR],
  env: {
    ...process.env,
    POLARIS_DESKTOP_USER_DATA: seenUserData(join(home, "user-data")),
    POLARIS_DESKTOP_HIDDEN: "1",
  },
});

const READY = {
  v1: "vulnerability-detail",
  v2: "vulnerability-proposal",
  v3: "sweep-detail",
  v4: "vulnerability-history",
  v5: "vulnerabilities-empty",
  found: "sweep-detail",
  missing: "vulnerability-missing",
  stale: "vulnerabilities-link-problem",
  offline: "vulnerability-proposal",
  books: "row-checkout",
  picker: "row-checkout",
  removed: "checkout-state",
  lead: "vulnerability-lead-dismissal",
} as const;

const ALL = [
  "v1",
  "v2",
  "v3",
  "v4",
  "v5",
  "found",
  "missing",
  "stale",
  "offline",
  "books",
  "picker",
  "removed",
  "lead",
] as const;

/** Scenes shot on another scene's hash, then driven. */
const HASH: Partial<Record<(typeof ALL)[number], string>> = { picker: "books" };

/** `--scenes found,v1` shoots only those. */
const only = process.argv.indexOf("--scenes");

const SCENES =
  only === -1
    ? ALL
    : ALL.filter((scene) => (process.argv[only + 1] ?? "").split(",").includes(scene));

try {
  const page = await app.firstWindow();

  await sizeWindow(app, 1440, 900);

  for (const theme of ["dark", "light"] as const) {
    for (const density of ["calm", "balanced", "compact"] as const) {
      await page.evaluate(
        `window.polaris.request("settings.setAppearance", { patch: { theme: "${theme}", density: "${density}" } })`
      );

      for (const scene of SCENES) {
        await page.evaluate(
          `location.hash = "#vulnerabilities/${HASH[scene] ?? scene}"; location.reload()`
        );
        await page.getByTestId(READY[scene]).first().waitFor({ timeout: 20_000 });
        await page.locator(`html[data-theme="${theme}"]`).waitFor();

        if (scene === "picker") {
          await page.getByTestId("checkout-picker").click();
          await page.getByTestId("checkout-picker-menu").waitFor();
        }

        if (scene === "v2") {
          await page.getByTestId("vulnerability-dismiss").click();
          await page.getByRole("radio", { name: /Mitigated/ }).check();
          await page
            .getByTestId("vulnerability-dismiss-note")
            .fill("The edge proxy drops /__debug/* before it reaches the app.");
        }

        await page.mouse.move(1300, 860);
        await page.waitForTimeout(500);
        const name = `vulnerabilities-${scene}-${theme}-${density}.png`;

        await page.screenshot({ path: join(out, name) });
        console.log(`vulnerabilities-screens: saved ${name}`);
      }
    }
  }
} finally {
  await app.close();
  rmSync(home, { recursive: true, force: true });
}
