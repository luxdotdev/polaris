/** A command's row on Claude: where it started, and `BackgroundCommand` (Ctrl-B) moving it. */
import { expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { SessionId, TurnId, TurnItem } from "@polaris/protocol";
import { Effect, Exit, Scope } from "effect";
import { HarnessEvent } from "../HarnessDriver.ts";
import { unstamped } from "../itemClock.testing.ts";
import { makeClaudeDriver } from "./ClaudeDriver.ts";
import { assistant, collectEvents, FakeClaude, toolResult } from "./fakeClaude.ts";

const T1 = TurnId.make("turn-1");

const open = async () => {
  const fake = new FakeClaude();
  const driver = makeClaudeDriver({ query: fake.query, claudePath: () => "/opt/bin/claude" });
  const scope = Effect.runSync(Scope.make());

  const session = await Effect.runPromise(
    driver
      .open({
        sessionId: SessionId.make("session-1"),
        cwd: "/work/repo",
        permissionMode: "supervised",
        model: null,
        effort: null,
        resumeCursor: null,
      })
      .pipe(Scope.provide(scope))
  );

  const collector = collectEvents(session.events, { map: unstamped });
  await Effect.runPromise(
    session.sendTurn({ turnId: T1, prompt: "start it", attachments: [], model: null, effort: null })
  );

  return {
    fake,
    session,
    events: collector.events,
    until: collector.waitFor,
    close: async () => {
      await Effect.runPromise(Scope.close(scope, Exit.void));
      await collector.join();
    },
  };
};

test("a command moves to the background by its tool_use id, and its row ends in the background", async () => {
  const t = await open();
  t.fake.emit(
    assistant("m1", [{ type: "tool_use", id: "tu1", name: "Bash", input: { command: "bun dev" } }])
  );
  await t.until(() => t.events.some(HarnessEvent.$is("ItemUpdated")));
  const moved = await Effect.runPromise(t.session.backgroundCommand!("tu1"));

  // What Claude Code answers for the tool call once the user backgrounded it.
  t.fake.emit(
    toolResult("tu1", "Command was manually backgrounded by user with ID: b1.", {
      structured: {
        stdout: "ready on :3000",
        stderr: "",
        interrupted: false,
        backgroundTaskId: "b1",
        backgroundedByUser: true,
      },
    })
  );
  await t.until(() => t.events.some(HarnessEvent.$is("ItemCompleted")));

  expect(moved).toBe(true);
  expect(t.fake.backgrounded).toEqual(["tu1"]);
  expect(t.events.find(HarnessEvent.$is("ItemCompleted"))?.item).toEqual(
    TurnItem.cases.CommandExecution.make({
      id: "tu1",
      command: "bun dev",
      cwd: "/work/repo",
      realCwd: null,
      output: "ready on :3000",
      exitCode: null,
      status: "completed",
      backgroundTaskId: "b1",
    })
  );
  await t.close();
});

test("every foreground command moves without an id; none moving or a refusal comes back", async () => {
  const t = await open();
  const all = await Effect.runPromise(t.session.backgroundCommand!(null));
  t.fake.backgroundReply = false;
  const none = await Effect.runPromise(t.session.backgroundCommand!("tu9"));
  t.fake.backgroundReply = new Error("background tasks are disabled");
  const refused = await Effect.runPromiseExit(t.session.backgroundCommand!(null));

  expect(t.fake.backgrounded).toEqual([undefined, "tu9", undefined]);
  expect([all, none]).toEqual([true, false]);
  expect(JSON.stringify(refused)).toContain("Could not move the command to the background");
  await t.close();
});

test("a command's row says where the shell was as it started, whatever its hook's order", async () => {
  const t = await open();
  const shellIn = realpathSync.native(tmpdir());

  const runHooks = async (id: string) => {
    const input = {
      hook_event_name: "PreToolUse" as const,
      session_id: "cs-1",
      transcript_path: "/t.jsonl",
      cwd: shellIn,
      tool_name: "Bash",
      tool_input: { command: "ls" },
      tool_use_id: id,
    };

    for (const { matcher, hooks } of t.fake.options?.hooks?.PreToolUse ?? [])
      if (matcher === "Bash")
        for (const hook of hooks) await hook(input, id, { signal: new AbortController().signal });
  };

  const call = (id: string) =>
    t.fake.emit(assistant(id, [{ type: "tool_use", id, name: "Bash", input: { command: "ls" } }]));

  const rows = () =>
    t.events
      .filter(HarnessEvent.$is("ItemUpdated"))
      .flatMap(({ item }) =>
        TurnItem.guards.CommandExecution(item) ? [[item.id, item.cwd, item.realCwd]] : []
      );

  call("after");
  await t.until(() => rows().length === 1);
  await runHooks("after");
  await runHooks("before");
  call("before");
  await t.until(() => rows().length === 3);

  expect(rows()).toEqual([
    ["after", "/work/repo", null],
    ["after", shellIn, shellIn],
    ["before", shellIn, shellIn],
  ]);
  await t.close();
});
