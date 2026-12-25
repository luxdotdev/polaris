/**
 * What hides a write's card and what doesn't, in the app's own Chromium (V-388): the real card of
 * `#preview/data-write` under each kind of cover, and under the overlays Polaris ships.
 *
 *   node src/renderer/shell/approvalInView.smoke.testing.ts [--out <dir>] [--cache <dir>]
 *
 * `--cache` keeps Vite's prebuilt dependencies between runs.
 */
import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron, type Page } from "playwright-core";
import { createServer } from "vite";
import { stockElectronBinary } from "../../../scripts/lib/electron.ts";

const option = (name: string) => {
  const at = process.argv.indexOf(name);

  return at === -1 ? null : (process.argv[at + 1] ?? null);
};

const out = option("--out");

const root = await mkdtemp(join(tmpdir(), "approval-cover-"));

const server = await createServer({
  configFile: join(import.meta.dirname, "../../../vite.config.ts"),
  root: join(import.meta.dirname, "../features/session/ui"),
  cacheDir: option("--cache") ?? join(root, "cache"),
  logLevel: "error",
  server: { port: 0, host: "127.0.0.1", strictPort: false, hmr: false, watch: null },
});

/** Sets up `window.gate` in the page: the gate itself and helpers that lay things over the card. */
const GATE = `(async () => {
  const { writeSeen } = await import(${JSON.stringify(`/@fs${join(import.meta.dirname, "approvalInView.ts")}`)});
  const card = () => document.querySelector('[data-testid="data-write"]');
  // What each part shows, inside its padding.
  const parts = () => [...card().querySelectorAll("[data-approval-part]")].map((p) => {
    const r = p.getBoundingClientRect();
    const s = getComputedStyle(p);
    const [x, y] = [Number.parseFloat(s.paddingLeft), Number.parseFloat(s.paddingTop)];
    return new DOMRect(r.left + x, r.top + y, r.width - 2 * x, r.height - 2 * y);
  });
  window.gate = {
    seen: () => writeSeen(card()),
    inView: () => {
      const v = card().closest("[data-approval-viewport]").getBoundingClientRect();
      return parts().every((p) => p.top >= v.top - 1 && p.bottom <= Math.min(v.bottom, innerHeight) + 1);
    },
    ms: () => { const t = performance.now(); for (let i = 0; i < 10; i++) writeSeen(card()); return (performance.now() - t) / 10; },
    overlaps: (selector) => [...document.querySelectorAll(selector)].some((e) => {
      const r = e.getBoundingClientRect();
      return parts().some((p) => r.right > p.left && r.left < p.right && r.bottom > p.top && r.top < p.bottom);
    }),
    /** Runs \`make(at, root)\` with the SQL's corner, then takes everything it added away again. */
    under: (make) => {
      const p = parts()[0];
      const holder = document.createElement("div");
      document.body.append(holder);
      const undo = make({ x: p.left + 21, y: p.top + 21 }, holder);
      try { return writeSeen(card()); } finally { holder.remove(); if (typeof undo === "function") undo(); }
    },
  };
})()`;

type Case = readonly [name: string, make: string];

const box = (css: string, inner = "") =>
  `(at, root) => { root.innerHTML = \`<style>.c{position:fixed;left:\${at.x}px;top:\${at.y}px;pointer-events:none;${css}}</style><div class="c">${inner}</div>\`; }`;

const pseudo = (css: string, before: string, inner = "") =>
  `(at, root) => { root.innerHTML = \`<style>.c{position:fixed;left:\${at.x}px;top:\${at.y}px;${css}} .c::before{content:"";position:absolute;background:#000;${before}}</style><div class="c">${inner}</div>\`; }`;

const shadow = (mode: "open" | "closed", css: string, inner: string, tag = "div") =>
  `(at, root) => { const h = document.createElement("${tag}"); h.style.cssText = \`position:fixed;left:\${at.x}px;top:\${at.y}px;pointer-events:none;${css}\`; root.append(h); h.attachShadow({ mode: "${mode}" }).innerHTML = "${inner}"; }`;

const FILL = "<div style='width:300px;height:60px;background:#000'></div>";

