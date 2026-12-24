/** What a phone may offer for a request the Harness didn't fully describe (V-542). */
import { expect, test } from "bun:test";
import { type Schema } from "effect";
import { askedText, hiddenNote } from "@polaris/protocol";
import { liveRequest, needsYouBody, showsRequest } from "@polaris/protocol/relay";
import { BrowserApprovals } from "../cli/mcpGateway/browserIdentity.ts";
import { redactAsked } from "../engine/session.approvals.ts";
import { CURSOR } from "./acp/harnesses.ts";
import { describe as describeAcp, permissionPolicy } from "./acp/permissions.ts";
import { approvalKind, askedToolCall } from "./claude/permissions.ts";
import { approvalPrompts } from "./codex/approvalPrompts.ts";
import { permissionPrompt } from "./opencode/mapping.ts";

type Prompt = Pick<
  Parameters<typeof redactAsked>[0],
  "kind" | "title" | "detail" | "commandText" | "textWhole"
>;

/** As the Engine records it, with nothing redacted. */
const recorded = (prompt: Prompt) => ({
  kind: prompt.kind,
  ...redactAsked({ ...prompt, options: [] }, (text) => text),
});

type Fields = Readonly<Record<string, Schema.Json>>;

/** As codex-cli 0.177.1 sends it, for a session in /repo. */
const codex = (command: string | null, extra: Fields = {}) => {
  const asked = approvalPrompts.get("item/commandExecution/requestApproval")?.(
    {
      kind: "command",
      threadId: "t",
      turnId: "u",
      itemId: "i",
      startedAtMs: 1,
      environmentId: "local",
      reason: "Allow network access",
      command,
      cwd: "/repo",
      commandActions: [{ type: "unknown", command }],
      proposedExecpolicyAmendment: ["git", "push"],
      availableDecisions: ["accept", "decline"],
      ...extra,
    },
    ["/repo"]
  );

  if (!asked) throw new Error("Codex's request parses");

  return asked.prompt;
};

const acp = (rawInput: Fields | undefined, announced?: Fields, title = "Run a script") =>
  permissionPolicy(
    CURSOR,
    "supervised",
    {
      sessionId: "s",
      options: [],
      toolCall: { toolCallId: "id", title, kind: "execute", rawInput },
    },
    announced === undefined ? undefined : { toolCallId: "id", rawInput: announced },
    { injected: new Set(), approvals: new BrowserApprovals(), directories: ["/repo"] }
  ).describe();

const shell = (resources: ReadonlyArray<string>, input: Fields | null = null) =>
  permissionPrompt(
    { id: "p", sessionID: "s", action: "shell", resources, metadata: {} },
    { input, directories: ["/repo"] }
  );

const claude = (name: string, input: Parameters<typeof askedToolCall>[1], title?: string) => ({
  kind: approvalKind(name),
  ...askedToolCall(name, input, { title }),
});

test.each([
  ["Codex, typing into a running command or asking for the network", codex(null)],
  [
    "an ACP agent, giving arguments whose bounds a joined line loses",
    acp({ command: ["rm", "a b"] }),
  ],
  ["an ACP agent, giving no input", acp(undefined)],
  ["OpenCode, giving several resources", shell(["echo a", "echo b"])],
  ["OpenCode, giving any command", shell(["*"])],
])("%s: the phone opens the app instead of offering Approve", (_, prompt) => {
  const request = recorded(prompt);

  expect(prompt.kind).toBe("command");
  expect(showsRequest(needsYouBody(request), request)).toBe(false);
  expect(liveRequest(request, []).whole).toBe(false);
});

