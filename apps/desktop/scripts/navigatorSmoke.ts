#!/usr/bin/env node
/**
 * The Navigator end to end (ADR 0122) on a real Daemon from source and the real Desktop App:
 * plan start from a bench session, a Worker's question held then escalated, Watch Turns folded,
 * and a `message_user` decision in Needs You. Exits non-zero when an assertion fails.
 *
 *   node scripts/navigatorSmoke.ts --out <dir> [--build]
 *
 * Driven through real commands and Polaris tools (`polaris tool …` on the bench Harness): the
 * Navigator toggle, the sessions, plan start, the Lead's plan and dispatch, the Worker's ask,
 * the Navigator's escalate and message_user decision, and the Watch Turns the Lead's Turns open.
 * Seeded: two Watch Turns, the second calling message_user update (a bench Watch Turn can't).
 */
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import * as P from "@polaris/protocol";
import { Schema } from "effect";
import { type ElectronApplication, type Page } from "playwright-core";
import { startDaemon, type TestDaemon } from "./lib/daemon.ts";
import {
  scriptedElectron as electron,
  APP_DIR,
  electronBinary,
  REPO_ROOT,
} from "./lib/electron.ts";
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
const root = realpathSync(mkdtempSync("/tmp/pnav-"));

const home = join(root, "home");

const repo = join(root, "repo");

const userData = seenUserData(join(root, "user-data"));

const QUESTION = "Should the importer accept semicolon-separated files?";

const UPDATE = "The CSV parser is in review; the Lead moves on to the preview next.";

const DECISION = "Ship the importer behind a flag, or wait for the preview?";

mkdirSync(repo, { recursive: true });

spawnSync("git", ["init", "-q", repo]);

spawnSync(
  "git",
  [
    "-c",
    "user.name=Polaris",
    "-c",
    "user.email=polaris@example.invalid",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "base",
  ],
  { cwd: repo }
);

/** In-page helpers over the bridge: commands, Host snapshots and one Polaris tool call. */
const HELPERS = `window.__nav = {
  async request(name, payload) {
    const result = await window.polaris.request(name, payload);
    if (!result.ok) throw new Error(name + ": " + JSON.stringify(result.error));
    return result.value;
  },
  dispatch(command) {
    return this.request("dispatch", { hostKey: "local", commandId: crypto.randomUUID(), command });
  },
  connected() {
    return new Promise((resolve, reject) => {
      let stop = () => {};
      const timer = setTimeout(() => { stop(); reject(new Error("Host deadline")); }, 30000);
      stop = window.polaris.subscribe("machines", {}, { items: (lists) => {
        if (lists.at(-1)?.some((h) => h.key === "local" && h.status.state === "connected")) {
          clearTimeout(timer); stop(); resolve(true);
        }
      } });
    });
  },
  // One live Host feed, folded: a fresh subscription replays from an early Snapshot.
  watch() {
    const model = { workspaces: new Map(), sessions: new Map() };
    const put = (session, starter) => model.sessions.set(session.id, {
      session: { id: session.id, state: session.state, title: session.title },
      starter: starter ?? session.starter ?? null,
    });
    const fold = (e) => {
      if (e._tag === "WorkspaceRegistered") model.workspaces.set(e.workspace.id, e.workspace);
      if (e._tag === "SessionCreated") put(e.session, e.starter);
      if (e._tag === "SessionStateChanged" && model.sessions.has(e.sessionId))
        model.sessions.get(e.sessionId).session.state = e.state;
    };
    window.polaris.subscribe("host", { hostKey: "local" }, { items: (items) => {
      for (const i of items) {
        if (i._tag === "Snapshot") {
          model.workspaces = new Map(i.workspaces.map((w) => [w.id, w]));
          model.sessions = new Map();
          for (const s of i.sessions) put(s.session);
        }
        if (i._tag === "Event") fold(i.envelope.event);
      }
    } });
    this.model = model;
  },
  snapshot() {
    return {
      workspaces: [...this.model.workspaces.values()].map((w) => ({ id: w.id, path: w.path })),
      sessions: [...this.model.sessions.values()],
    };
  },
  tool(sessionId, name, input, wait) {
    const seen = new Set();
    let ready = false;
    let stop = () => {};
    const result = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { stop(); reject(new Error(name + " deadline")); }, 60000);
      stop = window.polaris.subscribe("session", { hostKey: "local", sessionId, turnLimit: null }, { items: (items) => {
        for (const i of items) {
          const e = i._tag === "Event" ? i.envelope.event : null;
          if (e === null || e._tag !== "TurnItemCompleted") continue;
          if (!ready) { seen.add(e.item.id); continue; }
          if (seen.has(e.item.id)) continue;
          const said = e.item._tag === "AssistantMessage" && e.item.id.endsWith("-tool");
          if (said) { clearTimeout(timer); stop(); reject(new Error(e.item.text)); return; }
          if (e.item._tag !== "ToolCall" || e.item.name !== name) continue;
          clearTimeout(timer); stop();
          const text = (e.item.output?.content ?? []).map((c) => c.text ?? "").join("\\n");
          resolve({ isError: e.item.output?.isError === true, text });
        }
      } });
    });
    return (async () => {
      await new Promise((r) => setTimeout(r, 1000));
      ready = true;
      await this.dispatch({ _tag: "SendTurn", sessionId, attachments: [],
        prompt: "polaris tool " + name + " " + input });
      if (!wait) { result.catch(() => {}); return { isError: false, text: "" }; }
      return result;
    })();
  },
};`;

