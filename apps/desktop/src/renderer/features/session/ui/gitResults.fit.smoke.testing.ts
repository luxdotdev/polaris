/**
 * A run summary's PR link sits in the sentence (ENG-1302): its words on the sentence's baseline,
 * the GitHub mark centred on the line like the row's check, its #number always in view, and every
 * row, link included, inside 720px, 448px and 320px panes, in dark and light.
 *
 *   node src/renderer/features/session/ui/gitResults.fit.smoke.testing.ts [--out <dir>]
 */
import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron, type Page } from "playwright-core";
import { createServer } from "vite";
import { stockElectronBinary } from "../../../../../scripts/lib/electron.ts";

const PANES = [720, 448, 320] as const;

/** Half a CSS pixel: under the 2x display's device pixel. */
const TOLERANCE = 0.5;

/** The link keeps at least this much of itself in view to stay a target. */
const REACHABLE = 24;

const at = process.argv.indexOf("--out");

const out = at === -1 ? null : (process.argv[at + 1] ?? null);

const root = await mkdtemp(join(tmpdir(), "git-results-fit-"));

const server = await createServer({
  configFile: join(import.meta.dirname, "../../../../../vite.config.ts"),
  root: import.meta.dirname,
  cacheDir: join(root, "cache"),
  server: { port: 0, host: "127.0.0.1", strictPort: false, hmr: false, watch: null },
});

interface Row {
  readonly right: number;
  readonly link: {
    readonly left: number;
    readonly right: number;
    /** The link's words' box bottom minus the words before it: zero on one baseline. */
    readonly baseline: number;
    /** The mark's centre minus the row's check's centre: zero when centred alike. */
    readonly mark: number;
    /** How much of the words before the link stays in view. */
    readonly words: number;
    /** How far `#number` runs past what clips it (its box, or the pane): zero or less in view. */
    readonly number: number;
  } | null;
}

interface Measure {
  readonly pane: number;
  readonly rows: ReadonlyArray<Row>;
}

/** Every run row's right edge and its link's geometry, against the pane's content box. */
const MEASURE = `(() => {
  const pane = document.querySelector('[data-testid="pane"]');
  const inner = pane.getBoundingClientRect().right - parseFloat(getComputedStyle(pane).paddingRight);
  const textBox = (node) => { const r = document.createRange(); r.selectNodeContents(node); return r.getBoundingClientRect(); };
  const centre = (r) => r.top + r.height / 2;
  const rows = [...document.querySelectorAll('[data-testid="tool-run"] > div:first-child')].map((row) => {
    const link = row.querySelector('[data-testid="pr-link"]');
    if (link === null) return { right: row.getBoundingClientRect().right, link: null };
    const walker = document.createTreeWalker(link, NodeFilter.SHOW_TEXT);
    const texts = [];
    while (walker.nextNode()) texts.push(walker.currentNode);
    const words = texts[0];
    const hash = texts.find((t) => /#[0-9]+$/.test(t.textContent));
    const span = document.createRange();
    span.setStart(hash, hash.textContent.lastIndexOf('#'));
    span.setEnd(hash, hash.textContent.length);
    const clip = Math.min(hash.parentElement.getBoundingClientRect().right, inner);
    const before = link.previousSibling.nodeType === 3 ? link.previousSibling : link.previousSibling.firstChild;
    const check = row.querySelector('svg');
    const mark = link.querySelector('svg').getBoundingClientRect();
    const box = link.getBoundingClientRect();
    return {
      right: row.getBoundingClientRect().right,
      link: {
        left: box.left,
        right: box.right,
        baseline: textBox(words).bottom - textBox(before).bottom,
        mark: centre(mark) - centre(check.getBoundingClientRect()),
        words: Math.min(textBox(before).width, before.parentElement.getBoundingClientRect().width),
        number: span.getBoundingClientRect().right - clip,
      },
    };
  });
  return { pane: inner, rows };
})()`;

const check = (page: Page, label: string) =>
  page.evaluate<Measure>(MEASURE).then(({ pane, rows }) => {
    assert.ok(
      rows.some((row) => row.link !== null),
      `${label}: no PR link to measure`
    );

    for (const [i, { right, link }] of rows.entries()) {
      assert.ok(right <= pane + TOLERANCE, `${label} row ${i}: ends at ${right}, past ${pane}`);

      if (link === null) continue;
      assert.ok(
        Math.abs(link.baseline) <= TOLERANCE,
        `${label} row ${i}: the link's words sit ${link.baseline}px off the baseline`
      );
      assert.ok(
        Math.abs(link.mark) <= TOLERANCE,
        `${label} row ${i}: the mark sits ${link.mark}px off the line's centre`
      );
      assert.ok(
        link.number <= TOLERANCE,
        `${label} row ${i}: the PR's #number runs ${link.number}px past what shows`
      );
      assert.ok(
        link.words >= REACHABLE,
        `${label} row ${i}: only ${link.words}px of the words before the link show`
      );
      assert.ok(
        Math.min(link.right, pane) - link.left >= REACHABLE,
        `${label} row ${i}: only ${Math.min(link.right, pane) - link.left}px of the link is in the pane`
      );
    }
  });

try {
  await server.listen();
  const base = `${server.resolvedUrls!.local[0]}gitResults.evidence.html`;
  const main = join(root, "main.cjs");

  await writeFile(
    main,
    `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(root, "data"))});app.whenReady().then(()=>{const w=new BrowserWindow({show:false,useContentSize:true,width:760,height:1000,webPreferences:{sandbox:true}});w.loadURL(${JSON.stringify(base)});});`
  );
  const app = await _electron.launch({ executablePath: stockElectronBinary(), args: [main] });

  try {
    const page = await app.firstWindow();
    const errors: string[] = [];

    page.on("pageerror", (e) => errors.push(e.message));
    await page.setViewportSize({ width: 760, height: 1000 });

    for (const theme of ["dark", "light"])
      for (const pane of PANES) {
        await page.goto(`${base}?theme=${theme}&width=${pane}`);
        await page.getByTestId("tool-run").first().waitFor();
        await page.evaluate("document.fonts.ready");
        await check(page, `${theme} ${pane}px`);

        if (out !== null) {
          await mkdir(out, { recursive: true });
          await page
            .getByTestId("pane")
            .screenshot({ path: join(out, `git-results-${pane}-${theme}.png`) });
        }
      }

    assert.deepEqual(errors, []);
    console.log(
      `Run summaries in ${PANES.join(", ")}px panes, dark and light: each PR link sits on the baseline, its mark centred and its #number in view, inside the pane.`
    );
  } finally {
    await app.close();
  }
} finally {
  await server.close();
  await rm(root, { recursive: true, force: true });
}
