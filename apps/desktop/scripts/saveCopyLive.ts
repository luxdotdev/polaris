#!/usr/bin/env node
/**
 * Save a copy (ENG-1671) live, end to end: the Desktop App with this Mac's Host (a dev Daemon on
 * its own socket) and a remote one (`lib/throttledHost.ts`, a real Daemon behind a stand-in ssh).
 * Only the native save panel and Finder are stubbed. Checks the breadcrumb button, a ~100 MB file
 * (shasum), Cancel, a folder ZIP, a dropped connection and Retry, a volume without hard links,
 * and the transcript's file menu and image action; screenshots in both themes go to <dir>.
 *
 *   node scripts/saveCopyLive.ts --out <dir> [--build]
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";
import { type ElectronApplication } from "playwright-core";
import { startDaemon } from "./lib/daemon.ts";
import {
  scriptedElectron as electron,
  APP_DIR,
  electronBinary,
  REPO_ROOT,
  sizeWindow,
} from "./lib/electron.ts";
import { prepareThrottledHost, THROTTLED_ALIAS } from "./lib/throttledHost.ts";

const args = process.argv.slice(2);

const at = args.indexOf("--out");

const out = at === -1 ? null : (args[at + 1] ?? null);

if (out === null) throw new Error("--out <dir> is required");

if (args.includes("--build"))
  spawnSync("bun", [join(APP_DIR, "scripts/build.ts"), "--no-app"], { stdio: "inherit" });

const MB = 1024 * 1024;

const step = (message: string) => console.log(`live: ${message}`);

const root = mkdtempSync(join(tmpdir(), "polaris-save-live-"));

const saves = join(root, "saves");

const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

mkdirSync(out, { recursive: true });

mkdirSync(saves, { recursive: true });

const git = (cwd: string) => {
  execFileSync("git", ["init", "-q"], { cwd });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Synthetic",
      "-c",
      "user.email=s@example.test",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "init",
    ],
    { cwd }
  );
};

const remote = prepareThrottledHost(join(root, "remote"));

const project = join(remote.home, "project");

const localProject = join(root, "local-project");

const seedFiles = () => {
  mkdirSync(join(project, "assets", "nested", "empty"), { recursive: true });
  execFileSync(
    "dd",
    ["if=/dev/urandom", `of=${join(project, "big.bin")}`, "bs=1048576", "count=100"],
    { stdio: "ignore" }
  );
  writeFileSync(join(project, "notes.md"), "# Notes\n\nSynthetic notes for Save a copy.\n");
  writeFileSync(join(project, "assets", "data.csv"), "region,total\nnorth,12\nsouth,7\n");
  writeFileSync(join(project, "assets", "nested", "résumé.txt"), "Unicode name\n");
  copyFileSync(
    join(REPO_ROOT, "apps/mobile/assets/review/thumb.png"),
    join(project, "assets", "chart.png")
  );
  git(project);
  mkdirSync(localProject, { recursive: true });
  writeFileSync(join(localProject, "local.txt"), "A file on this Mac\n");
  git(localProject);
};

seedFiles();

const local = await startDaemon({ home: join(root, "local"), benchHarness: true });

const userData = join(root, "user-data");

mkdirSync(userData, { recursive: true });

writeFileSync(
  join(userData, "settings.json"),
  JSON.stringify({
    welcomeSeen: true,
    sshBinary: remote.ssh,
    hosts: [{ alias: THROTTLED_ALIAS, label: "Studio" }],
  })
);

const app: ElectronApplication = await electron.launch({
  executablePath: electronBinary(),
  args: [APP_DIR],
  env: {
    ...process.env,
    ...remote.env,
    POLARIS_DESKTOP_LOCAL_SOCKET: local.socketPath,
    POLARIS_DESKTOP_BENCH_HARNESS: "1",
    POLARIS_DESKTOP_USER_DATA: userData,
    POLARIS_DESKTOP_HIDDEN: "1",
  },
});

/** The save panel answers `path`; Finder records what it was asked to reveal (in main's env). */
const panelAnswers = (path: string) =>
  app.evaluate(({ dialog, shell }, target) => {
    process.env.SAVE_LIVE_DEFAULT = "";
    process.env.SAVE_LIVE_REVEALED = "";
    dialog.showSaveDialog = async (...a: Array<unknown>) => {
      process.env.SAVE_LIVE_DEFAULT = JSON.stringify(a.at(-1) ?? {});

      return { canceled: false, filePath: target };
    };

    shell.showItemInFolder = (p: string) => {
      process.env.SAVE_LIVE_REVEALED = p;
    };
  }, path);

