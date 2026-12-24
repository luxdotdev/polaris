import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, test } from "bun:test";
import { ApprovalDecision, Attachment, AttachmentId, TurnItem } from "@polaris/protocol";
import {
  agentFor,
  failureStatus,
  formPrompt,
  formReply,
  modelRef,
  parseModelId,
  permissionPrompt,
  permissionReply,
  promptInput,
  rulesetFor,
  type ToolCall,
  toolItem,
} from "./mapping.ts";
import type { FormInfo, PermissionRequest, PermissionRuleset } from "./protocol.ts";

/** OpenCode's own rule evaluation: the last rule whose action matches wins (`*` matches all). */
const evaluate = (rules: PermissionRuleset, action: string) =>
  rules.findLast((rule) => rule.action === "*" || rule.action === action)?.effect;

const call = (name: string, rest: Partial<ToolCall> = {}): ToolCall => ({
  id: "call_1",
  name,
  input: {},
  metadata: {},
  status: "completed",
  output: null,
  ...rest,
});

const request = (
  action: string,
  resources: ReadonlyArray<string>,
  metadata = {}
): PermissionRequest => ({ id: "per_1", sessionID: "ses_1", action, resources, metadata });

describe("permission modes", () => {
  test.each([
    ["plan", { read: "allow", grep: "allow", edit: "ask", shell: "ask", question: "allow" }],
    [
      "supervised",
      { read: "allow", glob: "allow", edit: "ask", shell: "ask", external_directory: "ask" },
    ],
    ["auto-edits", { read: "allow", edit: "allow", shell: "ask", external_directory: "ask" }],
    ["auto", { read: "allow", edit: "allow", shell: "allow", external_directory: "ask" }],
    ["full-access", { read: "allow", edit: "allow", shell: "allow", external_directory: "allow" }],
  ] as const)("%s", (mode, expected) => {
    for (const [action, effect] of Object.entries(expected))
      expect(evaluate(rulesetFor(mode), action)).toBe(effect);
  });

  test("every ruleset opens with a `*` rule, so it overrides the agent's own rules beneath it", () => {
    for (const mode of ["plan", "supervised", "auto-edits", "auto", "full-access"] as const)
      expect(rulesetFor(mode)[0]).toMatchObject({ action: "*", resource: "*" });
  });

  test("plan mode runs OpenCode's plan agent, every other mode its build agent", () => {
    expect(agentFor("plan")).toBe("plan");
    expect(agentFor("supervised")).toBe("build");
    expect(agentFor("full-access")).toBe("build");
  });
});

describe("Models", () => {
  test("provider/model ids, with slashes in the model part", () => {
    expect(parseModelId("openai/gpt-5.5")).toEqual({ providerID: "openai", modelID: "gpt-5.5" });
    expect(parseModelId("openrouter/anthropic/claude-sonnet-5-5")).toEqual({
      providerID: "openrouter",
      modelID: "anthropic/claude-sonnet-5-5",
    });
    expect(parseModelId("gpt-5.5")).toBeNull();
    expect(parseModelId("/gpt")).toBeNull();
    expect(parseModelId("openai/")).toBeNull();
  });

  test("an effort is the Model ref's variant; none leaves OpenCode's default", () => {
    const model = { providerID: "openai", modelID: "gpt-5.5" };

    expect(modelRef(model, "high")).toEqual({
      providerID: "openai",
      id: "gpt-5.5",
      variant: "high",
    });
    expect(modelRef(model, null)).toEqual({ providerID: "openai", id: "gpt-5.5" });
  });
});

