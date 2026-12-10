/**
 * Command Completion over a real zsh with the Daemon's injected Shell Integration, in the
 * real app on an isolated profile (build first): node apps/desktop/scripts/terminalCompletionSmoke.ts
 * --out <dir>. In each theme: Enter asks the shell to insert without running, an accept after
 * ↑ history recall edits the recalled line, mid-word offers nothing, a quoted
 * file gets no space, and after `cd` the new folder's files are offered from Shell Integration's
 * own report, while an OSC 7 a background job prints at the prompt doesn't count (V-159).
 * Grey autosuggestion ghost text after the cursor doesn't make the cursor mid-word.
 */
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { type Page } from "playwright-core";
import { startDaemon } from "./lib/daemon.ts";
import { scriptedElectron as electron, APP_DIR, stockElectronBinary } from "./lib/electron.ts";

const { values } = parseArgs({ options: { out: { type: "string" } } });

const out = values.out ?? join(tmpdir(), "polaris-terminal-completion-smoke");

const profile = realpathSync(mkdtempSync(join(tmpdir(), "polaris-terminal-completion-")));

const userData = join(profile, "user-data");

const workspace = join(profile, "shared");

mkdirSync(out, { recursive: true });

mkdirSync(userData);

mkdirSync(join(workspace, "nested"), { recursive: true });

mkdirSync(join(workspace, "elsewhere"), { recursive: true });

writeFileSync(join(workspace, "elsewhere", "forged.txt"), "forged\n");

writeFileSync(join(workspace, "readme.md"), "# fixture\n");

writeFileSync(join(workspace, "nested", "notes.txt"), "notes\n");

writeFileSync(join(userData, "settings.json"), JSON.stringify({ welcomeSeen: true }));

// Only a neutral prompt, so screenshots show no real user or machine; the keymap stays stock.
// The widget draws ghost text as zsh-autosuggestions does (POSTDISPLAY, fg=8), for `cat "rea` only.
writeFileSync(
  join(profile, ".zshrc"),
  [
    "PS1='%1~ %# '",
    "autoload -Uz add-zle-hook-widget",
    "_smoke_ghost() {",
    `  if [[ $BUFFER == 'cat "rea' && $CURSOR == $#BUFFER ]]; then POSTDISPLAY='dme.md"'; else POSTDISPLAY=''; fi`,
    '  region_highlight=("$#BUFFER $(( $#BUFFER + $#POSTDISPLAY )) fg=8")',
    "}",
    "add-zle-hook-widget line-pre-redraw _smoke_ghost",
    "",
  ].join("\n")
);

// Stock zsh: HOME is the profile, so no user rc and the default emacs keymap.
console.log("… starting the Daemon");

const daemon = await startDaemon({
  home: profile,
  benchHarness: true,
  env: { SHELL: "/bin/zsh" },
});

console.log("… launching the app");

const app = await electron.launch({
  executablePath: stockElectronBinary(),
  args: [APP_DIR, "--use-mock-keychain"],
  env: {
    ...process.env,
    POLARIS_DESKTOP_LOCAL_SOCKET: daemon.socketPath,
    POLARIS_DESKTOP_BENCH_HARNESS: "1",
    POLARIS_DESKTOP_USER_DATA: userData,
    POLARIS_DESKTOP_HIDDEN: process.env.SHOW === "1" ? "0" : "1",
  },
});

const step = (message: string) => console.log(`✓ ${message}`);

const text = async (page: Page, terminalId: string) => {
  last =
    (await page.evaluate<string | null>(
      `window.__polarisTerminal?.text(${JSON.stringify(terminalId)}) ?? null`
    )) ?? "";

  return last;
};

/** The last non-blank row: the prompt and what's typed at it. */
const lastRow = async (page: Page, terminalId: string) =>
  (await text(page, terminalId))
    .split("\n")
    .map((row) => row.trimEnd())
    .findLast((row) => row !== "") ?? "";

/** The terminal's text, for a failure's message. */
let last = "";

const until = async (what: string, check: () => Promise<boolean>, ms = 10_000) => {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  throw new Error(`never: ${what}\n${last}`);
};

