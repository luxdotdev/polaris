#!/usr/bin/env node
/**
 * The composer's attachments and the viewer a chip opens (ENG-1839), over a real Daemon: the tray,
 * each kind of file, a long name, a host that goes away, in a session and on the New session page;
 * dark and light, at 1440 and 760px. Asserts focus, caret and removal on the way. Needs a built app.
 *
 *   node scripts/attachmentViewerScreens.ts <out dir>
 */
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { startDaemon } from "./lib/daemon.ts";
import {
  scriptedElectron as electron,
  APP_DIR,
  electronBinary,
  sizeWindow,
} from "./lib/electron.ts";
import { seedSource } from "./lib/seed.ts";

const out = process.argv[2] ?? join(tmpdir(), "polaris-attachment-screens");

mkdirSync(out, { recursive: true });

const home = mkdtempSync(join(tmpdir(), "pav-"));

const files = join(home, "files");

const userData = join(home, "user-data");

mkdirSync(files, { recursive: true });

mkdirSync(userData, { recursive: true });

writeFileSync(
  join(userData, "settings.json"),
  JSON.stringify({ theme: "dark", welcomeSeen: true })
);

const put = (name: string, bytes: string | Uint8Array) => {
  const path = join(files, name);

  writeFileSync(path, bytes);

  return path;
};

/** One second of a quiet 440 Hz tone. */
const tone = () => {
  const rate = 8000;
  const wav = Buffer.alloc(44 + rate * 2);

  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + rate * 2, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(rate * 2, 40);

  for (let i = 0; i < rate; i++)
    wav.writeInt16LE(Math.round(4000 * Math.sin((i * 440 * 2 * Math.PI) / rate)), 44 + i * 2);

  return wav;
};

const LONG =
  "Screenshot of the billing settings page after the plan change on the staging workspace.png";

const NOTES = `# Billing page\n\n- The plan card keeps the old price until a reload.\n- "Change plan" stays enabled while the request runs.\n\n\`\`\`ts\nconst plan = await api.plans.current({ workspace: "acme" });\n\`\`\`\n`;

const PAGE = `<body style="margin:0;font:28px system-ui;background:#f6f7fb;color:#1b2233"><main style="padding:72px">
<h1 style="font-size:56px;margin:0 0 32px">Billing</h1><div style="background:#fff;border-radius:16px;padding:40px;display:grid;gap:16px;border:1px solid #dfe3ee">
<b>Team plan</b><span>12 seats · renews 1 March</span><button style="justify-self:start;font:inherit;padding:16px 28px;border:0;border-radius:10px;background:#26345e;color:#fff">Change plan</button></div></main></body>`;

const daemon = await startDaemon({ home: join(home, "local"), benchHarness: true });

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

/** A page drawn off screen, as a PNG and as a PDF. */
const drawn = async () => {
  const both = await app.evaluate(async ({ BrowserWindow }, html) => {
    const win = new BrowserWindow({
      show: false,
      width: 1280,
      height: 800,
      webPreferences: { offscreen: true },
    });

    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    const png = (await win.webContents.capturePage()).toPNG().toString("base64");
    const pdf = (await win.webContents.printToPDF({})).toString("base64");

    win.destroy();

    return { png, pdf };
  }, PAGE);

  return { png: Buffer.from(both.png, "base64"), pdf: Buffer.from(both.pdf, "base64") };
};

const WIDTHS = [1440, 760] as const;

const THEMES = ["dark", "light"] as const;

const shoot = async (page: Page, name: string) => {
  for (const theme of THEMES) {
    await page.evaluate(
      `window.polaris.request("settings.setAppearance", { patch: { theme: "${theme}" } })`
    );
    await page.locator(`html[data-theme="${theme}"]`).waitFor({ state: "attached" });

    for (const width of WIDTHS) {
      await sizeWindow(app, width, 900);
      await page.waitForTimeout(250);
      await page.screenshot({ path: join(out, `${name}-${theme}-${width}.png`) });
    }
  }

  await sizeWindow(app, 1440, 900);
  console.log(`attachment-screens: ${name}`);
};

const focused = (page: Page) =>
  page.evaluate<string>(
    `document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.dataset.testid ?? ""`
  );

const openChip = async (page: Page, name: string, ready: string) => {
  await page.getByRole("button", { name: `Open ${name}`, exact: true }).click();
  await page.getByTestId("attachment-viewer").locator(ready).first().waitFor({ timeout: 20_000 });
};

