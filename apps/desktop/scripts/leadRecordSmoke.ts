#!/usr/bin/env node
/**
 * A Lead's Logbook and dismissals end to end on a real Daemon from source and the real Desktop
 * App: start a Constellation, open the Logbook tab, write a note and see it arrive (ENG-1031);
 * then a worker's Sweep records a Vulnerability and the Lead dismisses it (ENG-1641). Exits
 * non-zero on a failure.
 *
 *   node scripts/leadRecordSmoke.ts --out <dir> [--build]
 *
 * Lead and worker are bench sessions whose Turns call the Polaris MCP over HTTP as Claude Code does.
 */
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import * as P from "@polaris/protocol";
import { Schema } from "effect";
import type { ElectronApplication, Page } from "playwright-core";
import { startDaemon, type TestDaemon } from "./lib/daemon.ts";
import { scriptedElectron as electron, APP_DIR, electronBinary } from "./lib/electron.ts";
import { MOCK_KEYCHAIN } from "./lib/githubFlow.ts";
import { seenUserData } from "./lib/userData.ts";

const args = process.argv.slice(2);

const at = args.indexOf("--out");

const outArg = at === -1 ? null : (args[at + 1] ?? null);

if (outArg === null) throw new Error("--out <dir> is required");

const out: string = outArg;

if (args.includes("--build"))
  spawnSync("bun", [join(APP_DIR, "scripts/build.ts"), "--no-app"], { stdio: "inherit" });

mkdirSync(out, { recursive: true });

// A short path under /tmp, not $TMPDIR: the Daemon's Unix socket lives under it.
const root = realpathSync(mkdtempSync("/tmp/plead-"));

const repo = join(root, "repo");

const TITLE = "Harden the importer";

const NOTE = "Semicolon files parse; the preview still reads commas only.";

const DISMISSAL = "The importer escapes every cell before it builds the formula.";

const C = P.Command.cases;

const lead = P.SessionId.make(crypto.randomUUID());

mkdirSync(repo);

for (const command of [
  ["init", "-q"],
  ["-c", "user.name=Polaris", "-c", "user.email=polaris@example.invalid"].concat([
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "base",
  ]),
])
  assert.equal(spawnSync("git", command, { cwd: repo }).status, 0);

/** Resolves with the Host's Workspace at `path` once the Daemon lists it. */
const WORKSPACE = (path: string) => `new Promise((resolve, reject) => {
  let stop = () => {};
  const timer = setTimeout(() => { stop(); reject(new Error("no workspace")); }, 30000);
  const found = (w) => {
    if (w === undefined) return;
    clearTimeout(timer); setTimeout(() => stop()); resolve(w.id);
  };
  stop = window.polaris.subscribe("host", { hostKey: "local" }, { items: (items) => {
    for (const i of items) {
      if (i._tag === "Snapshot") found(i.workspaces.find((w) => w.path === ${JSON.stringify(path)}));
      if (i._tag === "Event" && i.envelope.event._tag === "WorkspaceRegistered")
        found(i.envelope.event.workspace);
    }
  } });
})`;

const CONNECTED = `new Promise((resolve, reject) => {
  let stop = () => {};
  const timer = setTimeout(() => { stop(); reject(new Error("Host deadline")); }, 30000);
  stop = window.polaris.subscribe("machines", {}, { items: (lists) => {
    if (lists.at(-1)?.some((h) => h.key === "local" && h.status.state === "connected")) {
      clearTimeout(timer); setTimeout(() => stop()); resolve(true);
    }
  } });
})`;

const encodeCommand = Schema.encodeSync(Schema.fromJsonString(Schema.toCodecJson(P.Command)));

const encodeOperation = Schema.encodeSync(Schema.toCodecJson(P.PlanOperation));

