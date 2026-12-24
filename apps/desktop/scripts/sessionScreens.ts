#!/usr/bin/env node
/**
 * Screenshots of the session view on fixtures (`#preview/<scene>`), at the
 * artboards' 1440×900, in both themes and every density, for comparing with
 * Paper's `11U-0` and `VG-0`.
 *
 *   node scripts/sessionScreens.ts --out <dir> [--build] [--scenes session,new]
 *     [--size 1280x720] [--themes dark,midnight,light]
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { type Page } from "playwright-core";
import { scriptedElectron as electron, APP_DIR, electronBinary } from "./lib/electron.ts";
import { startDaemon } from "./lib/daemon.ts";
import { frameStats } from "./lib/sessionFlow.ts";

const args = process.argv.slice(2);

const option = (name: string) => {
  const at = args.indexOf(name);

  return at === -1 ? null : (args[at + 1] ?? null);
};

const out = option("--out");

if (out === null) throw new Error("--out <dir> is required");

if (args.includes("--build"))
  spawnSync("bun", [join(APP_DIR, "scripts/build.ts"), "--no-app"], { stdio: "inherit" });

const scenes = (
  option("--scenes") ?? "session,approval,question,interrupted,new,setup,picker,availability"
).split(",");

/** Scroll the long scene's conversation at 4000 px/s for 5 s and report frame intervals. */
const scrollFrames = `new Promise((resolve) => {
  const el = document.querySelector('[data-testid="conversation"]');
  el.scrollTop = 0;
  const times = [];
  const start = performance.now();
  const tick = (t) => {
    times.push(t);
    el.scrollTop = ((t - start) / 1000) * 4000;
    if (t - start < 5000) requestAnimationFrame(tick); else resolve({ times, height: el.scrollHeight });
  };
  requestAnimationFrame(tick);
})`;

const SHOT_SCENES = new Map([
  ["shared-checkout-open", "shared-checkout"],
  ["low-usage-expanded", "low-usage-context"],
  ["picker", "interrupted"],
  ["daybreak-on", "daybreak"],
  ["daybreak-off", "daybreak"],
  ["daybreak-denied-picker", "daybreak-denied"],
  ["daybreak-security", "daybreak"],
  ["schedule-daybreak-picker", "schedule-daybreak"],
  ["schedule-daybreak-older-picker", "schedule-daybreak-older"],
  ["settings-daybreak-reviewer", "schedule-daybreak"],
  ["settings-daybreak-replies", "schedule-daybreak"],
  ["availability", "new"],
  ["availability-setup", "setup"],
  ["new-cursor", "new"],
  ["viewer", "attachments"],
  ["commands", "interrupted"],
  ["new-commands", "new"],
  ["chip", "interrupted"],
  ["subagent-open", "subagents"],
  ["subagent-hover", "subagents"],
  ["subagent-tab", "subagents"],
  ["background-hover", "background"],
  ["background-row", "background"],
  ["background-open", "background"],
  ["context", "session"],
  ["image", "items"],
  ["tool-image", "items"],
  ["command-open", "items"],
  ["polaris-lead", "polaris"],
  ["polaris-worker", "polaris"],
  ["polaris-raw", "polaris"],
  ["polaris-notify", "polaris"],
  ["polaris-ids", "polaris"],
  ["polaris-vulnerabilities", "polaris"],
  ["windows-hover", "windows"],
  ["jump", "long"],
  ["recall", "steer"],
  ["recall-shared", "shared-recall"],
  ["subagent-list", "subagents"],
  ["subagent-chip", "subagents"],
  ["subagent-follow", "subagents"],
  ["subagent-stop", "subagents"],
  ["subagent-report", "subagents"],
  ["subagent-unable", "subagents-unstoppable"],
  ["recall-steer", "steer-recall"],
  ["recall-steer-gone", "steer-withdraw"],
  ["fan-out-plan", "fan-out"],
  ["constellation-menu", "fan-out"],
  ["todos-antigravity-open", "todos-antigravity"],
  ["todos-long-keys", "todos-long"],
  ["todos-long-escaped", "todos-long"],
  ["schedule-unset", "schedule-empty"],
  ["schedule-set", "schedule-empty"],
  ["schedule-popover", "schedule-empty"],
  ["schedule-unreadable", "schedule-empty"],
  ["schedule-list", "schedule"],
  ["schedule-editing", "schedule"],
  ["schedule-settings", "schedule"],
  ["schedule-host", "schedule"],
  ["scheduled-open", "scheduled"],
  ["scheduled-confirm", "scheduled"],
]);