const decodeOptions = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ defaultPath: Schema.String }))
);

const stubOf = () =>
  app.evaluate(() => ({
    options: process.env.SAVE_LIVE_DEFAULT ?? "{}",
    revealed: process.env.SAVE_LIVE_REVEALED ?? "",
  }));

const page = await app.firstWindow();

const theme = async (name: "light" | "dark") => {
  await page.evaluate(`window.polaris.request("settings.setTheme", { theme: "${name}" })`);
  await page.locator(`html[data-theme="${name}"]`).waitFor({ state: "attached" });
  await page.waitForTimeout(250);
};

const shootBoth = async (name: string) => {
  for (const t of ["dark", "light"] as const) {
    await theme(t);
    await page.screenshot({ path: join(out, `${name}-${t}.png`) });
  }

  step(`screenshots ${name}-{dark,light}.png`);
};

/** The Host's Connection State (and install step) from the machines feed. */
const hostState = (key: string) =>
  page.evaluate<string>(
    `new Promise((resolve) => { const stop = window.polaris.subscribe("machines", {}, { items: (lists) => { const m = lists.at(-1)?.find((x) => x.key === ${JSON.stringify(key)}); stop(); resolve(m === undefined ? "absent" : (m.status?.state ?? "none") + "/" + (m.install?.step ?? "-") + " " + JSON.stringify(m.status).slice(0, 600)); } }); })`
  );

const connected = async (key: string, ms: number) => {
  const deadline = Date.now() + ms;
  let last = "";

  while (Date.now() < deadline) {
    last = await hostState(key);

    if (last.startsWith("connected/") && !last.includes("/installing")) return;
    await page.waitForTimeout(500);
  }

  throw new Error(`${key} never connected: ${last}`);
};

const toast = (text: string | RegExp) =>
  page.locator("[data-sonner-toast]").filter({ hasText: text });

const dispatchRegister = (hostKey: string, path: string, name: string) =>
  page.evaluate<string>(
    `window.polaris.request("dispatch", { hostKey: ${JSON.stringify(hostKey)}, commandId: crypto.randomUUID(), command: { _tag: "RegisterWorkspace", path: ${JSON.stringify(path)}, name: ${JSON.stringify(name)} } }).then((r) => r.ok ? "ok" : r.error.code + " " + r.error.message)`
  );

const row = (name: string) =>
  page.getByTestId("tree-row").filter({ has: page.getByText(name, { exact: true }) });

const openWorkspace = async (name: string) => {
  await page.keyboard.press("Meta+1");
  await page
    .getByRole("button", { name: new RegExp(name) })
    .first()
    .click();
  await page.keyboard.press("Meta+3");
  await page.getByTestId("explorer").waitFor({ timeout: 10_000 });
  await page.getByTestId("tree-row").first().waitFor({ timeout: 15_000 });
};

const menuSave = async (name: string) => {
  await row(name).first().click({ button: "right" });
  const item = page.getByRole("menuitem", { name: /Save a copy to this Mac/ });

  await item.waitFor({ timeout: 5000 });

  return item;
};

const listing = (dir: string) => readdirSync(dir).sort().join(", ");

const breadcrumb = async () => {
  await openWorkspace("local-project");
  await row("local.txt").click();
  await page.getByText("A file on this Mac").first().waitFor({ timeout: 10_000 });

  if ((await page.getByTestId("save-copy-button").count()) !== 0)
    throw new Error("Save a copy shows for a local file");
  step("breadcrumb: no Save a copy button on this Mac's local.txt");
  await shootBoth("breadcrumb-local");

  await openWorkspace("project");
  await row("notes.md").click();
  const button = page.getByTestId("save-copy-button");

  await button.waitFor({ timeout: 10_000 });
  await button.hover();
  await page.getByText(/From Studio · /).waitFor({ timeout: 5000 });
  step(
    `breadcrumb: button on Studio's notes.md, tooltip "${(await page.getByRole("tooltip").first().innerText()).replaceAll("\n", " | ")}"`
  );
  await shootBoth("breadcrumb-remote");
  await panelAnswers(join(saves, "notes.md"));
  await button.click();
  await toast("Saved notes.md").waitFor({ timeout: 15_000 });

  if (sha(join(saves, "notes.md")) !== sha(join(project, "notes.md")))
    throw new Error("notes.md differs");
  step(`breadcrumb: saved notes.md, sha256 ${sha(join(saves, "notes.md"))} matches`);
};

