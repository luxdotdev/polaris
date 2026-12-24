import { expect, test } from "bun:test";
import {
  Attempt,
  Constellation,
  ConstellationCommand,
  ConstellationFinding,
  ConstellationResult,
  CheckReceipt,
  HostId,
  ToolCallReference,
  TurnId,
  ConstellationRejected,
  ExitCondition,
  LoopAction,
  PlanOperation,
  ReviewAction,
  SetConstellationStateAction,
  TaskDefinition,
  TaskId,
  WorkspaceId,
} from "@polaris/protocol";
import { FriendlyAnswer, FriendlyReview } from "./inputs.ts";
import { Effect, Predicate, Schema, Struct } from "effect";
import { A, draft, planned } from "../../engine/constellation.testing.ts";
import { attachSessionTools, constellationTools } from "./index.ts";
import {
  SERVICE_TOOL_NAMES,
  WORKER_TOOL_NAMES,
  everyServiceSessions,
  fakeCommands,
  leadBinding,
  workerBinding,
} from "../testing.ts";
import { McpBinding } from "../binding.ts";
import { isForegroundStart } from "./subagent.ts";

const navigatorBinding = McpBinding.cases.Navigator.make({
  sessionId: leadBinding.sessionId,
  constellationId: leadBinding.constellationId,
  workspaceId: WorkspaceId.make("ws"),
});

const invoke = <A>(tools: ReturnType<typeof constellationTools>, name: string, input: A) => {
  const tool = tools.find((entry) => entry.name === name);

  if (!tool) throw new Error(`No ${name} tool`);

  return tool.call(
    Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(JSON.stringify(input))
  );
};

test("Data, Schedule, Trace, Profile and Exposure tools load only where their service runs (ENG-1238)", () => {
  const absent = fakeCommands().commands;
  const present = fakeCommands().commands;
  attachSessionTools(present, everyServiceSessions());

  const names = (commands: typeof absent) =>
    constellationTools(workerBinding, commands).map((tool) => tool.name);

  expect(names(absent).filter((name) => SERVICE_TOOL_NAMES.includes(name))).toEqual([]);
  expect(names(present).filter((name) => SERVICE_TOOL_NAMES.includes(name))).toEqual(
    SERVICE_TOOL_NAMES
  );
});

test("worker tools cannot forge role, Constellation, Attempt or operator authority", async () => {
  const fake = fakeCommands();
  const tools = constellationTools(workerBinding, fake.commands);
  expect(tools.map((tool) => tool.name)).toEqual(WORKER_TOOL_NAMES);

  for (const fields of [
    { role: "lead" },
    { attemptId: "other" },
    { constellationId: "other" },
    { authority: "may_decide_and_continue" },
  ]) {
    const result = await invoke(tools, "progress", { note: "forged", ...fields });
    expect(result.isError).toBe(true);
  }

  expect(fake.calls).toHaveLength(0);
  const result = await invoke(tools, "progress", { note: "Checks passed", completed: 1, total: 2 });
  expect(result.content[0]?.text).toEndWith(
    "Next: Continue the assignment; report the next useful milestone."
  );
  expect(fake.calls[0]?.binding).toEqual({ kind: "session", sessionId: workerBinding.sessionId });
  expect(fake.calls[0]?.command).toMatchObject({
    constellationId: workerBinding.constellationId,
    attemptId: workerBinding.attemptId,
  });
});

test("only a valid foreground start qualifies for the longer HTTP wait", () => {
  const start = [{ model: "gemini-4-neon", prompt: "Trace the callers" }];

  expect(isForegroundStart({ start, background: false, requestId: "retry" })).toBe(true);
  expect(isForegroundStart({ start })).toBe(false);
  expect(isForegroundStart({ start, background: true })).toBe(false);
  expect(isForegroundStart({ start: [], background: false })).toBe(false);
  expect(isForegroundStart({ start, background: false, stop: { to: "neon" } })).toBe(false);
  expect(
    isForegroundStart({ send: { to: "neon", message: "Keep working" }, background: false })
  ).toBe(false);
});

