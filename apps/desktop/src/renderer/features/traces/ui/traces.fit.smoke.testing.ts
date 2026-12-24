/**
 * The waterfall never draws over the span panel (ENG-1421): in the narrowest window and a wide
 * one, in both themes and every density, none of the main column's text shows past its edge.
 *
 *   node src/renderer/features/traces/ui/traces.fit.smoke.testing.ts [--out <dir>]
 */
import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron, type Page } from "playwright-core";
import { createServer } from "vite";
import { stockElectronBinary } from "../../../../../scripts/lib/electron.ts";

/** Traces' panel in a 760px and a 1440px window: the window less the sidebar and the gaps. */
const PANES = [482, 1162] as const;

/** Half a CSS pixel: under the 2x display's device pixel. */
const TOLERANCE = 0.5;

const at = process.argv.indexOf("--out");

const out = at === -1 ? null : (process.argv[at + 1] ?? null);

const root = await mkdtemp(join(tmpdir(), "traces-fit-"));

const server = await createServer({
  configFile: join(import.meta.dirname, "../../../../../vite.config.ts"),
  root: import.meta.dirname,
  cacheDir: join(root, "cache"),
  server: { port: 0, host: "127.0.0.1", strictPort: false, hmr: false, watch: null },
});

/** The main column's text, clipped to what its own boxes let show, that lands past the panel's edge. */
const SPILLED = `(() => {
  const main = document.querySelector('[data-testid="traces-main"]');
  const edge = document.querySelector('[data-testid="span-panel"]').getBoundingClientRect().left;
  const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
  const spilled = [];
  let texts = 0;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const range = document.createRange();
    range.selectNodeContents(node);
    let { left, right } = range.getBoundingClientRect();
    for (let el = node.parentElement; el !== main.parentElement; el = el.parentElement) {
      if (getComputedStyle(el).overflowX === "visible") continue;
      const clip = el.getBoundingClientRect();
      left = Math.max(left, clip.left); right = Math.min(right, clip.right);
    }
    if (right <= left) continue;
    texts++;
    if (right > edge + ${TOLERANCE}) spilled.push(node.textContent);
  }
  return { texts, spilled };
})()`;

const check = async (page: Page, label: string) => {
  const { texts, spilled } = await page.evaluate<{ texts: number; spilled: string[] }>(SPILLED);

  assert.ok(texts > 0, `${label}: the waterfall drew no text`);
  assert.deepEqual(spilled, [], `${label}: drawn over the span panel`);
};

const shoot = async (page: Page, name: string) => {
  if (out === null) return;
  await mkdir(out, { recursive: true });
  await page.screenshot({ path: join(out, `${name}.png`) });
};

try {
  await server.listen();
  const base = `${server.resolvedUrls!.local[0]}traces.fit.testing.html`;
  const main = join(root, "main.cjs");

  await writeFile(
    main,
    `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(root, "data"))});app.whenReady().then(()=>{const w=new BrowserWindow({show:false,useContentSize:true,width:1162,height:420,webPreferences:{sandbox:true}});w.loadURL('about:blank');});`
  );
  const app = await _electron.launch({ executablePath: stockElectronBinary(), args: [main] });

  try {
    const page = await app.firstWindow();
    const errors: string[] = [];

    page.on("pageerror", (e) => errors.push(e.message));

    for (const width of PANES) {
      await page.setViewportSize({ width, height: 420 });

      for (const theme of ["dark", "light"])
        for (const density of ["calm", "balanced", "compact"]) {
          const label = `${width}px ${theme} ${density}`;

          await page.goto(`${base}?width=${width}&theme=${theme}&density=${density}`);
          await page.getByTestId("span-open-profile-range").waitFor();
          await page.getByTestId("waterfall-ruler").waitFor();
          await page.evaluate("document.fonts.ready");
          await shoot(page, `span-${width}-${theme}-${density}`);
          await check(page, label);
        }
    }

    // The control past the edge is reachable: scrolled to, it opens the Service map.
    await page.setViewportSize({ width: PANES[0], height: 420 });
    await page.getByRole("radio", { name: "Service map" }).click();
    await page.locator('[data-testid="traces-main"][data-view="map"]').waitFor();

    assert.deepEqual(errors, []);
    console.log("Traces: nothing in the main column is drawn over the span panel.");
  } finally {
    await app.close();
  }
} finally {
  await server.close();
  await rm(root, { recursive: true, force: true });
}
