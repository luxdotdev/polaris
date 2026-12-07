#!/usr/bin/env node
/**
 * Output's tab strip (ENG-1280) and a Navigator's tabs (ENG-1279), on fixtures: the
 * `#constellation/navigator*` scenes wide, then a Lead's and a Navigator's strip, and a plain
 * session's with Changes' totals, in a narrow window in every density and both themes. Each shot checks the strip:
 * one line, no tab clipped, the active tab in view. Needs a built app.
 *
 *   node scripts/outputStripScreens.ts --out <dir> [--build]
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
import { initSessionRepo } from "./lib/sessionReviewFlow.ts";
import { seenUserData } from "./lib/userData.ts";

const args = process.argv.slice(2);

const at = args.indexOf("--out");

const out = at === -1 ? null : (args[at + 1] ?? null);

if (out === null) throw new Error("--out <dir> is required");

mkdirSync(out, { recursive: true });

if (args.includes("--build"))
  spawnSync("bun", [join(APP_DIR, "scripts/build.ts"), "--no-app"], { stdio: "inherit" });

const home = mkdtempSync(join(tmpdir(), "polaris-strip-"));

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

const repo = join(home, "acme");

initSessionRepo(repo);

/** Page source: a plain session whose one Turn edits 43 files; resolves with its id. */
const startSource = `(async () => {
  const api = window.polaris;
  const must = (r, what) => { if (!r.ok) throw new Error(what + ": " + r.error.message); return r.value; };
  const dispatch = (command) =>
    api.request("dispatch", { hostKey: "local", commandId: crypto.randomUUID(), command }).then((r) => must(r, command._tag));
  await dispatch({ _tag: "RegisterWorkspace", path: ${JSON.stringify(repo)}, name: "acme" });
  const workspaceId = await new Promise((resolve) => {
    const close = api.subscribe("host", { hostKey: "local" }, { items: (items) => {
      for (const i of items) {
        const all = i._tag === "Snapshot" ? i.workspaces
          : i._tag === "Event" && i.envelope.event._tag === "WorkspaceRegistered" ? [i.envelope.event.workspace] : [];
        const found = all.find((w) => w.path === ${JSON.stringify(repo)});
        if (found) { close(); resolve(found.id); return; }
      }
    } });
  });
  const sessionId = crypto.randomUUID();
  await dispatch({ _tag: "StartSession", sessionId, workspaceId, harness: "claude",
    placement: { _tag: "InPlace" }, permissionMode: "auto", model: null, effort: null,
    prompt: ${JSON.stringify(`bench:${JSON.stringify({ items: 1, deltasPerItem: 1, deltaIntervalMs: 1, touchFiles: 43 })}`)}, attachments: [] });
  await dispatch({ _tag: "RenameSession", sessionId, title: "Tidy the release notes" });
  return sessionId;
})()`;

const THEMES = ["dark", "light"] as const;

const DENSITIES = ["calm", "balanced", "compact"] as const;

const appearance = async (page: Page, theme: string, density: string) => {
  await page.evaluate(
    `window.polaris.request("settings.setAppearance", { patch: { theme: "${theme}", density: "${density}" } })`
  );
  await page
    .locator(`html[data-theme="${theme}"][data-density="${density}"]`)
    .waitFor({ state: "attached" });
  await page.waitForTimeout(400);
};

const open = async (page: Page, scene: string) => {
  await page.evaluate(`location.hash = "#constellation/${scene}"`);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByTestId("output-tab-strip").waitFor();
};

const shoot = async (page: Page, name: string) => {
  const path = join(out, `${name}.png`);

  await page.mouse.move(5, 5);
  await page.waitForTimeout(250);
  await page.screenshot({ path });
  console.log(`strip: ${path}`);
};

const misfits: Array<string> = [];

/**
 * One line, every tab whole (its label not cut), the pressed tab inside the strip's view; the
 * pressed tab, Message lead and Hide output inside the window; and nothing but the strip scrolled.
 */
const stripFits = async (page: Page, label: string, inWindow = true) => {
  const fit = await page.evaluate<{
    oneLine: boolean;
    clipped: string[];
    activeInView: boolean;
    offWindow: string[];
    scrolled: string[];
  }>(`(() => {
    const strip = document.querySelector('[data-testid="output-tab-strip"]');
    const box = strip.getBoundingClientRect();
    const kids = [...strip.children];
    const mids = kids.map((k) => { const r = k.getBoundingClientRect(); return (r.top + r.bottom) / 2; });
    const clipped = [...strip.querySelectorAll('[data-testid^="output-tab-"]')]
      .filter((t) => t.scrollWidth > t.clientWidth + 1 || t.getBoundingClientRect().height > box.height)
      .map((t) => t.dataset.testid);
    const active = strip.querySelector('[aria-pressed="true"]')?.getBoundingClientRect();
    return {
      oneLine: mids.every((m) => Math.abs(m - mids[0]) < 4),
      clipped,
      activeInView: active === undefined || (active.left >= box.left - 1 && active.right <= box.right + 1),
      offWindow: [
        ["the active tab", strip.querySelector('[aria-pressed="true"]')],
        ["Message lead", document.querySelector('[data-testid="navigator-message-lead"]')],
        ["Hide output", document.querySelector('button[aria-label="Hide output"]')],
      ].filter(([, el]) => {
        if (el === null) return false;
        const r = el.getBoundingClientRect();
        return r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1;
      }).map(([name]) => name),
      scrolled: [
        ...(document.scrollingElement.scrollLeft !== 0 || document.scrollingElement.scrollTop !== 0 ? ["the root"] : []),
        ...(function* up(el) { for (let at = el.parentElement; at !== null; at = at.parentElement) if (at.scrollLeft !== 0) yield at.dataset.testid ?? at.tagName; })(strip),
      ],
    };
  })()`);

  if (
    !fit.oneLine ||
    fit.clipped.length > 0 ||
    !fit.activeInView ||
    (inWindow && fit.offWindow.length > 0) ||
    fit.scrolled.length > 0
  )
    misfits.push(`${label}: ${JSON.stringify(fit)}`);
};

