/**
 * The composer's footer never draws one control over another (ENG-1788): when room runs out the
 * Subagents chip drops its word and keeps its moons and number, then the agent chip truncates.
 *
 *   node src/renderer/features/session/ui/composerFooter.fit.smoke.testing.ts [--out <dir>]
 */
import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron, type Page } from "playwright-core";
import { createServer } from "vite";
import { stockElectronBinary } from "../../../../../scripts/lib/electron.ts";
import type { FooterState } from "./composerFooter.fit.testing.tsx";

const WIDTHS = [900, 720, 680, 640, 590, 576, 560, 500, 470, 440, 400, 360, 320] as const;

const LONG = {
  harness: "claude",
  model: "claude-mythos-5-2",
  effort: "medium",
  fast: false,
  daybreak: false,
} as const;

const SHORT = { ...LONG, model: "haiku", effort: null } as const;

const AGENTS = [
  LONG,
  SHORT,
  { harness: "codex", model: "gpt-6-sol", effort: "high", fast: true, daybreak: true },
  {
    harness: "antigravity",
    model: "an-invented-model-id-that-runs-on-and-on",
    effort: "high",
    fast: false,
    daybreak: false,
  },
] as const;

const RIGHT = { running: 1, context: "low", mode: "auto", draft: "none" } as const;

const RIGHTS = [0, 1, 2, 3, 12].flatMap((running) =>
  (["low", "full"] as const).flatMap((context) =>
    (["plan", "supervised", "auto-edits", "auto", "full-access"] as const).flatMap((mode) =>
      (["none", "saved", "unsaved"] as const).map((draft) => ({ running, context, mode, draft }))
    )
  )
);

const at = process.argv.indexOf("--out");

const out = at === -1 ? null : (process.argv[at + 1] ?? null);

const root = await mkdtemp(join(tmpdir(), "composer-footer-fit-"));

const server = await createServer({
  configFile: join(import.meta.dirname, "../../../../../vite.config.ts"),
  root: import.meta.dirname,
  cacheDir: join(root, "cache"),
  server: { port: 0, host: "127.0.0.1", strictPort: false, hmr: false, watch: null },
});

