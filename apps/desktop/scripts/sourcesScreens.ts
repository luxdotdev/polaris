#!/usr/bin/env node
/**
 * The sources pill and its popover (ENG-1841) on made-up sites: one site, three, many, sites with
 * no icon, and searches alone, dark and light, with the last Turn's popover at 1280x720. The
 * icons go through the real main process from a server here, never the network; it also checks
 * that nothing moves when they arrive.
 *
 *   node scripts/sourcesScreens.ts --out <dir> [--build]
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { crc32, deflateSync } from "node:zlib";
import type { Page } from "playwright-core";
import { startSites } from "../src/main/favicons/sites.testing.ts";
import { scriptedElectron as electron, APP_DIR, electronBinary } from "./lib/electron.ts";

const args = process.argv.slice(2);

const at = args.indexOf("--out");

const out = at === -1 ? null : (args[at + 1] ?? null);

if (out === null) throw new Error("--out <dir> is required");

if (args.includes("--build"))
  spawnSync("bun", [join(APP_DIR, "scripts/build.ts"), "--no-app"], { stdio: "inherit" });

type Paint = (x: number, y: number) => readonly [r: number, g: number, b: number, a: number];

const NONE = [0, 0, 0, 0] as const;

const disc =
  (r: number, g: number, b: number): Paint =>
  (x, y) => {
    const from = Math.hypot(x - 0.5, y - 0.5);

    return from < 0.48 && (from > 0.26 || from < 0.12) ? [r, g, b, 255] : NONE;
  };

const tile =
  (r: number, g: number, b: number): Paint =>
  (x, y) =>
    Math.abs(x - y) < 0.14 || Math.abs(x + y - 1) < 0.14 ? [255, 255, 255, 255] : [r, g, b, 255];

const bars =
  (r: number, g: number, b: number): Paint =>
  (x, y) =>
    Math.floor(y * 5) % 2 === 0 && x > 0.05 && x < 0.95 ? [r, g, b, 255] : NONE;

const chunk = (type: string, data: Uint8Array) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const size = Buffer.alloc(4);
  const crc = Buffer.alloc(4);

  size.writeUInt32BE(data.length);
  crc.writeUInt32BE(crc32(body));

  return Buffer.concat([size, body, crc]);
};

const pixels = (side: number, paint: Paint) =>
  Array.from({ length: side }, (_, y) =>
    Array.from({ length: side }, (_x, x) => paint((x + 0.5) / side, (y + 0.5) / side))
  );

const png = (side: number, paint: Paint) => {
  const header = Buffer.alloc(13);

  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header.set([8, 6], 8);

  return Buffer.concat([
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
    chunk("IHDR", header),
    chunk(
      "IDAT",
      deflateSync(Buffer.from(pixels(side, paint).flatMap((row) => [0, ...row.flat()])))
    ),
    chunk("IEND", Buffer.alloc(0)),
  ]);
};

/** A 32-bit bitmap `.ico`, the kind Electron can't decode by itself. */
const ico = (side: number, paint: Paint) => {
  const head = Buffer.alloc(62);

  const colours = Buffer.from(
    pixels(side, paint)
      .reverse()
      .flatMap((row) => row.flatMap(([r, g, b, a]) => [b, g, r, a]))
  );

  const mask = Buffer.alloc(Math.ceil(side / 32) * 4 * side);

  head.set([0, 0, 1, 0, 1, 0, side, side, 0, 0, 1, 0, 32, 0]);
  head.writeUInt32LE(40 + colours.length + mask.length, 14);
  head.writeUInt32LE(22, 18);
  head.writeUInt32LE(40, 22);
  head.writeUInt32LE(side, 26);
  head.writeUInt32LE(side * 2, 30);
  head.writeUInt16LE(1, 34);
  head.writeUInt16LE(32, 36);

  return Buffer.concat([head, colours, mask]);
};

/** What each site answers by path; anything else is a 404. */
const SITES = new Map<string, Readonly<Record<string, Buffer | string>>>([
  ["harbor.example.com", { "/favicon.ico": ico(48, disc(226, 98, 62)) }],
  ["docs.lantern.example.org", { "/favicon.ico": png(180, tile(58, 110, 230)) }],
  ["standards.example.net", { "/favicon.ico": png(32, bars(32, 150, 120)) }],
  ["kawa.example.org", { "/favicon.ico": png(16, disc(150, 90, 210)) }],
  ["www.fieldnotes.example.com", { "/favicon.ico": png(64, disc(250, 250, 250)) }],
  [
    "inkwell.example.net",
    {
      "/": '<html><head><link rel="icon" sizes="32x32" href="/static/mark.png"></head>',
      "/static/mark.png": png(32, bars(20, 22, 26)),
    },
  ],
]);