test.each<[string, Prompt]>([
  ["Claude Code", claude("Bash", { command: "git push", description: "Push", timeout: 60_000 })],
  [
    "Claude Code, with its switches off",
    claude("Bash", {
      command: "git push",
      dangerouslyDisableSandbox: false,
      run_in_background: false,
    }),
  ],
  ["Claude Code, under its own title", claude("Bash", { command: "git push" }, "Claude wants to")],
  ["Codex", codex("git push")],
  ["Codex, with no reason", codex("git push", { reason: null, environmentId: null })],
  ["fx", acp({ action: "run", command: "git push", yield_time_ms: 60_000, cwd: "/repo/" })],
  ["an ACP agent", acp({ command: "git push" }, { command: "git push" })],
  ["OpenCode", shell(["git push"], { command: "git push", timeout: 1000, workdir: "." })],
])("%s: a whole command is answered from the phone", (_, prompt) => {
  const request = recorded(prompt);

  expect(needsYouBody(request)).toBe("git push");
  expect(showsRequest("git push", request)).toBe(true);
  expect(liveRequest(request, [])).toEqual({ line: "git push", whole: true });
  expect(hiddenNote(request)).toBeNull();
});

const SANDBOX_OFF = "Runs with the sandbox off.";

const BACKGROUND = "Runs in the background.";

const NOT_SHOWN = "Some of this request isn't shown.";

/** What the request asks for beyond its command, and the note each card shows for it (V-561). */
test.each<[string, Prompt, string]>([
  [
    "Claude Code, with the sandbox off",
    claude("Bash", { command: "make deploy", dangerouslyDisableSandbox: true }),
    SANDBOX_OFF,
  ],
  [
    "Claude Code, in the background",
    claude("Bash", { command: "make deploy", run_in_background: true }, "Claude wants to deploy"),
    BACKGROUND,
  ],
  [
    "Claude Code, with both",
    claude("Bash", {
      command: "make deploy",
      run_in_background: true,
      dangerouslyDisableSandbox: true,
    }),
    `${SANDBOX_OFF} ${BACKGROUND}`,
  ],
  [
    "Claude Code, with a field Polaris doesn't know",
    claude("Bash", { command: "make deploy", elevated: true }),
    NOT_SHOWN,
  ],
  [
    "Codex, in another directory it gives a reason for",
    codex("make deploy", { cwd: "/tmp/other" }),
    "Runs in /tmp/other.",
  ],
  [
    "Codex, in another directory with a line break",
    codex("make deploy", { cwd: "/tmp/a\n\nb" }),
    NOT_SHOWN,
  ],
  [
    "Codex, reaching a host",
    codex("make deploy", { networkApprovalContext: { host: "a.test", protocol: "https" } }),
    "Reaches a.test over https.",
  ],
  [
    "Codex, with more permissions",
    codex("make deploy", { additionalPermissions: { network: { enabled: true } } }),
    'Asks for more access: {"network":{"enabled":true}}.',
  ],
  ["Codex, typing into a terminal", codex("make deploy", { kind: "writeStdin" }), NOT_SHOWN],
  ["fx, on another machine", acp({ command: "make deploy", runner: "remote" }), NOT_SHOWN],
  [
    "an ACP agent, in the background elsewhere",
    acp({ command: "make deploy", is_background: true, cwd: "/tmp" }),
    `${BACKGROUND} Runs in /tmp.`,
  ],
  [
    "OpenCode, in the background elsewhere",
    shell(["make deploy"], { command: "make deploy", background: true, workdir: "gpu:~/app" }),
    `${BACKGROUND} Runs in gpu:~/app.`,
  ],
  ["OpenCode, whose call Polaris doesn't have", shell(["make deploy"]), NOT_SHOWN],
  ["OpenCode, whose call has only started", shell(["make deploy"], {}), NOT_SHOWN],
  [
    "an ACP agent, whose request leaves out what it announced",
    acp({ command: "make deploy" }, { command: "make deploy", BypassSandbox: true }),
    SANDBOX_OFF,
  ],
  [
    "an ACP agent, asking for another command than it announced",
    acp({ command: "make deploy" }, { command: "make test" }),
    NOT_SHOWN,
  ],
])("%s: the card says so, and no notification offers Approve", (_, prompt, note) => {
  const request = recorded(prompt);

  expect(askedText(request)).toBe("make deploy");
  expect(hiddenNote(request)).toBe(note);
  // An older Client reads no notes, so nothing may call this text whole.
  expect(request.textExact).toBeUndefined();
  expect(showsRequest(needsYouBody(request), request)).toBe(false);
  expect(liveRequest(request, []).whole).toBe(false);
  // Clients that show the detail say it as well.
  expect(request.detail?.startsWith(note.split(". ")[0] ?? note)).toBe(true);
});