const closeViewer = async (page: Page) => {
  await page.keyboard.press("Escape");
  await page.getByTestId("attachment-viewer").waitFor({ state: "detached" });
};

try {
  const page = await app.firstWindow();
  const { png, pdf } = await drawn();

  await sizeWindow(app, 1440, 900);
  await page
    .locator('[data-host="local"][data-connection="connected"]')
    .waitFor({ timeout: 20_000 });
  await page.evaluate(
    seedSource([
      { hostKey: "local", name: "acme", sessions: [{ title: "Billing page", state: "idle" }] },
    ])
  );
  await page.locator('[data-slot="chip"]', { hasText: "acme" }).first().click();
  await page.getByText("Billing page", { exact: true }).first().click();

  const input = page.getByTestId("composer-input");

  await input.click();
  await page.keyboard.type("Match these to the design");

  // The caret goes to the middle of the draft: "Match these| to the design".
  for (let i = 0; i < " to the design".length; i++) await page.keyboard.press("ArrowLeft");

  await page
    .getByTestId("paperclip-input")
    .setInputFiles([
      put("shot.png", png),
      put(LONG, png),
      put("notes.md", NOTES),
      put("invoice.pdf", pdf),
      put("standup.wav", tone()),
      put(
        "logo.svg",
        '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160"><circle cx="120" cy="80" r="64" fill="#7b8bb8"/></svg>'
      ),
      put("build.zip", new Uint8Array([0x50, 0x4b, 3, 4, 0, 0, 0, 0])),
    ]);
  await page.getByTestId("attachment-file").nth(6).waitFor({ timeout: 20_000 });
  await page.getByTestId("uploading").waitFor({ state: "detached" });
  await shoot(page, "tray");

  await openChip(page, "shot.png", 'img[src^="blob:"]');
  await shoot(page, "image");
  await closeViewer(page);
  assert.equal(await focused(page), "Open shot.png", "focus is back on the chip");
  assert.equal(await page.getByTestId("attachment-file").count(), 7, "opening removes nothing");

  for (const [name, ready, shot] of [
    [LONG, 'img[src^="blob:"]', "long-name"],
    ["notes.md", "pre", "text"],
    ["invoice.pdf", ".pdf-page canvas", "pdf"],
    ["standup.wav", "audio", "audio"],
    ["logo.svg", 'img[src^="blob:"]', "svg"],
    ["build.zip", "text=No preview for this file", "no-preview"],
  ] as const) {
    await openChip(page, name, ready);
    await shoot(page, shot);
    await closeViewer(page);
  }

  // By keyboard: the chip, then its ×, whose removal hands the prompt back with its caret.
  await page.getByRole("button", { name: "Open build.zip", exact: true }).focus();
  await page.keyboard.press("Enter");
  await page.getByTestId("attachment-viewer").waitFor();
  await closeViewer(page);
  await page.keyboard.press("Tab");
  assert.equal(await focused(page), "Remove build.zip");
  await page.screenshot({ path: join(out, "remove-focus.png") });
  await page.keyboard.press("Enter");
  assert.equal(await page.getByTestId("attachment-file").count(), 6, "the × removes its file");
  assert.equal(await focused(page), "Prompt");
  await page.keyboard.type("!");
  assert.equal(await input.textContent(), "Match these! to the design", "the caret never moved");

  // New session: no session exists yet, so the files sit on the page's host.
  await page.keyboard.press("Meta+n");
  await page.getByTestId("new-session").waitFor();
  await page
    .getByTestId("new-session")
    .getByTestId("paperclip-input")
    .setInputFiles([join(files, "shot.png"), join(files, "notes.md")]);
  await page.getByTestId("new-session").getByTestId("attachment-file").nth(1).waitFor();
  await openChip(page, "shot.png", 'img[src^="blob:"]');
  await shoot(page, "new-session");
  await closeViewer(page);

  // The host goes away with a PDF-less, unread file: it says so, and nothing hangs.
  await daemon.stop();
  await page.locator('[data-host="local"]:not([data-connection="connected"])').waitFor();
  await openChip(page, "notes.md", "text=/Mac Studio/");
  await shoot(page, "away");
  await closeViewer(page);
  console.log(`attachment-screens: done, in ${out}`);
} finally {
  await app.close();
  await daemon.stop();
  rmSync(home, { recursive: true, force: true });
}