/** The header's led-by and state line keeps some width: it truncates, never disappears. */
const headerFits = async (page: Page, label: string) => {
  const width = await page.evaluate<number>(
    `document.querySelector('[data-testid="constellation-state"]')?.getBoundingClientRect().width ?? 0`
  );

  if (width < 40) misfits.push(`${label}: the header's state line is ${width}px wide`);
};

const scrollStrip = (page: Page, to: "start" | "end") =>
  page.evaluate(`(() => {
    const s = document.querySelector('[data-testid="output-tab-strip"]');
    s.scrollLeft = ${to === "end" ? "s.scrollWidth" : "0"};
    s.dispatchEvent(new Event("scroll"));
  })()`);

try {
  const page = await app.firstWindow();

  page.on("pageerror", (error) => console.log(`strip: page error: ${error.message}`));

  // A Navigator's tabs, wide, in both themes (ENG-1279).
  await sizeWindow(app, 1440, 900);

  for (const scene of ["navigator", "navigator-logbook", "navigator-ended"]) {
    await open(page, scene);

    for (const theme of THEMES) {
      await appearance(page, theme, "calm");
      await shoot(page, `${scene}-${theme}`);
    }
  }

  // The strip in a narrow window, every density, both themes, at each end (ENG-1280).
  // The window resized for real: a page viewport alone would draw past the window.
  await sizeWindow(app, 1000, 700);

  for (const scene of ["lead", "navigator"]) {
    await open(page, scene);

    for (const density of DENSITIES)
      for (const theme of THEMES) {
        await appearance(page, theme, density);
        await scrollStrip(page, "start");
        await stripFits(page, `${scene}-${density}-${theme}`);
        await headerFits(page, `${scene}-${density}-${theme}`);
        await shoot(page, `strip-${scene}-${density}-${theme}`);
        await scrollStrip(page, "end");
        await shoot(page, `strip-${scene}-${density}-${theme}-end`);
      }
  }

  // A plain session: Changes' turn picker and totals ride the strip's end, never wrapped.
  await page.evaluate(`location.hash = ""`);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page
    .locator('[data-host="local"][data-connection="connected"]')
    .waitFor({ timeout: 20_000 });
  await page.evaluate(startSource);
  await page.locator('[data-slot="chip"]', { hasText: "acme" }).first().click();
  await page.getByText("Tidy the release notes", { exact: true }).first().click();
  await page.getByTestId("diff-turn").waitFor({ timeout: 30_000 });

  for (const density of DENSITIES)
    for (const theme of THEMES) {
      await appearance(page, theme, density);
      await scrollStrip(page, "start");
      await stripFits(page, `plain-${density}-${theme}`);
      await shoot(page, `strip-plain-${density}-${theme}`);
      await scrollStrip(page, "end");
      await shoot(page, `strip-plain-${density}-${theme}-end`);
    }

  // Output moves to its last tab with no click (the scene picks it): the strip reveals it itself.
  await open(page, "lead-aside");
  await page.locator('[data-testid="output-tab-aside"][aria-pressed="true"]').waitFor();
  await page.waitForTimeout(300);
  await stripFits(page, "lead-aside-picked");
  await shoot(page, "strip-lead-aside-picked");

  // Wide, then narrowed to 900: only the strip scrolls. At 900 the shell's own minimums overflow
  // the window (a follow-up), so the window-fit checks hold at 1440 and 1000.
  for (const scene of ["lead-aside", "navigator"]) {
    await sizeWindow(app, 1440, 900);
    await open(page, scene);
    await page.locator('[aria-pressed="true"]').first().waitFor();
    await page.waitForTimeout(1000);
    await stripFits(page, `${scene}-1440`);
    await sizeWindow(app, 900, 700);
    await page.waitForTimeout(500);
    await stripFits(page, `${scene}-900`, false);
    await shoot(page, `strip-${scene}-resized`);
  }

  if (misfits.length > 0) throw new Error(`strip: misfits\n${misfits.join("\n")}`);
} finally {
  await app.close();
  await daemon.stop();
  rmSync(home, { recursive: true, force: true });
}