const bigSave = async () => {
  remote.setRate(15 * MB);
  await panelAnswers(join(saves, "big.bin"));
  await (await menuSave("big.bin")).click();
  await toast(/Saving big\.bin/).waitFor({ timeout: 10_000 });
  await page.waitForTimeout(2500);
  step(`progress: "${(await toast(/Saving big\.bin/).innerText()).replaceAll("\n", " | ")}"`);
  await shootBoth("toast-saving");
  remote.setRate(0);
  await toast("Saved big.bin").waitFor({ timeout: 120_000 });
  await shootBoth("toast-saved");
  await toast("Saved big.bin")
    .getByRole("button", { name: /Show in Finder/ })
    .click();
  step(`Show in Finder revealed ${(await stubOf()).revealed}`);
  const [a, b] = [sha(join(project, "big.bin")), sha(join(saves, "big.bin"))];

  if (a !== b) throw new Error(`big.bin differs: ${a} vs ${b}`);
  step(`100 MiB big.bin: remote ${a}, saved ${b}`);
};

const cancel = async () => {
  const dir = join(root, "cancel");

  mkdirSync(dir);
  remote.setRate(4 * MB);
  await panelAnswers(join(dir, "big.bin"));
  await (await menuSave("big.bin")).click();
  const saving = toast(/Saving big\.bin/);

  await saving.waitFor({ timeout: 10_000 });
  await page.waitForTimeout(3000);
  step(
    `cancel at: "${(await saving.innerText()).replaceAll("\n", " | ")}"; folder holds [${listing(dir)}]`
  );
  await saving.getByRole("button", { name: "Cancel" }).click();
  await saving.waitFor({ state: "detached", timeout: 10_000 });
  remote.setRate(0);
  await page.waitForTimeout(1000);

  if (readdirSync(dir).length !== 0) throw new Error(`cancel left [${listing(dir)}]`);
  step("cancel: toast dismissed, destination folder empty (no partial or temp file)");
};

const folder = async () => {
  await panelAnswers(join(saves, "assets.zip"));
  const item = await menuSave("assets");

  step(`folder menu item: "${(await item.innerText()).replaceAll("\n", " | ")}"`);
  await shootBoth("tree-folder-menu");
  await item.click();
  await toast("Saved assets.zip").waitFor({ timeout: 30_000 });
  step(`panel suggested ${decodeOptions((await stubOf()).options).defaultPath}`);
  const unzipped = join(root, "unzipped");

  execFileSync("unzip", ["-q", join(saves, "assets.zip"), "-d", unzipped]);
  const diff = spawnSync("diff", ["-r", join(project, "assets"), unzipped]);

  if (diff.status !== 0) throw new Error(`unzipped tree differs:\n${diff.stdout.toString()}`);
  step(
    `folder: assets.zip (${readFileSync(join(saves, "assets.zip")).length} bytes, sha256 ${sha(join(saves, "assets.zip"))}) unzips identical to the source (diff -r clean, empty dir: ${existsSync(join(unzipped, "nested", "empty"))})`
  );
};

const dropAndRetry = async () => {
  const target = join(saves, "dropped.bin");

  remote.setRate(4 * MB);
  await panelAnswers(target);
  await (await menuSave("big.bin")).click();
  await toast(/Saving dropped\.bin/).waitFor({ timeout: 10_000 });
  await page.waitForTimeout(2500);
  remote.drop();
  const failed = toast(/Couldn.t save dropped\.bin/);

  await failed.waitFor({ timeout: 30_000 });
  step(
    `drop: "${(await failed.innerText()).replaceAll("\n", " | ")}"; saves holds [${listing(saves)}]`
  );
  await shootBoth("toast-failed");
  remote.setRate(0);
  await connected(THROTTLED_ALIAS, 60_000);
  step("Studio reconnected");
  await failed.getByRole("button", { name: "Retry" }).click();
  await toast("Saved dropped.bin").waitFor({ timeout: 60_000 });

  if (sha(target) !== sha(join(project, "big.bin"))) throw new Error("retried save differs");
  step(`retry: saved again, sha256 ${sha(target)} matches`);
};