/** The When popover with `words` typed, waiting for `shown` (the reading or the unreadable note). */
const typeWhen = (words: string, shown: string) => async (page: Page) => {
  if ((await page.getByTestId("when-popover").count()) === 0) {
    await page.getByTestId("when").click();
    await page.locator("#schedule-when").fill(words);
  }

  await page.getByTestId("when-popover").getByText(shown, { exact: false }).waitFor();
};

/** A preset set: the "Runs…" sentence reads "every weekday at 9:00". */
const setWeekdays = async (page: Page) => {
  if ((await page.getByTestId("when").textContent()) !== "every weekday at 9:00") {
    await page.getByTestId("when").click();
    await page.getByRole("button", { name: "Weekdays 9:00" }).click();
  }

  await page.getByTestId("when").getByText("every weekday at 9:00").waitFor();
};

/** A row clicked: it loads for editing, and the button reads Save. */
const editRow = async (page: Page) => {
  if ((await page.getByTestId("composer-send").textContent()) !== "Save")
    await page
      .getByTestId("schedule-row")
      .filter({ hasText: "Triage new issues" })
      .locator("button")
      .first()
      .click();
  await page.getByTestId("composer-send").getByText("Save").waitFor();
};

/** Settings → Sessions, scrolled to the Schedule times card beside Suggested replies. */
const timeReaderCard = async (page: Page) => {
  if ((await page.getByTestId("schedule-time-reader").count()) === 0) {
    await page.getByRole("button", { name: "Settings", exact: true }).first().click();
    await page.getByRole("button", { name: "Sessions", exact: true }).first().click();
  }

  await page.getByTestId("schedule-time-reader").scrollIntoViewIfNeeded();
};

/** Settings → Hosts → this Mac's page, scrolled to its Schedules card. */
const scheduleLimitCard = async (page: Page) => {
  if ((await page.getByTestId("schedule-limit-card").count()) === 0) {
    await page.getByRole("button", { name: "Settings", exact: true }).first().click();
    await page.getByRole("button", { name: "Hosts", exact: true }).first().click();
    await page.getByTestId("machine-studio").locator("button").first().click();
  }

  await page.getByTestId("schedule-limit-card").scrollIntoViewIfNeeded();
};

/** The scheduled row unfolded: one row each, with its cancel. */
const unfoldScheduled = async (page: Page) => {
  if ((await page.getByTestId("scheduled-turns").count()) === 0)
    await page.getByTestId("notice-more").click();
  await page.getByTestId("scheduled-turns").waitFor();
};

/** A repeating scheduled Turn's ×: it asks in place before deleting. */
const confirmScheduled = async (page: Page) => {
  await unfoldScheduled(page);

  if ((await page.getByTestId("schedule-delete-confirm").count()) === 0)
    await page.getByLabel(/Cancel the schedule “Weekdays/).click();
  await page.getByTestId("schedule-delete-confirm").waitFor();
};

/** ↑ in the empty composer takes back the newest waiting message (ENG-1134). */
const recallQueued = async (page: Page) => {
  const input = page.locator('[data-testid="composer-input"]:visible');

  if (((await input.textContent()) ?? "").trim() === "") {
    await input.click();
    await page.keyboard.press("ArrowUp");
  }

  await page.getByText("Editing a queued message", { exact: false }).first().waitFor();
};

/** ↓ in the empty composer: the Subagent list, ↓ again previews the second in Output (ENG-1137). */
const subagentList = async (page: Page) => {
  if ((await page.getByTestId("subagent-picker").count()) === 0) {
    await page.locator('[data-testid="composer-input"]:visible').click();
    await page.keyboard.press("ArrowDown");
    await page.getByTestId("subagent-picker").waitFor();
    await page.keyboard.press("ArrowDown");
  }

  await page.locator('[data-testid="subagent-tab-mode"]').waitFor();
};