const dispatch = async (page: Page, command: P.Command) => {
  const refused = await page.evaluate<string | null>(
    `window.polaris.request("dispatch", { hostKey: "local", commandId: crypto.randomUUID(),
      command: ${encodeCommand(command)} }).then((r) => (r.ok ? null : JSON.stringify(r.error)))`
  );

  assert.equal(refused, null);
};

interface McpCall {
  readonly tool: string;
  readonly arguments: Readonly<Record<string, Schema.Json>>;
}

/** Resolves with the first session on the Host that isn't the Lead: the worker it dispatched. */
const WORKER = `new Promise((resolve, reject) => {
  let stop = () => {};
  const timer = setTimeout(() => { stop(); reject(new Error("no worker session")); }, 45000);
  const found = (id) => {
    if (id === undefined || id === "${lead}") return;
    clearTimeout(timer); setTimeout(() => stop()); resolve(id);
  };
  stop = window.polaris.subscribe("host", { hostKey: "local" }, { items: (items) => {
    for (const i of items) {
      if (i._tag === "Snapshot")
        found(i.sessions.map((s) => s.session.id).find((id) => id !== "${lead}"));
      if (i._tag === "Event" && i.envelope.event._tag === "SessionCreated")
        found(i.envelope.event.session.id);
    }
  } });
})`;

/** A Turn that only calls these Polaris tools, in order. */
const calling = (mcpCalls: ReadonlyArray<McpCall>) =>
  `bench:${JSON.stringify({ items: 0, deltasPerItem: 0, mcpCalls })}`;

const shoot = async (page: Page, name: string) => {
  for (const theme of ["light", "dark"]) {
    await page.evaluate(`window.polaris.request("settings.setTheme", { theme: "${theme}" })`);
    await page.locator(`html[data-theme="${theme}"]`).waitFor({ state: "attached" });
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(out, `${name}-${theme}.png`) });
  }
};

const startConstellation = async (page: Page) => {
  await dispatch(page, C.RegisterWorkspace.make({ path: repo, name: "importer" }));
  const workspaceId = P.WorkspaceId.make(await page.evaluate<string>(WORKSPACE(repo)));

  const task = new P.TaskDefinition({
    id: P.TaskId.make("T1"),
    title: "CSV parser",
    kind: "task",
    brief: "Parse the CSV upload.",
  });

  const plan = {
    start: { name: TITLE },
    operations: [encodeOperation(P.PlanOperation.cases.Add.make({ task }))],
  };

  await dispatch(
    page,
    C.StartSession.make({
      sessionId: lead,
      workspaceId,
      harness: "claude",
      placement: P.SessionPlacement.cases.InPlace.make({}),
      permissionMode: "auto",
      model: null,
      effort: null,
      prompt: calling([{ tool: "plan", arguments: plan }]),
      attachments: [],
    })
  );
  await dispatch(page, C.RenameSession.make({ sessionId: lead, title: TITLE }));
  await page.getByText(TITLE).first().click({ timeout: 30_000 });
  await page
    .getByTestId("constellation-tab")
    .locator('div[data-task="T1"]')
    .waitFor({ timeout: 30_000 });
};

const noteEntry = (page: Page) =>
  page.getByTestId("logbook-entry").filter({ hasText: NOTE }).first();

const openLogbook = async (page: Page) => {
  await page
    .getByRole("button", { name: /^Logbook/ })
    .first()
    .click();
  await page.getByTestId("logbook-tab").waitFor();
  // The tab opens on every Task's latest entries; the Task's own log takes the note.
  await page.getByTestId("logbook-tab").getByText("Parse the CSV upload.").first().dblclick();
};

const writeNote = async (page: Page) => {
  await openLogbook(page);
  await page.getByLabel("Note on T1").fill(NOTE);
  await page.getByTestId("logbook-composer").getByRole("button", { name: /^Note/ }).click();
  await noteEntry(page).waitFor({ timeout: 15_000 });
  console.log("lead record: PASS the note arrived in T1's Logbook");
  await shoot(page, "logbook-note");
};

