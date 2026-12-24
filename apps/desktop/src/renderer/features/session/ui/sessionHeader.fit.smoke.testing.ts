/**
 * The session header never draws its state line under Share (ENG-1786). As Intent narrows to its
 * 320px minimum the branch goes first, then the turn, then the Harness's name truncates; the
 * Session State stays whole. The real header, measured in stock Electron.
 *
 *   node src/renderer/features/session/ui/sessionHeader.fit.smoke.testing.ts [--out <dir>]
 */
import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron, type Page } from "playwright-core";
import { createServer } from "vite";
import { stockElectronBinary } from "../../../../../scripts/lib/electron.ts";
import type { HeaderState } from "./sessionHeader.fit.testing.tsx";

const WIDTHS = [900, 720, 560, 500, 460, 420, 400, 380, 360, 340, 320] as const;

const WORKING = {
  harness: "claude",
  state: "working",
  waiting: false,
  remote: false,
  turn: 24,
  branch: "main",
} as const;

const BRANCH = "feature/remind-customers-about-overdue-invoices";

const STATES: ReadonlyArray<HeaderState> = (["claude", "codex", "antigravity"] as const).flatMap(
  (harness) =>
    (["working", "needs-you", "idle", "in-terminal", "limited", "archived"] as const).flatMap(
      (state) =>
        [null, "main", BRANCH].flatMap((branch) =>
          [false, true].flatMap((remote) =>
            [null, 8, 1240].flatMap((turn) =>
              (state === "idle" ? [false, true] : [false]).map((waiting) => ({
                harness,
                state,
                branch,
                remote,
                turn,
                waiting,
              }))
            )
          )
        )
    )
);

const at = process.argv.indexOf("--out");

const out = at === -1 ? null : (process.argv[at + 1] ?? null);

const root = await mkdtemp(join(tmpdir(), "session-header-fit-"));

const server = await createServer({
  configFile: join(import.meta.dirname, "../../../../../vite.config.ts"),
  root: import.meta.dirname,
  cacheDir: join(root, "cache"),
  server: { port: 0, host: "127.0.0.1", strictPort: false, hmr: false, watch: null },
});

/** What is wrong with the header as drawn, and which parts of its line show. */
const MEASURE = `window.__measure = (state) => {
  const TOLERANCE = 0.5;
  const wrong = [];
  const header = document.querySelector('header');
  const find = (id) => header.querySelector('[data-testid="' + id + '"]');
  const texts = [];
  const walker = document.createTreeWalker(header, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node.textContent.trim() === '') continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const full = range.getBoundingClientRect();
    let { left, right, top, bottom } = full;
    for (let el = node.parentElement; el !== header; el = el.parentElement) {
      if (getComputedStyle(el).overflowX === 'visible') continue;
      const clip = el.getBoundingClientRect();
      left = Math.max(left, clip.left); right = Math.min(right, clip.right);
      top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom);
    }
    if (right - left > 0.05 && bottom - top > 1)
      texts.push({ node, text: node.textContent, left, right, whole: right - left >= full.width - TOLERANCE });
  }
  const within = (id) => texts.filter((t) => find(id)?.contains(t.node));
  const line = texts.filter((t) => find('session-state').parentElement.parentElement.contains(t.node) && !find('session-title').contains(t.node) && !find('share-session').contains(t.node));
  for (let i = 1; i < line.length; i++) {
    const over = line[i - 1].right - line[i].left;
    if (over > TOLERANCE) wrong.push('"' + line[i - 1].text + '" runs ' + over.toFixed(1) + 'px into "' + line[i].text + '"');
  }
  const share = find('share-session').getBoundingClientRect();
  for (const t of [...line, ...within('session-title')])
    if (t.right > share.left + TOLERANCE) wrong.push('"' + t.text + '" runs ' + (t.right - share.left).toFixed(1) + 'px under Share');
  const menu = find('session-menu').getBoundingClientRect();
  if (menu.right > header.getBoundingClientRect().right + TOLERANCE) wrong.push('the menu leaves the header');
  if (header.getBoundingClientRect().height > 64) wrong.push('the header grew');
  if (line.at(-1)?.text.trim() === '·') wrong.push('the line ends on a dot');
  const said = within('session-state');
  const turn = said.some((t) => t.text.includes('turn'));
  const branch = within('session-branch').length > 0;
  const long = state.waiting || state.state === 'limited';
  if (!long && !said[0]?.whole) wrong.push('the Session State is cut');
  if (!long && branch && state.turn !== null && !turn) wrong.push('the turn goes before the branch');
  const harness = line[0];
  if (!long && turn && !harness.whole) wrong.push("the Harness's name is cut before the turn goes");
  return { wrong, turn, branch, harness: harness.whole };
}`;