/** A draft, then the Subagents chip: the same list, ↓ previews the second, the draft kept (ENG-1248). */
const subagentChip = async (page: Page) => {
  if ((await page.getByTestId("subagent-picker").count()) === 0) {
    const input = page.locator('[data-testid="composer-input"]:visible');

    await input.click();
    await page.keyboard.press("Meta+A");
    await page.keyboard.type("Check the fixtures once the reader is done");
    await page.getByTestId("composer-subagents-list").click();
    await page.getByTestId("subagent-picker").waitFor();
    await page.keyboard.press("ArrowDown");
  }

  await page.locator('[data-testid="subagent-tab-mode"]').waitFor();
};

/** ↓, ⇥ follow, ↵: the kept Subagent tab, following the newest running Subagent. */
const subagentFollow = async (page: Page) => {
  if ((await page.getByText("following", { exact: true }).count()) === 0) {
    await page.locator('[data-testid="composer-input"]:visible').click();
    await page.keyboard.press("ArrowDown");
    await page.getByTestId("subagent-picker").waitFor();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
  }

  await page.getByText("following", { exact: true }).waitFor();
};

/** A transcript card's Open or Report, by the card's status, opening Output's Subagent tab. */
const openCard = async (page: Page, status: "working" | "completed") => {
  if ((await page.getByTestId("subagent-pane").count()) === 0)
    await page
      .locator(`[data-testid="subagent"][data-status="${status}"] [data-testid="subagent-open"]`)
      .first()
      .click();
  await page.getByTestId("subagent-pane").waitFor();
};

/** The working Subagent's tab with Stop hovered: available, or unavailable with its reason. */
const subagentStop = (testId: string) => async (page: Page) => {
  await openCard(page, "working");
  await page.getByTestId("subagent-pane").getByTestId(testId).hover();
  await page.waitForTimeout(400);
};

/** ↑ on a steer still on its way (ENG-1136): taken in, labelled; withdrawn, its bubble gone. */
const recallSteer = async (page: Page) => {
  const input = page.locator('[data-testid="composer-input"]:visible');

  if (((await input.textContent()) ?? "").trim() === "") {
    await input.click();
    await page.keyboard.press("ArrowUp");
  }

  await input.getByText("And drop the hover shadow").waitFor();
  await page.waitForFunction(`!document.body.textContent.includes("Taking the steer back")`);
};

/** The quiet line over the diff, opened: the files that changed but aren't the session's. */
const openOtherChanges = async (page: Page) => {
  if ((await page.getByTestId("other-file").count()) === 0)
    await page.getByTestId("other-changes").getByRole("button").first().click();
  await page.getByTestId("other-file").first().waitFor();
};

/** The long scene scrolled up by the wheel: the jump-to-latest arrow shows over the composer. */
const scrollAway = async (page: Page) => {
  await page.getByTestId("conversation").hover();
  await page.mouse.wheel(0, -900);
  await page.locator('[data-testid="jump-to-latest"][data-shown="true"]').waitFor();
  await page.mouse.move(0, 0);
};

/** "This PC" just upgraded: the top bar's Host label hovered, showing the stop's note. */
const hoverUpgradedHost = async (page: Page) => {
  await page.locator('[data-host="local"]').first().hover();
  await page.getByTestId("upgrade-note").waitFor();
};

/** Paper 14's open rows: the Lead's calls, the worker's, and one call's raw input and reply. */
const POLARIS_OPEN = new Map([
  ["polaris-lead", ["p1", "p3", "p5", "p9", "p10"]],
  ["polaris-worker", ["w1"]],
  ["polaris-notify", ["w6", "w9", "w10"]],
  ["polaris-raw", ["p2"]],
  ["polaris-ids", ["f1", "f3", "f6"]],
  ["polaris-vulnerabilities", ["v1", "v3"]],
]);

