#!/usr/bin/env node
/**
 * A Browser popped out into its own window and back (ENG-1840, ADR 0169), in the built app with
 * real pages: form text, scroll and an attached CDP client survive both moves with no load, two
 * Browsers show at once, and closing or crashing the window brings the Browser back. Saves the
 * bar, the window and the placeholder in dark and light, and prints the app's memory.
 *
 *   node scripts/browserPopoutCheck.ts <out dir>
 */
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ElectronApplication, Page } from "playwright-core";
import { startDaemon } from "./lib/daemon.ts";
import {
  APP_DIR,
  electronBinary,
  scriptedElectron as electron,
  sizeWindow,
} from "./lib/electron.ts";
import { seedSource } from "./lib/seed.ts";

const out = process.argv[2] ?? join(tmpdir(), "polaris-browser-popout");

mkdirSync(out, { recursive: true });

const field = (label: string) => `<label>${label}<input name="${label.toLowerCase()}"></label>`;

const page = (title: string, fields: ReadonlyArray<string>) => `<!doctype html>
<title>${title}</title>
<style>
body{margin:0;font:15px system-ui;background:#fff;color:#111}
header{position:sticky;top:0;background:#fff;border-bottom:1px solid #e4e4e7;padding:14px 32px;font-weight:600}
main{max-width:760px;margin:0 auto;padding:32px;display:grid;gap:18px}
label{display:grid;gap:6px;color:#52525b}
input{padding:10px;border:1px solid #d4d4d8;border-radius:6px;font:inherit}
</style>
<header>Acme</header><main><h1>${title}</h1>${fields.map(field).join("")}</main>`;

const PAGES = new Map([
  [
    "/sign-up",
    page("Create your account", [
      "Name",
      "Email",
      "Company",
      "Role",
      "Team",
      "Country",
      "City",
      "Street",
      "Postcode",
      "Phone",
      "Website",
      "Referrer",
      "Notes",
    ]),
  ],
  ["/pricing", page("Plans and pricing", ["Seats", "Coupon"])],
]);

const loads: Array<string> = [];

const site = createServer((req, res) => {
  const body = PAGES.get(req.url ?? "");

  if (body !== undefined) loads.push(req.url ?? "");
  res.writeHead(body === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" });
  res.end(body ?? "");
});

await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));

// SAFETY: a TCP server listening on a port has an AddressInfo address.
const origin = `localhost:${(site.address() as AddressInfo).port}`;

const home = mkdtempSync(join(tmpdir(), "polaris-popout-"));

const daemon = await startDaemon({ home: join(home, "local"), benchHarness: true });

const userData = join(home, "user-data");

mkdirSync(userData, { recursive: true });

writeFileSync(
  join(userData, "settings.json"),
  JSON.stringify({ theme: "dark", welcomeSeen: true })
);

const step = (what: string) => console.log(`browser-popout: ${what}`);

/** Every visible page view, with the window it is in. */
const viewsIn = (app: ElectronApplication, shoot = false) =>
  app.evaluate(async ({ BrowserWindow, WebContentsView }, capture) => {
    const views = [];

    for (const win of BrowserWindow.getAllWindows()) {
      const popout = win.webContents.getURL().endsWith("browser.html");

      for (const child of win.contentView.children) {
        if (!(child instanceof WebContentsView)) continue;

        const image = capture && child.getVisible() ? await child.webContents.capturePage() : null;

        views.push({
          popout,
          visible: child.getVisible(),
          path: new URL(child.webContents.getURL()).pathname,
          bounds: child.getBounds(),
          image: image?.toDataURL() ?? null,
        });
      }
    }

    return views;
  }, shoot);

/** Runs `source` in the page at `path`, over the CDP client main holds on it. */
const overCdp = (app: ElectronApplication, path: string, source: string) =>
  app.evaluate(
    async ({ webContents }, { path, source }) => {
      const contents = webContents.getAllWebContents().find((one) => one.getURL().endsWith(path));

      if (contents === undefined) throw new Error(`no page at ${path}`);

      // Attached once, before the first move; a move that dropped it would fail here.
      // SAFETY: CDP answers Runtime.evaluate with a RemoteObject, whose value returnByValue fills.
      const answer = (await contents.debugger.sendCommand("Runtime.evaluate", {
        expression: source,
        returnByValue: true,
      })) as { readonly result: { readonly value?: unknown } };

      return answer.result.value;
    },
    { path, source }
  );

const STATE = `JSON.stringify({ email: document.querySelector("[name=email]").value, y: Math.round(scrollY), mark: window.mark })`;

const shot = async (app: ElectronApplication, target: Page, popout: boolean, name: string) => {
  await target.mouse.move(500, 5);
  await target.waitForTimeout(500);

  const shown = (await viewsIn(app, true)).filter((view) => view.popout === popout && view.visible);

  await target.evaluate(`(() => {
    for (const { bounds: b, image } of ${JSON.stringify(shown)}) {
      const img = document.createElement("img");
      img.src = image;
      img.dataset.shot = "";
      img.style.cssText = "position:fixed;z-index:2147483647;left:" + b.x + "px;top:" + b.y +
        "px;width:" + b.width + "px;height:" + b.height + "px";
      document.body.append(img);
    }
  })()`);
  await target.waitForTimeout(150);
  await target.screenshot({ path: join(out, `${name}.png`) });
  await target.evaluate(`document.querySelectorAll("img[data-shot]").forEach((n) => n.remove())`);
  step(`saved ${name}.png`);
};

