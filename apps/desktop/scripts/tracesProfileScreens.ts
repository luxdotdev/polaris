#!/usr/bin/env node
/**
 * Traces' Profiles on fixtures (DESIGN.md, Traces → Sidebar, Profile; Paper P1–P3): ledger-api's
 * Profile owning the main area (P1) and docked under the overdue run (P2) in Moonlit, Midnight and
 * light at every density; the states (recording, reading, failed, long labels, beside a trace it
 * doesn't overlap, a keyboard-narrowed range), P2 at a 760px window and a refused restart at Calm;
 * then the 50,000-node Profile opened, zoomed, panned, scrolled and scrubbed with frame times.
 * Needs a built app.
 *
 *   node scripts/tracesProfileScreens.ts <out dir> [--perf-only]
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright-core";
import {
  scriptedElectron as electron,
  APP_DIR,
  electronBinary,
  sizeWindow,
} from "./lib/electron.ts";
import { seenUserData } from "./lib/userData.ts";

const out = process.argv[2] ?? join(tmpdir(), "polaris-traces-profiles");

const perfOnly = process.argv.includes("--perf-only");

const THEMES = [
  { name: "moonlit", theme: "dark", dark: null },
  { name: "midnight", theme: "dark", dark: "midnight" },
  { name: "light", theme: "light", dark: null },
] as const;

const DENSITIES = ["calm", "balanced", "compact"] as const;

mkdirSync(out, { recursive: true });

const home = mkdtempSync(join(tmpdir(), "polaris-traces-profiles-"));

const app = await electron.launch({
  executablePath: electronBinary(),
  args: ["--use-mock-keychain", APP_DIR],
  env: {
    ...process.env,
    POLARIS_DESKTOP_USER_DATA: seenUserData(join(home, "user-data")),
    POLARIS_DESKTOP_HIDDEN: "1",
  },
});

const open = async (page: Page, view: string) => {
  await page.evaluate(`location.hash = "#traces/traces?view=${view}"; location.reload()`);
  await page.getByTestId("traces-mode").waitFor({ timeout: 20_000 });
};

const appearance = async (
  page: Page,
  { theme, dark }: (typeof THEMES)[number],
  density: string
) => {
  await page.evaluate(
    `Promise.all([window.polaris.request("settings.setTheme", { theme: "${theme}" }), window.polaris.request("settings.setDensity", { density: "${density}" })])`
  );
  await page
    .locator(`html[data-theme="${theme}"][data-density="${density}"]`)
    .waitFor({ state: "attached" });
  await page.evaluate(
    dark === null
      ? `delete document.documentElement.dataset.themeDark`
      : `document.documentElement.dataset.themeDark = "${dark}"`
  );
  await page.waitForTimeout(300);
};

const shoot = async (page: Page, name: string) => {
  await page.mouse.move(1430, 890);
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(out, `${name}.png`) });
  console.log(`traces-profiles: saved ${name}.png`);
};

/** The Profiles tab, ledger-api's recording open, fetchRate selected (three levels down). */
const profile = async (page: Page) => {
  await page.getByRole("radio", { name: /Profiles/ }).click();
  await page.getByTestId("flame-chart").waitFor();
  await page.getByTestId("flame-chart").focus();

  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowDown");
};

/** Paper P3's states, each its own preview view, and the handle walked by keyboard. */
const STATES = [
  ["profile-recording", "profile-recording"],
  ["profile-reading", "profile-reading"],
  ["profile-failed", "profile-failed"],
  ["profile-long", "flame-chart"],
  ["profile-apart", "profile-back-to-trace"],
] as const;

/** Tab to the left handle and walk it to 60% of the recording, then narrow the right one. */
const narrowed = async (page: Page) => {
  await page.getByTestId("minimap-start").focus();

  for (let i = 0; i < 6; i++) await page.keyboard.press("Shift+ArrowRight");
  await page.getByTestId("minimap-end").focus();

  for (let i = 0; i < 37; i++) await page.keyboard.press("ArrowLeft");
  await page.getByTestId("minimap-start").focus();
};