const openPolaris = async (page: Page, scene: string) => {
  const ids = POLARIS_OPEN.get(scene) ?? [];

  const scroll = (by: number | null) =>
    page.evaluate(
      `(() => { const el = document.querySelector('[data-testid="conversation"]'); ${by === null ? "el.scrollTop = 0" : `el.scrollTop += ${by}`}; })()`
    );

  await scroll(null);

  // The list is virtualized: scroll down until each row is mounted.
  for (const id of ids) {
    const line = page.locator(`[data-testid="polaris-tool"][data-item="${id}"] > button`);

    // A row can unmount while the list settles; find it again and retry.
    for (let attempt = 0; attempt < 3; attempt++) {
      for (let step = 0; step < 40 && (await line.count()) === 0; step++) await scroll(240);

      const placed = await line
        .scrollIntoViewIfNeeded({ timeout: 2000 })
        .then(() => true)
        .catch(() => false);

      if (placed) break;
    }

    if ((await line.getAttribute("aria-expanded")) !== "true") await line.click();
  }

  const showRaw = page.getByTestId("polaris-tool-show-raw").filter({ hasText: "Show raw" });

  if (scene === "polaris-raw" && (await showRaw.count()) > 0) await showRaw.first().click();
  await page
    .locator(`[data-testid="polaris-tool"][data-item="${ids[0]}"]`)
    .scrollIntoViewIfNeeded();
  await page.mouse.move(0, 0);
  // The virtualized list re-measures opened rows over a few frames; shoot once it has settled.
  await page.waitForTimeout(1200);
};

/** The subagents scene's first run and Subagent, opened; or the working one's activity hovered. */
const openSubagent = async (page: Page, scene: string) => {
  if (scene === "subagent-hover") {
    await page.locator('[data-testid="subagent-activity"]').first().hover();

    return;
  }

  if (scene === "subagent-tab") {
    if ((await page.getByTestId("subagent-pane").count()) === 0)
      await page.locator('[data-testid="composer-moon"]:visible').first().click();
    await page.getByTestId("subagent-pane").waitFor();

    return;
  }

  for (const target of [
    '[data-testid="tool-run"] > button',
    '[data-testid="subagent-head"] button[aria-expanded]',
  ])
    if ((await page.locator(`${target}[aria-expanded="true"]`).count()) === 0)
      await page.locator(target).first().click();
  await page.getByTestId("subagent-transcript").first().waitFor();
};

/** The background scene's shots: a hover listing the tasks, or the reported Subagent opened. */
const openBackground = async (page: Page, scene: string) => {
  if (scene === "background-open") {
    const card = page
      .locator(
        '[data-testid="subagent"][data-status="completed"] [data-testid="subagent-head"] button[aria-expanded]'
      )
      .first();

    if ((await card.getAttribute("aria-expanded")) !== "true") await card.click();
    await page.getByTestId("subagent-transcript").first().waitFor();

    return;
  }

  const hover = scene === "background-hover";

  const target = page.locator(
    hover ? '[data-testid="waiting"] button' : '[data-session-row][aria-current="true"]'
  );

  // A theme or density change can swallow the open; leave and come back until it shows.
  for (let attempt = 0; attempt < 5; attempt++) {
    await page.mouse.move(0, 0);
    await page.waitForTimeout(300);
    await target.hover();

    const shown = await page
      .getByTestId(hover ? "waiting-card" : "background-tasks")
      .waitFor({ timeout: 2000 })
      .then(() => true)
      .catch(() => false);

    if (shown) return;
  }
};

const TRANSCRIPT_SHOTS = new Set(["image", "tool-image", "command-open", "context"]);

/** T-ITEMS' shots: an image a tool showed (in its row, or opened), a command opened whole, the context card. */
const openTranscriptShot = async (page: Page, scene: string) => {
  if (scene === "tool-image") {
    await page.getByTestId("tool-image").locator("img").waitFor();
    await page.getByTestId("tool-call").first().scrollIntoViewIfNeeded();
  } else if (scene === "image") {
    await page.getByTestId("image-link").first().click();
    await page.getByTestId("image-viewer").locator("img").waitFor();
  } else if (scene === "command-open") {
    const line = page.locator('[data-testid="command"] > button').first();

    if ((await line.getAttribute("aria-expanded")) !== "true") await line.click();
    await page.getByTestId("command-text").first().hover();
  } else {
    await page.mouse.move(0, 0);
    await page.getByTestId("session-context").click();
    await page.getByTestId("context-card").waitFor();
  }
};

