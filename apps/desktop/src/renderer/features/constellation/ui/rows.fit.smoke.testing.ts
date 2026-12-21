/**
 * No text on a rail row covers other text or runs past the panel, however many deps a Task
 * has (ENG-1410), and a title keeps room beside its deps.
 *
 *   node src/renderer/features/constellation/ui/rows.fit.smoke.testing.ts [--out <dir>]
 */
import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "vite";
import { _electron } from "playwright-core";
import { stockElectronBinary } from "../../../../../scripts/lib/electron.ts";

const WIDTHS = [360, 480, 575, 760, 1000];

const SCENES = ["fan-in", "worst-80", "loops", "proposal"];

/** The least of a title that still reads, unless the whole title is shorter. */
const TITLE_MIN = 40;

/** The least room between a row's text and the button after it. */
const BUTTON_GAP = 4;

const at = process.argv.indexOf("--out");

const out = at === -1 ? null : (process.argv[at + 1] ?? null);

const root = await mkdtemp(join(tmpdir(), "rows-fit-"));

const server = await createServer({
  configFile: join(import.meta.dirname, "../../../../../vite.config.ts"),
  root: import.meta.dirname,
  cacheDir: join(root, "cache"),
  server: { port: 0, host: "127.0.0.1", strictPort: false, hmr: false, watch: null },
});

/** Each row's text as painted: every text node's box, cut by the ancestors that clip it. */
const measure = `(() => {
  const faults = [];
  const right = document.querySelector("#root > div").getBoundingClientRect().right;
  for (const row of document.querySelectorAll("[data-row]")) {
    const name = row.dataset.row;
    const seen = [];
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.data.trim() === "") continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const b = range.getBoundingClientRect();
      const box = { left: b.left, right: b.right, top: b.top, bottom: b.bottom, text: node.data, node };
      let cutBy = null;
      for (let e = node.parentElement; e !== null && e !== row; e = e.parentElement) {
        if (getComputedStyle(e).overflowX === "visible") continue;
        const c = e.getBoundingClientRect();
        if (c.right < box.right - 1) cutBy = e;
        box.left = Math.max(box.left, c.left);
        box.right = Math.min(box.right, c.right);
      }
      if (box.right - box.left > 0.5 && b.height > 0) seen.push(box);
      if (b.height > 0 && box.left > b.left + 1) faults.push(name + ": '" + node.data + "' loses its start");
      if (b.height > 0 && box.right > box.left && cutBy !== null && getComputedStyle(cutBy).textOverflow !== "ellipsis")
        faults.push(name + ": '" + node.data + "' is cut without an ellipsis");
    }
    for (const [n, a] of seen.entries()) {
      if (a.right > right + 0.5) faults.push(name + ": '" + a.text + "' runs past the panel");
      for (const b of seen.slice(n + 1)) {
        const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (x > 1 && y > 4) faults.push(name + ": '" + a.text + "' covers '" + b.text + "' by " + Math.round(x) + "px");
      }
    }
    for (const button of row.querySelectorAll("button")) {
      const b = button.getBoundingClientRect();
      for (const a of seen) {
        if (button.contains(a.node) || a.bottom <= b.top || a.top >= b.bottom) continue;
        if (a.left < b.left && a.right > b.left - ${BUTTON_GAP})
          faults.push(name + ": '" + a.text + "' runs into the '" + button.textContent + "' button");
      }
    }
    const state = row.querySelector('[data-testid="task-state"]');
    if (state !== null && state.scrollWidth > state.clientWidth && state.nextElementSibling?.clientWidth > 0)
      faults.push(name + ": '" + state.textContent + "' is cut while its evidence shows");
    const line = row.querySelector('[data-testid="handover-line"]');
    if (line !== null && line.scrollHeight > line.closest(".h-tree-row").clientHeight)
      faults.push(name + ": its line wraps out of the row");
    const lane = row.querySelector('[data-testid="task-title"]');
    const title = lane === null ? null : [...lane.children].find((c) => c.matches(".truncate:not([data-testid])"));
    if (title != null && title.clientWidth < Math.min(${TITLE_MIN}, title.scrollWidth) - 1)
      faults.push(name + ": its title is " + title.clientWidth + "px");
    const also = row.querySelector('[data-testid="task-also"]');
    if (title != null && also !== null && also.clientWidth > 65 && title.scrollWidth > title.clientWidth)
      faults.push(name + ": its title is cut while its deps have " + also.clientWidth + "px");
  }
  return faults;
})()`;

try {
  await server.listen();
  const base = `${server.resolvedUrls!.local[0]}rows.fit.testing.html`;
  const main = join(root, "main.cjs");

  await writeFile(
    main,
    `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(root, "data"))});app.whenReady().then(()=>{const w=new BrowserWindow({show:false,useContentSize:true,width:1100,height:900,webPreferences:{sandbox:true}});w.loadURL(${JSON.stringify(base)});});`
  );
  const app = await _electron.launch({ executablePath: stockElectronBinary(), args: [main] });

  try {
    const page = await app.firstWindow();
    const faults: string[] = [];

    for (const scene of SCENES) {
      for (const width of WIDTHS) {
        for (const theme of out === null ? ["dark"] : ["dark", "light"]) {
          await page.goto(`${base}?width=${width}&scene=${scene}&theme=${theme}`);
          await page.locator("[data-row]").first().waitFor();
          await page.waitForTimeout(200);

          const found = await page.evaluate<ReadonlyArray<string>>(measure);

          faults.push(...found.map((f) => `${scene} at ${width}px, ${f}`));

          if (out !== null) {
            await mkdir(out, { recursive: true });
            await page.screenshot({
              path: join(out, `rows-${scene}-${width}-${theme}.png`),
              clip: { x: 0, y: 0, width, height: 760 },
            });
          }
        }
      }
    }

    assert.deepEqual([...new Set(faults)], []);
  } finally {
    await app.close();
  }
} finally {
  await server.close();
  await rm(root, { recursive: true, force: true });
}
