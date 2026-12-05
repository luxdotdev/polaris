#!/usr/bin/env node
/**
 * The marketing site's product shots (design/assets/site/shot-*.png): the real app on its
 * invented-team fixtures (`#…/site` scenes), 1440×900 at 2×, Balanced, animations stilled.
 *
 *   node scripts/siteShots.ts [--build] [--out <dir>] [--only orchestrate,review] [--scale 4]
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { type CDPSession, type Page } from "playwright-core";
import {
  scriptedElectron as electron,
  APP_DIR,
  electronBinary,
  REPO_ROOT,
} from "./lib/electron.ts";
import { seenUserData } from "./lib/userData.ts";
import { startDaemon } from "./lib/daemon.ts";

const args = process.argv.slice(2);

const option = (name: string) => {
  const at = args.indexOf(name);

  return at === -1 ? null : (args[at + 1] ?? null);
};

const out = option("--out") ?? join(REPO_ROOT, "design/assets/site");

const only = option("--only")?.split(",") ?? null;

/** Device pixels per CSS px: the site crops feature shots ~2×, so they need 4× to stay sharp on Retina. */
const scale = Number(option("--scale") ?? "2");

interface Shot {
  readonly name: string;
  readonly file: string;
  readonly hash: string;
  readonly theme: "dark" | "light";
  /** A test id that is on screen once the scene has mounted. */
  readonly ready: string;
  readonly prepare?: (page: Page) => Promise<void>;
}

/** The Needs you tab of the sidebar, open on the inbox. */
const openInbox = async (page: Page) => {
  await page
    .locator('[role="tab"], button')
    .filter({ hasText: /^Needs you/ })
    .first()
    .click();
  await page.getByTestId("needs-you-inbox").first().waitFor();
};

const SHOTS: ReadonlyArray<Shot> = [
  {
    name: "orchestrate",
    file: "shot-orchestrate.png",
    hash: "#preview/site",
    theme: "dark",
    ready: "session-panel",
  },
  {
    name: "orchestrate",
    file: "shot-orchestrate-light.png",
    hash: "#preview/site",
    theme: "light",
    ready: "session-panel",
  },
  {
    name: "review",
    file: "shot-review.png",
    hash: "#review/site",
    theme: "dark",
    ready: "risk-finding",
  },
  {
    name: "review",
    file: "shot-review-light.png",
    hash: "#review/site",
    theme: "light",
    ready: "risk-finding",
  },
  {
    name: "constellation",
    file: "shot-constellation.png",
    hash: "#constellation/site",
    theme: "dark",
    ready: "constellation-tab",
  },
  {
    name: "needs-you",
    file: "shot-needs-you-light.png",
    hash: "#preview/site-needs-you",
    theme: "light",
    ready: "session-panel",
    prepare: openInbox,
  },
];

/** Stills every animation and transition (the Working dither, the sky, carets) at rest. */
const STILL = `*, *::before, *::after {
  animation-play-state: paused !important;
  animation-delay: -1s !important;
  transition: none !important;
  caret-color: transparent !important;
}`;

const appearance = async (page: Page, theme: Shot["theme"]) => {
  await page.evaluate(
    `window.polaris.request("settings.setAppearance", { patch: { theme: "${theme}", darkTheme: "moonlit", density: "balanced" } })`
  );
  await page
    .locator(`html[data-theme="${theme}"][data-density="balanced"]`)
    .waitFor({ state: "attached" });
};

const shoot = async (page: Page, cdp: CDPSession, shot: Shot) => {
  await page.evaluate(`location.hash = "${shot.hash}"`);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByTestId(shot.ready).first().waitFor({ timeout: 60_000 });
  await appearance(page, shot.theme);
  await shot.prepare?.(page);
  await page.mouse.move(0, 0);
  await page.waitForTimeout(1500);
  await page.addStyleTag({ content: STILL });
  await page.waitForTimeout(300);
  const path = join(out, shot.file);

  // CDP, not page.screenshot: Playwright's capture keeps Electron's own pixel ratio.
  const dpr = Number(await page.evaluate("devicePixelRatio"));

  const { data } = await cdp.send("Page.captureScreenshot", {
    format: "png",
    clip: { x: 0, y: 0, width: 1440, height: 900, scale: scale / dpr },
    captureBeyondViewport: false,
  });

  writeFileSync(path, Buffer.from(data, "base64"));
  console.log(`site shots: ${path}`);
};

if (args.includes("--build"))
  spawnSync("bun", [join(APP_DIR, "scripts/build.ts"), "--no-app"], { stdio: "inherit" });

const home = mkdtempSync("/tmp/pst-");

const daemon = await startDaemon({ home, benchHarness: true });

const app = await electron.launch({
  executablePath: electronBinary(),
  // A mock Keychain: the shots need no secrets, and a background session can't unlock it.
  args: ["--use-mock-keychain", APP_DIR],
  env: {
    ...process.env,
    POLARIS_DESKTOP_LOCAL_SOCKET: daemon.socketPath,
    POLARIS_DESKTOP_BENCH_HARNESS: "1",
    POLARIS_DESKTOP_USER_DATA: seenUserData(join(home, "user-data")),
    POLARIS_DESKTOP_HIDDEN: "1",
  },
});

try {
  const page = await app.firstWindow();
  const cdp = await page.context().newCDPSession(page);

  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: scale,
    mobile: false,
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  page.on("pageerror", (error) => console.log(`site shots: page error: ${error.message}`));
  mkdirSync(out, { recursive: true });

  for (const shot of SHOTS)
    if (only === null || only.includes(shot.name)) await shoot(page, cdp, shot);
} finally {
  await app.close();
  await daemon.stop();
  rmSync(home, { recursive: true, force: true });
}
