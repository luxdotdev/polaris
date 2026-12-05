/**
 * The Trust banner and Settings → Workspaces in the real app (ENG-1130), on a Python Workspace,
 * which never asks through the card: node apps/desktop/scripts/trustBannerScreens.ts [out] (build
 * first). Banner with and without a file, Not now for the session, Trust, Settings both ways.
 */
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Page } from "playwright-core";
import * as P from "@polaris/protocol";
import { Schema } from "effect";
import { startDaemon } from "./lib/daemon.ts";
import { scriptedElectron as electron, APP_DIR, stockElectronBinary } from "./lib/electron.ts";

// A short path: the Daemon's Unix socket lives under it.
// Not resolved on purpose: on macOS /tmp is a symlink, which Trust set by scope must survive.
const profile = mkdtempSync("/tmp/ptb-");

const userData = join(profile, "user-data");

const project = join(profile, "garden");

const out = process.argv[2] ?? join(profile, "screens");

mkdirSync(userData);

mkdirSync(project);

mkdirSync(out, { recursive: true });

writeFileSync(join(project, "main.py"), 'def greet(name: str) -> str:\n    return f"hi {name}"\n');

writeFileSync(join(userData, "settings.json"), JSON.stringify({ welcomeSeen: true }));

let daemon: Awaited<ReturnType<typeof startDaemon>> | undefined;

let app: Awaited<ReturnType<typeof electron.launch>> | undefined;

const launch = async () => {
  if (daemon === undefined) throw new Error("Daemon missing");
  app = await electron.launch({
    executablePath: stockElectronBinary(),
    args: ["--use-mock-keychain", APP_DIR],
    env: {
      ...process.env,
      POLARIS_DESKTOP_LOCAL_SOCKET: daemon.socketPath,
      POLARIS_DESKTOP_BENCH_HARNESS: "1",
      POLARIS_DESKTOP_USER_DATA: userData,
      POLARIS_DESKTOP_HIDDEN: "1",
    },
  });

  const page = await app.firstWindow();

  await page.setViewportSize({ width: 1440, height: 900 });
  await page
    .locator('[data-host="local"][data-connection="connected"]')
    .waitFor({ timeout: 20_000 });

  return page;
};

const quit = async () => {
  await app?.evaluate(({ app: electronApp }) => electronApp.exit());
  app = undefined;
};

const banner = (page: Page) => page.getByTestId("trust-banner");

const shoot = async (page: Page, name: string) => {
  await page.mouse.move(1430, 890);
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(out, `${name}.png`) });
  console.log(`saved ${name}.png`);
};

const appearance = async (page: Page, theme: string, density: string) => {
  await page.evaluate(
    `window.polaris.request("settings.setAppearance", { patch: { theme: "${theme}", density: "${density}" } })`
  );
  await page
    .locator(`html[data-theme="${theme}"][data-density="${density}"]`)
    .waitFor({ state: "attached" });
  await page.waitForTimeout(300);
};

const LOOKS = ["dark", "light"].flatMap((theme) =>
  ["calm", "balanced", "compact"].map((density) => ({ theme, density }))
);

const everyLook = async (page: Page, name: string) => {
  for (const { theme, density } of LOOKS) {
    await appearance(page, theme, density);
    await shoot(page, `${name}-${theme}-${density}`);
  }

  await appearance(page, "dark", "calm");
};

const openEditor = async (page: Page) => {
  await page.keyboard.press("Meta+3");
  await page.getByTestId("explorer").waitFor({ timeout: 15_000 });
};

const openFile = async (page: Page) => {
  await page
    .getByTestId("tree-row")
    .filter({ has: page.getByText("main.py", { exact: true }) })
    .click({ timeout: 15_000 });
  await page.locator(".cm-content").first().waitFor({ timeout: 15_000 });
};

const openWorkspacesSettings = async (page: Page) => {
  await app?.evaluate(({ Menu }) => {
    Menu.getApplicationMenu()?.getMenuItemById("settings.open")?.click();
  });
  await page.getByTestId("settings").waitFor({ timeout: 5_000 });
  await page
    .getByTestId("settings")
    .getByRole("button", { name: "Workspaces", exact: true })
    .click();
  await page.getByTestId("workspace-trust").first().waitFor({ timeout: 15_000 });
};

const row = (page: Page) => page.getByTestId("workspace-trust").filter({ hasText: "garden" });

