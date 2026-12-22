/**
 * Cursor CLI on the ACP driver, against the fake agent answering with what `cursor-agent acp`
 * 2026.12.01 sent (`testing/cursor.ts`). The real CLI runs in `cursor.e2e.slow.test.ts`.
 */
import { afterEach, expect, test } from "bun:test";
import {
  ApprovalDecision,
  type PermissionMode,
  SessionId,
  TurnId,
  TurnItem,
} from "@polaris/protocol";
import { Effect, Exit, Scope } from "effect";
import { join } from "node:path";
import { DesktopMcp } from "../desktop/service.ts";
import { HarnessEvent } from "../HarnessDriver.ts";
import { makeAcpDriver } from "./AcpDriver.ts";
import { CURSOR } from "./harnesses.ts";
import {
  CURSOR_INITIALIZE,
  CURSOR_PERMISSION_OPTIONS,
  CURSOR_SESSION,
  CURSOR_SHELL_PERMISSION,
  cursorMcpPermission,
  cursorMcpUpdate,
  cursorTodoSteps,
  cursorTodosRequest,
} from "./testing/cursor.ts";
import type * as P from "./protocol.ts";
import type { Scenario } from "./testing/fakeAgent.ts";
import { collect, fakeBinary } from "./testing/harness.ts";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A `polaris_desktop` server, so the session is handed that one and no `polaris`. */
const desktop = DesktopMcp.of({
  forSession: () =>
    Effect.succeed({
      tools: [],
      instructions: "",
      callSeconds: 60,
      url: Effect.succeed("http://127.0.0.1:9/desktop"),
    }),
  bindRequests: () => Effect.void,
});

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

const openCursor = async (scenario: Scenario, permissionMode: PermissionMode) => {
  const fake = fakeBinary({ initialize: CURSOR_INITIALIZE, setup: CURSOR_SESSION, ...scenario });
  const scope = Effect.runSync(Scope.make());
  const sessionScope = Effect.runSync(Scope.make());

  cleanups.push(async () => {
    await Effect.runPromise(Scope.close(sessionScope, Exit.void));
    await Effect.runPromise(Scope.close(scope, Exit.void));
    fake.remove();
  });

  const driver = await run(
    Scope.provide(
      makeAcpDriver({
        harness: CURSOR,
        binaryPath: () => fake.binary,
        listCwd: fake.dir,
        bridgeDir: join(fake.dir, "bridge"),
        desktop,
        browser: { forSession: () => Effect.succeed({ command: "browser", args: [], env: {} }) },
      }),
      scope
    )
  );

  const session = await run(
    Scope.provide(
      driver.open({
        sessionId: SessionId.make("s-1"),
        cwd: fake.dir,
        permissionMode,
        model: null,
        effort: null,
        resumeCursor: null,
      }),
      sessionScope
    )
  );

  return { fake, driver, session, ...collect(session) };
};

const modeSets = (fake: ReturnType<typeof fakeBinary>) =>
  fake
    .received()
    .filter((m) => m.method === "session/set_config_option" && m.params?.configId === "mode")
    .map((m) => m.params?.value);

const SUPERVISED_REFUSAL =
  "Cursor CLI applies edits without asking: pick auto-edits, auto, full access or plan.";

test("auto-edits, auto and full access run Cursor CLI's agent mode; plan selects plan", async () => {
  const { fake, session } = await openCursor({}, "plan");

  await run(session.setPermissionMode("auto-edits"));
  await run(session.setPermissionMode("plan"));
  await run(session.setPermissionMode("full-access"));

  expect(modeSets(fake)).toEqual(["plan", "agent", "plan", "agent"]);
});

