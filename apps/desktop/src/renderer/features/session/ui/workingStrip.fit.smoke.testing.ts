/**
 * The composer's Working strip never draws one part over another (ENG-1730): as it narrows, the
 * running command ends in an ellipsis, then goes; only then does the verb or to-do shorten.
 *
 *   node src/renderer/features/session/ui/workingStrip.fit.smoke.testing.ts [--out <dir>]
 */
import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron, type Page } from "playwright-core";
import { createServer } from "vite";
import { stockElectronBinary } from "../../../../../scripts/lib/electron.ts";

const PANES = [900, 720, 600, 520, 448, 360] as const;

/** Half a CSS pixel: under the 2x display's device pixel. */
const TOLERANCE = 0.5;

/** Less of the command than this is a sliver, not a word. */
const SLIVER = 48;

const at = process.argv.indexOf("--out");

const out = at === -1 ? null : (process.argv[at + 1] ?? null);

const root = await mkdtemp(join(tmpdir(), "working-strip-fit-"));

const server = await createServer({
  configFile: join(import.meta.dirname, "../../../../../vite.config.ts"),
  root: import.meta.dirname,
  cacheDir: join(root, "cache"),
  server: { port: 0, host: "127.0.0.1", strictPort: false, hmr: false, watch: null },
});

interface Strip {
  /** Every run of text, clipped to what its own boxes let show, left to right. */
  readonly texts: ReadonlyArray<{
    readonly text: string;
    readonly left: number;
    readonly right: number;
  }>;
  readonly labelCut: boolean;
  /** How much of the running command shows; zero once it gave way. */
  readonly detail: number;
  readonly right: number;
}

const MEASURE = `(() => [...document.querySelectorAll('[data-slot="working-strip"]')].map((strip) => {
  const detail = strip.querySelector('[data-testid="working-detail"]');
  const walker = document.createTreeWalker(strip, NodeFilter.SHOW_TEXT);
  const texts = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node.parentElement.closest('.sr-only') !== null) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const box = range.getBoundingClientRect();
    let { left, right, top, bottom } = box;
    for (let el = node.parentElement; el !== strip.parentElement; el = el.parentElement) {
      if (getComputedStyle(el).overflowX === 'visible') continue;
      const clip = el.getBoundingClientRect();
      left = Math.max(left, clip.left); right = Math.min(right, clip.right);
      top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom);
    }
    if (right > left && bottom > top) texts.push({ text: node.textContent, left, right, detail: detail !== null && detail.contains(node) });
  }
  const label = strip.querySelector('[data-slot="working-label"]');
  const shown = texts.filter((t) => t.detail);
  return {
    texts: texts.sort((a, b) => a.left - b.left),
    labelCut: label !== null && [label, ...label.querySelectorAll(":not(.sr-only)")].some((el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth),
    detail: shown.length === 0 ? 0 : Math.max(...shown.map((t) => t.right)) - Math.min(...shown.map((t) => t.left)),
    right: strip.getBoundingClientRect().right,
  };
}))()`;

const check = async (page: Page, label: string) => {
  const strips = await page.evaluate<ReadonlyArray<Strip>>(MEASURE);

  assert.equal(strips.length, 3, `${label}: expected three strips`);

  for (const [i, { texts, labelCut, detail, right }] of strips.entries()) {
    const name = `${label} strip ${i}`;

    for (const [n, next] of texts.slice(1).entries()) {
      const before = texts[n]!;

      assert.ok(
        before.right <= next.left + TOLERANCE,
        `${name}: "${before.text}" runs ${before.right - next.left}px into "${next.text}"`
      );
    }

    assert.ok(texts.at(-1)!.right <= right + TOLERANCE, `${name}: runs past the composer`);
    assert.ok(!(labelCut && detail > 0), `${name}: the label shortens before the command goes`);
    assert.ok(detail === 0 || detail >= SLIVER, `${name}: only ${detail}px of the command show`);
  }

  return strips.map((s) => Math.round(s.detail));
};

try {
  await server.listen();
  const base = `${server.resolvedUrls!.local[0]}workingStrip.fit.testing.html`;
  const main = join(root, "main.cjs");

  await writeFile(
    main,
    `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(root, "data"))});app.whenReady().then(()=>{const w=new BrowserWindow({show:false,useContentSize:true,width:940,height:560,webPreferences:{sandbox:true}});w.loadURL(${JSON.stringify(base)});});`
  );
  const app = await _electron.launch({ executablePath: stockElectronBinary(), args: [main] });

  try {
    const page = await app.firstWindow();
    const errors: string[] = [];
    const shown: string[] = [];

    page.on("pageerror", (e) => errors.push(e.message));
    await page.setViewportSize({ width: 940, height: 560 });

    for (const theme of ["dark", "light"])
      for (const pane of PANES) {
        await page.goto(`${base}?theme=${theme}&width=${pane}`);
        await page.getByText("Stop").first().waitFor();
        await page.evaluate("document.fonts.ready");
        shown.push(`${pane}px ${(await check(page, `${theme} ${pane}px`)).join("/")}`);

        if (out !== null) {
          await mkdir(out, { recursive: true });
          await page
            .getByTestId("pane")
            .screenshot({ path: join(out, `working-strip-${pane}-${theme}.png`) });
        }
      }

    assert.deepEqual(errors, []);
    console.log(`Working strips: nothing overlaps. Command shown: ${shown.join(", ")}.`);
  } finally {
    await app.close();
  }
} finally {
  await server.close();
  await rm(root, { recursive: true, force: true });
}
