import { strict as assert } from "node:assert";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { build } from "vite";
import { scriptedElectron, stockElectronBinary } from "../../../../../../scripts/lib/electron.ts";

declare global {
  interface Window {
    workerCount: number;
  }
}

const output = process.argv[2] ?? "/tmp/polaris-pdf-evidence";

await mkdir(output, { recursive: true });

const temporary = await mkdtemp(join(tmpdir(), "polaris-pdf-"));

const renderer = join(temporary, "renderer");

await build({
  configFile: join(import.meta.dirname, "../../../../../../vite.config.ts"),
  root: import.meta.dirname,
  cacheDir: join(temporary, "cache"),
  logLevel: "warn",
  build: {
    outDir: renderer,
    rolldownOptions: { input: join(import.meta.dirname, "evidence.html") },
  },
});

let app: Awaited<ReturnType<typeof scriptedElectron.launch>> | undefined;

try {
  const source = join(temporary, "main.ts");
  const protocol = join(import.meta.dirname, "../../../../../main/protocol.ts");
  const frames = join(import.meta.dirname, "../../../../../main/frames.ts");
  await writeFile(
    source,
    `import {app,BrowserWindow} from 'electron';import {registerAppScheme,serveRenderer} from ${JSON.stringify(protocol)};import {frameDocuments,FRAME_WEB_PREFERENCES} from ${JSON.stringify(frames)};registerAppScheme();app.setPath('userData',${JSON.stringify(join(temporary, "profile"))});app.whenReady().then(()=>{serveRenderer(${JSON.stringify(renderer)},frameDocuments());const w=new BrowserWindow({show:false,width:1200,height:900,webPreferences:FRAME_WEB_PREFERENCES});w.loadURL('app://polaris/evidence.html');});`
  );

  const bundled = await Bun.build({
    entrypoints: [source],
    outdir: temporary,
    target: "node",
    format: "cjs",
    external: ["electron"],
  });

  assert.ok(bundled.success, "Electron fixture main bundles");
  const main = join(temporary, "main.js");
  app = await scriptedElectron.launch({
    executablePath: stockElectronBinary(),
    args: ["--use-mock-keychain", "--js-flags=--expose-gc", main],
  });
  const page = await app.firstWindow();
  const errors: string[] = [];
  let stage = "initial";
  page.on("pageerror", (error) => {
    errors.push(`${stage}: ${error.stack}`);
    console.error(error.stack);
  });
  page.on("console", (message) => {
    if (message.type() === "error") {
      errors.push(message.text());
      console.error(message.text());
    }
  });
  await page.getByText("Open fixture", { exact: true }).waitFor();
  await page.evaluate(
    `window.workerCount=0;window.openedLinks=[];window.polaris={request:async(method,args)=>{window.openedLinks.push(args.url);return {ok:true}}};const NativeWorker=window.Worker;window.Worker=class extends NativeWorker{constructor(...args){super(...args);window.workerCount++;}terminate(){window.workerCount--;return super.terminate();}};`
  );
  const cdp = await page.context().newCDPSession(page);

  const heap = async () => {
    await cdp.send("HeapProfiler.collectGarbage");

    return (await cdp.send("Runtime.getHeapUsage")).usedSize;
  };

  const before = await heap();
  await page.getByText("Open fixture", { exact: true }).click();
  await page.locator(".textLayer span").first().waitFor();
  await page.waitForFunction(() => (document.querySelector("canvas")?.width ?? 0) > 0);
  assert.equal(await page.evaluate("window.workerCount"), 1);
  const afterOpen = await heap();
  assert.ok((await page.locator(".pdf-page").count()) <= 5);

  for (const theme of ["dark", "light"])
    for (const density of ["calm", "balanced", "compact"]) {
      await page.evaluate(
        ({ theme, density }) => {
          document.documentElement.dataset.theme = theme;
          document.documentElement.dataset.density = density;
          document.documentElement.dataset.motion = "reduce";
          document.documentElement.dataset.diffPalette = "colourblind";
        },
        { theme, density }
      );
      await page.screenshot({ path: join(output, `${theme}-${density}.png`) });
    }

  const initialWidth = await page.locator("canvas").first().getAttribute("width");
  await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  await page.waitForFunction(
    (width) => (document.querySelector("canvas")?.width ?? 0) > width,
    Number(initialWidth)
  );
  await page.getByLabel("Page fit", { exact: true }).selectOption("page");
  await page.locator(".pdf-viewer").focus();
  await page.keyboard.press("Meta+0");
  await page.getByLabel("Page fit", { exact: true }).selectOption("width");
  await page.locator(".pdf-viewer").focus();
  await page.keyboard.press("Meta+f");
  await page.getByRole("textbox", { name: "Find in PDF" }).fill("Polaris");
  await page.getByText("0 of 1000", { exact: true }).waitFor({ timeout: 60000 });
  await page.getByRole("button", { name: "Next match" }).click();
  await page.locator(".pdf-match-current").first().waitFor();
  await page.getByRole("button", { name: "Next match" }).click();
  await page.getByText("2 of 1000", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Close find" }).click();
  await page.getByRole("spinbutton", { name: "Go to page" }).fill("500");
  await page.getByRole("spinbutton", { name: "Go to page" }).press("Enter");
  await page.getByLabel("Page 500", { exact: true }).waitFor();
  await page.waitForFunction(() =>
    [...document.querySelectorAll(".textLayer")].some((layer) => layer.textContent?.includes("500"))
  );
  assert.ok((await page.locator(".pdf-page").count()) <= 5);
  const afterFindAndScroll = await heap();
  await page.locator(".pdf-page a").first().click();
  assert.deepEqual(await page.evaluate("window.openedLinks"), ["https://mozilla.org/"]);

  const selection = await page
    .locator(".textLayer")
    .first()
    .evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);

      return selection.toString();
    });

  assert.ok(selection.includes("Polaris"));
  await page.keyboard.press("Meta+c");
  const copied = await app.evaluate(({ clipboard }) => clipboard.readText());
  assert.ok(copied.includes("Polaris"));
  await page.getByText("Close fixture", { exact: true }).click();
  await page.waitForFunction(() => window.workerCount === 0);
  assert.equal(await page.locator("canvas").count(), 0);
  const afterClose = await heap();
  const closedHeaps = [afterClose];

  for (let cycle = 0; cycle < 3; cycle++) {
    await page.getByText("Open fixture", { exact: true }).click();
    await page.locator(".textLayer span").first().waitFor();
    await page.getByText("Close fixture", { exact: true }).click();
    await page.waitForFunction(() => window.workerCount === 0);
    closedHeaps.push(await heap());
  }

  stage = "password";
  await page.getByText("Encrypted fixture", { exact: true }).click();
  await page.getByLabel("Password", { exact: true }).fill("wrong");
  await page.getByRole("button", { name: "Open PDF", exact: true }).click();
  await page.getByText("Incorrect password. Try again.", { exact: true }).waitFor();
  await page.locator('input[type="password"]').fill("polaris");
  await page.getByRole("button", { name: "Open PDF", exact: true }).click();
  await page.locator(".textLayer span").first().waitFor();
  await page.getByText("Close fixture", { exact: true }).click();
  await page.waitForFunction(() => window.workerCount === 0);
  stage = "corrupt";
  await page.getByText("Corrupt fixture", { exact: true }).click();
  await page.getByText("Couldn't read Corrupt.pdf", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Close tab", exact: true }).click();
  await page.waitForFunction(() => window.workerCount === 0);
  stage = "changed";
  await page.getByText("Changed fixture", { exact: true }).click();
  await page
    .getByText("The PDF changed while it was being read. Reopen the tab.", { exact: true })
    .waitFor();
  await page.getByRole("button", { name: "Close tab", exact: true }).click();
  await page.waitForFunction(() => window.workerCount === 0);
  stage = "slow close";
  await page.getByText("Slow fixture", { exact: true }).click();
  await page.getByText("Opening Slow.pdf…", { exact: true }).waitFor();
  await page.getByText("Close fixture", { exact: true }).click();
  await page.waitForFunction(() => window.workerCount === 0);
  await page.waitForTimeout(400);
  assert.deepEqual(errors, []);

  const evidence = {
    pages: 500,
    origin: page.url(),
    before,
    afterOpen,
    afterFindAndScroll,
    afterClose,
    closedHeaps,
    errors,
    workerCount: await page.evaluate("window.workerCount"),
  };

  await writeFile(join(output, "results.json"), JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
} finally {
  await app?.close();
  await rm(temporary, { recursive: true, force: true });
}