/** Reads one footer: what is wrong with it, and whether the Subagents chip shows its word. */
const MEASURE = `window.__measure = () => {
  const TOLERANCE = 0.5;
  const wrong = [];
  const find = (id) => document.querySelector('[data-testid="' + id + '"]');
  const seen = (node) => {
    let box;
    if (node.nodeType === 3) {
      const range = document.createRange();
      range.selectNodeContents(node);
      box = range.getBoundingClientRect();
    } else box = node.getBoundingClientRect();
    let { left, right, top, bottom } = box;
    for (let el = node.parentElement; el !== null && el.dataset.slot !== 'composer'; el = el.parentElement) {
      if (getComputedStyle(el).overflowX === 'visible') continue;
      const clip = el.getBoundingClientRect();
      left = Math.max(left, clip.left); right = Math.min(right, clip.right);
      top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom);
    }
    return right - left > 0.05 && bottom - top > 0.05 ? { left, right, full: box.width } : null;
  };
  const leaves = (el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, (n) =>
      n.nodeType === 3 || ['svg', 'canvas', 'img'].includes(n.nodeName.toLowerCase()) || n.dataset?.slot === 'badge' ? 1 : 3);
    const found = [];
    while (walker.nextNode()) {
      const box = seen(walker.currentNode);
      if (box !== null) found.push({ ...box, name: walker.currentNode.textContent || walker.currentNode.nodeName, node: walker.currentNode });
    }
    return found;
  };
  const apart = (parts) => {
    for (let i = 1; i < parts.length; i++) {
      const over = parts[i - 1].right - parts[i].left;
      if (over > TOLERANCE) wrong.push('"' + parts[i - 1].name + '" runs ' + over.toFixed(1) + 'px into "' + parts[i].name + '"');
    }
  };
  const composer = document.querySelector('[data-slot="composer"]').getBoundingClientRect();
  const send = document.querySelector('[data-slot="composer"] button[aria-label="Send"]').getBoundingClientRect();
  const picker = find('model-picker');
  const chip = find('composer-subagents');
  const controls = [picker, find('composer-draft-status'), chip,
    find('session-context') ?? find('composer-context-unknown'), find('composer-permission')]
    .filter((el) => el !== null)
    .map((el) => {
      const parts = leaves(el);
      const box = seen(el);
      return box === null ? null : { name: el.dataset.testid,
        left: parts.length === 0 || el === chip ? Math.min(...parts.map((p) => p.left)) : Math.min(box.left, ...parts.map((p) => p.left)), right: Math.max(box.right, ...parts.map((p) => p.right)) };
    })
    .filter((c) => c !== null);
  apart([...controls, { name: 'Send', left: send.left, right: send.right }]);
  // A badge's own text and mark lie inside it, so only what stands beside it counts.
  apart(leaves(picker).filter((p) => p.node.parentElement.closest('[data-slot="badge"]') === null));
  if (Math.abs(composer.right - send.right - 13) > TOLERANCE || Math.abs(send.width - send.height) > TOLERANCE)
    wrong.push('Send moved or shrank: ' + (composer.right - send.right) + 'px from the edge, ' + send.width + 'px wide');
  if (controls[0].left < composer.left) wrong.push('the agent chip runs past the composer');
  const cut = (el) => el !== null && el.clientWidth > 0 && el.scrollWidth > el.clientWidth;
  const label = [...picker.children].find((el) => el.title);
  if (cut(label.previousElementSibling) && label.clientWidth > 1) wrong.push('the handle truncates before the Model goes');
  if (chip === null) return { wrong, word: false, cut: false, gap: 0 };
  const list = find('composer-subagents-list');
  const running = parseInt(list.getAttribute('aria-label'), 10);
  if (list.getAttribute('aria-label') !== running + (running === 1 ? ' subagent' : ' subagents') || !list.title)
    wrong.push('the count lost its name or title');
  const parts = leaves(chip);
  const text = parts.filter((p) => p.node.nodeType === 3);
  const word = text.find((p) => p.name.includes('subagent'));
  if (word !== undefined && word.right - word.left < word.full - TOLERANCE) wrong.push('the word is cut');
  if (!text.some((p) => p.name.startsWith(String(running)))) wrong.push('the number is gone');
  const moons = chip.querySelectorAll('[data-testid="composer-moon"]');
  if (moons.length !== Math.min(3, running)) wrong.push(moons.length + ' moons for ' + running);
  const caption = find('composer-draft-status');
  if (caption !== null && caption.textContent === 'Draft saved' ? word === undefined && caption.clientWidth > 1 : word !== undefined && cut(caption))
    wrong.push('"' + caption.textContent + '" and the word give way out of order');
  if (word !== undefined) {
    const y = list.getBoundingClientRect().top + 2;
    if (!list.contains(document.elementFromPoint((word.left + word.right) / 2, y))) wrong.push('a click on the word misses the list');
  }
  const next = controls[controls.findIndex((c) => c.name === 'composer-subagents') + 1];
  return { wrong, word: word !== undefined, cut: cut(label),
    gap: next.left - Math.max(...parts.map((p) => p.right)) };
}`;

interface Footer {
  readonly wrong: ReadonlyArray<string>;
  /** The Subagents chip shows its word. */
  readonly word: boolean;
  /** The agent chip's Model ends in an ellipsis. */
  readonly cut: boolean;
  /** From the Subagents chip's last mark to the context chip. */
  readonly gap: number;
}

const measure = (page: Page, state: FooterState, width: number) =>
  page.evaluate<Footer>(
    `(() => { __show(${JSON.stringify(state)}); __width(${width}); return __measure(); })()`
  );

/** Every state at every width, in one call; the first few that go wrong, and how many. */
const sweep = (page: Page, states: ReadonlyArray<FooterState>, widths: ReadonlyArray<number>) =>
  page.evaluate<{ readonly count: number; readonly wrong: ReadonlyArray<string> }>(`(() => {
    const wrong = [];
    let count = 0;
    for (const state of ${JSON.stringify(states)}) {
      __show(state);
      for (const width of ${JSON.stringify(widths)}) {
        __width(width);
        count += 1;
        const footer = __measure();
        if (footer.word && footer.cut) footer.wrong.push('the agent chip truncates before the word goes');
        for (const w of footer.wrong) wrong.push(width + 'px ' + JSON.stringify(state) + ': ' + w);
      }
    }
    return { count, wrong };
  })()`);