/** The fan-out suggestion's "Plan constellation": `/constellation` lands in the draft (ENG-1138). */
const planFromFanOut = async (page: Page) => {
  if ((await page.locator(".composer-chip").count()) === 0)
    await page.getByTestId("fanout-plan").click();
  await page.locator(".composer-chip").first().waitFor();
};

/** `/con` in the composer: the menu offers `/constellation` (ENG-1138). */
const constellationMenu = async (page: Page) => {
  const input = page.locator('[data-testid="composer-input"]:visible');

  await input.click();
  await page.keyboard.press("Meta+A");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("/con");
  await page.getByTestId("command-menu").waitFor();
};

/** Shots opened by one step. */
/** The notice strip's "+n" opened: every notice behind the top one, in order. */
const expandNotices = async (page: Page) => {
  if ((await page.getByTestId("notice-more").getAttribute("aria-expanded")) !== "true")
    await page.getByTestId("notice-more").click();
  await page.getByTestId("notice-usage").waitFor();
};

/** The working line clicked: the agent's checklist above the composer (ENG-1373). */
const openTodos = async (page: Page) => {
  await page.getByTestId("todo-toggle").click();
  await page.getByTestId("todo-list").waitFor();
  await page.waitForTimeout(300);
};

/** ↵ on the working line, then PageDown to the checklist's last item, as a keyboard user would. */
const keyTodos = async (page: Page) => {
  await page.getByTestId("todo-toggle").focus();
  await page.keyboard.press("Enter");
  const list = page.getByTestId("todo-list");

  await list.waitFor();
  await page.waitForTimeout(300);

  for (let n = 0; n < 6; n += 1) await page.keyboard.press("PageDown");

  const at = await page.evaluate<{
    focused: boolean;
    scrollTop: number;
    end: number;
    viewport: number;
    content: number;
    ring: string;
  }>(`(() => {
    const el = document.querySelector('[data-testid="todo-list"]');
    const style = getComputedStyle(el);

    return {
      focused: el.contains(document.activeElement),
      ring: el.matches(":focus-visible") ? style.outlineStyle + " " + style.outlineWidth : "none",
      scrollTop: el.scrollTop,
      end: el.scrollHeight - el.clientHeight,
      viewport: el.clientHeight,
      content: el.scrollHeight,
    };
  })()`);

  if (!at.focused || at.ring !== "solid 2px" || at.end <= 0 || at.scrollTop < at.end)
    throw new Error(`checklist keyboard path: ${JSON.stringify(at)}`);
  console.log(`screens: checklist keyboard ${JSON.stringify(at)}`);
};

/** Escape from the checklist: it closes, focus is back on its line, and the Turn keeps running. */
const escapeTodos = async (page: Page) => {
  await keyTodos(page);
  await page.keyboard.press("Escape");
  await page.getByTestId("todo-list").waitFor({ state: "detached" });

  const back = await page
    .waitForFunction(
      `document.activeElement === document.querySelector('[data-testid="todo-toggle"]')`,
      undefined,
      { timeout: 2000 }
    )
    .then(
      () => true,
      () => false
    );

  const working = await page.getByTestId("notice-todo").getByText("Stop").isVisible();

  if (!back || !working)
    throw new Error(`checklist escape: focus back ${back}, working ${working}`);
  console.log("screens: checklist escape returns focus to its line; Stop still shown");
};

/** The Fork dialog on a session running with Daybreak, its picker open. */
const forkDaybreak = async (page: Page) => {
  await page
    .getByText("Reply with the single word: pong", { exact: true })
    .first()
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Fork…" }).click();
  await page.getByRole("dialog").getByTestId("model-picker").click();
  await page.getByTestId("daybreak-toggle").waitFor();
};