describe("tool calls", () => {
  test("shell: running, then completed with its output and exit code", () => {
    expect(
      toolItem(call("shell", { input: { command: "ls" }, status: "running" }), "/repo")
    ).toEqual(
      TurnItem.cases.CommandExecution.make({
        id: "call_1",
        command: "ls",
        cwd: "/repo",
        output: "",
        exitCode: null,
        status: "running",
      })
    );
    expect(
      toolItem(
        call("shell", {
          input: { command: "ls", workdir: "/repo/sub" },
          output: "a\nb\n",
          metadata: { exit: 2, status: "completed" },
        }),
        "/repo"
      )
    ).toMatchObject({ cwd: "/repo/sub", output: "a\nb\n", exitCode: 2, status: "completed" });
  });

  test("a rejected permission is declined, any other failure failed", () => {
    expect(failureStatus("permission.rejected")).toBe("declined");
    expect(failureStatus("tool.execution")).toBe("failed");
    expect(
      toolItem(call("shell", { status: failureStatus("tool.execution"), output: "boom" }), "/repo")
    ).toMatchObject({ status: "failed", output: "boom" });
  });

  test("edit and write become file changes: the result's files, else the path asked for", () => {
    expect(
      toolItem(call("edit", { input: { path: "/repo/a.ts" }, status: "running" }), "/repo")
    ).toEqual(
      TurnItem.cases.FileChange.make({
        id: "call_1",
        changes: [{ path: resolve("/repo/a.ts"), kind: "modify" }],
        status: "running",
      })
    );

    const written = call("write", {
      input: { path: "/repo/b.ts" },
      metadata: {
        files: [
          { file: "b.ts", status: "added", patch: "+x" },
          { file: "old/c.ts", status: "deleted" },
          { file: "d.ts", status: "modified" },
        ],
      },
    });

    expect(toolItem(written, "/repo")).toMatchObject({
      changes: [
        { path: resolve("/repo/b.ts"), kind: "add" },
        { path: resolve("/repo/old/c.ts"), kind: "delete" },
        { path: resolve("/repo/d.ts"), kind: "modify" },
      ],
    });
  });

  // `execute` runs code that calls MCP tools; it isn't a tool a Tool Run counts by kind.
  test.each([
    ["grep", "search"],
    ["read", "read"],
    ["webfetch", "fetch"],
    ["execute", "other"],
  ] as const)("%s is a tool call with its input, output and kind", (name, kind) => {
    const input = { pattern: "x" };

    expect(toolItem(call(name, { input, output: "found" }), "/repo")).toEqual(
      TurnItem.cases.ToolCall.make({
        id: "call_1",
        name,
        kind,
        input,
        output: "found",
        status: "completed",
      })
    );
  });
});