interface Memory {
  readonly total: number;
  /** The popped-out window's own renderer; 0 with none. */
  readonly bar: number;
}

const memory = async (app: ElectronApplication): Promise<Memory> => {
  // Lets a new or closed process settle before it is counted.
  await new Promise((resolve) => setTimeout(resolve, 4000));

  return app.evaluate(({ app, BrowserWindow }) => {
    const popout = BrowserWindow.getAllWindows().find((one) =>
      one.webContents.getURL().endsWith("browser.html")
    );

    const pid = popout?.webContents.getOSProcessId();
    const mb = (kb: number) => Math.round(kb / 1024);
    const processes = app.getAppMetrics();

    return {
      total: mb(processes.reduce((sum, one) => sum + one.memory.workingSetSize, 0)),
      bar: mb(processes.find((one) => one.pid === pid)?.memory.workingSetSize ?? 0),
    };
  });
};

const median = (values: ReadonlyArray<number>) =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

/** Out and back, over and over: one pair would mostly count the app settling after its start. */
const measure = async (app: ElectronApplication, main: Page) => {
  const costs: Array<number> = [];
  let before = await memory(app);

  for (let cycle = 0; cycle < 4; cycle++) {
    await main.getByTestId("browser-pop-out").click();
    await (await popoutPage(app)).getByTestId("browser-window").waitFor();
    const during = await memory(app);

    await main.getByText("Bring back").click();
    await main.getByTestId("browser-tab").first().waitFor();
    const after = await memory(app);
    const cost = during.total - Math.round((before.total + after.total) / 2);

    costs.push(cost);
    step(
      `memory: ${before.total} MB in Output, ${during.total} MB popped out (its bar ${during.bar} MB), ${after.total} MB back: +${cost} MB`
    );
    before = after;
  }

  step(`memory: popping out costs ${median(costs)} MB (median of ${costs.length})`);
};

const windowCount = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);