const screens = async (page: Page) => {
  for (const look of THEMES)
    for (const density of DENSITIES) {
      await open(page, "profile-main");
      await appearance(page, look, density);
      await page.getByTestId("flame-chart").waitFor();
      await page.getByTestId("flame-chart").focus();
      await page.keyboard.press("ArrowDown");
      await shoot(page, `p1-${look.name}-${density}`);
      await open(page, "profile");
      await appearance(page, look, density);
      await profile(page);
      await shoot(page, `p2-${look.name}-${density}`);
    }

  for (const look of THEMES) {
    for (const [view, ready] of STATES) {
      await open(page, view);
      await appearance(page, look, "calm");
      await page.getByTestId(ready).waitFor();
      await shoot(page, `${view}-${look.name}-calm`);
    }

    await open(page, "profile-main");
    await appearance(page, look, "calm");
    await narrowed(page);
    await shoot(page, `profile-keyboard-${look.name}-calm`);
  }

  // The narrowest supported window: the docked legend wraps under the range instead of clipping.
  await sizeWindow(app, 760, 900);

  for (const look of THEMES) {
    await open(page, "profile");
    await appearance(page, look, "calm");
    await profile(page);
    await shoot(page, `p2-760-${look.name}-calm`);
  }

  await sizeWindow(app, 1440, 900);
  await open(page, "restart-refused");

  for (const look of THEMES) {
    await appearance(page, look, "calm");
    await page.getByRole("radio", { name: /Profiles/ }).click();
    await page.getByTestId("profiles-restart").click();
    await page.getByTestId("profiles-refused").waitFor();
    await shoot(page, `restart-refused-${look.name}-calm`);
    await page.evaluate("location.reload()");
    await page.getByTestId("traces-mode").waitFor({ timeout: 20_000 });
  }
};

/** One wheel step on the flame chart per frame: zoom in, pan across, scroll levels, zoom out. */
const SWEEP = `(async () => {
  const chart = document.querySelector('[data-testid="flame-chart"]');
  const canvas = chart.querySelector("canvas");
  const rect = chart.getBoundingClientRect();
  const at = { clientX: rect.left + rect.width * 0.4, clientY: rect.top + 40, bubbles: true, cancelable: true };
  const steps = [
    ...Array.from({ length: 200 }, () => ({ ...at, deltaY: -12, ctrlKey: true })),
    ...Array.from({ length: 200 }, () => ({ ...at, deltaX: 30 })),
    ...Array.from({ length: 100 }, (_, i) => ({ ...at, deltaY: i % 40 < 20 ? 40 : -40 })),
    ...Array.from({ length: 200 }, () => ({ ...at, deltaX: -30 })),
    ...Array.from({ length: 200 }, () => ({ ...at, deltaY: 12, ctrlKey: true })),
  ];
  const frames = [];
  const draws = [];
  let most = 0;
  let last = await new Promise(requestAnimationFrame);
  for (const step of steps) {
    chart.dispatchEvent(new WheelEvent("wheel", step));
    const now = await new Promise(requestAnimationFrame);
    frames.push(now - last);
    draws.push(Number(canvas.dataset.drawMs ?? 0));
    most = Math.max(most, Number(canvas.dataset.drawn ?? 0));
    last = now;
  }
  const stats = (xs) => {
    const sorted = [...xs].sort((a, b) => a - b);
    const q = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
    return { median: q(0.5), p95: q(0.95), p99: q(0.99), max: sorted.at(-1) };
  };
  const frame = stats(frames);
  return {
    steps: steps.length,
    frameMs: frame,
    overOneAndAHalfFrames: frames.filter((f) => f > frame.median * 1.5).length,
    drawMs: stats(draws),
    mostFramesDrawn: most,
  };
})()`;

/**
 * One key on the minimap's window per frame: across the recording and back, in 1% steps. The end
 * handle first narrows the range to a tenth, each step waiting for its commit, so every key moves it.
 */