/** A Schedule from a saved retired Daybreak default: GPT-6-Sol, no Daybreak row, and the note. */
const scheduleDaybreak = async (page: Page) => {
  if ((await page.getByTestId("model-card").count()) === 0)
    await page.getByTestId("model-picker").first().click();
  await page.getByTestId("model-card").getByText("GPT-6-Luna", { exact: true }).waitFor();
};

/** Settings → `section`, with a Daybreak chip on its Model. */
const settingsDaybreak = (section: string) => async (page: Page) => {
  const chip = page.getByRole("combobox", { name: "Daybreak" }).first();

  if ((await chip.count()) === 0) {
    await page.getByRole("button", { name: "Settings", exact: true }).first().click();
    await page.getByRole("button", { name: section, exact: true }).first().click();
  }

  await chip.waitFor();
  await chip.scrollIntoViewIfNeeded();
};

const OPENERS = new Map<string, (page: Page) => Promise<void>>([
  ["shared-checkout-open", openOtherChanges],
  ["fork-daybreak", forkDaybreak],
  ["schedule-daybreak-picker", scheduleDaybreak],
  ["schedule-daybreak-older-picker", scheduleDaybreak],
  ["settings-daybreak-reviewer", settingsDaybreak("Reviewer")],
  ["settings-daybreak-replies", settingsDaybreak("Sessions")],
  ["todos-long-keys", keyTodos],
  ["todos-long-escaped", escapeTodos],
  ["todos-antigravity-open", openTodos],
  ["low-usage-expanded", expandNotices],
  ["jump", scrollAway],
  ["windows-hover", hoverUpgradedHost],
  ["recall", recallQueued],
  ["recall-shared", recallQueued],
  ["subagent-list", subagentList],
  ["subagent-chip", subagentChip],
  ["subagent-follow", subagentFollow],
  ["subagent-stop", subagentStop("subagent-stop")],
  ["subagent-report", (page) => openCard(page, "completed")],
  ["subagent-unable", subagentStop("subagent-stop-unable")],
  ["recall-steer", recallSteer],
  ["recall-steer-gone", recallSteer],
  ["fan-out-plan", planFromFanOut],
  ["constellation-menu", constellationMenu],
  ["schedule-set", setWeekdays],
  ["schedule-popover", typeWhen("every sunday at noon", "Sundays at 12:00")],
  ["schedule-unreadable", typeWhen("when the moon is full", "couldn't read that")],
  ["schedule-editing", editRow],
  ["schedule-settings", timeReaderCard],
  ["schedule-host", scheduleLimitCard],
  ["scheduled-open", unfoldScheduled],
  ["scheduled-confirm", confirmScheduled],
]);

/** Daybreak on GPT-6-Luna, none on GPT-6-Astra, or off with the Daemon's words. */
const openDaybreak = async (page: Page, scene: string) => {
  await page.getByTestId("model-picker").first().click();
  await page.getByTestId("daybreak-toggle").waitFor();

  if (scene === "daybreak-on") await page.getByTestId("daybreak-toggle").click();

  if (scene === "daybreak-off") await page.getByText("GPT-6-Astra", { exact: true }).click();

  if (scene === "daybreak-security") await page.getByRole("radio", { name: "Security" }).click();
};