test("supervised is refused, since Cursor CLI applies edits without asking: at open, on a switch and up front", async () => {
  const { fake, driver, session } = await openCursor({}, "auto-edits");

  const switched = await run(Effect.flip(session.setPermissionMode("supervised")));
  expect(switched.message).toBe(SUPERVISED_REFUSAL);
  expect(modeSets(fake)).toEqual([]);

  const validated = await run(
    Effect.flip(
      driver.validatePermissionMode?.({
        cwd: fake.dir,
        model: null,
        permissionMode: "supervised",
      }) ?? Effect.void
    )
  );

  expect(validated.message).toBe(SUPERVISED_REFUSAL);
  expect(
    await run(
      driver.validatePermissionMode?.({ cwd: fake.dir, model: null, permissionMode: "auto" }) ??
        Effect.void
    )
  ).toBeUndefined();

  const opened = await run(
    Effect.flip(
      Effect.scoped(
        driver.open({
          sessionId: SessionId.make("s-2"),
          cwd: fake.dir,
          permissionMode: "supervised",
          model: null,
          effort: null,
          resumeCursor: null,
        })
      )
    )
  );

  expect(opened.message).toBe(SUPERVISED_REFUSAL);
  expect(fake.methods().filter((m) => m === "session/new")).toHaveLength(1);
});

test("a computer use call on the session's own server runs unasked; under auto-edits a server it wasn't handed and a shell command are asked", async () => {
  const permission = (toolCall: P.ToolCallFields) => ({
    permission: { toolCall, options: CURSOR_PERMISSION_OPTIONS },
  });

  const { fake, session, events, waitFor } = await openCursor(
    {
      prompts: [
        {
          steps: [
            permission(cursorMcpPermission("polaris_desktop", "click")),
            permission(cursorMcpPermission("polaris", "visualize")),
            permission(CURSOR_SHELL_PERMISSION),
          ],
        },
      ],
    },
    "auto-edits"
  );

  await run(
    session.sendTurn({
      turnId: TurnId.make("t-1"),
      prompt: "hi",
      attachments: [],
      model: null,
      effort: null,
    })
  );

  for (const count of [1, 2]) {
    const asked = await waitFor("ApprovalRequested", count);

    if (!HarnessEvent.$is("ApprovalRequested")(asked)) throw new Error("unreachable");
    await run(session.respond(asked.requestId, ApprovalDecision.cases.Deny.make({ reason: null })));
  }

  await waitFor("TurnEnded");

  expect(events.filter(HarnessEvent.$is("ApprovalRequested"))).toMatchObject([
    { title: "polaris-visualize: visualize", kind: "tool" },
    { title: "`echo hi`", kind: "command" },
  ]);
  expect(fake.received().flatMap((m) => (m.result === undefined ? [] : [m.result]))).toEqual([
    { outcome: { outcome: "selected", optionId: "allow-once" } },
    { outcome: { outcome: "selected", optionId: "reject-once" } },
    { outcome: { outcome: "selected", optionId: "reject-once" } },
  ]);
});

