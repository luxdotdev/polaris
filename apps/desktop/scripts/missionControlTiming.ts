#!/usr/bin/env node
/**
 * How long Mission Control takes to open and to answer a keystroke (ENG-1365, ENG-1370): script,
 * style and layout, without waiting for a frame, on the fixtures. Prints the median and p95 per
 * scene, to compare two builds. Needs a built app (`bun scripts/build.ts --no-app`).
 *
 *   node scripts/missionControlTiming.ts [rounds]
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDaemon } from "./lib/daemon.ts";
import { scriptedElectron as electron, APP_DIR, electronBinary } from "./lib/electron.ts";
import { seenUserData } from "./lib/userData.ts";

const rounds = Number(process.argv[2] ?? 40);

const home = mkdtempSync(join(tmpdir(), "mc-timing-"));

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

/** Opens the card and types a query, one letter at a time, `rounds` times; ms per step. */
const MEASURE = `(async () => {
  const settle = () => new Promise((done) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => done(undefined);
    channel.port2.postMessage(0);
  });
  const field = () => document.querySelector('[data-testid="mission-control-input"]');
  const until = async (ready) => { while (!ready()) await settle(); document.body.offsetHeight; };
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  const opens = [];
  const keys = [];
  for (let round = 0; round < ${rounds}; round += 1) {
    const button = [...document.querySelectorAll("button")].find((b) => /^Go anywhere/.test(b.textContent ?? "") || /^Go anywhere/.test(b.getAttribute("aria-label") ?? ""));
    let from = performance.now();
    button.click();
    await until(() => field() !== null);
    opens.push(performance.now() - from);
    for (const text of ["r", "re", "ret", "retr", "retry"]) {
      from = performance.now();
      set.call(field(), text);
      field().dispatchEvent(new Event("input", { bubbles: true }));
      await settle();
      document.body.offsetHeight;
      keys.push(performance.now() - from);
    }
    field().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await until(() => field() === null);
    await new Promise((done) => setTimeout(done, 20));
  }
  return { opens, keys };
})()`;

const summary = (samples: ReadonlyArray<number>) => {
  // The first rounds warm the JIT.
  const sorted = samples.slice(Math.floor(samples.length / 4)).toSorted((a, b) => a - b);
  const at = (q: number) => (sorted[Math.floor(q * (sorted.length - 1))] ?? 0).toFixed(2);

  return `median ${at(0.5)} ms, p95 ${at(0.95)} ms`;
};

try {
  const page = await app.firstWindow();

  await page.setViewportSize({ width: 1440, height: 900 });

  for (const scene of ["#constellation/mission-control", "#review/pull"]) {
    await page.evaluate(`location.hash = "${scene}"`);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /^Go anywhere/ }).waitFor();
    await page.waitForTimeout(1500);

    const { opens, keys } =
      await page.evaluate<Record<"opens" | "keys", ReadonlyArray<number>>>(MEASURE);

    console.log(`mc-timing: ${scene} open: ${summary(opens)}; keystroke: ${summary(keys)}`);
  }
} finally {
  await app.close();
  await daemon.stop();
  rmSync(home, { recursive: true, force: true });
}