test("subagent validates each action and refuses if the Daemon runtime is not mounted", async () => {
  const fake = fakeCommands();
  const tools = constellationTools(workerBinding, fake.commands);
  const start = [{ model: "Gemini 4 Neon", prompt: "Trace the callers" }];
  const stop = { to: "neon" };

  for (const input of [{ start }, { send: { to: "neon", message: "Check tests" } }, { stop }]) {
    const result = await invoke(tools, "subagent", { ...input, requestId: "retry-key" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toBe(
      "E-SUBAGENT-NOT-IMPLEMENTED: The Polaris Subagent tool is not implemented yet.\nFix: Continue this Turn without a Polaris Subagent."
    );
  }

  for (const input of [{ start, stop }, { start: [] }, { stop, parentSessionId: "other" }]) {
    const result = await invoke(tools, "subagent", input);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/^E-INPUT:.*\nFix: /s);
  }

  expect(fake.calls).toHaveLength(0);
});

test("block binds the worker and validates nonempty reasons and Task ids", async () => {
  const fake = fakeCommands();
  const tools = constellationTools(workerBinding, fake.commands);
  expect((await invoke(tools, "block", { on: ["feed"], reason: "" })).isError).toBe(true);
  expect((await invoke(tools, "block", { on: [""], reason: "Wait" })).isError).toBe(true);
  expect(
    (await invoke(tools, "block", { on: [], reason: "Wait", attemptId: "other" })).isError
  ).toBe(true);
  expect(fake.calls).toHaveLength(0);
  await invoke(tools, "block", { on: ["feed"], reason: "Waiting for the feed" });
  expect(fake.calls[0]?.command._tag).toBe("WorkerBlock");
  expect(fake.calls[0]?.command).toMatchObject({
    constellationId: workerBinding.constellationId,
    attemptId: workerBinding.attemptId,
    on: ["feed"],
    reason: "Waiting for the feed",
  });
});

test("preloading does not add Lead tools to a session-only or Navigator binding", () => {
  const { commands } = fakeCommands();

  const sessionOnly = McpBinding.cases.Plain.make({
    sessionId: navigatorBinding.sessionId,
    constellationId: navigatorBinding.constellationId,
    workspaceId: navigatorBinding.workspaceId,
    sessionToolsOnly: true,
  });

  for (const binding of [sessionOnly, navigatorBinding]) {
    const names = constellationTools(binding, commands, undefined, { preloadLead: true }).map(
      (tool) => tool.name
    );

    expect(names).not.toContain("plan");
    expect(names).not.toContain("dispatch");
  }
});

test("Lead dispatch resolves Host, model and worker names; review requires revision", async () => {
  const fake = fakeCommands();
  const tools = constellationTools(leadBinding, fake.commands);
  await invoke(tools, "dispatch", {
    tasks: [
      { taskId: "A1", worker: { host: "devbox", selection: { harness: "codex", model: "Sol" } } },
      { taskId: "A2", worker: { session: "helper" } },
    ],
  });
  expect(fake.references).toEqual(["host:devbox", "model:Sol", "session:helper"]);
  expect(fake.calls[0]?.command).toMatchObject({
    tasks: [
      { taskId: "A1", worker: { hostId: "host-devbox", selection: { model: "model-Sol" } } },
      { taskId: "A2", worker: { sessionId: "session-helper" } },
    ],
  });
  expect(
    (
      await invoke(tools, "review", {
        task: "A1",
        action: ReviewAction.cases.Stop.make({ reason: "Stop" }),
      })
    ).isError
  ).toBe(true);
  await invoke(tools, "review", {
    task: "A1",
    revision: 7,
    action: ReviewAction.cases.Stop.make({ reason: "Stop" }),
  });
  expect(fake.calls[1]?.command).toMatchObject({ attemptId: "attempt-A1", revision: 7 });
});

test("Lead dispatch supplies a resolved default worker for all ready Tasks", async () => {
  const fake = fakeCommands();

  const result = await invoke(constellationTools(leadBinding, fake.commands), "dispatch", {
    defaultWorker: { host: "local" },
  });

  expect(result.isError).not.toBe(true);
  expect(fake.references).toEqual(["host:local"]);
  expect(fake.calls[0]?.command).toMatchObject({
    constellationId: leadBinding.constellationId,
    tasks: [],
    defaultWorker: { hostId: "host-local" },
  });
});

test("domain rejections retain every finding and current revision", async () => {
  const fake = fakeCommands();

  const findings = [
    new ConstellationFinding({
      code: "E-DEP-CYCLE",
      message: "Cycle",
      fix: "Remove a dependency.",
    }),
    new ConstellationFinding({ code: "E-REVISION", message: "Old revision", fix: "Read status." }),
  ];

  const commands = {
    ...fake.commands,
    command: () => Effect.fail(new ConstellationRejected({ findings, revision: 12, graph: null })),
  };

  const result = await invoke(constellationTools(workerBinding, commands), "progress", {
    note: "Ready",
  });

  expect(result.isError).toBe(true);
  expect(result.content[0]?.text).toContain("E-DEP-CYCLE");
  expect(result.content[0]?.text).toContain("E-REVISION");
  expect(result.content[0]?.text).toContain("Revision: 12");
  expect(result.structuredContent).toEqual({ findings, revision: 12, graph: null });
  // Each finding carries its own fix, so no generic Next line contradicts them (ENG-1236).
  expect(result.content[0]?.text).not.toContain("Next:");
});

test("a refusal with no graph behind it shows only its findings and fixes (ENG-1236)", async () => {
  const fake = fakeCommands();

  const wait = constellationTools(workerBinding, fake.commands).find(
    (tool) => tool.name === "wait_for_command"
  )!;

  const result = await wait.call({});

  expect(result.isError).toBe(true);
  expect(result.content[0]?.text).toBe(
    "E-NOT-READY: Waiting isn't connected\nFix: Continue without waiting."
  );
});

/** Every tool each fixture role is offered, with shared names kept distinct. */
const roleTools = () => {
  const fake = fakeCommands();
  attachSessionTools(fake.commands, everyServiceSessions());

  return [workerBinding, leadBinding, navigatorBinding].flatMap((binding) =>
    constellationTools(binding, fake.commands).map((tool) => ({ role: binding._tag, tool }))
  );
};

const everyTool = () => new Map(roleTools().map(({ tool }) => [tool.name, tool]));

const JsonObject = Schema.Record(Schema.String, Schema.Json);

const JsonArray = Schema.Array(Schema.Json);

/** Paths to object schemas that list properties yet leave other fields open. */
const openObjects = (schema: Schema.Json, path: string): ReadonlyArray<string> => {
  if (Schema.is(JsonArray)(schema))
    return schema.flatMap((item, i) => openObjects(item, `${path}[${i}]`));

  if (!Schema.is(JsonObject)(schema)) return [];

  // A verb switch lists only `verb`; each `oneOf` branch is closed on its own.
  const own =
    schema.properties !== undefined &&
    schema.oneOf === undefined &&
    schema.additionalProperties !== false
      ? [path]
      : [];

  return [
    ...own,
    ...Object.entries(schema).flatMap(([key, value]) => openObjects(value, `${path}.${key}`)),
  ];
};

test("each fixture role advertises closed input schemas, and progress decoding refuses an extra field (ENG-1236)", async () => {
  const tools = roleTools();
  const json = Schema.decodeUnknownSync(Schema.Json);

  const open = tools.flatMap(({ role, tool }) => [
    ...openObjects(json(tool.inputSchema), `${role}.${tool.name}`),
    ...openObjects(json(tool.sdkInputSchema ?? null), `${role}.${tool.name}(sdk)`),
  ]);

  expect(open).toEqual([]);

  const progress = tools.find(({ tool }) => tool.name === "progress")!.tool;
  const ready = { note: "Ready", completed: 1, total: 2 };
  expect((await progress.call(ready)).isError).not.toBe(true);
  const extra = await progress.call({ ...ready, priority: "high" });

  expect(extra.isError).toBe(true);
  expect(extra.content[0]?.text).toContain("priority");
});

test("the tools that only read are annotated read-only and closed-world (ENG-1236)", () => {
  const tools = everyTool();

  for (const name of [
    "status",
    "read_worker",
    "wait_for_command",
    "sessions",
    "search_history",
    "read_history",
    "logbook_read",
    "origins",
    "vulnerabilities",
    "schedules",
  ])
    expect([name, tools.get(name)?.annotations]).toEqual([
      name,
      { readOnlyHint: true, openWorldHint: false },
    ]);

  for (const name of ["claim", "session_control", "notify", "request_secret", "schedule"]) {
    expect(tools.has(name)).toBe(true);
    expect([name, tools.get(name)?.annotations?.readOnlyHint]).not.toEqual([name, true]);
  }
});

const flatClaim = {
  branch: "b",
  head: "abc1234",
  commits: ["abc1234"],
  receipts: [
    {
      label: "tests",
      hostId: "host",
      sessionId: workerBinding.sessionId,
      turnId: "t",
      itemId: "i",
    },
    { label: "smoke", text: "skipped: no simulator" },
  ],
  notDone: [],
  followups: [],
  questions: [{ id: "q1", to: "lead", text: "Which base?", blocking: false }],
  outsideArea: [],
  decisions: [],
  summary: "Done.",
};

test("claim takes its fields at the top level and flat receipts", async () => {
  const fake = fakeCommands();
  const { graph } = planned();

  const attempt = Attempt.make(
    Struct.assign(draft(A, "attempt-1", workerBinding.sessionId), {
      hostId: HostId.make("host"),
    })
  );

  const tools = constellationTools(workerBinding, {
    ...fake.commands,
    status: () =>
      Effect.succeed(
        new ConstellationResult({
          summary: "Outline.",
          next: "Continue.",
          revision: 1,
          sequence: null,
          constellation: Constellation.make(Struct.assign(graph, { attempts: [attempt] })),
        })
      ),
  });

  const result = await invoke(tools, "claim", flatClaim);

  expect(result.isError).not.toBe(true);
  const command = fake.calls[0]?.command;

  if (!Predicate.isTagged(command, "WorkerClaim")) throw new Error("No claim submitted");
  expect(command.claim.head).toBe("abc1234");
  expect(command.claim.questions[0]?.text).toBe("Which base?");
  expect(command.claim.receipts).toEqual([
    CheckReceipt.cases.Verified.make({
      label: "tests",
      item: ToolCallReference.make({
        hostId: HostId.make("host"),
        sessionId: workerBinding.sessionId,
        turnId: TurnId.make("t"),
        itemId: "i",
      }),
    }),
    CheckReceipt.cases.Reported.make({
      label: "smoke",
      text: "skipped: no simulator",
      command: null,
      exitCode: null,
    }),
  ]);
});

test("the retired nested claim shape is refused with the flat shape as its fix", async () => {
  const fake = fakeCommands();
  const tools = constellationTools(workerBinding, fake.commands);

  const result = await invoke(tools, "claim", {
    claim: { ...flatClaim, summary: "token sk-live-1234567890" },
  });

  expect(result.isError).toBe(true);
  expect(result.content[0]?.text).toContain("E-CLAIM-SHAPE");
  expect(result.content[0]?.text).toContain("{ label, command }");
  expect(result.content[0]?.text).not.toContain("sk-live-1234567890");
  expect(fake.calls).toEqual([]);
});

test("status emits JSON only when asked and every result ends in Next", async () => {
  const tools = constellationTools(workerBinding, fakeCommands().commands);
  const plain = await invoke(tools, "status", {});
  const json = await invoke(tools, "status", { json: true, graph: true });
  expect(plain.isError).not.toBe(true);
  expect(json.isError).not.toBe(true);
  expect(plain.content[0]?.text).toStartWith("Recorded.");
  expect(plain.content[0]?.text).not.toContain('"constellation"');
  expect(plain.content[0]?.text).toEndWith("Next: Review the Claim.");
  expect(json.content[0]?.text).toContain('"constellation"');
  expect(json.content[0]?.text).toEndWith("Next: Review the Claim.");
});

test("review shares friendly worker placement with dispatch and keeps merge-conflict base", async () => {
  const fake = fakeCommands();
  const tools = constellationTools(leadBinding, fake.commands);

  const result = await invoke(tools, "review", {
    task: "A1",
    revision: 3,
    action: FriendlyReview.cases.SendBack.make({
      reason: "Rebase the claimed head",
      mergeConflictBase: "new-base",
      worker: { host: "local", selection: { model: "Sol" } },
    }),
  });

  expect(result.isError).not.toBe(true);
  expect(result.content[0]?.text).toStartWith("Sent A1 back.\nRevision: 7\n");
  expect(fake.references).toEqual(["attempt:A1", "host:local", "model:Sol"]);
  expect(fake.calls[0]?.command).toMatchObject({
    attemptId: "attempt-A1",
    revision: 3,
    action: {
      worker: { hostId: "host-local", selection: { model: "model-Sol" } },
      mergeConflictBase: "new-base",
    },
  });
});

test("ambiguous placement and Lead approval arguments fail without submitting a command", async () => {
  const fake = fakeCommands();
  const tools = constellationTools(leadBinding, fake.commands);

  const result = await invoke(tools, "dispatch", {
    tasks: [{ taskId: "A1", worker: { session: "helper", host: "local" } }],
  });

  expect(result.isError).toBe(true);
  expect(result.structuredContent?.revision).toBe(7);
  expect(result.structuredContent?.findings?.[0]?.code).toBe("E-INPUT");
  expect(
    (
      await invoke(tools, "review", {
        task: "A1",
        revision: 1,
        action: ReviewAction.cases.Approve.make({}),
      })
    ).isError
  ).toBe(true);
  expect(fake.calls).toHaveLength(0);
});

test("answer resolves the short Task and handover resolves the requested model", async () => {
  const fake = fakeCommands();
  const tools = constellationTools(leadBinding, fake.commands);
  await invoke(tools, "answer", {
    action: FriendlyAnswer.cases.Question.make({ task: "A1", questionId: "q1", text: "Use main" }),
  });
  await invoke(tools, "set_state", {
    action: SetConstellationStateAction.cases.HandOver.make({
      summary: "Claims and Gate remain",
      interrupt: false,
      selection: { model: "Sol" },
    }),
  });
  expect(fake.references).toEqual(["attempt:A1", "model:Sol"]);
  expect(fake.calls[0]?.command).toMatchObject({
    action: { attemptId: "attempt-A1", questionId: "q1", text: "Use main" },
  });
  expect(fake.calls[1]?.command).toMatchObject({ action: { selection: { model: "model-Sol" } } });
});

test("retarget sends the Lead's branch and checkout for its own Constellation and answers where Accepts merge", async () => {
  const fake = fakeCommands();
  const tools = constellationTools(leadBinding, fake.commands);
  const result = await invoke(tools, "retarget", { branch: "feature" });

  expect(fake.calls[0]?.command).toEqual(
    ConstellationCommand.cases.Retarget.make({
      constellationId: leadBinding.constellationId,
      branch: "feature",
      checkout: null,
    })
  );
  expect(result.content[0]?.text).toStartWith("Retargeted. Accepts now merge into ");
  expect((await invoke(tools, "retarget", { branch: "feature", path: "/x" })).isError).toBe(true);
});

test("the Lead plans a Loop with plan and acts on it with loop, bound to its own Constellation", async () => {
  const fake = fakeCommands();
  const tools = constellationTools(leadBinding, fake.commands);
  const loop = { until: ExitCondition.cases.Command.make({ command: "bun run lint" }), cap: 3 };
  const raise = LoopAction.cases.RaiseCap.make({ cap: 5 });
  const F = TaskId.make("F");

  const add = (task: ConstructorParameters<typeof TaskDefinition>[0]) =>
    Schema.encodeSync(PlanOperation)(
      PlanOperation.cases.Add.make({ task: new TaskDefinition(task) })
    );

  await invoke(tools, "plan", {
    operations: [
      add({ id: F, title: "Lint until clean", brief: "Fix lint", kind: "task", loop }),
      add({ id: TaskId.make("F1"), title: "Fix lint", brief: "Fix lint", kind: "task", parent: F }),
    ],
  });
  await invoke(tools, "loop", { task: "F", action: raise });

  expect(fake.calls[0]?.command).toMatchObject({ operations: [{ task: { id: "F", loop } }, {}] });
  expect(fake.calls[1]?.command).toMatchObject({
    constellationId: leadBinding.constellationId,
    taskId: "F",
    action: raise,
  });
  expect(fake.calls[1]?.command._tag).toBe("Loop");

  // A cap below one Round and another Constellation's id never reach the decider.
  for (const input of [
    { task: "F", action: { ...raise, cap: 0 } },
    { task: "F", action: LoopAction.cases.End.make({}), constellationId: "other" },
  ])
    expect((await invoke(tools, "loop", input)).isError).toBe(true);
  expect(fake.calls).toHaveLength(2);
  expect(constellationTools(workerBinding, fake.commands).map((t) => t.name)).not.toContain("loop");
});

/** Top-level input fields with no description of their own. */
const undescribed = (tool: { readonly name: string; readonly inputSchema: unknown }) => {
  const Properties = Schema.Struct({
    properties: Schema.Record(
      Schema.String,
      Schema.Struct({ description: Schema.optionalKey(Schema.String) })
    ),
  });

  const schema = Schema.decodeUnknownSync(Properties)(tool.inputSchema);

  return Object.entries(schema.properties)
    .filter(([key, field]) => key !== "verb" && field.description === undefined)
    .map(([key]) => `${tool.name}.${key}`);
};

test("the session, Data, Traces and Profile tools describe each field (ENG-1236)", () => {
  const tools = everyTool();

  const names = [
    "read_worker",
    "wait_for_command",
    "notify",
    "request_secret",
    "message_user",
    "search_history",
    "read_history",
    "origins",
    "logbook_read",
    "logbook_note",
    "describe",
    "query",
    "execute",
    "send_request",
    "profile",
    "set_state",
    "traces",
    "trace",
    "span",
    "trace_stats",
    "trace_errors",
    "trace_capture",
    "trace_compare",
    "turn_compare",
    "schedules",
    "schedule",
  ];

  expect(names.flatMap((name) => undescribed(tools.get(name)!))).toEqual([]);
});

test("trace and span advertise the hex shape their ids decode with (ENG-1236)", () => {
  const tools = everyTool();

  const Ids = Schema.Struct({
    properties: Schema.Record(
      Schema.String,
      Schema.Struct({ pattern: Schema.optionalKey(Schema.String) })
    ),
  });

  const ids = Schema.decodeUnknownSync(Ids);
  const trace = ids(tools.get("trace")!.inputSchema).properties;
  const span = ids(tools.get("span")!.inputSchema).properties;

  expect([trace.id?.pattern, span.trace?.pattern, span.span?.pattern]).toEqual([
    "^[0-9a-f]{8,32}$",
    "^[0-9a-f]{8,32}$",
    "^[0-9a-f]{8,16}$",
  ]);
});

test("trace_capture says to act in parallel and asks nothing about the Harness (ENG-1238)", () => {
  const capture = everyTool().get("trace_capture")!;
  const schema = JSON.stringify(capture.inputSchema);

  expect(capture.description).toContain(
    "Call it in parallel with the command that triggers the action, or ask the user to act; actions after it returns are not captured."
  );
  expect(`${capture.description} ${schema}`).not.toContain("Codex");
});
