#!/usr/bin/env node
/**
 * Output in a narrow window (ENG-1287) on fixtures: closed and open at 760, 900 and 1000px in
 * every density and both themes. Each shot checks that no column leaves the window and Intent
 * keeps its 320px; then the overlay's ways out, focus, and a resize across the breakpoint.
 * Needs a built app.
 *
 *   node scripts/outputOverlayScreens.ts --out <dir> [--build] [--behaviour]
 *
 * `--behaviour` skips the shots.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright-core";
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

const home = mkdtempSync(join(tmpdir(), "polaris-overlay-"));

const daemon = await startDaemon({ home, benchHarness: true });

const app = await electron.launch({
  executablePath: electronBinary(),
  args: [APP_DIR, "--use-mock-keychain"],
  env: {
    ...process.env,
    POLARIS_DESKTOP_LOCAL_SOCKET: daemon.socketPath,
    POLARIS_DESKTOP_BENCH_HARNESS: "1",
    POLARIS_DESKTOP_USER_DATA: seenUserData(join(home, "user-data")),
    POLARIS_DESKTOP_HIDDEN: "1",
  },
});

const WIDTHS = [760, 900, 1000] as const;

const THEMES = ["dark", "light"] as const;

const DENSITIES = ["calm", "balanced", "compact"] as const;

const misfits: Array<string> = [];

const appearance = async (page: Page, theme: string, density: string) => {
  await page.evaluate(
    `window.polaris.request("settings.setAppearance", { patch: { theme: "${theme}", density: "${density}" } })`
  );
  await page
    .locator(`html[data-theme="${theme}"][data-density="${density}"]`)
    .waitFor({ state: "attached" });
  await page.waitForTimeout(150);
};

/** Intent, and Output however it shows, inside the window; Intent at 320px or more; no scroll. */
const fits = async (page: Page, label: string) => {
  const wrong = await page.evaluate<ReadonlyArray<string>>(`(() => {
    const wrong = [];
    const intent = document.querySelector('section[aria-label="Intent"]');
    if (intent.getBoundingClientRect().width < 319.5) wrong.push("Intent is " + intent.getBoundingClientRect().width + "px");
    const output = document.querySelectorAll('[data-testid="output-panel"], [data-testid="output-rail"], [data-testid="output-strip"]');
    if (output.length !== 1) wrong.push(output.length + " Outputs");
    for (const el of [intent, ...output]) {
      const r = el.getBoundingClientRect();
      if (r.left < -0.5 || r.right > innerWidth + 0.5) wrong.push((el.dataset.testid ?? "Intent") + " ends at " + r.right + " of " + innerWidth);
    }
    for (const el of document.querySelector("header").children) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.right > innerWidth + 0.5) wrong.push("title bar: " + (el.ariaLabel ?? el.textContent) + " ends at " + r.right);
    }
    if (document.scrollingElement.scrollLeft !== 0) wrong.push("the root scrolled");
    return wrong;
  })()`);

  if (wrong.length > 0) misfits.push(`${label}: ${wrong.join("; ")}`);
};

const check = (label: string, ok: boolean) => {
  if (!ok) misfits.push(label);
  console.log(`overlay: ${ok ? "ok" : "FAILED"} ${label}`);
};

const shoot = async (page: Page, name: string) => {
  await page.mouse.move(5, 5);
  await page.waitForTimeout(260);
  await page.screenshot({ path: join(out, `${name}.png`) });
};

const openScene = async (page: Page, hash: string) => {
  await page.evaluate(`location.hash = "${hash}"`);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator('section[aria-label="Intent"]').waitFor();
  await page.waitForTimeout(800);
};

const isOpen = (page: Page) => page.getByTestId("output-panel").isVisible();

const setOpen = async (page: Page, open: boolean) => {
  if ((await isOpen(page)) === open) return;
  await page.getByRole("button", { name: open ? "Show output" : "Hide output" }).click();
  await page.getByTestId("output-panel").waitFor({ state: open ? "visible" : "detached" });
};

const focusIn = (page: Page, selector: string) =>
  page.evaluate<boolean>(`document.activeElement?.closest(${JSON.stringify(selector)}) != null`);

try {
  const page = await app.firstWindow();

  page.on("pageerror", (error) => misfits.push(`page error: ${error.message}`));

  for (const [scene, hash] of [
    ["session", "#preview/session"],
    ["lead", "#constellation/lead"],
  ] as const) {
    if (args.includes("--behaviour")) break;
    await sizeWindow(app, 1000, 700);
    await openScene(page, hash);

    for (const width of WIDTHS) {
      await sizeWindow(app, width, 700);
      await page.waitForTimeout(300);

      for (const density of DENSITIES)
        for (const theme of THEMES) {
          await appearance(page, theme, density);

          for (const open of [false, true]) {
            const name = `${scene}-${width}-${open ? "open" : "closed"}-${density}-${theme}`;

            await setOpen(page, open);
            await shoot(page, name);
            await fits(page, name);
          }
        }
    }
  }

  await appearance(page, "dark", "calm");
  await sizeWindow(app, 760, 700);
  await openScene(page, "#preview/session");
  await setOpen(page, false);
  await setOpen(page, true);
  check(
    "opening moves focus into the overlay",
    await focusIn(page, '[data-testid="output-panel"]')
  );
  await page.keyboard.press("Escape");
  await page.getByTestId("output-strip").waitFor();
  check(
    "Escape closes it, focus on the strip",
    await focusIn(page, '[data-testid="output-strip"]')
  );
  await setOpen(page, true);
  await page.getByTestId("output-scrim").click({ position: { x: 12, y: 300 } });
  await page.getByTestId("output-strip").waitFor();
  check("a click on what it covers closes it", !(await isOpen(page)));

  await setOpen(page, true);
  // Past the slide-in, so a resize that replayed it would measure off the edge.
  await page.waitForTimeout(400);
  await page.evaluate(`window.kept = document.querySelector('[data-testid="output-panel"]')`);
  await sizeWindow(app, 1280, 700);
  await page.locator('[data-testid="output-panel"]:not([data-over])').waitFor();
  await fits(page, "widened");
  await sizeWindow(app, 760, 700);
  await page.locator('[data-testid="output-panel"][data-over]').waitFor();
  await fits(page, "narrowed");
  check("resizing keeps the panel", await page.evaluate<boolean>(`window.kept.isConnected`));

  if (misfits.length > 0) throw new Error(`overlay: misfits\n${misfits.join("\n")}`);
  console.log("overlay: everything fits");
} finally {
  await app.close();
  await daemon.stop();
  rmSync(home, { recursive: true, force: true });
}