const COVERS: ReadonlyArray<Case> = [
  [
    "a pseudo-element with no pointer events",
    pseudo("width:300px;height:60px;pointer-events:none", "inset:0"),
  ],
  ["a small pseudo-element between the probes", pseudo("width:9px;height:9px", "inset:0")],
  [
    "a pseudo-element of a wrapper that isn't empty",
    pseudo("width:300px;height:60px;pointer-events:none", "inset:0", "<br>"),
  ],
  [
    "a pseudo-element away from its element",
    pseudo(
      "margin-left:-200px;width:20px;height:20px;pointer-events:none",
      "left:220px;width:90px;height:40px"
    ),
  ],
  [
    "a pseudo-element moved by its transform",
    pseudo(
      "margin-left:-200px;width:20px;height:20px;pointer-events:none",
      "width:90px;height:40px;transform:translateX(220px)"
    ),
  ],
  [
    "a pseudo-element shown by a hidden element",
    pseudo("width:300px;height:60px;visibility:hidden", "inset:0;visibility:visible"),
  ],
  ["a left border", box("height:60px;border-left:300px solid #000", "<br>")],
  ["a bottom border", box("width:300px;border-bottom:60px solid #000", "<br>")],
  ["an outline", box("width:2px;height:2px;outline:40px solid #000", "<br>")],
  [
    "an outline drawn inwards",
    box("width:300px;height:60px;outline:30px solid #000;outline-offset:-30px", "<br>"),
  ],
  [
    "a hard shadow",
    box("margin-left:-200px;width:90px;height:40px;box-shadow:220px 0 0 0 #000", "<br>"),
  ],
  ["text past its box", box("width:0;height:0;white-space:nowrap;font-size:30px", "Saved")],
  ["an open shadow root", shadow("open", "", FILL)],
  ["a closed shadow root", shadow("closed", "", FILL)],
  [
    "a closed shadow root that hides its children",
    `(at, root) => { (${shadow("closed", "", FILL)})(at, root); root.lastChild.append(document.createElement("b")); }`,
  ],
  [
    "a closed shadow root drawing outside its element",
    shadow(
      "closed",
      "width:0;height:0",
      "<div style='position:absolute;width:300px;height:60px;background:#000'></div>"
    ),
  ],
  ["a custom element", shadow("closed", "display:block", FILL, "x-cover")],
  ["a small one between the probes", box("width:6px;height:6px;background:#000")],
  [
    "one that is inert",
    `(at, root) => { root.inert = true; (${box("width:6px;height:6px;background:#000")})(at, root); }`,
  ],
  ["a canvas", `(at, root) => { (${box("", "<canvas width=50 height=20></canvas>")})(at, root); }`],
  [
    "a pseudo-element of what holds the card",
    `(at, root) => { root.innerHTML = \`<style>[data-testid="conversation"]::after{content:"";position:fixed;left:\${at.x}px;top:\${at.y}px;width:90px;height:40px;background:#000}</style>\`; }`,
  ],
];

/** What lies over the card and draws nothing on it. */
const CLEARS: ReadonlyArray<Case> = [
  ["a transparent wrapper", box("width:300px;height:60px", "<br>")],
  ["a wrapper that takes clicks", box("width:300px;height:60px;pointer-events:auto", "<br>")],
  ["a drag region", box("width:300px;height:60px;-webkit-app-region:drag", "<br>")],
  [
    "a transparent border and outline",
    box(
      "width:300px;height:60px;border:9px solid transparent;outline:9px solid transparent",
      "<br>"
    ),
  ],
  ["a hit area", pseudo("width:20px;height:20px", "inset:-20px;background:none", "<br>")],
  [
    "a resize handle",
    `(at, root) => { (${box("width:8px;height:300px")})(at, root); root.lastChild.setAttribute("role", "separator"); }`,
  ],
  ["a faded-out layer", box("width:300px;height:60px;background:#000;opacity:0")],
  [
    "a focus ring around the card",
    `() => { const c = document.querySelector('[data-testid="data-write"]').parentElement; c.style.outline = "2px solid #00f"; c.style.outlineOffset = "2px"; return () => { c.style.outline = ""; c.style.outlineOffset = ""; }; }`,
  ],
];

const ARROW = '[data-testid="jump-to-latest"][data-shown="true"]';

interface Overlay {
  readonly name: string;
  readonly open: (page: Page) => Promise<void>;
  /** What it draws; the card is seen exactly when none of it lies over the SQL or the Run row. */
  readonly drawn: string;
}

const click = (testId: string) => (page: Page) => page.getByTestId(testId).first().click();

const OVERLAYS: ReadonlyArray<Overlay> = [
  { name: "nothing", open: async () => undefined, drawn: "x-none" },
  {
    name: "a tooltip",
    open: (page) => page.getByRole("button", { name: "Settings" }).first().hover(),
    drawn: '[data-slot="tooltip-content"]',
  },
  { name: "the hosts popover", open: click("hosts-trigger"), drawn: '[data-testid="hosts-card"]' },
  {
    name: "the inbox",
    open: click("needs-you-trigger"),
    drawn: '[data-testid="needs-you-inbox"]',
  },
  { name: "the session's actions", open: click("session-menu"), drawn: '[role="menu"]' },
  { name: "the permissions menu", open: click("composer-permission"), drawn: '[role="menu"]' },
  { name: "Output's turn menu", open: click("diff-turn"), drawn: '[role="menu"]' },
  { name: "the model picker", open: click("model-picker"), drawn: '[data-testid="model-card"]' },
  {
    name: "a session's menu",
    open: (page) => page.locator("[data-session-row]").first().click({ button: "right" }),
    drawn: '[data-testid="session-context-menu"]',
  },
  {
    name: "the command menu",
    open: (page) => page.getByText("Go anywhere", { exact: true }).first().click(),
    drawn: '[data-testid="mission-control"], [data-slot="dialog-overlay"]',
  },
  {
    name: "the composer's focus ring",
    open: (page) => page.locator('[data-slot="composer"] [contenteditable]').first().focus(),
    drawn: "x-none",
  },
  {
    name: "the card's focus ring",
    open: async (page) => {
      await page.keyboard.press("Tab");
      await page.getByTestId("data-write").first().focus();
    },
    drawn: "x-none",
  },
  {
    name: "the scroll-to-read arrow",
    open: async (page) => {
      await page.getByTestId("conversation").hover();
      await page.mouse.wheel(0, -24);
      await page.locator(ARROW).waitFor();
    },
    drawn: "x-none",
  },
  {
    name: "a toast",
    open: (page) => page.evaluate("window.__showToast()"),
    drawn: '[data-slot="toast"], [data-testid="toast"]',
  },
];