interface Header {
  readonly wrong: ReadonlyArray<string>;
  readonly turn: boolean;
  readonly branch: boolean;
  readonly harness: boolean;
}

const measure = (page: Page, state: HeaderState, width: number) =>
  page.evaluate<Header>(
    `(() => { const s = ${JSON.stringify(state)}; __show(s, ${width}); return __measure(s); })()`
  );

/** Every state at every width, in one call. */
const sweep = (page: Page) =>
  page.evaluate<{ readonly count: number; readonly wrong: ReadonlyArray<string> }>(`(() => {
    const wrong = [];
    let count = 0;
    for (const state of ${JSON.stringify(STATES)})
      for (const width of ${JSON.stringify(WIDTHS)}) {
        __show(state, width);
        count += 1;
        for (const w of __measure(state).wrong) wrong.push(width + 'px ' + JSON.stringify(state) + ': ' + w);
      }
    return { count, wrong };
  })()`);

const SHOTS = [
  { name: "working-560", state: WORKING, width: 560 },
  { name: "long-branch-460", state: { ...WORKING, branch: BRANCH }, width: 460 },
  { name: "working-320", state: WORKING, width: 320 },
  { name: "needs-you-320", state: { ...WORKING, state: "needs-you" }, width: 320 },
  { name: "waiting-320", state: { ...WORKING, state: "idle", waiting: true }, width: 320 },
] as const;

try {
  await server.listen();
  const base = `${server.resolvedUrls!.local[0]}sessionHeader.fit.testing.html`;
  const main = join(root, "main.cjs");

  await writeFile(
    main,
    `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(root, "data"))});app.whenReady().then(()=>{const w=new BrowserWindow({show:false,useContentSize:true,width:940,height:120,webPreferences:{sandbox:true}});w.loadURL(${JSON.stringify(base)});});`
  );
  const app = await _electron.launch({ executablePath: stockElectronBinary(), args: [main] });

  try {
    const page = await app.firstWindow();
    const errors: string[] = [];
    const wrong: string[] = [];

    page.on("pageerror", (e) => errors.push(e.message));
    await page.setViewportSize({ width: 940, height: 120 });
    await page.waitForFunction("window.__show !== undefined", undefined, { timeout: 0 });
    await page.evaluate(MEASURE);
    await measure(page, WORKING, 900);
    await page.getByTestId("share-session").waitFor();
    await page.evaluate("document.fonts.ready");

    for (const theme of ["dark", "light"]) {
      await page.evaluate(`document.documentElement.dataset.theme = "${theme}"`);

      for (const { name, state, width } of SHOTS) {
        const header = await measure(page, state, width);

        console.log(`${theme} ${name}: ${JSON.stringify(header)}`);

        if (out === null) continue;
        await mkdir(out, { recursive: true });
        await page.screenshot({
          path: join(out, `header-${name}-${theme}.png`),
          clip: { x: 0, y: 0, width, height: 64 },
        });
      }
    }

    let count = 0;

    for (const density of ["calm", "compact", "balanced"]) {
      await page.evaluate(`document.documentElement.dataset.density = "${density}"`);
      const matrix = await sweep(page);

      count += matrix.count;
      wrong.push(...matrix.wrong.map((w) => `${density} ${w}`));
    }

    assert.deepEqual(errors, []);
    assert.equal(
      wrong.length,
      0,
      `${wrong.length} wrong in ${count}:\n${wrong.slice(0, 12).join("\n")}`
    );
    console.log(`Session header: nothing overlaps in ${count} states.`);
  } finally {
    await app.close();
  }
} finally {
  await server.close();
  await rm(root, { recursive: true, force: true });
}