const SCRUB = `(async () => {
  const handle = document.querySelector('[data-testid="minimap-end"]');
  const windowGrip = document.querySelector('[data-testid="minimap-window"]');
  const canvas = document.querySelector('[data-testid="flame-chart"] canvas');
  const press = (target, key, shiftKey = false) =>
    target.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }));
  const now = (el) => Number(el.getAttribute("aria-valuenow"));
  // Waits up to ten frames for a key's range to reach the slider; false if it never did.
  const committed = async (el, before) => {
    for (let i = 0; i < 10; i++) {
      if (now(el) !== before) return true;
      await new Promise(requestAnimationFrame);
    }
    return now(el) !== before;
  };
  press(windowGrip, "0");
  await new Promise(requestAnimationFrame);
  for (let i = 0; i < 9; i++) {
    const before = now(handle);
    press(handle, "ArrowLeft", true);
    if (!(await committed(handle, before))) throw new Error("setup step " + i + " never committed");
  }
  const steps = [
    ...Array.from({ length: 90 }, () => "ArrowRight"),
    ...Array.from({ length: 90 }, () => "ArrowLeft"),
  ];
  const frames = [];
  const draws = [];
  const moves = { right: 0, left: 0 };
  let last = await new Promise(requestAnimationFrame);
  for (const key of steps) {
    const before = now(windowGrip);
    press(windowGrip, key);
    const at = await new Promise(requestAnimationFrame);
    frames.push(at - last);
    draws.push(Number(canvas.dataset.drawMs ?? 0));
    if (now(windowGrip) !== before) moves[key === "ArrowRight" ? "right" : "left"]++;
    last = at;
  }
  if (moves.right < 89 || moves.left < 89)
    throw new Error("the range moved on " + moves.right + "/90 right and " + moves.left + "/90 left steps");
  const stats = (xs) => {
    const sorted = [...xs].sort((a, b) => a - b);
    const q = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
    return { median: q(0.5), p95: q(0.95), p99: q(0.99), max: sorted.at(-1) };
  };
  const frame = stats(frames);
  return {
    steps: steps.length,
    moved: moves,
    frameMs: frame,
    overOneAndAHalfFrames: frames.filter((f) => f > frame.median * 1.5).length,
    drawMs: stats(draws),
  };
})()`;

/** Opens the 50,000-node Profile from the sidebar, then sweeps and scrubs it, timing each frame. */
const perf = async (page: Page) => {
  await open(page, "profile-large");
  await appearance(page, THEMES[1], "calm");
  await page.getByTestId("flame-chart").waitFor({ timeout: 20_000 });
  await page.getByRole("button", { name: "Close profile" }).click();
  await page.getByRole("radio", { name: /Profiles/ }).click();

  const opened = await page.evaluate(`(async () => {
    const row = document.querySelector('[data-profile="prof-large"]');
    const start = performance.now();
    row.click();
    for (;;) {
      const canvas = document.querySelector('[data-testid="flame-chart"] canvas');
      if (canvas && Number(canvas.dataset.drawn ?? 0) > 0) break;
      await new Promise(requestAnimationFrame);
    }
    return performance.now() - start;
  })()`);

  const sweep = await page.evaluate(SWEEP);
  const scrub = await page.evaluate(SCRUB);
  const result = { nodes: 50_000, levels: 24, openMs: opened, sweep, scrub };

  await page.getByTestId("flame-chart").focus();
  await page.keyboard.press("ArrowDown");
  await shoot(page, "profile-large-midnight-calm");
  writeFileSync(join(out, "perf.json"), JSON.stringify(result, null, 2));
  console.log(`traces-profiles: perf ${JSON.stringify(result)}`);
};

try {
  const page = await app.firstWindow();

  await sizeWindow(app, 1440, 900);

  if (!perfOnly) await screens(page);
  await perf(page);
} finally {
  await app.close();
  rmSync(home, { recursive: true, force: true });
}