test("Cursor updates the Turn's Plan and merges the session's to-dos by ID without tool rows", async () => {
  const scan = { id: "scan", content: "Scan the workspace", status: "pending" };
  const build = { id: "build", content: "Build", status: "in_progress" };
  const verify = { id: "verify", content: "Verify", status: "pending" };

  const { fake, session, events, waitFor } = await openCursor(
    {
      prompts: [
        { steps: cursorTodoSteps("first", [scan, build], false) },
        {
          steps: [
            cursorTodosRequest("never-announced", [verify], false),
            cursorTodosRequest("first", [verify], false),
            ...cursorTodoSteps(
              "second",
              [{ ...scan, content: "Scanned", status: "completed" }, verify],
              true
            ),
            ...cursorTodoSteps("third", [{ ...build, status: "cancelled" }], true),
          ],
        },
        { steps: cursorTodoSteps("fourth", [build], false) },
      ],
    },
    "auto-edits"
  );

  for (const count of [1, 2, 3]) {
    await run(
      session.sendTurn({
        turnId: TurnId.make(`t-${count}`),
        prompt: "hi",
        attachments: [],
        model: null,
        effort: null,
      })
    );
    await waitFor("TurnEnded", count);
  }

  const items = events.flatMap((event) =>
    HarnessEvent.$is("ItemUpdated")(event) || HarnessEvent.$is("ItemCompleted")(event)
      ? [{ event: event._tag, item: event.item }]
      : []
  );

  const scanning = { text: "Scan the workspace", status: "pending", detail: null } as const;
  const scanned = { text: "Scanned", status: "completed", detail: null } as const;
  const building = { text: "Build", status: "in-progress", detail: null } as const;
  const verifying = { text: "Verify", status: "pending", detail: null } as const;

  const first = TurnItem.cases.Plan.make({
    id: "t-1:plan",
    steps: [scanning, building],
    explanation: null,
  });

  const merged = TurnItem.cases.Plan.make({
    id: "t-2:plan",
    steps: [scanned, building, verifying],
    explanation: null,
  });

  const cancelled = TurnItem.cases.Plan.make({
    id: "t-2:plan",
    steps: [scanned, verifying],
    explanation: null,
  });

  const replaced = TurnItem.cases.Plan.make({
    id: "t-3:plan",
    steps: [building],
    explanation: null,
  });

  expect(items).toEqual([
    { event: "ItemUpdated", item: first },
    { event: "ItemCompleted", item: first },
    { event: "ItemUpdated", item: merged },
    { event: "ItemUpdated", item: cancelled },
    { event: "ItemCompleted", item: cancelled },
    { event: "ItemUpdated", item: replaced },
    { event: "ItemCompleted", item: replaced },
  ]);
  expect(
    fake
      .received()
      .filter((frame) => Number(frame.id) >= 1000)
      .map((frame) => frame.result)
  ).toEqual([{}, {}, {}, {}, {}, {}]);
}, 20_000);

test("Cursor CLI's Models come from its model config option; it has no effort option", async () => {
  const { driver } = await openCursor({}, "auto-edits");
  const models = await run(driver.listModels ?? Effect.succeed([]));

  expect(models.map((m) => [m.id, m.name])).toEqual([
    ["auto-smart[optimize_for=balanced]", "Auto Balance"],
    ["composer-2.5[fast=true]", "composer-2.5"],
    ["claude-sonnet-4-6[thinking=true,context=200k,effort=medium]", "claude-sonnet-4-6"],
  ]);
  expect(models.every((m) => m.efforts.length === 0)).toBe(true);
});

test("Cursor remembers only the named inner Browser tool and never allows the gateway permanently", async () => {
  const steps = ["search", "open", "open", "click"].flatMap((tool, index) => {
    const outer = tool === "search" ? "search" : "call";
    const toolCallId = `call-${index}`;
    const update = cursorMcpUpdate("polaris_browser", outer);

    return [
      {
        update: {
          sessionUpdate: "tool_call",
          ...update,
          toolCallId,
          kind: "other",
          rawInput: { ...update.rawInput, args: { calls: [{ tool: `polaris_browser.${tool}` }] } },
        },
      },
      {
        permission: {
          toolCall: { ...cursorMcpPermission("polaris_browser", outer), toolCallId },
          options: CURSOR_PERMISSION_OPTIONS,
        },
      },
    ];
  });

  const { fake, session, waitFor, events } = await openCursor(
    { prompts: [{ steps }] },
    "auto-edits"
  );

  await run(
    session.sendTurn({
      turnId: TurnId.make("t"),
      prompt: "browse",
      attachments: [],
      model: null,
      effort: null,
    })
  );

  for (const [index, tool] of ["open", "click"].entries()) {
    const ask = await waitFor("ApprovalRequested", index + 1);

    if (!HarnessEvent.$is("ApprovalRequested")(ask)) throw new Error("missing approval");
    expect(ask.title).toBe(`polaris_browser.${tool}`);
    await run(
      session.respond(ask.requestId, ApprovalDecision.cases.Allow.make({ remember: true }))
    );
  }

  await waitFor("TurnEnded");
  expect(events.filter(HarnessEvent.$is("ApprovalRequested"))).toHaveLength(2);
  expect(fake.received().flatMap((m) => (m.result === undefined ? [] : [m.result]))).toEqual(
    Array.from({ length: 4 }, () => ({ outcome: { outcome: "selected", optionId: "allow-once" } }))
  );
}, 20_000);