const decision = async (page: Page, workspaceId: string) =>
  Schema.decodeUnknownSync(P.LanguageTrust)(
    await page.evaluate(`(async () => {
  const id = await window.polaris.languages.request("languages.identity.get", { hostKey: "local" });
  const result = await window.polaris.languages.request("languages.trust.get", { hostKey: "local", scope: { _tag: "Workspace", hostId: id.value.hostId, workspaceId: ${JSON.stringify(workspaceId)} } });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
})()`)
  ).decision;

try {
  daemon = await startDaemon({ home: profile, benchHarness: true });
  let page = await launch();
  await page.evaluate(
    `window.polaris.request("dispatch", { hostKey: "local", commandId: crypto.randomUUID(), command: { _tag: "RegisterWorkspace", path: ${JSON.stringify(project)}, name: "garden" } })`
  );

  const workspaceId = Schema.decodeUnknownSync(P.WorkspaceId)(
    await page.evaluate(`new Promise((resolve, reject) => {
    let stop = () => {};
    const timer = setTimeout(() => { stop(); reject(new Error("Workspace snapshot deadline")); }, 20000);
    stop = window.polaris.subscribe("host", { hostKey: "local" }, { items: (items) => {
      const snapshot = items.find(item => item._tag === "Snapshot");
      const registered = items.filter(item => item._tag === "Event" && item.envelope.event._tag === "WorkspaceRegistered").map(item => item.envelope.event.workspace);
      const workspace = [...(snapshot?.workspaces ?? []), ...registered].find(workspace => workspace.path === ${JSON.stringify(project)});
      if (workspace) { clearTimeout(timer); stop(); resolve(workspace.id); }
    } });
  })`)
  );

  await openEditor(page);
  await banner(page).waitFor({ timeout: 30_000 });
  await shoot(page, "banner-no-file-default-theme");
  console.log("Banner shows on the editor with no file open");

  await openFile(page);
  await banner(page).waitFor({ timeout: 15_000 });
  assert.equal(await page.getByTestId("trust-card").count(), 0, "Python never asks by card");
  await everyLook(page, "banner");

  await openWorkspacesSettings(page);
  assert.match((await row(page).textContent()) ?? "", /Not decided yet/);
  await everyLook(page, "settings-undecided");
  await page.keyboard.press("Escape");

  await openEditor(page);
  await banner(page).getByRole("button", { name: "Not now" }).click();
  await banner(page).waitFor({ state: "detached", timeout: 5_000 });
  assert.equal(await decision(page, workspaceId), "undecided", "Not now sends nothing");
  await openWorkspacesSettings(page);
  await page.keyboard.press("Escape");
  await openEditor(page);
  await page.waitForTimeout(1500);
  assert.equal(await banner(page).count(), 0, "Not now lasts the session");
  await shoot(page, "not-now-dark-calm");
  console.log("Not now hid the banner for the session and sent nothing");

  await quit();
  page = await launch();
  await openEditor(page);
  await banner(page).waitFor({ timeout: 30_000 });
  console.log("The banner is back after the app restarts");

  await banner(page).getByRole("button", { name: "Trust" }).click();
  await banner(page)
    .waitFor({ state: "detached", timeout: 15_000 })
    .catch(async (cause: unknown) => {
      throw new Error(`Trust failed: ${await banner(page).textContent()}`, { cause });
    });
  assert.equal(await decision(page, workspaceId), "trusted");
  await shoot(page, "trusted-dark-calm");
  console.log("Trust set it on the Daemon and hid the banner");

  await openWorkspacesSettings(page);
  assert.match((await row(page).textContent()) ?? "", /Trusted/);
  await everyLook(page, "settings-trusted");

  await row(page).getByRole("switch").click();
  await row(page).filter({ hasText: "Not trusted" }).waitFor({ timeout: 15_000 });
  assert.equal(await decision(page, workspaceId), "declined");
  await shoot(page, "settings-declined-dark-calm");
  console.log("PASS: Settings → Workspaces turned Trust off; the Daemon says declined");
} finally {
  await quit().catch(() => undefined);
  await daemon?.stop();

  // Screens written inside the profile stay with it; given an out dir, the profile goes.
  if (process.argv[2] === undefined) console.log(`screens in ${out}`);
  else rmSync(profile, { recursive: true, force: true });
}