describe("approvals", () => {
  test("how permission requests are shown", () => {
    const call = { input: { command: "git push" }, directories: ["/repo"] };

    expect(permissionPrompt(request("shell", ["git push"]), call)).toEqual({
      kind: "command",
      title: "git push",
      detail: null,
      commandText: "git push",
      textWhole: true,
    });
    expect(
      permissionPrompt(
        request("edit", ["src/a.ts"], { files: [{ file: "src/a.ts", patch: "-a\n+b" }] })
      )
    ).toEqual({ kind: "file-change", title: "Edit src/a.ts", detail: "-a\n+b" });
    expect(permissionPrompt(request("external_directory", ["/etc/*"]))).toMatchObject({
      kind: "tool",
      title: "Access /etc/* outside the Workspace",
    });
    expect(permissionPrompt(request("webfetch", ["https://x.dev"]))).toMatchObject({
      kind: "tool",
      title: "webfetch: https://x.dev",
    });
    // An MCP tool's request names the tool as `<server>_<tool>` and no resource.
    expect(
      permissionPrompt(request("polaris_browser_1f0c_agent_browser_open", ["*"]))
    ).toMatchObject({
      kind: "tool",
      title: "polaris_browser_1f0c_agent_browser_open",
    });
  });

  test("several shell resources do not specify one exact command", () => {
    const prompt = permissionPrompt(request("shell", ["echo a", "echo b"]));

    expect(prompt).toMatchObject({ kind: "command", title: "echo a, echo b" });
    expect(prompt.commandText).toBeUndefined();
  });

  test("permission replies", () => {
    expect(permissionReply(ApprovalDecision.cases.Allow.make({ remember: false }))).toEqual({
      decision: "once",
    });
    expect(permissionReply(ApprovalDecision.cases.Allow.make({ remember: true }))).toEqual({
      decision: "always",
    });
    expect(permissionReply(ApprovalDecision.cases.Deny.make({ reason: null }))).toEqual({
      decision: "reject",
    });
    expect(permissionReply(ApprovalDecision.cases.Deny.make({ reason: "not now" }))).toEqual({
      decision: "reject",
      message: "not now",
    });
    expect(permissionReply(ApprovalDecision.cases.Answer.make({ text: "use rg" }))).toEqual({
      decision: "reject",
      message: "use rg",
    });
  });

  const form: FormInfo = {
    id: "frm_1",
    sessionID: "ses_1",
    title: "Questions",
    fields: [
      {
        key: "q0",
        type: "string",
        title: "Color",
        description: "Which color?",
        options: [
          { value: "red", label: "Red", description: "Warm" },
          { value: "blue", label: "Blue" },
        ],
      },
      { key: "q1", type: "multiselect", title: "Sizes", options: [{ value: "s", label: "S" }] },
      { key: "q2", type: "string" },
    ],
  };

  test("a form is shown as its questions, the first one in the title", () => {
    const prompt = formPrompt(form);

    expect(prompt).toMatchObject({
      kind: "question",
      title: "Which color?",
      detail: "Sizes\nq2",
      options: ["Red", "Blue"],
    });
    expect(prompt.questions.map((q) => [q.header, q.question, q.multiSelect])).toEqual([
      ["Color", "Which color?", false],
      ["Sizes", "Sizes", true],
      ["q2", "q2", false],
    ]);
    expect(prompt.questions[0]?.options).toMatchObject([
      { label: "Red", description: "Warm" },
      { label: "Blue", description: "Blue" },
    ]);
  });

  test("form replies: labels become values, a multiselect's answer is a list, a denial cancels", () => {
    expect(
      formReply(
        form,
        ApprovalDecision.cases.Answer.make({ text: "x", answers: [["Blue"], ["S", "XL"], []] })
      )
    ).toEqual({ answer: { q0: "blue", q1: ["s", "XL"], q2: "x" } });
    expect(formReply(form, ApprovalDecision.cases.Answer.make({ text: "teal" }))).toEqual({
      answer: { q0: "teal", q1: ["teal"], q2: "teal" },
    });
    expect(formReply(form, ApprovalDecision.cases.Allow.make({ remember: false }))).toEqual({
      answer: { q0: "red", q1: ["s"], q2: "" },
    });
    expect(formReply(form, ApprovalDecision.cases.Deny.make({ reason: null }))).toBeNull();
  });
});

describe("prompts", () => {
  test("images become files; other attachments are listed by path", () => {
    const attachment = (name: string, mimeType: string) =>
      new Attachment({
        id: AttachmentId.make(name),
        name,
        mimeType,
        size: 1,
        hostPath: `/home/u/.polaris/staging/s1/${name}`,
        width: null,
        height: null,
      });

    expect(
      promptInput("look", [
        attachment("shot.png", "image/png"),
        attachment("log.txt", "text/plain"),
      ])
    ).toEqual({
      text: "look\n\nAttached files:\n- /home/u/.polaris/staging/s1/log.txt",
      files: [{ uri: "file:///home/u/.polaris/staging/s1/shot.png", name: "shot.png" }],
    });
    expect(promptInput("just text", [])).toEqual({ text: "just text" });
  });

  test("an @path mention of something in the session's directory goes as a file (ENG-544)", () => {
    const cwd = resolve("/w");

    const tree = new Map<string, "file" | "folder">([
      [join(cwd, "src/app.ts"), "file"],
      [join(cwd, "docs"), "folder"],
      [join(cwd, "my notes.md"), "file"],
    ]);

    const prompt = 'fix @src/app.ts per @docs/ and @"my notes.md", not me@x.com or @../etc/passwd';

    const sent = promptInput(prompt, [], { cwd, kindOf: (path) => tree.get(path) ?? null });

    expect(sent.text).toBe(prompt);
    expect(sent.files).toEqual([
      {
        uri: pathToFileURL(join(cwd, "src/app.ts")).href,
        name: "app.ts",
        mention: { start: 4, end: 15, text: "@src/app.ts" },
      },
      {
        uri: pathToFileURL(join(cwd, "docs")).href,
        name: "docs",
        mention: { start: 20, end: 26, text: "@docs/" },
      },
      {
        uri: pathToFileURL(join(cwd, "my notes.md")).href,
        name: "my notes.md",
        mention: { start: 31, end: 45, text: '@"my notes.md"' },
      },
    ]);
  });
});