const noHardLinks = async () => {
  const image = join(root, "fat.dmg");
  const mount = join(root, "fat");

  mkdirSync(mount);
  execFileSync("hdiutil", [
    "create",
    "-quiet",
    "-size",
    "64m",
    "-fs",
    "MS-DOS FAT32",
    "-volname",
    "SAVECOPY",
    image,
  ]);
  execFileSync("hdiutil", ["attach", "-quiet", "-nobrowse", "-mountpoint", mount, image]);

  try {
    writeFileSync(join(mount, "a"), "x");
    const linked = spawnSync("ln", [join(mount, "a"), join(mount, "b")]);

    step(`FAT32 image: ln exits ${linked.status} (${linked.stderr.toString().trim()})`);
    rmSync(join(mount, "a"), { force: true });
    await panelAnswers(join(mount, "notes.md"));
    await (await menuSave("notes.md")).click();
    await toast("Saved notes.md").last().waitFor({ timeout: 15_000 });
    await page.waitForTimeout(500);

    if (sha(join(mount, "notes.md")) !== sha(join(project, "notes.md")))
      throw new Error("FAT copy differs");
    step(
      `no hard links: saved notes.md on FAT32, sha256 matches; volume holds [${listing(mount).replace(/\.[^,]*Spotlight[^,]*,? ?/g, "")}]`
    );
  } finally {
    spawnSync("hdiutil", ["detach", "-quiet", "-force", mount]);
  }
};

const transcript = async () => {
  const reply =
    "Exported [data.csv](assets/data.csv) and the chart:\n\n![chart](assets/chart.png)\n";

  const prompt = `bench:${JSON.stringify({ items: 1, deltasPerItem: 1, deltaIntervalMs: 1, reply })}`;

  await page.keyboard.press("Meta+1");
  await page.getByRole("button", { name: "New session" }).first().click();
  await page.getByTestId("composer-input").fill(prompt);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const link = page.getByTestId("file-link").filter({ hasText: "data.csv" }).first();

  await link.waitFor({ timeout: 30_000 });
  await panelAnswers(join(saves, "data.csv"));
  await link.click({ button: "right" });
  await page.getByRole("menuitem", { name: /Save a copy to this Mac/ }).waitFor();
  await shootBoth("transcript-menu");
  await page.getByRole("menuitem", { name: /Save a copy to this Mac/ }).click();
  await toast("Saved data.csv").waitFor({ timeout: 15_000 });

  if (sha(join(saves, "data.csv")) !== sha(join(project, "assets", "data.csv")))
    throw new Error("data.csv differs");
  step(`transcript link menu: saved data.csv, sha256 ${sha(join(saves, "data.csv"))} matches`);
  const image = page.locator("img[alt='chart']").first();

  await image.waitFor({ timeout: 15_000 });
  await image.hover();
  const save = page.getByTestId("image-save-copy").first();

  await save.waitFor({ timeout: 5000 });
  await shootBoth("transcript-image");
  await panelAnswers(join(saves, "chart.png"));
  await save.click();
  await toast("Saved chart.png").waitFor({ timeout: 15_000 });

  if (sha(join(saves, "chart.png")) !== sha(join(project, "assets", "chart.png")))
    throw new Error("chart.png differs");
  step(`transcript image action: saved chart.png, sha256 ${sha(join(saves, "chart.png"))} matches`);
};

let failed = false;

try {
  await sizeWindow(app, 1280, 800);
  await page.emulateMedia({ colorScheme: null });
  await connected("local", 30_000);
  await connected(THROTTLED_ALIAS, 90_000);
  step("this Mac and Studio connected");
  step(`register local: ${await dispatchRegister("local", localProject, "local-project")}`);
  step(`register remote: ${await dispatchRegister(THROTTLED_ALIAS, project, "project")}`);

  for (const check of [
    breadcrumb,
    bigSave,
    cancel,
    folder,
    dropAndRetry,
    noHardLinks,
    transcript,
  ]) {
    try {
      await check();
    } catch (error) {
      failed = true;
      console.error(`live: FAILED ${check.name}: ${String(error)}`);
      await page.screenshot({ path: join(out, `failed-${check.name}.png`) }).catch(() => undefined);
      await page.keyboard.press("Escape").catch(() => undefined);
    }
  }
} finally {
  await app.close().catch(() => undefined);
  remote.stop();
  await local.stop();
  rmSync(root, { recursive: true, force: true });
}

if (failed) process.exit(1);

step("all checks passed");
