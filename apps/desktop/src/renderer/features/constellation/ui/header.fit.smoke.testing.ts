/**
 * The header never runs past its panel, with or without the selector, and its name shows whole
 * from 480px; the strip has its own row and fills it, as segments or past 40 Tasks as a bar.
 * A truncated name is the first tab stop and shows whole while it has the keyboard focus.
 *
 *   node src/renderer/features/constellation/ui/header.fit.smoke.testing.ts [--out <dir>]
 */
import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "vite";
import { _electron } from "playwright-core";
import { stockElectronBinary } from "../../../../../scripts/lib/electron.ts";

const WIDTHS = [360, 480, 600, 760, 1000];

const at = process.argv.indexOf("--out");

const out = at === -1 ? null : (process.argv[at + 1] ?? null);

const root = await mkdtemp(join(tmpdir(), "header-fit-"));

const server = await createServer({
  configFile: join(import.meta.dirname, "../../../../../vite.config.ts"),
  root: import.meta.dirname,
  cacheDir: join(root, "cache"),
  server: { port: 0, host: "127.0.0.1", strictPort: false, hmr: false, watch: null },
});

interface Fit {
  readonly header: number;
  readonly overflow: number;
  readonly title: number;
  readonly name: number;
  readonly clipped: boolean;
  readonly strip: number;
  readonly fill: number;
  readonly picker: number | null;
}

const measure = `(() => {
  const h = document.querySelector('[data-testid="constellation-header"]');
  const t = document.querySelector('[data-testid="constellation-title"]');
  const boxes = [...h.querySelectorAll("*")].filter((c) => c.closest(".polaris-dither") === null);
  const right = Math.max(...boxes.map((c) => c.getBoundingClientRect().right));
  const name = t.querySelector("h2");
  return {
    header: h.getBoundingClientRect().right,
    overflow: h.scrollWidth - h.clientWidth,
    title: right,
    name: name.getBoundingClientRect().width,
    clipped: name.scrollWidth > name.clientWidth || name.getBoundingClientRect().width < name.scrollWidth - 0.5,
    strip: document.querySelector('[data-testid="constellation-strip"]').getBoundingClientRect().width,
    fill: document.querySelector('[data-testid="constellation-strip"]').firstElementChild.getBoundingClientRect().width,
    picker: document.querySelector('[data-testid="constellation-picker"]')?.getBoundingClientRect().width ?? null,
  };
})()`;

try {
  await server.listen();
  const base = `${server.resolvedUrls!.local[0]}header.fit.testing.html`;
  const main = join(root, "main.cjs");

  await writeFile(
    main,
    `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(root, "data"))});app.whenReady().then(()=>{const w=new BrowserWindow({show:false,useContentSize:true,width:1100,height:200,webPreferences:{sandbox:true}});w.loadURL(${JSON.stringify(base)});});`
  );
  const app = await _electron.launch({ executablePath: stockElectronBinary(), args: [main] });

  try {
    const page = await app.firstWindow();

    for (const [tasks, picker] of [
      [3, true],
      [40, true],
      [40, false],
      [60, true],
    ] as const) {
      for (const width of WIDTHS) {
        await page.goto(`${base}?width=${width}&tasks=${tasks}&picker=${picker ? 1 : 0}`);
        await page.getByTestId("constellation-header").waitFor();
        await page.waitForTimeout(200);

        const fit = await page.evaluate<Fit>(measure);
        const at = `${tasks} tasks${picker ? " and the selector" : ""} at ${width}px`;

        assert.ok(fit.overflow <= 0, `${at}: the header overflows by ${fit.overflow}px`);
        assert.ok(
          fit.title <= fit.header + 0.5,
          `${at}: the header's content ends at ${fit.title}`
        );
        assert.ok(fit.name >= 48, `${at}: the name shrank to ${fit.name}px`);
        assert.ok(width < 480 || !fit.clipped, `${at}: the name is truncated (${fit.name}px)`);
        assert.ok(fit.strip >= width - 33, `${at}: the strip row is ${fit.strip}px wide`);
        assert.ok(
          fit.fill >= fit.strip - 1,
          `${at}: the strip fills ${fit.fill}px of ${fit.strip}px`
        );
        assert.ok(!picker || (fit.picker ?? 0) >= 64, `${at}: the selector is ${fit.picker}px`);

        if (out !== null) {
          await mkdir(out, { recursive: true });
          await page.screenshot({
            path: join(out, `header-${tasks}${picker ? "-picker" : ""}-${width}.png`),
            clip: { x: 0, y: 0, width: Math.max(width, 360), height: 60 },
          });
        }
      }
    }

    for (const theme of ["dark", "light"]) {
      await page.goto(`${base}?width=360&tasks=40&picker=1&theme=${theme}`);
      await page.getByTestId("constellation-header").waitFor();
      const name = page.getByRole("heading", { level: 2 });

      await page.keyboard.press("Tab");
      await page.getByRole("tooltip").waitFor();
      assert.ok(await name.evaluate((el) => el === document.activeElement), `${theme}: name focus`);
      assert.equal(await page.getByRole("tooltip").textContent(), await name.textContent());

      if (out !== null) await page.screenshot({ path: join(out, `header-focus-${theme}.png`) });
      await page.keyboard.press("Tab");
      assert.ok(
        await page
          .getByTestId("constellation-state")
          .evaluate((el) => el === document.activeElement),
        `${theme}: Tab moves on to the state`
      );
    }
  } finally {
    await app.close();
  }
} finally {
  await server.close();
  await rm(root, { recursive: true, force: true });
}
