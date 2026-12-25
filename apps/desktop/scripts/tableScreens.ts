#!/usr/bin/env node
/**
 * Markdown tables (ENG-1846) on the `tables` preview, dark and light at three window widths. It
 * checks that no short word breaks across lines, that prose keeps a readable width, and that a
 * table wider than its column scrolls in its own box.
 *
 *   node scripts/tableScreens.ts --out <dir> [--build]
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { scriptedElectron as electron, APP_DIR, electronBinary } from "./lib/electron.ts";

const args = process.argv.slice(2);

const at = args.indexOf("--out");

const out = at === -1 ? null : (args[at + 1] ?? null);

if (out === null) throw new Error("--out <dir> is required");

if (args.includes("--build"))
  spawnSync("bun", [join(APP_DIR, "scripts/build.ts"), "--no-app"], { stdio: "inherit" });

const home = mkdtempSync(join(tmpdir(), "ptb-"));

const userData = join(home, "user-data");

mkdirSync(userData, { recursive: true });

mkdirSync(out, { recursive: true });

writeFileSync(
  join(userData, "settings.json"),
  JSON.stringify({ welcomeSeen: true, local: { enabled: false } })
);

const app = await electron.launch({
  executablePath: electronBinary(),
  args: ["--use-mock-keychain", APP_DIR],
  env: {
    ...process.env,
    POLARIS_DESKTOP_USER_DATA: userData,
    POLARIS_DESKTOP_HIDDEN: "1",
  },
});

/** Words of 12 letters or fewer drawn on more than one line, narrow prose, and page overflow. */
const PROBLEMS = `(() => {
  const found = [];
  const range = document.createRange();
  for (const cell of document.querySelectorAll(".polaris-md :is(th, td)")) {
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode())
      for (const word of node.data.matchAll(/(?<![^\\s])[\\p{L}\\p{N}]{2,12}(?![^\\s])/gu)) {
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top)));
        if (lines.size > 1) found.push("broken word: " + word[0]);
      }
    if (cell.textContent.length > 28 && cell.tagName === "TD" && cell.clientWidth < 155)
      found.push("narrow: " + cell.textContent.slice(0, 30) + " at " + cell.clientWidth);
  }
  for (const box of document.querySelectorAll('[data-md="table-wrapper"]')) {
    const message = box.closest(".polaris-md");
    if (box.getBoundingClientRect().right > message.getBoundingClientRect().right + 1)
      found.push("a table is wider than its message");
  }
  return found;
})()`;

try {
  const page = await app.firstWindow();
  const problems: Array<string> = [];

  for (const theme of ["dark", "light"] as const) {
    await page.evaluate(
      `window.polaris.request("settings.setAppearance", { patch: { theme: "${theme}" } })`
    );

    for (const width of [900, 1280, 1800]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.evaluate(`location.hash = "#preview/tables"; location.reload()`);
      await page.waitForLoadState("domcontentloaded");
      await page.locator(".polaris-md table").nth(3).waitFor({ timeout: 20_000 });
      await page.waitForTimeout(600);
      const found = await page.evaluate<Array<string>>(PROBLEMS);

      problems.push(...found.map((line) => `${theme} ${width}: ${line}`));
      await page.screenshot({ path: join(out, `tables-${theme}-${width}.png`) });
    }
  }

  if (problems.length > 0) throw new Error(problems.join("\n"));
  console.log("no broken words, narrow prose or overflow at three widths in both themes");
} finally {
  await app.close();
  rmSync(home, { recursive: true, force: true });
}
