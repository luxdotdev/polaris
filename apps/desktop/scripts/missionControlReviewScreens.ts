#!/usr/bin/env node
/**
 * Screenshots of Mission Control on what Review holds (ENG-1365) and inside a session and a
 * workspace (ENG-1370), light and dark, on `#review/queue-mission`, driven by keys alone from
 * open to result. Fails if a step doesn't show what it should. Needs a built app
 * (`bun scripts/build.ts --no-app`).
 *
 *   node scripts/missionControlReviewScreens.ts <out dir>
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { startDaemon } from "./lib/daemon.ts";
import { scriptedElectron as electron, APP_DIR, electronBinary } from "./lib/electron.ts";
import { seenUserData } from "./lib/userData.ts";

const out = process.argv[2] ?? join(tmpdir(), "polaris-mission-control-review");

const failures: Array<string> = [];

const check = (ok: boolean, what: string) => {
  if (!ok) failures.push(what);
  console.log(`mc-review: ${ok ? "ok" : "FAIL"}: ${what}`);
};

mkdirSync(out, { recursive: true });

const home = mkdtempSync(join(tmpdir(), "mc-review-"));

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

const card = (page: Page) => page.getByTestId("mission-control");

const input = (page: Page) => page.getByTestId("mission-control-input");

const focusedText = (page: Page) =>
  page.evaluate<string>(
    `document.querySelector('[data-testid="mission-control"] [aria-selected="true"]')?.textContent ?? ""`
  );

const headings = (page: Page) =>
  page.evaluate<ReadonlyArray<string>>(
    `[...document.querySelectorAll('[data-testid="mission-control"] [role="group"]')].map((g) => g.getAttribute("aria-label"))`
  );

/** The scene afresh in `theme`, with the card opened by ↵ on Go anywhere (the fixture runs no ⌘K) and `query` typed. */
const search = async (page: Page, theme: "dark" | "light", query: string) => {
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByTestId("review-view").waitFor();
  await page.evaluate(
    `window.polaris.request("settings.setAppearance", { patch: { theme: "${theme}" } })`
  );
  await page.evaluate(`document.documentElement.dataset.theme = "${theme}"`);
  await page
    .getByRole("button", { name: /^Go anywhere/ })
    .first()
    .focus();
  await page.keyboard.press("Enter");
  await card(page).waitFor();
  await input(page).pressSequentially(query);
  await page.waitForTimeout(200);
};

const run = async (page: Page, theme: "dark" | "light") => {
  const shoot = (name: string) =>
    card(page).screenshot({ path: join(out, `${name}-${theme}.png`), animations: "disabled" });

  const selectAll = async (query: string) => {
    await page.keyboard.press("Meta+a");
    await input(page).pressSequentially(query);
    await page.waitForTimeout(150);
  };

  await search(page, theme, "88");
  check((await focusedText(page)).includes("#88"), `${theme}: a pull request is found by number`);
  await shoot("review-pull");
  await selectAll("limits");
  await shoot("review-files-findings");
  await selectAll("monthly income");
  check(
    (await focusedText(page)).includes("api/eligibility.ts:41"),
    `${theme}: a finding is found`
  );
  await shoot("review-finding");
  await page.keyboard.press("Enter");
  await card(page).waitFor({ state: "detached" });
  await page.waitForTimeout(800);
  await page
    .getByTestId("review-view")
    .screenshot({ path: join(out, `review-finding-opened-${theme}.png`) });

  await search(page, theme, "orchestrator layout");
  await page.keyboard.press("Tab");
  await page.waitForTimeout(200);
  check(
    (await headings(page)).join(", ") === "Turns, Changed files",
    `${theme}: Tab on a session lists its Turns and changed files`
  );
  await shoot("inside-session");
  await input(page).pressSequentially("serve");
  await page.waitForTimeout(150);
  await shoot("inside-session-query");
  await page.keyboard.press("Enter");
  await card(page).waitFor({ state: "detached" });
  await page.waitForTimeout(800);
  await page
    .getByTestId("review-view")
    .screenshot({ path: join(out, `inside-session-file-opened-${theme}.png`) });

  await search(page, theme, "polaris workspace");
  await page.keyboard.press("Tab");
  await page.waitForTimeout(200);
  check(
    (await headings(page)).includes("Sessions"),
    `${theme}: Tab on a workspace lists its sessions (${(await headings(page)).join(", ")})`
  );
  await shoot("inside-workspace");
  await page.keyboard.press("Tab");
  await page.waitForTimeout(200);
  check((await headings(page)).includes("Turns"), `${theme}: Tab again looks inside its session`);
  await shoot("inside-workspace-session");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  check(
    (await input(page).inputValue()) === "polaris workspace",
    `${theme}: ⇧Tab twice is back at the query`
  );
};

try {
  const page = await app.firstWindow();

  await page.setViewportSize({ width: 1440, height: 900 });
  page.on("pageerror", (error) => check(false, `page error: ${error.message}`));
  await page.evaluate(`location.hash = "#review/queue-mission"`);
  await run(page, "dark");
  await run(page, "light");

  if (failures.length > 0)
    throw new Error(`mc-review: ${failures.length} failed:\n${failures.join("\n")}`);
} finally {
  await app.close();
  await daemon.stop();
  rmSync(home, { recursive: true, force: true });
}