const popup = (page: Page) => page.getByTestId("command-completion");

const options = (page: Page) => popup(page).getByRole("option").allInnerTexts();

const theme = async (page: Page, name: string) => {
  await page.evaluate(
    `window.polaris.request("settings.setAppearance", { patch: { theme: "${name}" } })`
  );
  await page.locator(`html[data-theme="${name}"]`).waitFor();
};

const clearLine = (page: Page) => page.keyboard.press("Control+U");

const flow = async (page: Page, name: string, first: boolean) => {
  await theme(page, name);
  await page.keyboard.press("Meta+1");
  await page.getByTestId("terminal-dock").waitFor({ timeout: 20_000 });

  if (first) await page.keyboard.press("Control+Backquote");
  else await page.getByTestId("terminal-toggle").click();

  const surface = page.getByTestId("terminal-drawer").locator("[data-terminal-id]");

  await surface.waitFor({ timeout: 15_000 });
  const id = (await surface.getAttribute("data-terminal-id")) ?? "";

  await surface.click();
  await until("a zsh prompt", async () => (await lastRow(page, id)).endsWith("%"));

  // Enter inserts the selection; the command doesn't run.
  await page.keyboard.type("git che");
  await popup(page).waitFor({ timeout: 10_000 });

  const status = page.getByTestId("terminal-drawer").locator('[role="status"][aria-live="polite"]');
  const ready = /^checkout, command, 1 of \d+\. Tab or Enter inserts it, Escape closes\.$/u;
  await until("checkout announced and ready to insert", async () =>
    ready.test(await status.innerText())
  );
  const announced = await status.innerText();
  assert.match(announced, ready);
  await page.screenshot({ path: join(out, `${name}-1-popup.png`) });
  await page.keyboard.press("Enter");
  await until("git checkout inserted", async () =>
    (await lastRow(page, id)).endsWith("git checkout")
  );

  const closed = await until(
    "the popup closed",
    async () => (await popup(page).count()) === 0,
    3000
  ).then(
    () => true,
    () => false
  );

  if (!closed) console.log(`popup still shows ${JSON.stringify(await options(page))}`);
  assert.ok(closed, "the popup closed");
  assert.ok(!(await text(page, id)).includes("usage: git"), "Enter didn't run git");
  step(`${name}: Enter inserted "checkout" without running (announced "${announced}")`);
  await clearLine(page);

  // ↑ recalls a line the Desktop App never typed; the shell still applies the accept request.
  await page.keyboard.type("true\n");
  await until("back at a prompt after true", async () => (await lastRow(page, id)).endsWith("%"));
  await page.keyboard.press("ArrowUp");
  await until("true recalled", async () => (await lastRow(page, id)).endsWith("% true"));
  await page.keyboard.type(" && git che");
  await popup(page).waitFor({ timeout: 10_000 });
  await until("ready to insert after recall", async () => ready.test(await status.innerText()));
  await page.keyboard.press("Tab");
  await until("the recalled line edited by the shell", async () =>
    (await lastRow(page, id)).endsWith("% true && git checkout")
  );
  step(`${name}: after ↑ recalled "true", Tab made it "true && git checkout"`);
  await clearLine(page);

  // Mid-word: nothing is offered, so nothing is erased or left behind.
  await page.keyboard.type("git checkoutX");
  await page.keyboard.press("ArrowLeft");
  await page.waitForTimeout(600);
  assert.equal(await popup(page).count(), 0, "no popup mid-word");
  assert.ok((await lastRow(page, id)).endsWith("git checkoutX"), "the line is untouched");
  step(`${name}: mid-word offers nothing; the line stays "git checkoutX"`);
  // Ctrl+U removes only the prefix in the stock emacs keymap.
  await page.keyboard.press("ArrowRight");
  await clearLine(page);

  // The opening folder's files; inside an open quote, inserted with no space.
  await page.keyboard.type('ls "rea');
  await until("readme.md offered", async () => (await options(page)).join().includes("readme.md"));
  await page.keyboard.press("Tab");
  await until("readme.md inserted in the quote", async () =>
    (await lastRow(page, id)).endsWith('ls "readme.md')
  );
  step(`${name}: readme.md offered, and inserted inside the quote with no space`);
  await clearLine(page);

  // Grey ghost text after the cursor isn't typed input: the cursor is still at the word's end.
  await page.keyboard.type('cat "rea');
  await until("the ghost text drawn", async () =>
    (await lastRow(page, id)).endsWith('cat "readme.md"')
  );
  await until("readme.md offered beside ghost text", async () =>
    (await options(page)).join().includes("readme.md")
  );
  await page.screenshot({ path: join(out, `${name}-1b-ghost-text.png`) });
  step(`${name}: with ghost text 'dme.md"' after the cursor, readme.md is still offered`);
  await page.keyboard.press("Escape");
  await clearLine(page);

  // After `cd`, the new folder's files come from Shell Integration's own report of the cwd.
  await page.keyboard.type("cd nested\n");
  await until("the new prompt after cd", async () =>
    (await lastRow(page, id)).endsWith("nested %")
  );
  await page.keyboard.type("cat no");
  await until("notes.txt offered", async () => (await options(page)).join().includes("notes.txt"));
  assert.ok(!(await options(page)).join().includes("readme.md"), "no file from the opening folder");
  await page.screenshot({ path: join(out, `${name}-2-after-cd.png`) });
  step(`${name}: after cd, notes.txt is offered from the shell's own cwd report`);
  await clearLine(page);

  // A report that names a third folder, printed at the prompt after the shell's own, is not used.
  const forged = join(workspace, "elsewhere");

  await page.keyboard.type(
    `{ sleep 1; printf '\\e]7;file://%s%s\\a' "$HOST" ${JSON.stringify(forged)}; } &!\n`
  );
  await until("back at a prompt", async () => (await lastRow(page, id)).endsWith("%"));
  await page.waitForTimeout(1500);
  await page.keyboard.type("cat fo");
  await page.waitForTimeout(1500);
  assert.ok(!(await options(page)).join().includes("forged.txt"), "a forged OSC 7 isn't used");
  await clearLine(page);
  await page.keyboard.type("cat no");
  await until("notes.txt still offered", async () =>
    (await options(page)).join().includes("notes.txt")
  );
  await page.screenshot({ path: join(out, `${name}-3-forged-ignored.png`) });
  step(`${name}: a forged OSC 7 naming another folder is ignored; notes.txt still offered`);
  await clearLine(page);
  // Closed, so the next theme starts a shell that hasn't run a command yet.
  await page
    .getByTestId("terminal-drawer")
    .getByRole("button", { name: /^Close / })
    .last()
    .click();
  await page
    .getByTestId("terminal-drawer")
    .waitFor({ state: "detached" })
    .catch(async () => {
      await page.keyboard.press("Control+Backquote");
    });

  await app.evaluate(({ Menu }) => {
    Menu.getApplicationMenu()?.getMenuItemById("settings.open")?.click();
  });
  await page.getByTestId("settings").waitFor({ timeout: 5_000 });
  await page.getByTestId("settings").getByRole("button", { name: "Terminal", exact: true }).click();
  await page.getByRole("switch", { name: /Shell integration on/u }).waitFor({ timeout: 10_000 });
  await page.screenshot({ path: join(out, `${name}-4-settings-terminal.png`) });
  step(`${name}: Settings → Terminal`);
  await page.keyboard.press("Escape");
};

try {
  const page = await app.firstWindow();

  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]?.setContentSize(1440, 900)
  );
  await page
    .locator('[data-host="local"][data-connection="connected"]')
    .waitFor({ timeout: 20_000 });
  await page.evaluate(
    `window.polaris.request("terminal.setShellIntegration", { hostKey: "local", enabled: true })`
  );
  await page.evaluate(
    `window.polaris.request("dispatch", { hostKey: "local", commandId: crypto.randomUUID(), command: { _tag: "RegisterWorkspace", path: ${JSON.stringify(workspace)}, name: "shared" } })`
  );
  console.log("… connected");
  await flow(page, "dark", true);
  await flow(page, "light", false);
  console.log(`Evidence in ${out}`);
} finally {
  await app.close();
  await daemon.stop();
}
