#!/usr/bin/env node
/**
 * Screenshots of Mission Control's preview pane (ENG-1360) from real Daemons on the bench
 * Harness, synthetic names, both themes: the Lead preview of a 118-Task Constellation, a handed-up
 * Claim approved in place, and a session's approval. Needs a built app.
 *
 *   node scripts/missionControlPreviewScreens.ts <out dir>
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

const out = process.argv[2] ?? join(tmpdir(), "polaris-mission-control-preview");

const step = (message: string) => console.log(`preview: ${message}`);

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
    "--large",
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

const rows = () => page.getByTestId("mission-control-row");

/** Hovering a row focuses it once the pointer moves (DESIGN.md, Mission Control). */
const focusRow = async (text: string) => {
  const row = rows().filter({ hasText: text }).first();

  await row.hover({ position: { x: 40, y: 8 } });
  await page.mouse.move(60, 0, { steps: 2 });
  await row.hover({ position: { x: 80, y: 8 } });
  await page.waitForTimeout(400);
};

const card = () => page.getByTestId("mission-control");

const shootCard = async (name: string) => {
  await card().screenshot({ path: join(out, `${name}.png`) });
  step(`saved ${name}.png`);
};

/** The Lead preview stays capped at 118 Tasks: four IN PLAY lines, three GROUPS lines. */
const checkLead = async (theme: string) => {
  const preview = page.getByTestId("lead-preview");

  await preview.waitFor({ timeout: 5000 });
  const inPlay = await page.getByTestId("lead-preview-in-play").count();
  const groups = await page.getByTestId("lead-preview-group").count();
  const text = await preview.innerText();

  if (inPlay > 4 || groups > 3) throw new Error(`caps broken: ${inPlay} in play, ${groups} groups`);

  if (!text.includes("118 tasks")) throw new Error(`not the large Lead: ${text.slice(0, 200)}`);
  step(`${theme}: lead preview, 118 tasks, ${inPlay} in play, ${groups} groups`);
};

try {
  for (const theme of ["dark", "light"]) {
    await appearance(page, theme, "calm");
    await openCard();
    await focusRow("Constellations v1");
    await checkLead(theme);
    await shoot(`preview-${theme}-lead`);
    await shootCard(`preview-${theme}-lead-card`);

    await focusRow("Quint properties");
    await page.getByTestId("task-preview").waitFor({ timeout: 5000 });
    await shootCard(`preview-${theme}-claim`);

    await page.getByTestId("task-send-back").click();
    await page.waitForTimeout(300);
    await shootCard(`preview-${theme}-send-back`);
    await page.getByRole("button", { name: "Cancel" }).click();

    await focusRow("Migrate invoices");
    await page.getByTestId("session-preview").waitFor({ timeout: 5000 });
    const kind = await page.getByTestId("preview-request").getAttribute("data-kind");

    step(`${theme}: session preview, request kind ${kind}`);
    await shootCard(`preview-${theme}-session`);
  }

  // Narrow: the pane is hidden, so ⌘↵ on a handed-up Claim must not approve it blind.
  await appearance(page, "dark", "calm");
  await page.setViewportSize({ width: 860, height: 900 });
  await openCard();
  await focusRow("Quint properties");
  await shootCard("preview-dark-narrow");
  await page.keyboard.press("Meta+Enter");
  await page.waitForTimeout(1500);

  if ((await page.getByText("Approved B1").count()) > 0)
    throw new Error("narrow: ⌘↵ approved a Claim the hidden pane never showed");
  step("narrow: ⌘↵ left the Claim unapproved");
  await page.setViewportSize({ width: 1440, height: 900 });

  // Approve in place: the tab's own review command, then its toast.
  await openCard();
  await focusRow("Quint properties");
  await page.getByTestId("task-approve").click();
  await page.getByText("Approved B1").waitFor({ timeout: 5000 });
  step("approve: the Daemon took it (toast 'Approved B1')");
  await shoot("preview-dark-approved");

  // B1 has left Needs you: find it inside the Lead, where it reads approved.
  await focusRow("Constellations v1");
  await page.keyboard.press("Tab");
  await page.getByTestId("mission-control-drill-chip").waitFor();
  await page.keyboard.type("B1");
  await page.waitForTimeout(300);
  await page.locator('[data-testid="mission-control-drill-row"][data-row-id="task:B1"]').hover();
  await page.mouse.move(700, 300, { steps: 2 });
  await page.locator('[data-testid="mission-control-drill-row"][data-row-id="task:B1"]').hover();
  await page.getByTestId("task-approved").waitFor({ timeout: 5000 });
  await shootCard("preview-dark-approved-card");
} finally {
  await app.close();
  await Promise.all([local.stop(), build.stop()]);
  rmSync(home, { recursive: true, force: true });
}
