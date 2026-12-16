#!/usr/bin/env node
/**
 * Screenshots of Save a copy (ENG-1671) on the explorer's fixtures against Paper DL1–DL4, both
 * themes: the breadcrumb button and tooltip, the tree's menu on a folder and a file, toasts, and
 * the transcript's image action and link menu (DL5).
 *
 *   node scripts/saveCopyScreens.ts --out <dir> [--build]
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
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

const ROOT = "/Users/lucas/code/polaris";

const home = mkdtempSync(join(tmpdir(), "polaris-save-copy-"));

const daemon = await startDaemon({ home, benchHarness: true });

const app = await electron.launch({
  executablePath: electronBinary(),
  args: [APP_DIR],
  env: {
    ...process.env,
    POLARIS_DESKTOP_LOCAL_SOCKET: daemon.socketPath,
    POLARIS_DESKTOP_BENCH_HARNESS: "1",
    POLARIS_DESKTOP_USER_DATA: seenUserData(join(home, "user-data")),
    POLARIS_DESKTOP_HIDDEN: "1",
  },
});

const theme = async (page: Page, name: string) => {
  await page.evaluate(`window.polaris.request("settings.setTheme", { theme: "${name}" })`);
  await page.locator(`html[data-theme="${name}"]`).waitFor({ state: "attached" });
  await page.waitForTimeout(400);
};

const open = async (page: Page, scene: string) => {
  await page.evaluate(`location.hash = "#explorer/${scene}"`);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page
    .getByTestId(scene === "save-transcript" ? "file-link" : "explorer")
    .first()
    .waitFor();
  await page.waitForTimeout(800);
};

type Shot = (page: Page) => Promise<void>;

const SHOTS: ReadonlyArray<readonly [string, string, Shot]> = [
  [
    "breadcrumb",
    "save-copy",
    async (page) => {
      await page.getByTestId("save-copy-button").hover();
      await page.getByText("From Linux VM · 4.2 KB").waitFor();
    },
  ],
  ["breadcrumb-local", "files", async () => undefined],
  [
    "tree-folder",
    "save-copy",
    async (page) => {
      await page.locator(`[data-path="${ROOT}/design"]`).click({ button: "right" });
      await page.getByTestId("menu-save-copy").waitFor();
    },
  ],
  [
    "tree-file",
    "save-copy",
    async (page) => {
      await page
        .locator(`[data-path="${ROOT}/daemon/src/hosts/reconnect.ts"]`)
        .click({ button: "right" });
      await page.getByTestId("menu-save-copy").waitFor();
    },
  ],
  [
    "toasts",
    "save-toasts",
    async (page) => {
      await page.getByText("Saved reconnect.ts").hover();
      await page.getByText("Saving trace-export.parquet").waitFor();
      await page.waitForTimeout(400);
    },
  ],
  [
    "toast-failed",
    "save-failed",
    async (page) => await page.getByText("Couldn't save trace-export.parquet").waitFor(),
  ],
  [
    "transcript-image",
    "save-transcript",
    async (page) => {
      await page.getByRole("img", { name: "Flame graph" }).hover();
      await page.getByTestId("image-save-copy").hover();
    },
  ],
  [
    "transcript-menu",
    "save-transcript",
    async (page) => {
      await page.getByTestId("file-link").first().click({ button: "right" });
      await page.getByTestId("menu-save-copy").waitFor();
    },
  ],
];

try {
  const page = await app.firstWindow();

  await page.setViewportSize({ width: 1440, height: 900 });
  mkdirSync(out, { recursive: true });
  page.on("pageerror", (error) => console.log(`screens: page error: ${error.message}`));

  for (const name of ["dark", "light"]) {
    for (const [shot, scene, arrange] of SHOTS) {
      await open(page, scene);
      await theme(page, name);
      await arrange(page);
      await page.waitForTimeout(300);
      const path = join(out, `${shot}-${name}.png`);

      await page.screenshot({ path });
      console.log(`screens: ${path}`);
    }
  }
} finally {
  await app.close();
  await daemon.stop();
  rmSync(home, { recursive: true, force: true });
}
