#!/usr/bin/env node
/**
 * The top bar's pins and order (docs/adr/0152) from real Daemons: two local Daemons on the
 * bench Harness stand in for this Mac and a Mac Studio. Drags a chip, a Host and a row of the
 * All list and checks each lands, then unpins, searches, overflows and takes a Host away.
 *
 *   node scripts/workspaceBarScreens.ts <out dir> [--build]
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ElectronApplication, type Locator, type Page } from "playwright-core";
import { startDaemon, type TestDaemon } from "./lib/daemon.ts";
import { scriptedElectron as electron, APP_DIR, electronBinary } from "./lib/electron.ts";
import { type SeedWorkspace, seedSource } from "./lib/seed.ts";

const out = process.argv[2] ?? join(tmpdir(), "polaris-workspace-bar");

if (process.argv.includes("--build"))
  spawnSync("bun", [join(APP_DIR, "scripts/build.ts"), "--no-app"], { stdio: "inherit" });

const step = (message: string) => console.log(`bar: ${message}`);

mkdirSync(out, { recursive: true });

const LONG = "customer-onboarding-experiments-with-a-very-long-workspace-name";

const FEW: ReadonlyArray<SeedWorkspace> = [
  {
    hostKey: "studio",
    name: "polaris",
    sessions: [{ title: "Polaris planning", state: "working" }],
  },
  { hostKey: "studio", name: "sightline", sessions: [] },
  {
    hostKey: "studio",
    name: "nj-homes-choice-next",
    sessions: [{ title: "Fix eligibility form validation", state: "needs-you" }],
  },
  { hostKey: "studio", name: LONG, sessions: [] },
  { hostKey: "local", name: "dotfiles", sessions: [] },
];

const MORE: ReadonlyArray<SeedWorkspace> = [
  "api-gateway",
  "data-pipelines",
  "docs-site",
  "billing",
  "infra",
  "notes",
  "bench",
].map((name) => ({ hostKey: "studio", name, sessions: [] }));

interface Rig {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly daemons: ReadonlyArray<TestDaemon>;
  readonly home: string;
}

const launch = async (theme: "dark" | "light"): Promise<Rig> => {
  const home = mkdtempSync(join(tmpdir(), "polaris-bar-"));

  const daemons = await Promise.all(
    ["local", "studio"].map((key) => startDaemon({ home: join(home, key), benchHarness: true }))
  );

  const userData = join(home, "user-data");

  mkdirSync(userData, { recursive: true });
  writeFileSync(join(userData, "settings.json"), JSON.stringify({ theme, welcomeSeen: true }));

  const app = await electron.launch({
    executablePath: electronBinary(),
    args: [APP_DIR],
    env: {
      ...process.env,
      POLARIS_DESKTOP_LOCAL_SOCKET: daemons[0]?.socketPath ?? "",
      POLARIS_DESKTOP_BENCH_HARNESS: "1",
      POLARIS_DESKTOP_LOCAL_LABEL: "MacBook Pro",
      POLARIS_DESKTOP_EXTRA_HOSTS: JSON.stringify([
        { key: "studio", label: "Mac Studio", socket: daemons[1]?.socketPath ?? "" },
      ]),
      POLARIS_DESKTOP_USER_DATA: userData,
      POLARIS_DESKTOP_HIDDEN: "1",
    },
  });

  const page = await app.firstWindow();

  await page.setViewportSize({ width: 1440, height: 900 });
  await page
    .locator('[data-host="local"][data-connection="connected"]')
    .waitFor({ timeout: 20_000 });

  return { app, page, daemons, home };
};

const close = async ({ app, daemons, home }: Rig) => {
  await app.close();
  await Promise.all(daemons.map((d) => d.stop()));
  rmSync(home, { recursive: true, force: true });
};

const shoot = async (page: Page, name: string, park = true) => {
  if (park) await page.mouse.move(1300, 860);
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(out, `${name}.png`) });
  step(`saved ${name}.png`);
};

const chip = (page: Page, name: string) =>
  page.locator('nav[aria-label="Workspaces"] [data-slot="chip"]', { hasText: name }).first();

const escape = async (page: Page) => {
  await page.keyboard.press("Escape");
  await page.waitForTimeout(250);
};

const menuOn = async (page: Page, name: string) => {
  await chip(page, name).click({ button: "right" });
  await page.getByTestId("workspace-context-menu").waitFor();
};

type Spot = readonly [number, number];

const centreOf = async (item: Locator): Promise<Spot> => {
  const box = await item.boundingBox();

  if (box === null) throw new Error("not on screen");

  return [box.x + box.width / 2, box.y + box.height / 2];
};

/** Presses `from`, moves to `to` in steps, shoots mid-drag when named, and lets go. */
const drag = async (page: Page, from: Spot, to: Spot, name?: string) => {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 12 });

  if (name !== undefined) await shoot(page, name, false);
  await page.mouse.up();
};

