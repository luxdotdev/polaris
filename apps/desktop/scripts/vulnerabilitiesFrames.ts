#!/usr/bin/env node
/**
 * Frame times in the Vulnerabilities view at scale (`#vulnerabilities/scale`: 5000 records, 2000
 * Sweeps): scrolls each list end to end and holds Down for 200 rows, timing every frame with
 * requestAnimationFrame. Needs a built app; shows a window, since hidden ones are throttled.
 *
 *   node scripts/vulnerabilitiesFrames.ts
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  scriptedElectron as electron,
  APP_DIR,
  electronBinary,
  sizeWindow,
} from "./lib/electron.ts";
import { seenUserData } from "./lib/userData.ts";

const home = mkdtempSync(join(tmpdir(), "polaris-vulnerabilities-frames-"));

const app = await electron.launch({
  executablePath: electronBinary(),
  args: ["--use-mock-keychain", APP_DIR],
  env: { ...process.env, POLARIS_DESKTOP_USER_DATA: seenUserData(join(home, "user-data")) },
});

/** Runs `drive` for each frame until it says done, and returns each frame's interval in ms. */
const MEASURE = `(async (testId, mode) => {
  const list = document.querySelector('[data-testid="' + testId + '"]');
  const frames = [];
  let last = performance.now();
  let step = 0;

  await new Promise((done) => {
    const tick = (now) => {
      frames.push(now - last);
      last = now;
      step += 1;

      if (mode === "scroll") list.scrollTop += 120;
      else list.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));

      const end = mode === "scroll"
        ? list.scrollTop + list.clientHeight >= list.scrollHeight - 1
        : step >= 200;

      if (end) done();
      else requestAnimationFrame(tick);
    };

    requestAnimationFrame(tick);
  });

  return frames.slice(1);
})`;

const report = (label: string, frames: ReadonlyArray<number>) => {
  const sorted = frames.toSorted((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  const over = frames.filter((f) => f > 1000 / 60).length;

  console.log(
    `${label}: ${frames.length} frames, p50 ${at(0.5).toFixed(1)} ms, p95 ${at(0.95).toFixed(1)} ms, max ${at(1).toFixed(1)} ms, ${over} over 16.7 ms`
  );
};

try {
  const page = await app.firstWindow();

  await sizeWindow(app, 1440, 900);
  await page.evaluate(`location.hash = "#vulnerabilities/scale"; location.reload()`);
  await page.getByTestId("vulnerability-detail").waitFor({ timeout: 20_000 });
  await page.waitForTimeout(1000);

  report("list scroll", await page.evaluate(`${MEASURE}("vulnerabilities-list", "scroll")`));
  report("list ArrowDown", await page.evaluate(`${MEASURE}("vulnerabilities-list", "keys")`));

  await page.getByRole("radio", { name: /Sweeps/ }).click();
  await page.getByTestId("sweep-detail").waitFor({ timeout: 20_000 });
  await page.waitForTimeout(500);
  report("sweeps scroll", await page.evaluate(`${MEASURE}("sweeps-list", "scroll")`));
} finally {
  await app.close();
  rmSync(home, { recursive: true, force: true });
}