const NAMES = [...SITES.keys(), "quietsite.example.org", "gone.example.org"];

/** Replies wait here until the first screenshot is taken. */
const gate = Promise.withResolvers<void>();

const reply = async (url: URL, response: ServerResponse) => {
  await gate.promise;
  const body = SITES.get(url.hostname)?.[url.pathname];

  if (body === undefined) response.writeHead(404).end();
  else response.end(body);
};

const sites = await startSites(NAMES, (url, response) => void reply(url, response));

const home = mkdtempSync(join(tmpdir(), "psc-"));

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
    POLARIS_DESKTOP_FAVICON_SITES: JSON.stringify({ port: sites.port, caFile: sites.caFile }),
  },
});

const POPOVERS = ["one", "three", "no-icon", "searches", "many"] as const;

const open = async (page: Page, theme: string) => {
  await page.evaluate(
    `window.polaris.request("settings.setAppearance", { patch: { theme: "${theme}" } })`
  );
  await page.evaluate(`location.hash = "#preview/sources"; location.reload()`);
  await page.waitForLoadState("domcontentloaded");
  await page.getByTestId("sources-pill").last().waitFor({ timeout: 20_000 });
};

/** Every pill and row, and every icon's box, to the pixel. */
const boxes = (page: Page) =>
  page.evaluate<string[]>(
    `[...document.querySelectorAll('[data-testid="sources-pill"],[data-testid="site-icon"]')].map((e) => {
      const { x, y, width, height } = e.getBoundingClientRect();
      return [x, y, width, height].join();
    })`
  );

const loaded = (page: Page, n: number) =>
  page
    .locator('[data-testid="site-icon"][data-loaded="true"]')
    .nth(n - 1)
    .waitFor({ state: "attached", timeout: 30_000 });

try {
  const page = await app.firstWindow();
  const shoot = (name: string) => page.screenshot({ path: join(out, `${name}.png`) });

  await page.setViewportSize({ width: 1280, height: 1000 });
  await open(page, "dark");
  await page.waitForTimeout(700);
  const before = await boxes(page);

  await shoot("loading-dark");
  gate.resolve();
  await loaded(page, 7);

  if ((await boxes(page)).join("\n") !== before.join("\n"))
    throw new Error("a favicon moved something when it arrived");
  console.log(`no box moved among ${before.length}`);

  for (const theme of ["dark", "light"] as const) {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await open(page, theme);
    await loaded(page, 7);
    await page.waitForTimeout(500);
    await shoot(`pills-${theme}`);

    for (const [n, name] of POPOVERS.entries()) {
      if (name === "many") await page.setViewportSize({ width: 1280, height: 720 });
      const pill = page.getByTestId("sources-pill").nth(n);

      await pill.scrollIntoViewIfNeeded();
      const label = await pill.textContent();

      await pill.click();
      const popover = page.getByTestId("sources-popover");

      await popover.waitFor();
      await page.waitForTimeout(600);
      const rows = await popover.getByTestId("source-page").count();

      if (rows > 0 && label !== `${rows} source${rows === 1 ? "" : "s"}`)
        throw new Error(`the pill says ${label} over ${rows} rows`);
      await shoot(`${name}-${theme}`);
      await popover.screenshot({ path: join(out, `${name}-${theme}-popover.png`) });

      if (name === "many") {
        await popover.getByTestId("source-page").last().scrollIntoViewIfNeeded();
        await popover.hover();
        await page.mouse.wheel(0, 5000);
        await page.waitForTimeout(400);
        await popover.screenshot({ path: join(out, `${name}-${theme}-end.png`) });
      }

      console.log(`${name}-${theme}: ${label}, ${rows} rows`);
      await page.keyboard.press("Escape");
      await popover.waitFor({ state: "detached" });
    }
  }

  const asked = sites.asked.map(({ url }) => url);

  console.log(`asked ${asked.length} addresses:\n${asked.join("\n")}`);
} finally {
  gate.resolve();
  await app.close();
  await sites.close();
  rmSync(home, { recursive: true, force: true });
}