/** The chips' names, in bar order. */
const chips = (page: Page) =>
  page.locator('nav[aria-label="Workspaces"] [data-slot="chip"] .truncate').allTextContents();

const hostOrder = async (page: Page) => {
  const hosts = await page.locator('nav[aria-label="Workspaces"] [data-host]').all();

  return Promise.all(hosts.map((host) => host.getAttribute("data-host")));
};

const expectOrder = async <A>(
  what: string,
  read: () => Promise<ReadonlyArray<A>>,
  want: ReadonlyArray<A>
) => {
  const deadline = Date.now() + 5000;
  let got = await read();

  while (JSON.stringify(got) !== JSON.stringify(want)) {
    if (Date.now() > deadline)
      throw new Error(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
    got = await read();
  }

  step(`${what}: ${got.join(" ")}`);
};

const row = (page: Page, name: string) =>
  page.getByTestId("all-workspace").filter({ hasText: name }).first();

const openAll = async (page: Page) => {
  await page.getByTestId("all-workspaces-trigger").click();
  await page.getByTestId("all-workspaces").waitFor();
};

const bar = async ({ page, daemons }: Rig, look: "dark" | "light") => {
  await page.evaluate(seedSource(FEW));
  await chip(page, "nj-homes-choice-next").locator('[data-slot="badge"]').waitFor({
    timeout: 30_000,
  });
  await chip(page, "polaris").click();
  await shoot(page, `1-bar-${look}`);

  const before = await chips(page);

  step(`before: ${before.join(" ")}`);

  // A chip, past its neighbour; a drag never opens it.
  const [x, y] = await centreOf(chip(page, "sightline"));
  const [px] = await centreOf(chip(page, "polaris"));

  await drag(page, [x, y], [px - 30, y], `2-drag-chip-${look}`);
  await expectOrder("dragged chip", () => chips(page), [
    "sightline",
    "polaris",
    "nj-homes-choice-next",
    LONG,
    "dotfiles",
  ]);

  // A whole Host, by its name.
  const local = page.locator('nav[aria-label="Workspaces"] [data-host="local"]').first();
  const studio = page.locator('nav[aria-label="Workspaces"] [data-host="studio"]').first();
  const [lx, ly] = await centreOf(local);
  const [sx] = await centreOf(studio);

  await drag(page, [lx, ly], [sx, ly], `3-drag-host-${look}`);
  await expectOrder("dragged host", () => hostOrder(page), ["local", "studio"]);

  await openAll(page);
  await shoot(page, `4-all-${look}`);

  // A row, by its handle, to the end of its Host.
  const grip = row(page, "sightline").getByRole("button", { name: "Move sightline" });
  const last = await centreOf(row(page, LONG));

  await drag(page, await centreOf(grip), [last[0], last[1] + 14], `5-drag-row-${look}`);
  await expectOrder("dragged row", () => chips(page), [
    "dotfiles",
    "polaris",
    "nj-homes-choice-next",
    LONG,
    "sightline",
  ]);

  await row(page, LONG)
    .getByRole("button", { name: /^Unpin/ })
    .click();
  await page.locator('[data-slot="toast"]').waitFor();
  await row(page, "nj-homes-choice-next")
    .getByRole("button", { name: /^Unpin/ })
    .click();
  await shoot(page, `6-all-unpinned-${look}`);
  await page.getByRole("textbox", { name: "Find a workspace" }).fill("cust");
  await shoot(page, `7-all-search-${look}`);
  await page.keyboard.press("Escape");
  // It needs you, so it stays in its place without a ⌃N.
  await expectOrder("unpinned that needs you", () => chips(page), [
    "dotfiles",
    "polaris",
    "nj-homes-choice-next",
    "sightline",
  ]);
  await shoot(page, `8-unpinned-chip-${look}`);
  await menuOn(page, "polaris");
  await shoot(page, `9-chip-menu-${look}`, false);
  await escape(page);

  await page.evaluate(seedSource(MORE));
  await chip(page, "bench").waitFor({ state: "attached", timeout: 30_000 });
  await shoot(page, `10-overflow-${look}`);
  await openAll(page);
  await shoot(page, `11-all-many-${look}`);
  await page.keyboard.press("Escape");

  await daemons[1]?.stop();
  await page
    .locator('[data-host="studio"][data-connection="reconnecting"]')
    .first()
    .waitFor({ timeout: 20_000 });
  await openAll(page);
  await shoot(page, `12-all-host-away-${look}`);
};

/** One look; its app and Daemons are closed when a check fails too. */
const run = async (look: "dark" | "light") => {
  const rig = await launch(look);

  try {
    await bar(rig, look);
  } finally {
    await close(rig);
  }
};

const failed = (await Promise.allSettled([run("dark"), run("light")])).flatMap((result) =>
  result.status === "rejected" ? [String(result.reason)] : []
);

for (const reason of failed) step(`failed: ${reason}`);

process.exit(failed.length === 0 ? 0 : 1);