/** The named states at the reported widths, one screenshot each. */
const SHOTS = [
  // Room for the word by a few pixels; the screenshot in ENG-1788 is the 576px one.
  { name: "long-590", state: { ...LONG, ...RIGHT }, width: 590, word: true },
  { name: "long-576", state: { ...LONG, ...RIGHT }, width: 576, word: false },
  { name: "long-500", state: { ...LONG, ...RIGHT }, width: 500, word: false },
  { name: "long-440", state: { ...LONG, ...RIGHT }, width: 440, word: false },
  { name: "short-590", state: { ...SHORT, ...RIGHT }, width: 590, word: true },
  { name: "marks-320", state: { ...AGENTS[2], ...RIGHT, running: 12 }, width: 320, word: false },
  { name: "marks-440", state: { ...AGENTS[2], ...RIGHT, running: 12 }, width: 440, word: false },
] as const;

try {
  await server.listen();
  const base = `${server.resolvedUrls!.local[0]}composerFooter.fit.testing.html`;
  const main = join(root, "main.cjs");

  await writeFile(
    main,
    `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(root, "data"))});app.whenReady().then(()=>{const w=new BrowserWindow({show:false,useContentSize:true,width:940,height:320,webPreferences:{sandbox:true}});w.loadURL(${JSON.stringify(base)});});`
  );
  const app = await _electron.launch({ executablePath: stockElectronBinary(), args: [main] });

  try {
    const page = await app.firstWindow();
    const errors: string[] = [];
    const wrong: string[] = [];

    page.on("pageerror", (e) => errors.push(e.message));
    await page.setViewportSize({ width: 940, height: 320 });

    await page.waitForFunction("window.__show !== undefined", undefined, { timeout: 0 });
    await page.evaluate(MEASURE);
    await measure(page, { ...LONG, ...RIGHT }, 900);
    await page.getByText("CVP").waitFor();
    await page.evaluate("document.fonts.ready");

    for (const theme of ["dark", "light"]) {
      await page.evaluate(`document.documentElement.dataset.theme = "${theme}"`);

      for (const { name, state, width, word } of SHOTS) {
        const footer = await measure(page, state, width);

        console.log(`${theme} ${name}: ${JSON.stringify(footer)}`);

        if (out !== null) {
          await mkdir(out, { recursive: true });
          await page.screenshot({
            path: join(out, `${name}-${theme}.png`),
            clip: { x: 0, y: 0, width: width + 24, height: 160 },
          });
        }

        wrong.push(...footer.wrong.map((w) => `${theme} ${name}: ${w}`));

        if (footer.word !== word) wrong.push(`${theme} ${name}: word shown is ${footer.word}`);
      }
    }

    // Layout depends on the density, not the theme.
    const states = AGENTS.flatMap((agent) => RIGHTS.map((right) => ({ ...agent, ...right })));
    let count = 0;

    for (const density of ["calm", "compact", "balanced"]) {
      await page.evaluate(`document.documentElement.dataset.density = "${density}"`);
      const matrix = await sweep(page, states, WIDTHS);

      count += matrix.count;
      wrong.push(...matrix.wrong.map((w) => `${density} ${w}`));
    }

    // Pixel by pixel across the boundary the word goes once and stays gone.
    const turns = await page.evaluate<ReadonlyArray<number>>(`(() => {
      const turns = [];
      let last = true;
      __show(${JSON.stringify({ ...LONG, ...RIGHT })});
      for (let width = 900; width >= 440; width -= 1) {
        __width(width);
        const { word } = __measure();
        if (word !== last) turns.push(width);
        last = word;
      }
      return turns;
    })()`);

    if (turns.length !== 1) wrong.push(`the word changes at ${turns.join(", ")}px, not once`);

    assert.deepEqual(errors, []);
    assert.equal(wrong.length, 0, `${wrong.length} wrong:\n${wrong.slice(0, 12).join("\n")}`);
    console.log(
      `Composer footer: nothing overlaps in ${count} states; the word goes at ${turns[0]}px.`
    );
  } finally {
    await app.close();
  }
} finally {
  await server.close();
  await rm(root, { recursive: true, force: true });
}
