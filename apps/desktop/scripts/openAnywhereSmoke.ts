/**
 * Files outside every workspace, linked from a transcript, open in Edit with their viewer (ENG-1076):
 * node apps/desktop/scripts/openAnywhereSmoke.ts [--out <dir>] (build first; needs ffmpeg).
 */
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ElectronApplication, type Page } from "playwright-core";
import { startDaemon } from "./lib/daemon.ts";
import {
  scriptedElectron as electron,
  APP_DIR,
  REPO_ROOT,
  sizeWindow,
  stockElectronBinary,
} from "./lib/electron.ts";

const args = process.argv.slice(2);

const at = args.indexOf("--out");

const evidence = at === -1 ? join(REPO_ROOT, ".dagr/evidence/open-anywhere") : String(args[at + 1]);

// A short path: the Daemon's Unix socket lives under it.
const home = realpathSync(mkdtempSync(join(tmpdir(), "poa-")));

const userData = join(home, "user-data");

const project = join(home, "project");

const outside = realpathSync(mkdtempSync(join(tmpdir(), "poa-out-")));

for (const path of [userData, project, evidence]) mkdirSync(path, { recursive: true });

writeFileSync(join(userData, "settings.json"), JSON.stringify({ welcomeSeen: true }));

writeFileSync(join(project, "README.md"), "# fixture\n");

const PDF = [
  "%PDF-1.4",
  "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj",
  "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj",
  "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj",
  "4 0 obj<</Length 52>>stream\nBT /F1 36 Tf 72 700 Td (Outside the workspace) Tj ET\nendstream endobj",
  "5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj",
  "trailer<</Root 1 0 R>>",
  "%%EOF",
].join("\n");

writeFileSync(join(outside, "report.pdf"), PDF);

writeFileSync(join(outside, "blob.bin"), randomBytes(256 * 1024));

const ffmpeg = (...rest: ReadonlyArray<string>) =>
  execFileSync("ffmpeg", ["-loglevel", "error", "-y", ...rest]);

ffmpeg("-f", "lavfi", "-i", "testsrc=size=640x360", "-frames:v", "1", join(outside, "chart.png"));

ffmpeg(
  "-f",
  "lavfi",
  "-i",
  "testsrc=size=640x360:rate=24",
  "-t",
  "2",
  "-pix_fmt",
  "yuv420p",
  "-c:v",
  "libx264",
  join(outside, "clip.mp4")
);

const FILES = [
  { name: "report.pdf", viewer: "pdf", ready: "canvas" },
  // A transcript's image link opens the image lightbox, not Edit.
  { name: "chart.png", viewer: "lightbox", ready: '[role="dialog"] img' },
  { name: "clip.mp4", viewer: "media", ready: '[data-testid="editor-pane"] video' },
  { name: "blob.bin", viewer: "hex", ready: '[data-testid="editor-pane"] [role="grid"]' },
] as const;

const reply = FILES.map((f) => `- [${f.name}](${join(outside, f.name)})`).join("\n");

const prompt = `bench:${JSON.stringify({ items: 0, reply })}`;

const shot = (page: Page, name: string) => page.screenshot({ path: join(evidence, `${name}.png`) });

const appearance = async (page: Page, theme: string) => {
  await page.evaluate(
    `window.polaris.request("settings.setAppearance", { patch: { theme: "${theme}", density: "balanced" } })`
  );
  await page.locator(`html[data-theme="${theme}"]`).waitFor({ state: "attached" });
};

let daemon: Awaited<ReturnType<typeof startDaemon>> | undefined;

let app: ElectronApplication | undefined;

try {
  daemon = await startDaemon({ home, benchHarness: true });
  app = await electron.launch({
    executablePath: stockElectronBinary(),
    args: [APP_DIR, "--use-mock-keychain"],
    env: {
      ...process.env,
      POLARIS_DESKTOP_LOCAL_SOCKET: daemon.socketPath,
      POLARIS_DESKTOP_BENCH_HARNESS: "1",
      POLARIS_DESKTOP_USER_DATA: userData,
      POLARIS_DESKTOP_HIDDEN: "1",
    },
  });

  const page = await app.firstWindow();

  await sizeWindow(app, 1280, 860);
  await page
    .locator('[data-host="local"][data-connection="connected"]')
    .waitFor({ timeout: 20_000 });
  await page.evaluate(
    `window.polaris.request("dispatch", { hostKey: "local", commandId: crypto.randomUUID(), command: { _tag: "RegisterWorkspace", path: ${JSON.stringify(project)}, name: "open-anywhere" } })`
  );
  await page
    .getByRole("button", { name: /open-anywhere/ })
    .first()
    .click();
  await page.getByRole("button", { name: "New session" }).first().click();
  await page.getByTestId("new-session").waitFor();
  await page.getByTestId("composer-input").fill(prompt);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.getByTestId("session-panel").waitFor({ timeout: 15_000 });

  for (const theme of ["dark", "light"]) {
    await appearance(page, theme);

    for (const file of FILES) {
      await page.keyboard.press("Meta+1");
      const link = page.getByRole("button", { name: file.name, exact: true }).last();
      await link.waitFor({ timeout: 20_000 });
      await link.click();

      if (file.viewer === "lightbox") {
        await page.locator(file.ready).first().waitFor({ timeout: 15_000 });
        await shot(page, `${file.viewer}-${theme}`);
        await page.keyboard.press("Escape");
        console.log(`${theme}: ${file.name} opened in the image lightbox`);
        continue;
      }

      const tab = page.locator(
        `[data-testid="editor-tab"][aria-selected="true"][title$="${file.name}"]`
      );

      await tab.waitFor({ timeout: 15_000 });
      const title = (await tab.getAttribute("title")) ?? "";
      assert.ok(title.includes(outside), `${file.name}: the tab shows the full path (${title})`);
      await page.locator(file.ready).first().waitFor({ timeout: 20_000 });
      assert.equal(
        await page.getByText(/isn't text|too large to open|Not in a workspace/).count(),
        0,
        `${file.name}: no fallback notice`
      );
      await page.waitForTimeout(500);
      await shot(page, `${file.viewer}-${theme}`);
      console.log(`${theme}: ${file.name} opened in the ${file.viewer} viewer`);
    }
  }

  console.log(`open-anywhere smoke passed; screenshots in ${evidence}`);
} catch (error) {
  const page = await app?.firstWindow();
  await page?.screenshot({ path: join(evidence, "failure.png") });
  throw error;
} finally {
  await app?.close();
  await daemon?.stop();
}