const VIEWS = [
  { theme: "light", width: 1720, height: 1200, zoom: 1 },
  { theme: "moonlit", width: 1000, height: 1200, zoom: 1 },
  { theme: "light", width: 1000, height: 1000, zoom: 0.8 },
  { theme: "midnight", width: 1800, height: 1400, zoom: 1.25 },
] as const;

const failures: string[] = [];

const check = (ok: boolean, what: string) => {
  if (!ok) failures.push(what);
};

/** Brings the pending card up as Approve from elsewhere does, the conversation's end released. */
const reveal = async (page: Page) => {
  const card = page.getByTestId("data-write");

  await page.getByTestId("conversation").hover();

  do {
    await page.mouse.wheel(0, -500);
    await page.waitForTimeout(60);
  } while ((await card.count()) === 0);

  await card
    .first()
    .evaluate((e: { dispatchEvent: (event: Event) => boolean }) =>
      e.dispatchEvent(new Event("polaris:reveal-approval", { bubbles: true, cancelable: true }))
    );
  await page.mouse.move(2, 2);
  await page.waitForTimeout(500);
};

const seen = (page: Page) => page.evaluate<boolean>("window.gate.seen()");

const overlays = async (page: Page, view: string) => {
  const tally = { clear: 0, over: 0 };

  for (const { name, open, drawn } of OVERLAYS) {
    await open(page);

    if (drawn !== "x-none") await page.locator(drawn).first().waitFor();
    await page.waitForTimeout(350);

    const over = await page.evaluate<boolean>(
      `window.gate.overlaps(${JSON.stringify(`${drawn}, ${ARROW}`)})`
    );

    check(
      await page.evaluate<boolean>("window.gate.inView()"),
      `${view}: ${name}, the card in view`
    );
    tally[over ? "over" : "clear"] += 1;
    check((await seen(page)) === !over, `${view}: ${name}, ${over ? "over" : "clear of"} the card`);

    if (out !== null)
      await page.screenshot({
        path: join(out, `${view}-${name}.png`.replaceAll(/[^\w.-]+/g, "-")),
      });

    await page.keyboard.press("Escape");
    await page.mouse.move(2, 2);

    if (drawn !== "x-none" && name !== "a toast")
      await page.locator(drawn).first().waitFor({ state: "detached" });
  }

  return tally;
};

try {
  if (out !== null) await mkdir(out, { recursive: true });
  await server.listen();
  const base = `${server.resolvedUrls!.local[0]}popovers.fit.testing.html?scene=data-write`;
  const main = join(root, "main.cjs");

  await writeFile(
    main,
    `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(root, "data"))});app.whenReady().then(()=>{const w=new BrowserWindow({show:false,useContentSize:true,width:1440,height:900,webPreferences:{sandbox:true}});w.loadURL(${JSON.stringify(base)});});`
  );
  const app = await _electron.launch({ executablePath: stockElectronBinary(), args: [main] });

  try {
    const page = await app.firstWindow();

    page.setDefaultTimeout(8000);
    const cdp = await page.context().newCDPSession(page);

    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });

    for (const { theme, width, height, zoom } of VIEWS) {
      const view = `${width}x${height} at ${zoom} ${theme}`;

      await page.setViewportSize({ width, height });
      await page.goto(`${base}&theme=${theme}`);
      await app.evaluate(
        ({ BrowserWindow }, factor) =>
          BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(factor),
        zoom
      );
      await page.getByTestId("conversation").waitFor();
      await page.waitForTimeout(800);
      await reveal(page);
      await page.evaluate(GATE);

      for (const [name, make] of COVERS)
        check(
          !(await page.evaluate<boolean>(`window.gate.under(${make})`)),
          `${view}: ${name} covers it`
        );

      for (const [name, make] of CLEARS)
        check(
          await page.evaluate<boolean>(`window.gate.under(${make})`),
          `${view}: ${name} doesn't`
        );

      const ms = await page.evaluate<number>("window.gate.ms()");
      const { clear, over } = await overlays(page, view);

      console.log(
        `${view}: ${clear} overlays clear of the card, ${over} over it; ${ms.toFixed(1)} ms a check`
      );
    }
  } finally {
    await app.close();
  }

  assert.equal(failures.join("\n"), "");
  console.log(`${COVERS.length} covers hide the card, ${CLEARS.length} clear layers don't.`);
} finally {
  await server.close();
  await rm(root, { recursive: true, force: true });
}