const popoutPage = async (app: ElectronApplication): Promise<Page> => {
  for (;;) {
    const found = app.windows().find((one) => one.url().endsWith("/browser.html"));

    if (found !== undefined) return found;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

const until = async (what: string, holds: () => Promise<boolean>) => {
  const deadline = Date.now() + 10_000;

  while (!(await holds())) {
    assert.ok(Date.now() < deadline, `timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

const openBrowser = async (main: Page, session: string) => {
  await main.getByText(session, { exact: true }).first().click();

  const tab = main.getByTestId("output-tab-browser");

  await main.getByTestId("output-panel").or(main.getByTestId("output-rail")).first().waitFor();

  if (await tab.isVisible()) await tab.click();
  else await main.getByTestId("output-rail-browser").click();
  await main.getByTestId("browser").or(main.getByTestId("browser-out")).first().waitFor();
};

const go = async (main: Page, url: string, title: string) => {
  await main.getByTestId("browser-url").fill(url);
  await main.getByTestId("browser-url").press("Enter");
  await main.getByTestId("browser-tab").filter({ hasText: title }).waitFor({ timeout: 10_000 });
};

const setTheme = (main: Page, theme: "dark" | "light") =>
  main.evaluate(
    `window.polaris.request("settings.setAppearance", { patch: { theme: "${theme}" } })`
  );

try {
  const app = await electron.launch({
    executablePath: electronBinary(),
    args: ["--use-mock-keychain", APP_DIR],
    env: {
      ...process.env,
      POLARIS_DESKTOP_LOCAL_SOCKET: daemon.socketPath,
      POLARIS_DESKTOP_BENCH_HARNESS: "1",
      POLARIS_DESKTOP_LOCAL_LABEL: "Mac Studio",
      POLARIS_DESKTOP_USER_DATA: userData,
      POLARIS_DESKTOP_HIDDEN: "1",
    },
  });

  const main = await app.firstWindow();

  main.on("pageerror", (error) => console.error("main window error", error));
  await sizeWindow(app, 1440, 900);
  await main
    .locator('[data-host="local"][data-connection="connected"]')
    .waitFor({ timeout: 20_000 });
  await main.evaluate(
    seedSource([
      {
        hostKey: "local",
        name: "acme",
        sessions: [
          { title: "Sign-up flow", state: "idle" },
          { title: "Pricing page", state: "idle" },
        ],
      },
    ])
  );
  await main.locator('[data-slot="chip"]', { hasText: "acme" }).first().click();
  await openBrowser(main, "Pricing page");
  await go(main, `${origin}/pricing`, "Plans and pricing");
  await openBrowser(main, "Sign-up flow");
  await go(main, `${origin}/sign-up`, "Create your account");

  // A CDP client on the live page, as an agent's is (browserCdp drives this same debugger).
  await app.evaluate(({ webContents }) => {
    webContents
      .getAllWebContents()
      .find((one) => one.getURL().endsWith("/sign-up"))
      ?.debugger.attach("1.3");
  });
  await overCdp(
    app,
    "/sign-up",
    `document.querySelector("[name=email]").value = "vega@acme.test"; window.mark = "alive"; scrollTo(0, 240)`
  );
  const before = await overCdp(app, "/sign-up", STATE);

  assert.match(String(before), /vega@acme\.test.*240.*alive/);
  const hits = loads.length;

  for (const theme of ["dark", "light"] as const) {
    await setTheme(main, theme);
    await shot(app, main, false, `output-${theme}`);
  }

  // Out.
  await main.getByTestId("browser-pop-out").click();
  const popout = await popoutPage(app);

  popout.on("pageerror", (error) => console.error("popout error", error));
  await popout.getByTestId("browser-window").waitFor({ timeout: 10_000 });
  await main.getByTestId("browser-out").waitFor({ timeout: 10_000 });
  await until("the page is laid out in the window", async () =>
    (await viewsIn(app)).some((v) => v.popout && v.visible && v.path === "/sign-up")
  );
  assert.equal(await overCdp(app, "/sign-up", STATE), before, "text, scroll and page kept");
  assert.equal(loads.length, hits, "nothing loaded again");
  step("popped out: text, scroll, the page's own variable and the CDP client kept, no load");

  const area = (await viewsIn(app)).find((v) => v.popout)?.bounds;
  const width = await popout.evaluate<number>("innerWidth");

  assert.equal(area?.width, width, "the page has the window's full width");

  // Driven while it is out.
  await overCdp(app, "/sign-up", `document.querySelector("[name=email]").value = "lyra@acme.test"`);

  for (const theme of ["light", "dark"] as const) {
    await setTheme(main, theme);
    await shot(app, popout, true, `window-${theme}`);
    await shot(app, main, false, `placeholder-${theme}`);
  }

  // Another session's Browser in Output, at once.
  await openBrowser(main, "Pricing page");
  await until("both pages are on screen", async () => {
    const visible = (await viewsIn(app)).filter((v) => v.visible);

    return (
      visible.length === 2 &&
      visible.some((v) => v.popout && v.path === "/sign-up") &&
      visible.some((v) => !v.popout && v.path === "/pricing")
    );
  });
  step("the popped-out page and another session's page in Output are on screen at once");
  await shot(app, main, false, "other-session-dark");

  // The window may ask for nothing but its own Browser.
  const refused = await popout.evaluate<string>(
    `window.polaris.request("settings.get", {}).then((r) => r.ok ? "answered" : r.error.code)`
  );

  assert.equal(refused, "Forbidden");
  step("the window's other requests are refused");

  // Again from Output: one window.
  await openBrowser(main, "Sign-up flow");
  await main.getByText("Show window").click();
  assert.equal(await windowCount(app), 2, "one window per session");

  // Back.
  await main.getByText("Bring back").click();
  await main.getByTestId("browser").waitFor({ timeout: 10_000 });
  await until("the window is gone", async () => (await windowCount(app)) === 1);
  await until("the page is back in Output", async () =>
    (await viewsIn(app)).some((v) => !v.popout && v.visible && v.path === "/sign-up")
  );
  assert.match(String(await overCdp(app, "/sign-up", STATE)), /lyra@acme\.test.*alive/);
  assert.equal(loads.length, hits, "nothing loaded again");
  step("brought back: the page kept what was typed over CDP while it was out, no load");

  // The window closed by the user, then its renderer crashing.
  for (const end of ["close", "crash"] as const) {
    await main.getByTestId("browser-pop-out").click();
    const again = await popoutPage(app);

    await again.getByTestId("browser-window").waitFor({ timeout: 10_000 });
    await app.evaluate(({ BrowserWindow }, how) => {
      const win = BrowserWindow.getAllWindows().find((one) =>
        one.webContents.getURL().endsWith("browser.html")
      );

      if (how === "close") win?.close();
      else win?.webContents.forcefullyCrashRenderer();
    }, end);
    await until(`the window is gone after a ${end}`, async () => (await windowCount(app)) === 1);
    await main.getByTestId("browser-tab").first().waitFor({ timeout: 10_000 });
    assert.match(String(await overCdp(app, "/sign-up", STATE)), /lyra@acme\.test.*alive/);
    step(`${end}: the window is gone, the tab and its page are in Output`);
  }

  await measure(app, main);

  // Quitting with one out.
  await main.getByTestId("browser-pop-out").click();
  await (await popoutPage(app)).getByTestId("browser-window").waitFor({ timeout: 10_000 });
  const quitAt = Date.now();

  await app.close();
  assert.equal(loads.length, hits, "nothing loaded in the whole run");
  step(`quit with a window out in ${Date.now() - quitAt} ms`);
} finally {
  await daemon.stop();
  site.close();
  rmSync(home, { recursive: true, force: true });
}