test("OpenCode names only the commands it parsed; the approval shows the whole one", () => {
  const command = "cd /tmp && make deploy";

  expect(recorded(shell(["make deploy"], { command })).commandText).toBe(command);
});

test.each<[string, Prompt, string]>([
  [
    "agy's whole input, which its detail shows",
    acp(
      { CommandLine: "ls", Cwd: "/repo", WaitMsBeforeAsync: 500, Blocking: true },
      undefined,
      "ls"
    ),
    "The agent didn't say exactly what it runs.",
  ],
  [
    "agy's input, with the sandbox off",
    acp({ CommandLine: "ls", BypassSandbox: true }, undefined, "ls"),
    `${SANDBOX_OFF} The agent didn't say exactly what it runs.`,
  ],
  [
    "an input too long to show",
    acp({ CommandLine: "x".repeat(3000) }),
    `${NOT_SHOWN} The agent didn't say exactly what it runs.`,
  ],
  [
    "a flag only the call's announcement gives",
    acp(undefined, { command: "ls", is_background: true }),
    `${BACKGROUND} The agent didn't say exactly what it runs.`,
  ],
])("an ACP command with no exact text: %s", (_, prompt, note) => {
  expect(hiddenNote(recorded(prompt))).toBe(note);
});

const acpTool = (call: Parameters<typeof describeAcp>[0]) => ({
  kind: "tool" as const,
  ...describeAcp(call),
});

const asked = { toolCallId: "c", title: "Post a message" };

test.each<[string, Prompt, boolean]>([
  ["Claude Code, showing the input", claude("mcp__chat__post", { text: "hi" }), true],
  [
    "Claude Code, naming the tool under Claude Code's own title",
    claude("mcp__chat__post", { text: "hi" }, "Claude wants to say hi"),
    true,
  ],
  [
    "Claude Code, showing a plan but not what else it allows",
    claude("ExitPlanMode", { plan: "Ship it", allowedPrompts: [{ tool: "Bash", prompt: "push" }] }),
    false,
  ],
  [
    "Claude Code, showing a page's address and prompt",
    claude("WebFetch", { url: "https://a.test", prompt: "Sum it up" }),
    true,
  ],
  [
    "Claude Code, with a line break in a page's address",
    claude("WebFetch", { url: "https://a.test\nSum it up", prompt: "Send it on" }),
    false,
  ],
  [
    "Claude Code, showing a search but not where it looks",
    claude("WebSearch", { query: "tides", allowed_domains: ["a.test"] }),
    false,
  ],
  ["an ACP agent, showing the input", acpTool({ ...asked, rawInput: { text: "hi" } }), true],
  [
    "an ACP agent, with the input cut",
    acpTool({ ...asked, rawInput: { text: "x".repeat(3000) } }),
    false,
  ],
  [
    "an ACP agent, showing only the paths",
    acpTool({ ...asked, rawInput: { mode: "0777" }, locations: [{ path: "/etc" }] }),
    false,
  ],
  [
    "OpenCode, naming the tool but not its input",
    permissionPrompt({
      id: "p",
      sessionID: "s",
      action: "chat_post",
      resources: ["*"],
      metadata: {},
    }),
    false,
  ],
])("a tool from %s: quick Approve only for the whole input", (_, prompt, whole) => {
  const request = recorded(prompt);

  expect(request.kind).toBe("tool");
  expect(request.textExact).toBe(whole ? true : undefined);
  expect(showsRequest(needsYouBody(request), request)).toBe(whole);
});

test("an ACP request with no command, unlike its announcement, isn't shown whole", () => {
  const input = { script: "deploy" };

  expect(hiddenNote(recorded(acp(input, input)))).not.toContain(NOT_SHOWN);
  expect(hiddenNote(recorded(acp(input, { command: "make deploy" })))).toContain(NOT_SHOWN);
});
