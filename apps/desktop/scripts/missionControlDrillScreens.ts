#!/usr/bin/env node
/**
 * Screenshots of Mission Control's prompt (ENG-1359) on the 120-Task fixture
 * (`#constellation/mission-control`), light and dark: Tab into the Lead, typing to a flat list,
 * ⌘ held for the row numbers, ⇧Tab back out, and the `@` and `?` prefixes. Fails if a step
 * doesn't show what it should. Needs a built app (`bun scripts/build.ts --no-app`).
 *
 *   node scripts/missionControlDrillScreens.ts <out dir>
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { startDaemon } from "./lib/daemon.ts";
import { scriptedElectron as electron, APP_DIR, electronBinary } from "./lib/electron.ts";
import { seenUserData } from "./lib/userData.ts";

const out = process.argv[2] ?? join(tmpdir(), "polaris-mission-control-drill");

/** `--density=calm|balanced|compact`; balanced by default. */
const density =
  process.argv.find((a) => a.startsWith("--density="))?.slice("--density=".length) ?? "balanced";

const LEAD = "Mission Control at scale";

const step = (message: string) => console.log(`mc-drill: ${message}`);

const failures: Array<string> = [];

const check = (ok: boolean, what: string) => {
  if (!ok) failures.push(what);
  step(`${ok ? "ok" : "FAIL"}: ${what}`);
};

mkdirSync(out, { recursive: true });

const home = mkdtempSync(join(tmpdir(), "mc-drill-"));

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

const theme = async (page: Page, name: "dark" | "light") => {
  await page.evaluate(
    `window.polaris.request("settings.setAppearance", { patch: { theme: "${name}", density: "${density}" } })`
  );
  await page.locator(`html[data-theme="${name}"]`).waitFor({ state: "attached" });
  await page.waitForTimeout(300);
};

const card = (page: Page) => page.getByTestId("mission-control");

const shoot = async (page: Page, name: string) => {
  const path = join(out, density === "balanced" ? `${name}.png` : `${name}-${density}.png`);

  await card(page).screenshot({ path, animations: "disabled" });
  step(path);
};

const input = (page: Page) => page.getByTestId("mission-control-input");

const selectedText = (page: Page) =>
  page.evaluate<string>(`document.querySelector('[aria-selected="true"]')?.textContent ?? ""`);

const open = async (page: Page) => {
  await page.getByRole("button", { name: /^Go anywhere/ }).click();
  await card(page).waitFor();
  await input(page).focus();
};

/** ↓ until the Lead's own row has focus. */
const focusLead = async (page: Page) => {
  for (let n = 0; n < 30; n += 1) {
    const text = await selectedText(page);

    if (text.includes(LEAD) && text.includes("lead ·")) return true;
    await page.keyboard.press("ArrowDown");
  }

  return false;
};

const drillRows = (page: Page) =>
  page.evaluate<ReadonlyArray<string>>(
    `[...document.querySelectorAll('[data-testid="mission-control-drill-row"]')].map((r) => r.dataset.rowId)`
  );

const focusedRowId = (page: Page) =>
  page.evaluate<string>(`document.querySelector('[aria-selected="true"]')?.dataset.rowId ?? ""`);

/** ↓ to a row by its rail key. */
const focusRow = async (page: Page, key: string) => {
  for (let n = 0; n < 60; n += 1) {
    if ((await focusedRowId(page)) === key) return true;
    await page.keyboard.press("ArrowDown");
  }

  return false;
};

/** ↓ to a row by its rail key, then → to open it. */
const openRow = async (page: Page, key: string) => {
  if (!(await focusRow(page, key))) return false;
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(100);

  return true;
};

/** The Loop's reading line: no Severity badge overlaps another, or the note beside it. */
const readingOverlaps = (page: Page) =>
  page.evaluate<boolean | null>(`(() => {
    const reading = document.querySelector('[data-testid="mission-control-drill-row"] [data-testid="loop-reading"]');
    if (reading === null) return null;
    const boxes = [...reading.children, ...[...reading.parentElement.children].filter(
      (e) => e !== reading && e.textContent.trim() !== ""
    )].map((e) => e.getBoundingClientRect());
    const hit = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
    return boxes.some((a, i) => boxes.some((b, j) => i < j && hit(a, b)));
  })()`);

