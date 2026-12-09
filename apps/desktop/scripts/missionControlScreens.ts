#!/usr/bin/env node
/**
 * Screenshots of Mission Control (ENG-1358) from real Daemons on the bench Harness, with
 * synthetic names: both themes, all three densities, a query, a narrow window, Reduce Motion.
 * The laptop holds a Constellation whose Lead has a handed-up worker nested under it.
 * Needs a built app.
 *
 *   node scripts/missionControlScreens.ts <out dir>
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { Buffer } from "node:buffer";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { startDaemon } from "./lib/daemon.ts";
import {
  scriptedElectron as electron,
  APP_DIR,
  electronBinary,
  REPO_ROOT,
} from "./lib/electron.ts";
import { type SeedWorkspace, seedSource } from "./lib/seed.ts";

const out = process.argv[2] ?? join(tmpdir(), "polaris-mission-control-screens");

const step = (message: string) => console.log(`mission-control: ${message}`);

mkdirSync(out, { recursive: true });

const PLAN: ReadonlyArray<SeedWorkspace> = [
  {
    hostKey: "local",
    name: "billing-api",
    sessions: [
      { title: "Migrate invoices to the v2 ledger", state: "needs-you" },
      { title: "Refactor the auth middleware", state: "working" },
      { title: "Audit log for refunds", state: "idle" },
    ],
  },
  {
    hostKey: "local",
    name: "webapp",
    sessions: [
      { title: "Fix the flaky checkout test", state: "needs-you" },
      { title: "Add dark mode to settings", state: "idle" },
    ],
  },
  {
    hostKey: "build",
    name: "docs-site",
    sessions: [{ title: "Docs search ranking", state: "working" }],
  },
  { hostKey: "build", name: "mobile-app", sessions: [] },
];

const home = mkdtempSync("/tmp/mc-");

const repo = join(home, "code", "polaris");

mkdirSync(repo, { recursive: true });

spawnSync("git", ["init", "-q", repo]);

spawnSync(
  "git",
  ["-c", "user.name=P", "-c", "user.email=p@e.invalid", "commit", "-q", "--allow-empty", "-m", "b"],
  { cwd: repo }
);

// A first run writes the Host's identity; the graph is seeded while no Daemon holds the store.
await (await startDaemon({ home: join(home, "local"), benchHarness: true })).stop();

const seeded = spawnSync(
  "bun",
  [
    join(REPO_ROOT, "apps/daemon/src/engine/constellation.uiFixture.ts"),
    join(home, "local"),
    repo,
    "--handed-up",
  ],
  { cwd: REPO_ROOT, encoding: "utf8" }
);

if (seeded.status !== 0) throw new Error(`seeding failed: ${seeded.stderr}`);

const local = await startDaemon({ home: join(home, "local"), benchHarness: true });

const build = await startDaemon({ home: join(home, "build"), benchHarness: true });

const userData = join(home, "user-data");

mkdirSync(userData, { recursive: true });

writeFileSync(
  join(userData, "settings.json"),
  JSON.stringify({ theme: "dark", welcomeSeen: true })
);

const app = await electron.launch({
  executablePath: electronBinary(),
  args: [APP_DIR],
  env: {
    ...process.env,
    POLARIS_DESKTOP_LOCAL_SOCKET: local.socketPath,
    POLARIS_DESKTOP_BENCH_HARNESS: "1",
    POLARIS_DESKTOP_LOCAL_LABEL: "laptop",
    POLARIS_DESKTOP_EXTRA_HOSTS: JSON.stringify([
      { key: "build", label: "build-box", socket: build.socketPath },
    ]),
    POLARIS_DESKTOP_USER_DATA: userData,
    POLARIS_DESKTOP_HIDDEN: "1",
  },
});

const page = await app.firstWindow();

await page.setViewportSize({ width: 1440, height: 900 });

await page.emulateMedia({ colorScheme: null });

await page.locator('[data-host="local"][data-connection="connected"]').waitFor({ timeout: 20_000 });

await page.evaluate(seedSource(PLAN));

await page.waitForTimeout(3000);

const appearance = async (page: Page, theme: string, density: string, motion = "system") => {
  await page.evaluate(
    `window.polaris.request("settings.setAppearance", { patch: { theme: "${theme}", density: "${density}", motion: "${motion}" } })`
  );
  await page
    .locator(`html[data-theme="${theme}"][data-density="${density}"]`)
    .waitFor({ state: "attached" });
  await page.waitForTimeout(400);
};

const openCard = async () => {
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /^Go anywhere/ }).click();
  await page.getByTestId("mission-control").waitFor();
  await page.waitForTimeout(700);
};

const shoot = async (name: string) => {
  await page.screenshot({ path: join(out, `${name}.png`) });
  step(`saved ${name}.png`);
};

/** The Lead row shows its star Celestial and its handed-up worker; B4, a worker, has no row. */
const checkRows = async (theme: string) => {
  const rows = page.getByTestId("mission-control-row");
  const lead = rows.filter({ hasText: "Constellations v1" });
  const body = await lead.locator('[data-slot="celestial"]').getAttribute("data-body");
  const titles = await rows.allInnerTexts();

  if (body === null || !body.startsWith("star-")) throw new Error(`Lead Celestial is ${body}`);

  if (titles.some((t) => t.includes("B4 ·"))) throw new Error("B4, a worker, has its own row");
  step(`${theme}: Lead Celestial ${body}; ${titles.length} rows, none for B4`);
  await page.getByTestId("mission-control").screenshot({ path: join(out, `mc-${theme}-lead.png`) });
  step(`saved mc-${theme}-lead.png`);
};

try {
  for (const theme of ["dark", "light"]) {
    for (const density of ["calm", "balanced", "compact"]) {
      await appearance(page, theme, density);
      await openCard();
      await shoot(`mc-${theme}-${density}`);
    }

    await appearance(page, theme, "calm");
    await openCard();
    await checkRows(theme);

    await appearance(page, theme, "calm");
    await openCard();
    await page.keyboard.type("ledger");
    await page.waitForTimeout(400);
    await shoot(`mc-${theme}-query`);
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(200);
    await shoot(`mc-${theme}-query-down`);
    await page.getByTestId("mission-control-input").fill("appearance");
    await page.waitForTimeout(300);
    await shoot(`mc-${theme}-place`);
    await page.getByTestId("mission-control-input").fill("zzqx nothing here");
    await page.waitForTimeout(300);
    await shoot(`mc-${theme}-dead-end`);
  }

  // The flight lane moves in full motion and is still under Reduce Motion.
  for (const motion of ["full", "reduce"]) {
    await appearance(page, "dark", "calm", motion);
    await openCard();
    const lane = page.getByTestId("mission-control-rocket");
    const frames: Array<Buffer> = [];

    for (let i = 0; i < 4; i += 1) {
      frames.push(await lane.screenshot());
      await page.waitForTimeout(330);
    }

    const changed = frames
      .slice(1)
      .filter((f) => !Buffer.from(f).equals(Buffer.from(frames[0] ?? f))).length;

    step(`lane, motion ${motion}: ${changed} of 3 later frames differ from the first`);
    await shoot(`mc-dark-motion-${motion}`);
  }

  await appearance(page, "dark", "calm");
  await page.setViewportSize({ width: 860, height: 760 });
  await openCard();
  await shoot("mc-dark-narrow");
} finally {
  await app.close();
  await Promise.all([local.stop(), build.stop()]);
  rmSync(home, { recursive: true, force: true });
}