/** Opens what a shot shows, again after each theme or density change closes it. */
const open = async (page: Page, scene: string) => {
  // Close what's open first; esc elsewhere would leave the new-session page.
  if ((await page.locator('[role="dialog"], [role="menu"]').count()) > 0) {
    await page.keyboard.press("Escape");
    await page.locator('[role="dialog"], [role="menu"]').first().waitFor({ state: "detached" });
  }

  if (scene === "picker") {
    await page.getByTestId("model-picker").first().click();
    await page.getByTestId("plan-limits").waitFor();
  } else if (scene.startsWith("daybreak-")) {
    await openDaybreak(page, scene);
  } else if (scene === "availability" || scene === "availability-setup") {
    await page.getByTestId("other-harnesses").first().click();
    await page.getByTestId("availability-sheet").waitFor();
  } else if (scene === "commands" || scene === "new-commands" || scene === "chip") {
    const input = page.locator('[data-testid="composer-input"]:visible');

    await input.click();
    await page.keyboard.press("Meta+A");
    await page.keyboard.press("Backspace");
    await page.keyboard.type(scene === "chip" ? "/simplify the parser, keep its API" : "/s");
    await (scene === "chip"
      ? page.locator(".composer-chip").first().waitFor()
      : page.getByTestId("command-menu").waitFor());
  } else if (OPENERS.has(scene)) {
    await OPENERS.get(scene)?.(page);
  } else if (scene.startsWith("subagent-")) {
    await openSubagent(page, scene);
  } else if (scene.startsWith("background-")) {
    await openBackground(page, scene);
  } else if (POLARIS_OPEN.has(scene)) {
    await openPolaris(page, scene);
  } else if (TRANSCRIPT_SHOTS.has(scene)) {
    await openTranscriptShot(page, scene);
  } else if (scene === "viewer") {
    await page.locator('[data-testid="sent-image"][data-state="ready"]').first().click();
    await page.getByTestId("attachment-viewer").locator("img").waitFor();
  }
};

const densities = (option("--densities") ?? "calm,balanced,compact").split(",");

/** "dark" keeps the dark the settings hold; "moonlit" and "midnight" choose it. */
const themes = (option("--themes") ?? "dark,light").split(",");

const [width = 1440, height = 900] = (option("--size") ?? "1440x900").split("x").map(Number);

const setTheme = (theme: string) =>
  theme === "moonlit" || theme === "midnight"
    ? `Promise.all([window.polaris.request("settings.setTheme", { theme: "dark" }), window.polaris.request("settings.setAppearance", { patch: { darkTheme: "${theme}" } })])`
    : `window.polaris.request("settings.setTheme", { theme: "${theme}" })`;

/** The open card's bottom edge: a popover must stay 12px clear of the window (rule/popover-fits-window). */
const cardBottom = `(() => { const card = document.querySelector('[data-slot="instrument-card"]'); return card === null ? null : Math.round(card.getBoundingClientRect().bottom); })()`;

/** Anything inside the card scrolled sideways (a focus scrolls even an overflow-hidden box), and what sticks out. */
const cardScroll = `(() => {
  const card = document.querySelector('[data-slot="instrument-card"]');
  if (card === null) return null;
  const edge = card.getBoundingClientRect();
  const scrolled = [card, ...card.querySelectorAll("*")]
    .filter((el) => el.scrollLeft > 0)
    .map((el) => (el.getAttribute("data-slot") ?? el.getAttribute("data-testid") ?? el.tagName) + " scrollLeft " + el.scrollLeft + " of " + (el.scrollWidth - el.clientWidth));
  const out = [...card.querySelectorAll("*")]
    .map((el) => ({ el, r: el.getBoundingClientRect() }))
    .filter(({ r }) => r.width > 0 && (r.right > edge.right + 0.5 || r.left < edge.left - 0.5))
    .slice(0, 6)
    .map(({ el, r }) => el.tagName + "." + String(el.className).slice(0, 80) + " [" + Math.round(r.left) + "," + Math.round(r.right) + "]");
  return { scrolled, out };
})()`;

const home = mkdtempSync(join(tmpdir(), "polaris-screens-"));

const daemon = await startDaemon({ home, benchHarness: true });

const app = await electron.launch({
  executablePath: electronBinary(),
  args: ["--use-mock-keychain", APP_DIR],
  env: {
    ...process.env,
    POLARIS_DESKTOP_LOCAL_SOCKET: daemon.socketPath,
    POLARIS_DESKTOP_BENCH_HARNESS: "1",
    POLARIS_DESKTOP_USER_DATA: join(home, "user-data"),
    POLARIS_DESKTOP_HIDDEN: "1",
  },
});