const send = (page: Page, sessionId: P.SessionId, mcpCalls: ReadonlyArray<McpCall>) =>
  dispatch(page, C.SendTurn.make({ sessionId, attachments: [], prompt: calling(mcpCalls) }));

/** The open session's Polaris tool row that says this. */
const toolRow = (page: Page, said: RegExp) =>
  page.getByTestId("polaris-tool").filter({ hasText: said }).first();

/** A worker's Sweep finds V-1: a Lead may dismiss only what its Constellation's Sweeps found. */
const findOne = async (page: Page, hostId: string) => {
  await send(page, lead, [
    { tool: "dispatch", arguments: { tasks: [{ taskId: "T1", worker: { host: hostId } }] } },
  ]);
  const worker = P.SessionId.make(await page.evaluate<string>(WORKER));

  await send(page, worker, [
    { tool: "sweep_start", arguments: { scope: "the importer" } },
    {
      tool: "vulnerability_record",
      arguments: {
        title: "Formula injection in the CSV export",
        severity: "medium",
        locations: [{ path: "src/export.ts", startLine: 12 }],
        description: "A cell that starts with = runs as a formula.",
        attackScenario: "A crafted row runs when a teammate opens the export.",
      },
    },
  ]);
  // The sidebar comes first in the page: its worker row, then the Lead's again.
  await page.getByText("CSV parser").first().click();
  await toolRow(page, /Recorded\s*V-1/).waitFor({ timeout: 45_000 });
  await page.getByText(TITLE).first().click();
};

const dismiss = async (page: Page) => {
  await send(page, lead, [
    {
      tool: "vulnerability_dismiss",
      arguments: { id: "V-1", reason: "false-positive", note: DISMISSAL },
    },
  ]);
  const row = toolRow(page, /Dismissed\s*V-1/);

  await row.waitFor({ timeout: 30_000 });
  const text = (await row.textContent()) ?? "";

  assert.match(text, /Medium/i);
  assert.match(text, /False positive/i);
  await row.getByRole("button").first().click();
  await row.getByText(DISMISSAL).first().waitFor({ timeout: 10_000 });
  console.log("lead record: PASS the Lead's dismissal shows its record, reason and note");
  await shoot(page, "lead-dismissal");
};

let daemon: TestDaemon | null = null;

let app: ElectronApplication | null = null;

let page: Page | null = null;

try {
  daemon = await startDaemon({ home: join(root, "home"), benchHarness: true });
  app = await electron.launch({
    executablePath: electronBinary(),
    args: [APP_DIR, MOCK_KEYCHAIN],
    timeout: 30_000,
    env: {
      ...process.env,
      POLARIS_DESKTOP_LOCAL_SOCKET: daemon.socketPath,
      POLARIS_DESKTOP_BENCH_HARNESS: "1",
      POLARIS_DESKTOP_USER_DATA: seenUserData(join(root, "user-data")),
      POLARIS_DESKTOP_HIDDEN: "1",
    },
  });
  page = await app.firstWindow();
  page.on("pageerror", (error) => console.log(`lead record: page error: ${error.message}`));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(CONNECTED);
  await startConstellation(page);
  await writeNote(page);
  await findOne(page, readFileSync(join(root, "home/host-id"), "utf8").trim());
  await dismiss(page);
  // From the Daemon's store again, not this window's memory.
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByText(TITLE).first().click({ timeout: 30_000 });
  await openLogbook(page);
  await noteEntry(page).waitFor({ timeout: 15_000 });
  console.log("lead record: PASS the note is still there after a reload");
} catch (error) {
  console.log(`lead record: FAIL ${error instanceof Error ? error.message : String(error)}`);
  await page?.screenshot({ path: join(out, "failure.png") });
  process.exitCode = 1;
} finally {
  await app?.close();
  await daemon?.stop();
  rmSync(root, { recursive: true, force: true });
}