const openLoop = async (page: Page) =>
  (await openRow(page, "group:S · Security sweep")) &&
  (await openRow(page, "parent:L1")) &&
  (await page.locator("[data-well]").count()) > 0;

const run = async (page: Page, name: "dark" | "light") => {
  await theme(page, name);
  await open(page);
  check(await focusLead(page), `${name}: the Lead row takes focus`);
  await shoot(page, `mc-${name}-lead`);

  await page.keyboard.press("Tab");
  await page.getByTestId("mission-control-drill-chip").waitFor();
  const chip = await page.getByTestId("mission-control-drill-chip").textContent();

  check(chip?.includes(LEAD) === true, `${name}: Tab shows the chip "${chip}"`);
  check(
    (await input(page).getAttribute("placeholder")) === "Find a task in this constellation",
    `${name}: the drill-in's placeholder`
  );
  const tree = await drillRows(page);

  check(
    tree.some((id) => id.startsWith("group:")) && tree.some((id) => id.startsWith("task:")),
    `${name}: the tree has groups and Tasks (${tree.length} rows)`
  );
  await shoot(page, `mc-${name}-drill`);

  check(await focusRow(page, "task:C2"), `${name}: ↓ reaches C2, the handed-up Task`);
  await page.getByTestId("task-preview").waitFor();
  const preview = (await page.getByTestId("task-preview").textContent()) ?? "";

  check(
    preview.includes("C2") && (await page.getByTestId("task-approve").count()) === 1,
    `${name}: the preview shows C2's Claim with Approve ⌘↵`
  );
  await shoot(page, `mc-${name}-drill-preview`);

  check(await openLoop(page), `${name}: → opens the Loop's group and the Loop, showing its well`);
  check(
    (await readingOverlaps(page)) === false,
    `${name}: the Loop's reading line doesn't overlap`
  );
  await shoot(page, `mc-${name}-drill-loop`);

  await page.keyboard.down("Meta");
  await page.waitForTimeout(100);
  await shoot(page, `mc-${name}-drill-numbers`);
  await page.keyboard.up("Meta");

  await input(page).pressSequentially("A1");
  await page.waitForTimeout(150);
  const flat = await drillRows(page);

  check(
    flat.length > 0 && flat.every((id) => id.startsWith("task:")),
    `${name}: typing flattens to Tasks (${flat.join(", ")})`
  );
  await shoot(page, `mc-${name}-drill-query`);

  await page.keyboard.press("Meta+a");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Shift+Tab");
  await page.waitForTimeout(150);
  check(
    (await page.getByTestId("mission-control-drill-chip").count()) === 0 &&
      (await selectedText(page)).includes(LEAD),
    `${name}: ⇧Tab leaves, focus back on the Lead`
  );

  await input(page).pressSequentially("@");
  await page.getByTestId("mission-control-scope-chip").waitFor();
  await shoot(page, `mc-${name}-prefix-host`);
  await page.keyboard.press("Backspace");
  await input(page).pressSequentially("?");
  await page.getByTestId("mission-control-keys").waitFor();
  await shoot(page, `mc-${name}-prefix-keys`);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);
  check((await card(page).count()) === 1, `${name}: Esc leaves the chip, the card stays`);
  await page.keyboard.press("Escape");
  await card(page).waitFor({ state: "detached" });
};

try {
  const page = await app.firstWindow();

  await page.setViewportSize({ width: 1440, height: 900 });
  page.on("pageerror", (error) => step(`page error: ${error.message}`));
  await page.evaluate(`location.hash = "#constellation/mission-control"`);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByTestId("constellation-tab").waitFor();

  await run(page, "dark");
  await run(page, "light");

  if (failures.length > 0)
    throw new Error(`mc-drill: ${failures.length} failed:\n${failures.join("\n")}`);
} finally {
  await app.close();
  await daemon.stop();
  rmSync(home, { recursive: true, force: true });
}