interface ToolResult {
  readonly isError: boolean;
  readonly text: string;
}

interface SessionRow {
  readonly session: { readonly id: string; readonly state: string; readonly title: string };
  readonly starter: { readonly _tag: string; readonly sessionId?: string } | null;
}

interface Snapshot {
  readonly workspaces: ReadonlyArray<{ readonly id: string; readonly path: string }>;
  readonly sessions: ReadonlyArray<SessionRow>;
}

const C = P.Command.cases;

const PlanInput = Schema.Struct({ operations: Schema.Array(P.PlanOperation) });

const AskInput = Schema.Struct({ question: P.ConstellationQuestion });

const failures: Array<string> = [];

const passes: Array<string> = [];

/** Records one assertion; the run goes on, so later screenshots still land. */
const check = async (name: string, body: () => Promise<void>) => {
  try {
    await body();
    passes.push(name);
    console.log(`navigator: PASS ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(
      `navigator: FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
};

const launch = (daemon: TestDaemon) =>
  electron.launch({
    executablePath: electronBinary(),
    args: [APP_DIR, MOCK_KEYCHAIN],
    timeout: 30_000,
    env: {
      ...process.env,
      POLARIS_DESKTOP_LOCAL_SOCKET: daemon.socketPath,
      POLARIS_DESKTOP_BENCH_HARNESS: "1",
      POLARIS_DESKTOP_USER_DATA: userData,
      POLARIS_DESKTOP_HIDDEN: "1",
    },
  });

const ready = async (app: ElectronApplication) => {
  const page = await app.firstWindow();

  page.on("pageerror", (error) => console.log(`navigator: page error: ${error.message}`));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(HELPERS);
  await page.evaluate(`window.__nav.connected()`);
  await page.evaluate(`window.__nav.watch()`);

  return page;
};

const snapshot = (page: Page) => page.evaluate<Snapshot>(`window.__nav.snapshot()`);

/** A Polaris tool's input, as the JSON the agent sends. */
const json = <T, E>(schema: Schema.Codec<T, E>, value: T): string =>
  Schema.encodeSync(Schema.fromJsonString(Schema.toCodecJson(schema)))(value);

const tool = (page: Page, sessionId: string, name: string, input: string, wait = true) =>
  page.evaluate<ToolResult>(
    `window.__nav.tool(${JSON.stringify(sessionId)}, ${JSON.stringify(name)}, ${JSON.stringify(input)}, ${wait})`
  );

const dispatch = (page: Page, command: P.Command) =>
  page.evaluate(`window.__nav.dispatch(${json(P.Command, command)})`);

const toolOk = async (page: Page, sessionId: string, name: string, input: string) => {
  const result = await tool(page, sessionId, name, input);

  console.log(`navigator: ${name} → ${result.text.split("\n")[0]}`);
  assert.equal(result.isError, false, `${name} failed: ${result.text}`);

  return result;
};

/** Until the session has sat Idle (or Dormant) for two looks in a row. */
const settled = async (page: Page, sessionId: string, timeoutMs = 60_000) => {
  let quiet = 0;

  for (const end = Date.now() + timeoutMs; Date.now() < end;) {
    const row = (await snapshot(page)).sessions.find((s) => s.session.id === sessionId);

    quiet = row !== undefined && ["idle", "dormant"].includes(row.session.state) ? quiet + 1 : 0;

    if (quiet >= 2) return;
    await sleep(1_500);
  }

  throw new Error(`${sessionId} did not settle`);
};

const appearance = async (page: Page, theme: string) => {
  await page.evaluate(
    `Promise.all([window.polaris.request("settings.setTheme", { theme: "${theme}" }), window.polaris.request("settings.setDensity", { density: "calm" })])`
  );
  await page.locator(`html[data-theme="${theme}"]`).waitFor({ state: "attached" });
  await page.waitForTimeout(500);
};

const shoot = async (page: Page, name: string) => {
  for (const theme of ["light", "dark"]) {
    await appearance(page, theme);
    const path = join(out, `${name}-${theme}.png`);

    await page.screenshot({ path });
    console.log(`navigator: ${path}`);
  }
};

/** The inbox's text, or "" when the Needs You badge isn't shown (nothing needs you). */
const needsYouText = async (page: Page) => {
  const trigger = page.getByTestId("needs-you-trigger");

  if ((await trigger.count()) === 0) return "";
  await trigger.first().click();
  const inbox = page.getByTestId("needs-you-inbox").first();

  await inbox.waitFor({ timeout: 10_000 });

  return (await inbox.textContent()) ?? "";
};

const closeInbox = (page: Page) => page.keyboard.press("Escape");

const navigatorRow = (page: Page, navigator: string) =>
  page.locator(`[data-testid="navigator-group"][data-navigator="${navigator}"]`);

interface Ids {
  readonly workspaceId: string;
  readonly navigator: string;
  readonly lead: string;
  readonly worker: string;
}

/** The workspace, the Navigator's bench session, and the toggle on, all through commands. */
const setUp = async (page: Page) => {
  await dispatch(page, C.RegisterWorkspace.make({ path: repo, name: "importer" }));

  let workspaceId: string | undefined;

  for (let i = 0; i < 50 && workspaceId === undefined; i++) {
    workspaceId = (await snapshot(page)).workspaces.find((w) => w.path === repo)?.id;

    if (workspaceId === undefined) await sleep(200);
  }

  assert.ok(workspaceId, "the workspace did not register");

  await page.evaluate(
    `window.__nav.request("constellation.defaults.set", { hostKey: "local", settings: ${json(P.ConstellationSettings, P.ConstellationSettings.make({ navigator: true }))} })`
  );
  const navigator = crypto.randomUUID();

  await dispatch(
    page,
    C.StartSession.make({
      sessionId: P.SessionId.make(navigator),
      workspaceId: P.WorkspaceId.make(workspaceId),
      harness: "claude",
      placement: P.SessionPlacement.cases.InPlace.make({}),
      permissionMode: "auto",
      model: null,
      effort: null,
      prompt: 'bench:{"items":1,"deltasPerItem":1,"deltaIntervalMs":1}',
      attachments: [],
    })
  );
  await dispatch(
    page,
    C.RenameSession.make({ sessionId: P.SessionId.make(navigator), title: "Ship the importer" })
  );
  await settled(page, navigator);

  return { workspaceId, navigator };
};

/** Plan start from the Navigator's session; the Daemon makes the Lead. */
const start = async (page: Page, workspaceId: string, navigator: string) => {
  await toolOk(
    page,
    navigator,
    "plan",
    JSON.stringify({ start: { name: "Importer", workspaceId }, operations: [] })
  );

  // The Lead is the session the Navigator started (its Starter), not the Navigator itself.
  for (let i = 0; i < 120; i++) {
    const lead = (await snapshot(page)).sessions.find((s) => s.starter?.sessionId === navigator);

    if (lead !== undefined) return lead.session.id;
    await sleep(250);
  }

  const seen = (await snapshot(page)).sessions.map(
    (s) => `${s.session.title} ${JSON.stringify(s.starter)}`
  );

  throw new Error(`plan start made no Lead under the Navigator: ${seen.join("; ")}`);
};

/** The Lead plans and dispatches T1; returns the Worker's session. */
const dispatchWorker = async (page: Page, lead: string, hostId: string) => {
  await settled(page, lead);

  const task = new P.TaskDefinition({
    id: P.TaskId.make("T1"),
    title: "CSV parser",
    kind: "task",
    brief: "Parse the CSV upload.",
  });

  await toolOk(
    page,
    lead,
    "plan",
    json(PlanInput, { operations: [P.PlanOperation.cases.Add.make({ task })] })
  );
  await settled(page, lead);
  const before = new Set((await snapshot(page)).sessions.map((s) => s.session.id));

  await toolOk(
    page,
    lead,
    "dispatch",
    JSON.stringify({ tasks: [{ taskId: "T1", worker: { host: hostId } }] })
  );

  for (let i = 0; i < 60; i++) {
    const worker = (await snapshot(page)).sessions.find((s) => !before.has(s.session.id));

    if (worker !== undefined) return worker.session.id;
    await sleep(500);
  }

  throw new Error("no worker session after dispatch");
};

const phaseOne = async (page: Page, hostId: string): Promise<Ids> => {
  const { workspaceId, navigator } = await setUp(page);
  const lead = await start(page, workspaceId, navigator);

  await check("1. the Lead is a new session nested under the Navigator", async () => {
    const group = navigatorRow(page, navigator);

    await group
      .locator(`[data-testid="navigator-lead"] [data-testid="lead-group"][data-lead="${lead}"]`)
      .waitFor({ timeout: 30_000 });
    const text = (await group.textContent()) ?? "";

    assert.match(text, /Navigator · Importer/, "the Navigator row doesn't carry the constellation");
  });
  await shoot(page, "1-sidebar-nested");

  const worker = await dispatchWorker(page, lead, hostId);

  await settled(page, worker, 90_000);

  const question = new P.ConstellationQuestion({
    id: "q1",
    to: "user",
    text: QUESTION,
    blocking: false,
  });

  await toolOk(page, worker, "ask", json(AskInput, { question }));
  await page.waitForTimeout(3_000);
  await check("2a. a question routed to the Navigator is not in Needs You", async () => {
    const text = await needsYouText(page);

    assert.ok(!text.includes(QUESTION), `Needs You shows the held question: ${text}`);
  });
  await closeInbox(page);
  await shoot(page, "2a-question-held");
  // Let the Watch Turns the Lead's Turns and the question opened finish before the restart.
  await page.waitForTimeout(4_000);
  await settled(page, lead);
  await settled(page, navigator);

  return { workspaceId, navigator, lead, worker };
};

/** The Navigator's Harness reopened after the restart, so it lists the Navigator's tools. */
const escalation = async (page: Page, ids: Ids) => {
  await page.getByTestId("navigator-group").first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(3_000);
  await check("2a. the held question stays out of Needs You after a Daemon restart", async () => {
    const text = await needsYouText(page);

    assert.ok(!text.includes(QUESTION), `Needs You shows the held question: ${text}`);
  });
  await closeInbox(page);
  await settled(page, ids.navigator);
  await toolOk(page, ids.navigator, "escalate", JSON.stringify({ task: "T1", questionId: "q1" }));
  await check("2b. after escalation the question is in Needs You", async () => {
    for (let i = 0; i < 20; i++) {
      if ((await needsYouText(page)).includes(QUESTION)) return;
      await closeInbox(page);
      await sleep(500);
    }

    throw new Error("the escalated question never reached Needs You");
  });
  await shoot(page, "2b-question-escalated");
  await closeInbox(page);
};

const openSession = async (page: Page, sessionId: string) => {
  await page
    .locator(`[data-testid="navigator-group"][data-navigator="${sessionId}"] [data-slot="row"]`)
    .first()
    .click({ timeout: 30_000 });
  await page.waitForTimeout(1_000);
};

const phaseTwo = async (page: Page, ids: Ids) => {
  await escalation(page, ids);
  await openSession(page, ids.navigator);
  await check("3a. Watch Turns fold into one disclosure with the update inline", async () => {
    await page.getByTestId("watch-run").first().waitFor({ timeout: 30_000 });
    const labels = await page.getByTestId("watch-run").allTextContents();

    console.log(`navigator: watch runs ${JSON.stringify(labels)}`);
    assert.ok(
      labels.some((l) => /^Checked the lead · \d+ times$/.test(l.trim())),
      "no run reads “Checked the lead · N times”"
    );
    await page.getByText(UPDATE).first().waitFor({ timeout: 10_000 });
    assert.equal(
      await page.getByText("nothing the user must decide yet").count(),
      0,
      "a folded Watch Turn's own reply shows"
    );
  });
  await page.getByText(UPDATE).first().scrollIntoViewIfNeeded();
  await shoot(page, "3a-watch-folded");

  await page.evaluate(
    `window.__nav.request("settings.setSessions", { patch: { developerMode: true } })`
  );
  await check("3b. Developer Mode shows Watch Turns in full", async () => {
    await page.getByTestId("watch-run").first().waitFor({ state: "detached", timeout: 10_000 });
    await page.getByText("nothing the user must decide yet").first().waitFor({ timeout: 10_000 });
  });
  await shoot(page, "3b-watch-developer");
  await page.evaluate(
    `window.__nav.request("settings.setSessions", { patch: { developerMode: false } })`
  );

  await settled(page, ids.navigator);

  const decision = {
    kind: "decision",
    text: DECISION,
    options: [{ label: "Behind a flag" }, { label: "Wait" }],
  };

  await tool(page, ids.navigator, "message_user", JSON.stringify(decision), false);
  await check("4. a message_user decision puts the Navigator in Needs You", async () => {
    await navigatorRow(page, ids.navigator)
      .locator('[data-slot="row"][data-state="needs-you"]')
      .first()
      .waitFor({ timeout: 30_000 });

    for (let i = 0; i < 20; i++) {
      if ((await needsYouText(page)).includes(DECISION)) return;
      await closeInbox(page);
      await sleep(500);
    }

    throw new Error("the decision never reached Needs You");
  });
  await shoot(page, "4-decision-needs-you");
  await closeInbox(page);
};

let daemon: TestDaemon | null = null;

let app: ElectronApplication | null = null;

try {
  daemon = await startDaemon({ home, benchHarness: true });
  const hostId = readFileSync(join(home, "host-id"), "utf8").trim();

  app = await launch(daemon);
  const ids = await phaseOne(await ready(app), hostId);

  await app.close();
  app = null;
  await daemon.stop();
  daemon = null;

  const seeded = spawnSync(
    "bun",
    [
      join(REPO_ROOT, "apps/daemon/src/constellation/navigator/navigator.uiFixture.ts"),
      home,
      ids.navigator,
      UPDATE,
    ],
    { cwd: REPO_ROOT, encoding: "utf8" }
  );

  if (seeded.status !== 0) throw new Error(`seeding failed: ${seeded.stderr}`);
  console.log(`navigator: ${seeded.stdout.trim()}`);

  daemon = await startDaemon({ home, benchHarness: true });
  app = await launch(daemon);
  await phaseTwo(await ready(app), ids);
} catch (error) {
  failures.push(`run: ${error instanceof Error ? error.message : String(error)}`);
  console.log(`navigator: FAIL ${failures.at(-1)}`);
} finally {
  await app?.close();
  await daemon?.stop();
  rmSync(root, { recursive: true, force: true });
}

console.log(`navigator: ${passes.length} passed, ${failures.length} failed`);

if (failures.length > 0) process.exit(1);