try {
  const page = await app.firstWindow();

  await page.setViewportSize({ width, height });
  mkdirSync(out, { recursive: true });

  if (args.includes("--frames")) {
    await page.evaluate(`location.hash = "#preview/long"; location.reload()`);
    await page.waitForLoadState("domcontentloaded");
    await page.getByTestId("session-panel").waitFor();
    await page.waitForTimeout(500);

    const { times, height } = await page.evaluate<{ times: ReadonlyArray<number>; height: number }>(
      scrollFrames
    );

    console.log(`screens: scroll frames ${JSON.stringify({ ...frameStats(times), height })}`);
  }

  for (const scene of scenes) {
    // Shots that open something: the chip's menu on the session, the availability sheet.
    const base = SHOT_SCENES.get(scene) ?? scene;

    await page.evaluate(`location.hash = "#preview/${base}"; location.reload()`);
    await page.waitForLoadState("domcontentloaded");
    const isNew = ["new", "new-docs", "new-docs-kept", "setup", "none-ready"].includes(base);

    const ready =
      base === "schedule" || base.startsWith("schedule-")
        ? "new-schedule"
        : base.startsWith("usage-")
          ? "plan-meter"
          : base === "no-host"
            ? "no-host-stage"
            : isNew
              ? "new-session"
              : "session-panel";

    await page.getByTestId(ready).first().waitFor();

    if (scene === "new-docs") {
      await page.getByText("From Polaris docs · Install Polaris", { exact: true }).waitFor();

      await page.getByTestId("composer-input").waitFor();

      const atEnd = await page.evaluate<boolean>(`(() => {
        const editor = document.querySelector('[contenteditable="true"]');
        const selection = window.getSelection();

        if (editor === null || selection?.focusNode == null) return false;
        const range = document.createRange();

        range.selectNodeContents(editor);
        range.setEnd(selection.focusNode, selection.focusOffset);

        return range.toString() === editor.textContent;
      })()`);

      if (!atEnd) throw new Error("docs prefill cursor is not at the end");
      console.log("screens: docs prefill source visible, cursor at end");
    }

    if (scene === "new-docs-kept") {
      await page
        .getByText("Kept your draft. Clear it to ask about Install Polaris.", { exact: true })
        .waitFor();
      const text = await page.getByTestId("composer-input").textContent();

      if (text !== "Review my changes before committing.")
        throw new Error("docs link changed the existing draft");
      console.log("screens: existing docs draft retained, conflict message visible");
    }

    // The setup scene's Codex needs sign-in: choose it to show its setup line.
    if (scene === "setup") await page.getByTestId("harness-codex").click();

    // Cursor CLI keeps no supervised: the composer starts on auto-edits, with its note.
    if (scene === "new-cursor") {
      await page.getByTestId("model-picker").first().click();

      // Cursor CLI may sit under More when the header can't fit its segment.
      if (!(await page.getByTestId("pick-harness-cursor").isVisible()))
        await page.getByTestId("more-harnesses").click();

      await page.getByTestId("pick-harness-cursor").click();
      await page.keyboard.press("Escape");
    }

    for (const density of densities) {
      for (const theme of themes) {
        await page.evaluate(
          `Promise.all([${setTheme(theme)}, window.polaris.request("settings.setDensity", { density: "${density}" })])`
        );
        const shown = theme === "light" ? "light" : "dark";

        const dark =
          theme === "moonlit" || theme === "midnight" ? `[data-theme-dark="${theme}"]` : "";

        await page
          .locator(`html[data-theme="${shown}"]${dark}[data-density="${density}"]`)
          .waitFor({
            state: "attached",
          });
        await page.waitForTimeout(400);
        await open(page, scene);
        await page.waitForTimeout(200);
        const path = join(out, `${scene}-${theme}-${density}.png`);

        await page.screenshot({ path });
        const bottom = await page.evaluate<number | null>(cardBottom);

        const sideways = await page.evaluate<{
          scrolled: ReadonlyArray<string>;
          out: ReadonlyArray<string>;
        } | null>(cardScroll);

        if (sideways !== null && sideways.scrolled.length > 0)
          throw new Error(`${scene}: the card is scrolled sideways: ${JSON.stringify(sideways)}`);

        console.log(
          `screens: ${path}${bottom === null ? "" : ` · card bottom ${bottom} of ${height}`}`
        );
      }
    }
  }
} finally {
  await app.close();
  await daemon.stop();
  rmSync(home, { recursive: true, force: true });
}
